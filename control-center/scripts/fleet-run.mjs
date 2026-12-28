#!/usr/bin/env node
/**
 * Unified Multi-AI Fleet runner & doctor for Windows/POSIX (zero shell, clean UTF-8, bounded).
 * Wraps Qoder, DeepSeek Harness, WorkBuddy (free hy4.1-flash ONLY), Xiaomi MiMo, Codex, Kimi, ZCode.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildAuditShardInvocation,
  buildInspectorInvocation,
  cleanupMimoResidue,
  defaultCliExecutor,
} from '../src/core/improvement-inspector-runner.mjs';
import {
  extractFleetReplyText,
  getDefaultFleetModel,
  normalizeFleetProviderId,
} from '../src/core/fleet-prompt-runner.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(HERE, '..');
const FORBIDDEN_WORKBUDDY_MODELS = new Set(['hy4.1-flash-paid', 'hy4flash']);

function parseArgs(argv) {
  const opts = {
    doctor: false,
    batch: '',
    worker: '',
    workers: ['qoder', 'deepseek', 'workbuddy', 'mimo'],
    mode: 'ro',
    model: '',
    effort: 'medium',
    maxTurns: 8,
    timeoutMs: 180_000,
    cwd: process.cwd(),
    prompt: '',
    promptFile: '',
    outFile: '',
    rawOutFile: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--doctor') opts.doctor = true;
    else if (a === '--batch') opts.batch = argv[++i] || '';
    else if (a === '--worker' || a === '-w') opts.worker = argv[++i] || '';
    else if (a === '--workers') opts.workers = String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--mode') opts.mode = String(argv[++i] || 'ro').toLowerCase();
    else if (a === '--model' || a === '-m') opts.model = argv[++i] || '';
    else if (a === '--effort') opts.effort = argv[++i] || 'medium';
    else if (a === '--max-turns') opts.maxTurns = Math.max(1, Math.min(40, Number(argv[++i] || 8) || 8));
    else if (a === '--timeout-ms') opts.timeoutMs = Math.max(5000, Math.min(600_000, Number(argv[++i] || 180_000) || 180_000));
    else if (a === '--cwd') opts.cwd = path.resolve(argv[++i] || process.cwd());
    else if (a === '--prompt' || a === '-p') opts.prompt = argv[++i] || '';
    else if (a === '--prompt-file') opts.promptFile = argv[++i] || '';
    else if (a === '--out') opts.outFile = argv[++i] || '';
    else if (a === '--raw-out') opts.rawOutFile = argv[++i] || '';
    else if (a === '--help' || a === '-h') {
      printHelp();
      process.exit(0);
    }
  }
  return opts;
}

function printHelp() {
  process.stdout.write([
    'Usage:',
    '  node scripts/fleet-run.mjs --doctor [--workers qoder,deepseek,workbuddy,mimo] [--cwd <dir>]',
    '  node scripts/fleet-run.mjs --worker <id> --mode ro|rw|text --cwd <dir> (--prompt "..." | --prompt-file f.txt) [--out out.md]',
    '  node scripts/fleet-run.mjs --batch <jobs.json> [--cwd <dir>]',
    '',
    'Workers: qoder, deepseek, workbuddy (strictly hy4.1-flash free), mimo, codex, kimi, zcode',
    'Note: Always runs shell:false with direct Node entrypoint unwrapping, closed stdin, clean UTF-8, and .mimocode cleanup.',
    '',
  ].join('\n'));
}

function assertWorkBuddyFreeModel(providerId, model) {
  if (providerId !== 'workbuddy') return model;
  const chosen = String(model || 'hy4.1-flash').trim();
  const lower = chosen.toLowerCase();
  if (FORBIDDEN_WORKBUDDY_MODELS.has(lower) || lower.includes('paid') || lower !== 'hy4.1-flash') {
    throw new Error(`WORKBUDDY_FORBIDDEN_MODEL:${chosen} (only free hy4.1-flash is allowed)`);
  }
  return 'hy4.1-flash';
}

function buildRwInvocation(providerId, model, prompt, { cwd, maxTurns, effort }) {
  const safeTurns = Math.max(2, Math.min(40, Math.round(Number(maxTurns) || 16)));
  const safeEffort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(String(effort || '').toLowerCase())
    ? String(effort).toLowerCase()
    : 'medium';
  switch (providerId) {
    case 'qoder':
      return {
        cmd: 'qodercli',
        args: [
          '-p', '--strict-mcp-config', '-m', model,
          '--reasoning-effort', safeEffort,
          '--permission-mode', 'accept_edits',
          '-w', cwd, '-o', 'json', prompt,
        ],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs: 120_000,
      };
    case 'deepseek':
      return {
        cmd: 'dsh',
        args: ['--profile', 'headless', '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json', '-'],
        stdin: prompt,
        closeStdin: true,
        idleTimeoutMs: 120_000,
      };
    case 'workbuddy':
      return {
        cmd: 'codebuddy',
        args: [
          '-p', '--strict-mcp-config', '--model', assertWorkBuddyFreeModel('workbuddy', model),
          '--permission-mode', 'acceptEdits',
          '--max-turns', String(safeTurns),
          '--output-format', 'stream-json', prompt,
        ],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs: 120_000,
      };
    case 'mimo':
      return {
        cmd: 'mimo',
        args: ['run', '--pure', '-m', model, '--agent', 'build', '--dir', cwd, '--format', 'json', prompt],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs: 120_000,
        loopGuard: { maxSteps: safeTurns, maxSameToolLoop: 5, forbidSubagentSpawn: true },
      };
    case 'codex':
      return {
        cmd: 'codex',
        args: [
          'exec', '--skip-git-repo-check', '-s', 'workspace-write', '--approve-for-me', '-m', model,
          '-c', 'model_reasoning_effort="low"',
          '-c', 'mcp_servers.node_repl.enabled=false',
          '-c', 'mcp_servers.kb_obsidian.enabled=false',
          '-',
        ],
        stdin: prompt,
        closeStdin: true,
        idleTimeoutMs: 120_000,
      };
    case 'kimi':
      return {
        cmd: 'kimi',
        args: ['-m', model, '-y', '-p', prompt, '--output-format', 'text'],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs: 120_000,
      };
    case 'zcode':
      return {
        cmd: process.execPath,
        args: [path.join(PLUGIN_ROOT, 'scripts', 'zcode-cli.mjs'), '-p', prompt, '--mode', 'build', '--cwd', cwd, '--json'],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs: 120_000,
      };
    default:
      throw new Error(`UNSUPPORTED_WORKER:${providerId}`);
  }
}

function buildInvocationForJob(job) {
  const providerId = normalizeFleetProviderId(job.worker);
  if (!providerId) throw new Error(`UNKNOWN_WORKER:${job.worker}`);
  const model = assertWorkBuddyFreeModel(providerId, job.model || getDefaultFleetModel(providerId));
  const cwd = path.resolve(job.cwd || process.cwd());
  const mode = String(job.mode || 'ro').toLowerCase();
  const maxTurns = Number(job.maxTurns) || (mode === 'rw' ? 16 : 8);
  const effort = job.effort || (mode === 'text' ? 'low' : 'medium');
  const prompt = String(job.prompt || '');
  if (!prompt.trim()) throw new Error(`EMPTY_PROMPT:${providerId}`);

  let inv;
  if (mode === 'text') {
    inv = buildInspectorInvocation({ id: providerId, model }, prompt, { cwd, pluginRoot: PLUGIN_ROOT });
  } else if (mode === 'ro') {
    inv = buildAuditShardInvocation({ id: providerId, model }, prompt, {
      cwd,
      pluginRoot: PLUGIN_ROOT,
      maxTurns,
      reasoningEffort: effort,
    });
  } else if (mode === 'rw') {
    inv = buildRwInvocation(providerId, model, prompt, { cwd, maxTurns, effort });
  } else {
    throw new Error(`INVALID_MODE:${mode}`);
  }
  if (!inv) throw new Error(`INVOCATION_UNAVAILABLE:${providerId}`);
  return { providerId, model, cwd, mode, inv };
}

function hasMojibake(text) {
  const s = String(text || '');
  const hits = (s.match(/[╨╤]/g) || []).length;
  return hits >= 3;
}

function extractReadableText(providerId, rawStdout) {
  const raw = String(rawStdout || '').trim();
  if (!raw) return { text: '', tokensUsed: 0, costUsd: 0 };
  if (providerId === 'deepseek') {
    // dsh --json emits NDJSON events; extract final text from message/final/result events
    const parts = [];
    let tokensUsed = 0;
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const evt = JSON.parse(t);
        if (evt.type === 'text' && typeof evt.text === 'string') parts.push(evt.text);
        else if (evt.type === 'assistant_text' && typeof evt.text === 'string') parts.push(evt.text);
        else if (evt.type === 'result' && typeof evt.text === 'string') parts.push(evt.text);
        else if (evt.type === 'result' && typeof evt.result === 'string') parts.push(evt.result);
        else if (evt.type === 'message' && typeof evt.content === 'string' && evt.role === 'assistant') parts.push(evt.content);
        if (typeof evt.usage?.total_tokens === 'number') tokensUsed = Math.max(tokensUsed, evt.usage.total_tokens);
      } catch {
        // ignore non-JSON lines
      }
    }
    if (parts.length > 0) return { text: parts.join('\n').trim(), tokensUsed, costUsd: 0 };
  }
  if (providerId === 'workbuddy') {
    // codebuddy stream-json emits JSON lines; pick final result event if present
    let resultText = '';
    const deltas = [];
    let tokensUsed = 0;
    let costUsd = 0;
    for (const line of raw.split(/\r?\n/)) {
      const t = line.trim();
      if (!t.startsWith('{')) continue;
      try {
        const evt = JSON.parse(t);
        if (evt.type === 'result' && typeof evt.result === 'string') {
          resultText = evt.result;
          if (typeof evt.total_cost_usd === 'number') costUsd = evt.total_cost_usd;
          if (typeof evt.usage?.total_tokens === 'number') tokensUsed = evt.usage.total_tokens;
        } else if (evt.type === 'assistant' && Array.isArray(evt.message?.content)) {
          for (const blk of evt.message.content) {
            if (blk?.type === 'text' && typeof blk.text === 'string') deltas.push(blk.text);
          }
        }
      } catch {
        // ignore
      }
    }
    if (resultText) return { text: resultText.trim(), tokensUsed, costUsd };
    if (deltas.length) return { text: deltas.join('\n').trim(), tokensUsed, costUsd };
  }
  return extractFleetReplyText(raw);
}

async function executeJob(job) {
  const started = Date.now();
  const label = String(job.name || job.worker || 'worker');
  let spec;
  try {
    spec = buildInvocationForJob(job);
  } catch (err) {
    return { name: label, worker: job.worker, ok: false, exitCode: 2, sec: 0, bytes: 0, mojibake: false, error: err.message };
  }
  const timeoutMs = Number(job.timeoutMs) || 180_000;
  const raw = await defaultCliExecutor(spec.inv, { cwd: spec.cwd, timeoutMs });
  if (spec.providerId === 'mimo') cleanupMimoResidue(spec.cwd);
  const extracted = extractReadableText(spec.providerId, raw.stdout);
  const text = extracted.text || String(raw.stdout || '').trim();
  const mojibake = hasMojibake(text);
  const sec = +((Date.now() - started) / 1000).toFixed(1);

  if (job.rawOutFile) {
    fs.mkdirSync(path.dirname(path.resolve(job.rawOutFile)), { recursive: true });
    fs.writeFileSync(path.resolve(job.rawOutFile), String(raw.stdout || ''), 'utf8');
  }
  if (job.outFile) {
    fs.mkdirSync(path.dirname(path.resolve(job.outFile)), { recursive: true });
    fs.writeFileSync(path.resolve(job.outFile), text ? `${text}\n` : '', 'utf8');
  }

  return {
    name: label,
    worker: spec.providerId,
    model: spec.model,
    mode: spec.mode,
    ok: Boolean(raw.ok && text && !mojibake),
    exitCode: raw.exitCode,
    sec,
    bytes: Buffer.byteLength(text, 'utf8'),
    tokensUsed: extracted.tokensUsed || 0,
    mojibake,
    outFile: job.outFile || '',
    preview: text.slice(0, 140).replace(/\r?\n/g, ' | '),
    error: raw.ok ? (mojibake ? 'MOJIBAKE_DETECTED' : (text ? '' : 'EMPTY_OUTPUT')) : String(raw.stderr || `exit=${raw.exitCode}`).trim().slice(0, 200),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.doctor) {
    const hasPkg = fs.existsSync(path.join(opts.cwd, 'package.json'));
    const prompt = hasPkg
      ? 'Strict read-only check. Do NOT spawn subagents. Read ONLY package.json in the working directory and answer in Russian in one short line: name, version, and count of keys in scripts.'
      : 'Strict read-only check. Do NOT spawn subagents. Reply strictly in Russian on one line: ПРОВЕРКА_ОК';
    const jobs = opts.workers.map((w) => ({
      name: w,
      worker: w,
      mode: hasPkg ? 'ro' : 'text',
      effort: 'low',
      maxTurns: 4,
      timeoutMs: Math.min(opts.timeoutMs, 90_000),
      cwd: opts.cwd,
      prompt,
    }));
    const results = await Promise.all(jobs.map(executeJob));
    for (const r of results) {
      const tag = r.ok ? 'OK  ' : 'FAIL';
      const detail = r.ok ? r.preview : r.error;
      process.stdout.write(`[${tag}] ${r.worker.padEnd(10)} ${String(r.sec).padStart(5)}s exit=${r.exitCode} ${r.bytes}B :: ${detail}\n`);
    }
    const okCount = results.filter((r) => r.ok).length;
    process.stdout.write(`FLEET_DOCTOR: ${okCount}/${results.length} OK\n`);
    process.exitCode = okCount === results.length ? 0 : 1;
    return;
  }

  if (opts.batch) {
    const raw = fs.readFileSync(path.resolve(opts.batch), 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.jobs) ? parsed.jobs : []);
    if (!list.length) throw new Error('BATCH_EMPTY');
    const defaultCwd = !Array.isArray(parsed) && parsed.cwd ? path.resolve(parsed.cwd) : opts.cwd;
    const defaultTimeoutMs = !Array.isArray(parsed) && parsed.timeoutMs ? Number(parsed.timeoutMs) : opts.timeoutMs;
    const jobs = list.map((j) => ({ cwd: defaultCwd, timeoutMs: defaultTimeoutMs, ...j }));
    const results = await Promise.all(jobs.map(executeJob));
    for (const r of results) {
      const tag = r.ok ? 'OK  ' : 'FAIL';
      process.stdout.write(`[${tag}] ${r.name.padEnd(28)} (${r.worker}) ${String(r.sec).padStart(5)}s exit=${r.exitCode} ${r.bytes}B${r.error ? ` ERR=${r.error}` : ''}\n`);
    }
    const okCount = results.filter((r) => r.ok).length;
    process.stdout.write(`FLEET_BATCH: ${okCount}/${results.length} OK\n`);
    process.exitCode = okCount === results.length ? 0 : 1;
    return;
  }

  if (!opts.worker) {
    printHelp();
    process.exitCode = 2;
    return;
  }
  const prompt = opts.promptFile
    ? fs.readFileSync(path.resolve(opts.promptFile), 'utf8')
    : opts.prompt;
  const res = await executeJob({
    name: opts.worker,
    worker: opts.worker,
    mode: opts.mode,
    model: opts.model,
    effort: opts.effort,
    maxTurns: opts.maxTurns,
    timeoutMs: opts.timeoutMs,
    cwd: opts.cwd,
    prompt,
    outFile: opts.outFile,
    rawOutFile: opts.rawOutFile,
  });
  process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
  process.exitCode = res.ok ? 0 : 1;
}

main().catch((err) => {
  process.stderr.write(`FLEET_RUN_ERROR: ${err?.message || err}\n`);
  process.exitCode = 1;
});
