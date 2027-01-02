import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs as nodeParseArgs } from 'node:util';
import { ControlConfigStore, PLUGIN_ROOT, resolveWorkspaceRoots } from '../src/core/config-store.mjs';
import { DEFAULT_CANONICAL_IJ_DATA_DIR, isPathInsideDir } from '../src/core/improvement-journal-store.mjs';
import { redactSecrets } from '../src/core/redaction.mjs';
import { createImprovementJournalModule } from '../src/modules/improvement-journal.mjs';

const GATE_CMD_RE = /(?:quality-gate\.ps1|df(?:\.ps1)?\s+gate|verify-[\w.-]+|npm\s+(?:run\s+)?(?:test|build|ds:audit|ds:check|ds:generate)|node\s+--test)/i;
const TRANSIENT_CANCEL_RE = /\b(?:context canceled|tool execution was canceled|command cancel(?:l)?ed|operation aborted|SIGTERM)\b/i;
const HOOK_DEDUPE_WINDOW_SEC = 30;
const MAX_STDIN_BYTES = 256 * 1024;
const MAX_PAYLOAD_FILE_BYTES = 128 * 1024;

function decodeTextArg(plainVal, b64Val) {
  if (typeof b64Val === 'string' && b64Val.length > 0) {
    return Buffer.from(b64Val, 'base64').toString('utf8');
  }
  return typeof plainVal === 'string' ? plainVal : '';
}

function clampInt(raw, min, max, fallback) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function isSymlinkChain(targetPath) {
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i += 1) {
    try {
      if (fsSync.lstatSync(cur).isSymbolicLink()) return true;
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') return true;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * Resolves persistent journal data directory.
 * NEVER falls back to PLUGIN_ROOT so a source checkout cannot be polluted with SQLite/WAL files.
 */
function resolveJournalDataDir(explicitDir = '') {
  const fromFlag = String(explicitDir || '').trim();
  const fromEnv = String(process.env.DF_CONTROL_DATA_DIR || process.env.PLUGIN_DATA || '').trim();
  const resolved = path.resolve(fromFlag || fromEnv || DEFAULT_CANONICAL_IJ_DATA_DIR);
  if (isPathInsideDir(resolved, PLUGIN_ROOT)) {
    throw new Error('IJ_PLUGIN_ROOT_FORBIDDEN: refusing to write improvement-journal.sqlite inside pluginRoot');
  }
  return resolved;
}

async function readStdinLimited(maxBytes = MAX_STDIN_BYTES) {
  if (process.stdin.isTTY) return { text: '', truncated: false };
  const chunks = [];
  let total = 0;
  let truncated = false;
  for await (const chunk of process.stdin) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (total < maxBytes) {
      const remaining = maxBytes - total;
      chunks.push(buf.length <= remaining ? buf : buf.subarray(0, remaining));
      if (buf.length > remaining) truncated = true;
    } else {
      truncated = true;
    }
    total += buf.length;
  }
  if (truncated && process.env.DF_JOURNAL_HOOK_DEBUG === '1') {
    console.error(`[journal-hook] stdin truncated at ${maxBytes} bytes (received ${total})`);
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated };
}

async function readBoundedFile(filePath, maxBytes = MAX_PAYLOAD_FILE_BYTES) {
  const resolved = path.resolve(filePath);
  if (isSymlinkChain(resolved)) throw new Error('JOURNAL_PAYLOAD_SYMLINK_BLOCKED');
  const st = await fs.stat(resolved);
  if (!st.isFile()) throw new Error('JOURNAL_PAYLOAD_NOT_A_FILE');
  if (st.size > maxBytes) throw new Error(`JOURNAL_PAYLOAD_TOO_LARGE:${st.size}`);
  return await fs.readFile(resolved, 'utf8');
}

function detectGateName(commandLine = '') {
  const s = String(commandLine || '');
  if (/quality-gate\.ps1/i.test(s)) return 'quality-gate';
  if (/verify-no-shelfware/i.test(s)) return 'verify-no-shelfware';
  if (/verify-layer-boundaries/i.test(s)) return 'verify-layer-boundaries';
  if (/verify-test-oracles/i.test(s)) return 'verify-test-oracles';
  if (/ds:audit/i.test(s)) return 'ds:audit';
  if (/ds:check/i.test(s)) return 'ds:check';
  if (/npm\s+(?:run\s+)?build/i.test(s)) return 'npm-build';
  if (/npm\s+(?:run\s+)?test|node\s+--test/i.test(s)) return 'unit-tests';
  return 'ci-gate';
}

function buildGateTitle(gateName, message) {
  const firstLine = redactSecrets(String(message || '').split(/\r?\n/).find((l) => l.trim()) || 'failure')
    .replace(/\s+/g, ' ')
    .trim();
  return `[CI Gate] ${gateName}: ${firstLine}`.slice(0, 220);
}

function splitFilePaths(raw) {
  if (!raw) return [];
  return String(raw)
    .split(',')
    .map((x) => redactSecrets(x.trim()))
    .filter(Boolean)
    .slice(0, 20);
}

function extractErrorText(rawError) {
  if (typeof rawError === 'string') return rawError.trim();
  if (rawError && typeof rawError === 'object') {
    if (typeof rawError.message === 'string' && rawError.message.trim()) return rawError.message.trim();
    if (typeof rawError.text === 'string' && rawError.text.trim()) return rawError.text.trim();
    try { return JSON.stringify(rawError).slice(0, 2000); } catch { return 'tool-error'; }
  }
  return '';
}

async function renameWithRetry(src, dst) {
  for (let i = 0; i < 4; i += 1) {
    try {
      await fs.rename(src, dst);
      return;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code) || i === 3) throw err;
      await new Promise((r) => setTimeout(r, 35 * (i + 1)));
    }
  }
}

async function checkAndUpdateHookDedupe(dataDir, signature, windowSec = HOOK_DEDUPE_WINDOW_SEC) {
  const dedupePath = path.join(dataDir, 'journal-hook-dedupe.json');
  if (isSymlinkChain(dataDir) || isSymlinkChain(dedupePath)) {
    throw new Error('JOURNAL_DATA_DIR_SYMLINK_BLOCKED');
  }
  await fs.mkdir(dataDir, { recursive: true });
  const nowSec = Math.floor(Date.now() / 1000);
  let state = {};
  try {
    const raw = await fs.readFile(dedupePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) state = parsed;
  } catch (err) {
    if (err?.code !== 'ENOENT') state = {};
  }
  const prevTs = Number(state[signature]) || 0;
  if (prevTs > 0 && (nowSec - prevTs) < windowSec) {
    return { duplicate: true };
  }
  const next = {};
  for (const [k, v] of Object.entries(state)) {
    if ((nowSec - Number(v)) < 3600) next[k] = Number(v);
  }
  next[signature] = nowSec;
  const tmpPath = `${dedupePath}.${process.pid}.${Date.now()}.tmp`;
  if (isSymlinkChain(tmpPath)) throw new Error('JOURNAL_DATA_DIR_SYMLINK_BLOCKED');
  await fs.writeFile(tmpPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  await renameWithRetry(tmpPath, dedupePath);
  return { duplicate: false };
}

async function createJournalContext(dataDir) {
  if (!dataDir) throw new Error('JOURNAL_DATA_DIR_REQUIRED');
  if (isSymlinkChain(dataDir)) throw new Error('JOURNAL_DATA_DIR_SYMLINK_BLOCKED');
  const roots = await resolveWorkspaceRoots({ pluginRoot: PLUGIN_ROOT, dataDir });
  const cfgStore = new ControlConfigStore({ roots });
  const mod = createImprovementJournalModule();
  const tool = mod.tools.find((t) => t.name === 'app_improvement_journal_action');
  if (!tool) throw new Error('IMPROVEMENT_JOURNAL_TOOL_MISSING');
  return {
    roots,
    store: cfgStore,
    invoke: (args) => tool.handler(args, { roots, store: cfgStore }),
  };
}

async function runInspectPending(invoke, { tier = 'cheap', maxItems = 5, maxInspectors = 2, projectId = '' } = {}) {
  const safeMax = clampInt(maxItems, 0, 20, 5);
  const safeInspectors = clampInt(maxInspectors, 1, 3, 2);
  const safeTier = ['auto', 'cheap', 'heavy'].includes(tier) ? tier : 'cheap';
  if (safeMax === 0) {
    const statsRes = await invoke({ action: 'stats' });
    return {
      ok: Boolean(statsRes?.ok),
      inspectedCount: 0,
      unavailableCount: 0,
      failedCount: 0,
      skippedCount: 0,
      results: [],
      stats: statsRes?.stats || null,
    };
  }

  const listRes = await invoke({
    action: 'list',
    status: 'new',
    limit: safeMax,
    ...(projectId ? { projectId } : {}),
  });
  const candidates = Array.isArray(listRes?.items) ? listRes.items.slice(0, safeMax) : [];
  const results = [];
  let skippedCount = 0;
  let inspectedCount = 0;
  let unavailableCount = 0;
  let failedCount = 0;

  for (const item of candidates) {
    try {
      let target = item;
      if (!target.kbCheck) {
        const kbRes = await invoke({ action: 'kb_check', id: target.id });
        if (kbRes?.ok && kbRes.item) target = kbRes.item;
      }
      if (target.status === 'kb_filtered') {
        skippedCount += 1;
        results.push({ id: target.id, title: target.title, skipped: true, reason: 'kb_filtered' });
        continue;
      }
      const insRes = await invoke({
        action: 'run_ai_inspection',
        id: target.id,
        tier: safeTier,
        maxInspectors: safeInspectors,
      });
      const inspectors = Array.isArray(insRes?.tribunal?.inspectors) ? insRes.tribunal.inspectors : [];
      const availableInspectors = inspectors.filter((x) => x && !x.unavailable);
      if (!insRes?.ok) {
        failedCount += 1;
      } else if (inspectors.length > 0 && availableInspectors.length === 0) {
        unavailableCount += 1;
      } else {
        inspectedCount += 1;
      }
      results.push({
        id: target.id,
        title: target.title,
        ok: Boolean(insRes?.ok && availableInspectors.length > 0),
        effectiveTier: insRes?.tribunal?.effectiveTier || safeTier,
        verdict: insRes?.item?.verdict?.verdict || 'NEEDS_EVIDENCE',
        status: insRes?.item?.status || target.status,
        quorumReached: Boolean(insRes?.item?.verdict?.quorumReached),
        availableInspectors: availableInspectors.length,
        unavailableInspectors: inspectors.length - availableInspectors.length,
        rationales: inspectors.slice(0, 3).map((x) => ({
          model: x.inspectorModel || x.inspectorProvider || 'unknown',
          verdict: x.verdict || 'NEEDS_EVIDENCE',
          unavailable: Boolean(x.unavailable),
          rationale: String(x.rationale || '').slice(0, 180),
        })),
      });
    } catch (err) {
      failedCount += 1;
      results.push({
        id: item.id,
        title: item.title,
        ok: false,
        verdict: 'NEEDS_EVIDENCE',
        error: redactSecrets(err?.message || String(err)).slice(0, 200),
      });
    }
  }

  const statsRes = await invoke({ action: 'stats' });
  return {
    ok: Boolean(statsRes?.ok) && failedCount === 0,
    inspectedCount,
    unavailableCount,
    failedCount,
    skippedCount,
    results,
    stats: statsRes?.stats || null,
  };
}

async function handleHookPostTool(explicitDataDir = '') {
  try {
    const { text: raw } = await readStdinLimited();
    if (!raw.trim()) {
      console.log('{}');
      return;
    }
    let payload = null;
    try {
      payload = JSON.parse(raw);
    } catch {
      console.log('{}');
      return;
    }
    const toolName = String(payload?.toolCall?.name || payload?.tool_name || '');
    const rawCmd = payload?.toolCall?.args?.CommandLine ?? payload?.tool_input?.CommandLine ?? payload?.tool_input?.command ?? '';
    const commandLine = typeof rawCmd === 'string' ? rawCmd : '';
    const exitCodeRaw = payload?.tool_response?.exitCode ?? payload?.toolCall?.exitCode ?? payload?.exitCode;
    const exitCode = Number.isFinite(Number(exitCodeRaw)) ? Number(exitCodeRaw) : 0;
    const rawErr = extractErrorText(payload?.error ?? payload?.tool_response?.error);
    const errText = rawErr || (exitCode > 0 ? `exit=${exitCode}` : '');
    if (toolName !== 'run_command' || !commandLine || !errText || !GATE_CMD_RE.test(commandLine) || TRANSIENT_CANCEL_RE.test(errText)) {
      console.log('{}');
      return;
    }
    const dataDir = resolveJournalDataDir(explicitDataDir);
    if (!dataDir) {
      console.log('{}');
      return;
    }
    const gateName = detectGateName(commandLine);
    const sig = crypto
      .createHash('sha256')
      .update(`${gateName}::${commandLine.slice(0, 200)}::${errText.slice(0, 400)}`)
      .digest('hex')
      .slice(0, 16);
    const dedupe = await checkAndUpdateHookDedupe(dataDir, sig);
    if (dedupe.duplicate) {
      console.log('{}');
      return;
    }
    const { invoke } = await createJournalContext(dataDir);
    const title = buildGateTitle(gateName, errText);
    const desc = redactSecrets(`Command: ${commandLine.slice(0, 500)}\nError: ${errText.slice(0, 1800)}`);
    await invoke({
      action: 'add_finding',
      projectId: 'v2:main',
      projectName: 'Development folder V.2',
      title,
      description: desc,
      category: 'tests',
      severity: gateName === 'quality-gate' ? 'P1' : 'P2',
      sourceKind: 'ci_gate',
      finderVendor: 'unknown',
      finderModel: 'post-tool-hook',
    });
  } catch (err) {
    // Strictly fail-open for PostToolUse hook contract (protojson stdout must stay "{}").
    if (process.env.DF_JOURNAL_HOOK_DEBUG === '1') {
      console.error(`[journal-hook] ${redactSecrets(err?.message || String(err))}`);
    }
  }
  console.log('{}');
}

async function main() {
  const { positionals, values: flags } = nodeParseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: false,
    options: {
      'data-dir': { type: 'string' },
      'project-id': { type: 'string' },
      'project-name': { type: 'string' },
      title: { type: 'string' },
      'title-b64': { type: 'string' },
      description: { type: 'string' },
      'description-b64': { type: 'string' },
      message: { type: 'string' },
      'message-b64': { type: 'string' },
      gate: { type: 'string' },
      category: { type: 'string' },
      severity: { type: 'string' },
      'file-paths': { type: 'string' },
      'guard-test': { type: 'string' },
      'before-metric': { type: 'string' },
      'after-metric': { type: 'string' },
      id: { type: 'string' },
      notes: { type: 'string' },
      'notes-b64': { type: 'string' },
      vendor: { type: 'string' },
      model: { type: 'string' },
      'source-kind': { type: 'string' },
      payload: { type: 'string' },
      'payload-b64': { type: 'string' },
      'payload-file': { type: 'string' },
      stdin: { type: 'boolean', default: false },
      seed: { type: 'boolean', default: false },
      tier: { type: 'string' },
      'max-items': { type: 'string' },
      'max-inspectors': { type: 'string' },
      status: { type: 'string' },
      limit: { type: 'string' },
    },
  });

  const cmd = String(positionals[0] || '');
  if (cmd === 'hook-post-tool') {
    await handleHookPostTool(flags['data-dir'] || '');
    return;
  }

  const dataDir = resolveJournalDataDir(flags['data-dir'] || '');
  const { invoke } = await createJournalContext(dataDir);

  if (cmd === 'stats') {
    console.log(JSON.stringify(await invoke({ action: 'stats' })));
    return;
  }

  if (cmd === 'list') {
    console.log(JSON.stringify(await invoke({
      action: 'list',
      ...(flags['project-id'] ? { projectId: String(flags['project-id']) } : {}),
      ...(flags.status ? { status: String(flags.status) } : {}),
      ...(flags.severity ? { severity: String(flags.severity) } : {}),
      limit: clampInt(flags.limit, 1, 200, 40),
    })));
    return;
  }

  if (cmd === 'record-fix-outcome') {
    const itemId = String(flags.id || '').trim();
    if (!itemId) throw new Error('JOURNAL_CLI_ID_REQUIRED');
    const note = redactSecrets(decodeTextArg(flags.notes, flags['notes-b64']).trim());
    const res = await invoke({
      action: 'record_fix_outcome',
      id: itemId,
      status: String(flags.status || 'fixed'),
      ...(note ? { note } : {}),
      ...(flags['guard-test'] ? { guardTest: redactSecrets(String(flags['guard-test'])) } : {}),
      ...(flags['before-metric'] ? { beforeMetric: redactSecrets(String(flags['before-metric'])) } : {}),
      ...(flags['after-metric'] ? { afterMetric: redactSecrets(String(flags['after-metric'])) } : {}),
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (cmd === 'record-fast-fix') {
    const title = redactSecrets(decodeTextArg(flags.title, flags['title-b64']).trim());
    if (!title) throw new Error('JOURNAL_CLI_TITLE_REQUIRED');
    const description = redactSecrets(decodeTextArg(flags.description, flags['description-b64']).trim() || title);
    const res = await invoke({
      action: 'record_fast_fix',
      projectId: redactSecrets(String(flags['project-id'] || 'v2:main')),
      projectName: redactSecrets(String(flags['project-name'] || 'Development folder V.2')),
      title,
      description,
      category: String(flags.category || 'bug'),
      severity: String(flags.severity || 'P2'),
      filePaths: splitFilePaths(flags['file-paths']),
      ...(flags['guard-test'] ? { guardTest: redactSecrets(String(flags['guard-test'])) } : {}),
      ...(flags['before-metric'] ? { beforeMetric: redactSecrets(String(flags['before-metric'])) } : {}),
      ...(flags['after-metric'] ? { afterMetric: redactSecrets(String(flags['after-metric'])) } : {}),
      ...(flags.vendor ? { finderVendor: redactSecrets(String(flags.vendor)) } : {}),
      ...(flags.model ? { finderModel: redactSecrets(String(flags.model)) } : {}),
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (cmd === 'import-audit') {
    let payload = decodeTextArg(flags.payload, flags['payload-b64']);
    if (!payload && typeof flags['payload-file'] === 'string' && flags['payload-file']) {
      payload = await readBoundedFile(flags['payload-file']);
    }
    if (!payload && (flags.stdin || positionals[1] === '-')) {
      payload = (await readStdinLimited()).text;
    }
    if (!String(payload || '').trim()) throw new Error('JOURNAL_CLI_PAYLOAD_REQUIRED');
    const res = await invoke({
      action: 'import_audit_findings',
      payload: String(payload).slice(0, 32000),
      projectId: redactSecrets(String(flags['project-id'] || 'v2:main')),
      projectName: redactSecrets(String(flags['project-name'] || 'Development folder V.2')),
      finderVendor: redactSecrets(String(flags.vendor || 'unknown')),
      finderModel: redactSecrets(String(flags.model || '')),
      sourceKind: String(flags['source-kind'] || 'ai_audit'),
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (cmd === 'record-gate-failure') {
    const gateName = redactSecrets(String(flags.gate || 'quality-gate').trim()).slice(0, 80);
    const rawMsg = decodeTextArg(flags.message, flags['message-b64']).trim();
    if (!rawMsg) throw new Error('JOURNAL_CLI_MESSAGE_REQUIRED');
    const res = await invoke({
      action: 'add_finding',
      projectId: redactSecrets(String(flags['project-id'] || 'v2:main')),
      projectName: redactSecrets(String(flags['project-name'] || 'Development folder V.2')),
      title: buildGateTitle(gateName, rawMsg),
      description: redactSecrets(rawMsg).slice(0, 3500),
      category: String(flags.category || 'tests'),
      severity: String(flags.severity || 'P1'),
      filePaths: splitFilePaths(flags['file-paths']),
      sourceKind: 'ci_gate',
      finderVendor: 'unknown',
      finderModel: gateName,
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (cmd === 'audit-shelfware') {
    const action = flags.seed ? 'seed_shelfware_findings' : 'audit_shelfware';
    console.log(JSON.stringify(await invoke({ action })));
    return;
  }

  if (cmd === 'inspect-pending') {
    const res = await runInspectPending(invoke, {
      tier: String(flags.tier || 'cheap'),
      maxItems: flags['max-items'] ?? 5,
      maxInspectors: flags['max-inspectors'] ?? 2,
      projectId: String(flags['project-id'] || ''),
    });
    console.log(JSON.stringify(res));
    return;
  }

  if (cmd === 'nightly-audit') {
    const shelfware = await invoke({ action: 'audit_shelfware' });
    const seeded = flags.seed ? await invoke({ action: 'seed_shelfware_findings' }) : null;
    const inspection = await runInspectPending(invoke, {
      tier: String(flags.tier || 'cheap'),
      maxItems: flags['max-items'] ?? 5,
      maxInspectors: flags['max-inspectors'] ?? 2,
      projectId: String(flags['project-id'] || ''),
    });
    console.log(JSON.stringify({
      ok: Boolean(shelfware?.ok && inspection?.ok),
      ranAtUtc: new Date().toISOString(),
      shelfware: shelfware?.totals ? { ok: true, totals: shelfware.totals, unwiredCount: shelfware.regressions?.length || 0, sleepingCount: shelfware.sleeping?.length || 0 } : shelfware,
      seeded: seeded ? { ok: Boolean(seeded.ok), createdCount: seeded.createdCount || 0, deduplicatedCount: seeded.deduplicatedCount || 0 } : null,
      inspection,
      stats: inspection.stats,
    }));
    return;
  }

  throw new Error(`JOURNAL_CLI_UNKNOWN_COMMAND:${cmd || '<empty>'}`);
}

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: redactSecrets(err?.message || String(err)) }));
  process.exit(1);
});
