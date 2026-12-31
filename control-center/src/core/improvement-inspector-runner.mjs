import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fsSync from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  buildBlindInspectionPrompt,
  selectInspectorPanel,
  TRIBUNAL_VERDICTS,
} from './improvement-journal-logic.mjs';
import { redactSecrets } from './redaction.mjs';

const execFileAsync = promisify(execFile);
export const DEFAULT_INSPECTOR_TIMEOUT_MS = 90000;
const MAX_CMD_SHIM_BYTES = 8192;

function ensureTrailingSep(dirPath) {
  const s = path.resolve(dirPath);
  return s.endsWith(path.sep) ? s : `${s}${path.sep}`;
}

function isRegularNoSymlinkChain(filePath, stopDir = '') {
  const stop = stopDir ? path.resolve(stopDir).toLowerCase() : '';
  try {
    const leaf = fsSync.lstatSync(filePath);
    if (!leaf.isFile() || leaf.isSymbolicLink()) return false;
  } catch {
    return false;
  }
  let cur = path.resolve(filePath);
  for (let i = 0; i < 64; i += 1) {
    try {
      if (fsSync.lstatSync(cur).isSymbolicLink()) return false;
    } catch {
      return false;
    }
    if (stop && cur.toLowerCase() === stop) break;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return true;
}

const DISALLOWED_NODE_TARGET_EXT_RE = /\.(?:exe|cmd|bat|ps1|vbs|com|msi|dll)$/i;

/**
 * Resolves Windows bare CLI names without invoking cmd.exe / shell:true.
 * Follows PATH order per directory (.exe first, then safely unwrapped npm .cmd shims to [node, script, ...args]).
 */
export function resolveWindowsCliInvocation(
  cmd,
  args = [],
  { platform = process.platform, pathEnv = process.env.PATH || '', appData = process.env.APPDATA || '' } = {},
) {
  const safeCmd = String(cmd || '').trim();
  const safeArgs = Array.isArray(args) ? args : [];
  if (platform !== 'win32' || !safeCmd || path.isAbsolute(safeCmd)) {
    return { cmd: safeCmd, args: safeArgs };
  }
  const strippedCmd = safeCmd.replace(/\.(?:cmd|bat)$/i, '');
  const hasOtherExt = /\.[a-z0-9]+$/i.test(strippedCmd);
  const dirs = [];
  const seen = new Set();
  const pushDir = (raw) => {
    const d = String(raw || '').trim().replace(/^"+|"+$/g, '');
    if (!d) return;
    const key = path.resolve(d).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    dirs.push(d);
  };
  for (const part of String(pathEnv || '').split(';')) pushDir(part);
  if (appData) pushDir(path.join(appData, 'npm'));

  for (const dir of dirs) {
    const baseResolved = path.resolve(dir);
    // 1. Native .exe binary
    const exeCand = path.join(baseResolved, hasOtherExt ? strippedCmd : `${strippedCmd}.exe`);
    if (isRegularNoSymlinkChain(exeCand, baseResolved)) {
      return { cmd: exeCand, args: safeArgs };
    }

    // 2. Standard npm/pnpm .cmd shim -> unwrap to [process.execPath, scriptPath, ...args]
    if (!hasOtherExt) {
      const cmdCand = path.join(baseResolved, `${strippedCmd}.cmd`);
      if (!isRegularNoSymlinkChain(cmdCand, baseResolved)) continue;
      let shimText = '';
      try {
        const st = fsSync.statSync(cmdCand);
        if (st.size > MAX_CMD_SHIM_BYTES) continue;
        shimText = fsSync.readFileSync(cmdCand, 'utf8');
      } catch {
        continue;
      }
      const m = shimText.match(/"%_prog%"\s+"%~?dp0%\\([^"]+)"/i);
      if (!m?.[1]) continue;
      const scriptPath = path.resolve(baseResolved, m[1]);
      if (DISALLOWED_NODE_TARGET_EXT_RE.test(scriptPath)) continue;
      const prefix = ensureTrailingSep(baseResolved).toLowerCase();
      if (!scriptPath.toLowerCase().startsWith(prefix)) continue;
      if (!isRegularNoSymlinkChain(scriptPath, baseResolved)) continue;
      try {
        const realBase = ensureTrailingSep(fsSync.realpathSync(baseResolved)).toLowerCase();
        const realScript = fsSync.realpathSync(scriptPath);
        if (!realScript.toLowerCase().startsWith(realBase)) continue;
        return { cmd: process.execPath, args: [realScript, ...safeArgs] };
      } catch {
        continue;
      }
    }
  }

  return { cmd: safeCmd, args: safeArgs };
}

const INSPECTOR_STRIP_ENV_RE = /(?:SECRET|PASSWORD|PASSWD|COOKIE|SESSION_TOKEN|PRIVATE_KEY|DSN|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN|DATABASE_URL|REDIS_URL|STRIPE_SECRET)/i;

function cleanChildEnv() {
  const env = { ...process.env };
  delete env.npm_config_python;
  for (const k of Object.keys(env)) {
    if (k.toUpperCase().startsWith('GIT_') || INSPECTOR_STRIP_ENV_RE.test(k)) {
      delete env[k];
    }
  }
  env.NO_COLOR = '1';
  env.GCM_INTERACTIVE = 'never';
  return env;
}

function safeWorkBuddyModel(model) {
  const m = String(model || '').trim();
  const lower = m.toLowerCase();
  if (!m || lower === 'hy4.1-flash-paid' || lower === 'hy4flash' || lower.includes('paid')) {
    return 'hy4.1-flash';
  }
  return m;
}

export function buildInspectorInvocation(inspector, prompt, { cwd = '', pluginRoot = '' } = {}) {
  switch (inspector.id) {
    case 'workbuddy':
      return {
        cmd: 'codebuddy',
        args: [
          '-p', '--no-session-persistence', '--strict-mcp-config',
          '--model', safeWorkBuddyModel(inspector.model),
          '--tools', '', '--max-turns', '1', '--output-format', 'text', prompt,
        ],
        stdin: '',
        closeStdin: true,
      };
    case 'mimo':
      return {
        cmd: 'mimo',
        args: [
          'run', '--pure', '-m', inspector.model, '--agent', 'plan', '--format', 'json',
          ...(cwd ? ['--dir', cwd] : []),
          prompt,
        ],
        stdin: '',
        closeStdin: true,
        loopGuard: { maxSteps: 8, maxSameToolLoop: 4, forbidSubagentSpawn: true },
      };
    case 'deepseek':
      return {
        cmd: 'dsh',
        args: ['--profile', 'headless', '--permission-mode', 'read-only', '--approval-policy', 'never', '--json', '-'],
        stdin: prompt,
        closeStdin: true,
      };
    case 'kimi':
      return { cmd: 'kimi', args: ['-m', inspector.model, '-p', prompt, '--output-format', 'text'], stdin: '' };
    case 'codex':
      return {
        cmd: 'codex',
        args: [
          'exec', '--skip-git-repo-check', '-s', 'read-only', '-m', inspector.model,
          '-c', 'model_reasoning_effort="low"',
          '-c', 'mcp_servers.node_repl.enabled=false',
          '-c', 'mcp_servers.kb_obsidian.enabled=false',
          '--ephemeral', '-',
        ],
        stdin: prompt,
        closeStdin: true,
      };
    case 'zcode':
      return {
        cmd: process.execPath,
        args: [path.join(pluginRoot || cwd || '.', 'scripts', 'zcode-cli.mjs'), '-p', prompt, '--mode', 'plan', '--cwd', cwd || process.cwd(), '--json'],
        stdin: '',
      };
    case 'qoder':
      return {
        cmd: 'qodercli',
        args: [
          '-p', '--no-session-persistence', '--strict-mcp-config', '-m', inspector.model,
          '--reasoning-effort', 'low', '--permission-mode', 'dont_ask',
          '--disallowed-tools', 'Edit,Write,Bash', '--tools', '',
          '-o', 'json', prompt,
        ],
        stdin: '',
        closeStdin: true,
      };
    default:
      return null;
  }
}

export function extractInspectorVerdict(rawOutput) {
  const text = redactSecrets(String(rawOutput ?? '')).trim();
  if (!text) {
    return { ok: false, verdict: 'NEEDS_EVIDENCE', confidence: 0, rationale: 'Пустой ответ инспектора.', risks: [], tokensUsed: 0, costUsd: 0 };
  }

  let tokensUsed = 0;
  let costUsd = 0;
  const ndjsonTextParts = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed);
      if (evt?.type === 'text' && typeof evt?.part?.text === 'string') {
        ndjsonTextParts.push(evt.part.text);
      } else if (evt?.type === 'step_finish') {
        const t = Number(evt?.part?.tokens?.total);
        const c = Number(evt?.part?.cost);
        if (Number.isFinite(t) && t > 0) tokensUsed = Math.min(1e8, tokensUsed + Math.min(1e7, Math.round(t)));
        if (Number.isFinite(c) && c > 0) costUsd = Math.min(1e5, costUsd + Math.min(1e4, c));
      }
    } catch {
      // Not a JSON event line — ignore cleanly
    }
  }

  const pushSnippets = (arr, s) => {
    const src = String(s || '').trim();
    if (!src) return;
    arr.push(src);
    const fenced = src.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) arr.push(fenced[1].trim());
    const firstBrace = src.indexOf('{');
    const lastBrace = src.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) arr.push(src.slice(firstBrace, lastBrace + 1));
  };

  const candidates = [];
  if (ndjsonTextParts.length > 0) {
    pushSnippets(candidates, ndjsonTextParts.join(''));
  }
  pushSnippets(candidates, text);

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      const inner = typeof parsed?.result === 'string'
        ? (() => { try { return JSON.parse(parsed.result); } catch { return parsed; } })()
        : (typeof parsed?.text === 'string'
          ? (() => { try { return JSON.parse(parsed.text); } catch { return parsed; } })()
          : parsed);
      const v = String(inner?.verdict || '').trim().toUpperCase();
      if (TRIBUNAL_VERDICTS.includes(v)) {
        const conf = Number(inner?.confidence);
        return {
          ok: true,
          verdict: v,
          confidence: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : 0.6,
          rationale: String(inner?.rationale || '').trim().slice(0, 1000) || 'Вердикт без комментария.',
          risks: Array.isArray(inner?.risks) ? inner.risks.map((r) => String(r).slice(0, 200)).slice(0, 6) : [],
          tokensUsed,
          costUsd,
        };
      }
    } catch {
      // Try next JSON candidate snippet
    }
  }

  return {
    ok: false,
    verdict: 'NEEDS_EVIDENCE',
    confidence: 0,
    rationale: `Не удалось разобрать JSON-вердикт: ${text.slice(0, 180)}`,
    risks: [],
    tokensUsed,
    costUsd,
  };
}

function createNdjsonLoopGuard(loopGuard) {
  if (!loopGuard || typeof loopGuard !== 'object') return null;
  const maxSteps = Number(loopGuard.maxSteps) || 0;
  const maxSameToolLoop = Number(loopGuard.maxSameToolLoop) || 0;
  const forbidSubagentSpawn = Boolean(loopGuard.forbidSubagentSpawn);
  let lineBuffer = '';
  let stepFinishes = 0;
  const toolCounts = new Map();
  const seenCallIds = new Set();

  return (chunk) => {
    lineBuffer += String(chunk ?? '');
    let nlIdx = lineBuffer.indexOf('\n');
    while (nlIdx >= 0) {
      const line = lineBuffer.slice(0, nlIdx).trim();
      lineBuffer = lineBuffer.slice(nlIdx + 1);
      nlIdx = lineBuffer.indexOf('\n');
      if (!line.startsWith('{')) continue;
      let evt;
      try { evt = JSON.parse(line); } catch { continue; }
      if (!evt || typeof evt !== 'object') continue;
      if (evt.type === 'step_finish') {
        stepFinishes += 1;
        if (maxSteps > 0 && stepFinishes >= maxSteps) {
          return `max_steps_exceeded (${stepFinishes}/${maxSteps})`;
        }
      } else if (evt.type === 'tool_use') {
        const callId = String(evt.part?.callID || '').trim();
        if (callId) {
          if (seenCallIds.has(callId)) continue;
          seenCallIds.add(callId);
          if (seenCallIds.size > 512) seenCallIds.clear();
        }
        const toolName = String(evt.part?.tool || evt.part?.name || 'unknown').trim().toLowerCase();
        if (forbidSubagentSpawn && (toolName === 'actor' || toolName === 'task')) {
          return `forbidden_subagent_spawn (${toolName})`;
        }
        if (maxSameToolLoop > 0) {
          const inp = evt.part?.state?.input ?? evt.part?.input ?? {};
          let inpKey = '';
          try { inpKey = JSON.stringify(inp).slice(0, 200); } catch { inpKey = ''; }
          const key = `${toolName}:${inpKey}`;
          const next = (toolCounts.get(key) || 0) + 1;
          toolCounts.set(key, next);
          if (next >= maxSameToolLoop) {
            return `repeated_tool_loop (${toolName} x${next})`;
          }
        }
      }
    }
    if (lineBuffer.length > 65536) lineBuffer = lineBuffer.slice(-8192);
    return '';
  };
}

export function buildAuditShardInvocation(inspector, prompt, { cwd = '', pluginRoot = '', maxTurns = 8, reasoningEffort = 'medium' } = {}) {
  const safeTurns = Math.max(2, Math.min(20, Math.round(Number(maxTurns) || 8)));
  const safeEffort = ['low', 'medium', 'high', 'xhigh', 'max'].includes(String(reasoningEffort || '').toLowerCase())
    ? String(reasoningEffort).toLowerCase()
    : 'medium';
  const idleTimeoutMs = 90000;
  switch (inspector?.id) {
    case 'workbuddy':
      return {
        cmd: 'codebuddy',
        args: [
          '-p', '--no-session-persistence', '--strict-mcp-config',
          '--model', safeWorkBuddyModel(inspector.model),
          '--disallowedTools', 'Edit,Write,Bash',
          '--max-turns', String(safeTurns), '--output-format', 'stream-json', prompt,
        ],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs,
      };
    case 'mimo':
      return {
        cmd: 'mimo',
        args: [
          'run', '--pure', '-m', inspector.model, '--agent', 'plan', '--format', 'json',
          ...(cwd ? ['--dir', cwd] : []),
          prompt,
        ],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs,
        loopGuard: { maxSteps: safeTurns, maxSameToolLoop: 4, forbidSubagentSpawn: true },
      };
    case 'deepseek':
      return {
        cmd: 'dsh',
        args: ['--profile', 'headless', '--permission-mode', 'read-only', '--approval-policy', 'never', '--json', '-'],
        stdin: prompt,
        closeStdin: true,
        idleTimeoutMs,
      };
    case 'kimi':
      return {
        cmd: 'kimi',
        args: ['-m', inspector.model, '-p', prompt, '--output-format', 'text'],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs,
      };
    case 'codex':
      return {
        cmd: 'codex',
        args: [
          'exec', '--skip-git-repo-check', '-s', 'read-only', '-m', inspector.model,
          '-c', 'model_reasoning_effort="low"',
          '-c', 'mcp_servers.node_repl.enabled=false',
          '-c', 'mcp_servers.kb_obsidian.enabled=false',
          '--ephemeral', '-',
        ],
        stdin: prompt,
        closeStdin: true,
        idleTimeoutMs,
      };
    case 'zcode':
      if (!pluginRoot) return null;
      return {
        cmd: process.execPath,
        args: [path.join(pluginRoot, 'scripts', 'zcode-cli.mjs'), '-p', prompt, '--mode', 'plan', '--cwd', cwd || process.cwd(), '--json'],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs,
      };
    case 'qoder':
      return {
        cmd: 'qodercli',
        args: [
          '-p', '--no-session-persistence', '--strict-mcp-config', '-m', inspector.model,
          '--reasoning-effort', safeEffort, '--permission-mode', 'dont_ask',
          '--disallowed-tools', 'Edit,Write,Bash', '-w', cwd || process.cwd(), '-o', 'json', prompt,
        ],
        stdin: '',
        closeStdin: true,
        idleTimeoutMs,
      };
    default:
      return null;
  }
}

/**
 * Safely removes `.mimocode` plan residue left by `mimo.exe` inside a workspace directory.
 */
export function cleanupMimoResidue(cwd) {
  if (!cwd) return false;
  try {
    const base = path.resolve(cwd);
    const dir = path.join(base, '.mimocode');
    if (!fsSync.existsSync(dir)) return false;
    const st = fsSync.lstatSync(dir);
    if (!st.isDirectory() || st.isSymbolicLink()) return false;
    const plansDir = path.join(dir, 'plans');
    if (fsSync.existsSync(plansDir)) {
      const pst = fsSync.lstatSync(plansDir);
      if (pst.isDirectory() && !pst.isSymbolicLink()) {
        fsSync.rmSync(plansDir, { recursive: true, force: true });
      }
    }
    const remaining = fsSync.readdirSync(dir);
    if (remaining.length === 0) fsSync.rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

function runWithStdin(cmd, args, { stdin = '', cwd = '', timeoutMs = DEFAULT_INSPECTOR_TIMEOUT_MS, idleTimeoutMs = 0, loopGuard = null, onProgress = null } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let forcedTermination = null;
    let waitingForTaskkill = false;
    let timer = null;
    let idleTimer = null;
    const startedAt = Date.now();
    const clearTimers = () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
    };
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const killTree = (reasonText, exitCode) => {
      if (forcedTermination) return;
      forcedTermination = { reasonText, exitCode };
      clearTimers();
      if (process.platform === 'win32' && child.pid) {
        waitingForTaskkill = true;
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 4000 }, () => {
          waitingForTaskkill = false;
          finish({ ok: false, stdout, stderr: reasonText, exitCode });
        });
      } else {
        try { child.kill('SIGTERM'); } catch { /* ignore kill error */ }
        finish({ ok: false, stdout, stderr: reasonText, exitCode });
      }
    };
    const resetIdleTimer = () => {
      if (!idleTimeoutMs || idleTimeoutMs <= 0 || forcedTermination) return;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        killTree(`IDLE_TIMEOUT: no output for ${idleTimeoutMs}ms`, 126);
      }, idleTimeoutMs);
    };
    const checkLoop = createNdjsonLoopGuard(loopGuard);
    const child = spawn(cmd, args, {
      cwd: cwd || undefined,
      env: cleanChildEnv(),
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    timer = setTimeout(() => {
      killTree(stderr ? `TIMEOUT: ${stderr.slice(0, 120)}` : 'TIMEOUT', 124);
    }, timeoutMs);
    resetIdleTimer();
    child.stdout?.on('data', (chunk) => {
      if (stdout.length < 262144) stdout += String(chunk);
      resetIdleTimer();
      if (typeof onProgress === 'function') {
        try { onProgress({ stage: 'stream', bytes: stdout.length, elapsedMs: Date.now() - startedAt }); } catch { /* ignore */ }
      }
      if (!forcedTermination && checkLoop) {
        const tripReason = checkLoop(chunk);
        if (tripReason) {
          killTree(`LOOP_GUARD: ${tripReason}`, 125);
        }
      }
    });
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < 65536) stderr += String(chunk);
      resetIdleTimer();
    });
    child.stdin?.on('error', (err) => {
      if (err?.code !== 'EPIPE' && !stderr) stderr = err?.message || 'STDIN_ERROR';
    });
    child.on('error', (err) => {
      clearTimers();
      if (forcedTermination) {
        if (waitingForTaskkill) return;
        finish({ ok: false, stdout, stderr: forcedTermination.reasonText, exitCode: forcedTermination.exitCode });
        return;
      }
      finish({ ok: false, stdout, stderr: err?.message || 'SPAWN_ERROR', exitCode: 127 });
    });
    child.on('close', (code) => {
      clearTimers();
      if (forcedTermination) {
        if (waitingForTaskkill) return;
        finish({ ok: false, stdout, stderr: forcedTermination.reasonText, exitCode: forcedTermination.exitCode });
        return;
      }
      finish({ ok: code === 0, stdout, stderr, exitCode: typeof code === 'number' ? code : 1 });
    });
    if (stdin) child.stdin?.write(stdin, 'utf8');
    child.stdin?.end();
  });
}

export async function defaultCliExecutor(inv, { cwd = '', timeoutMs = DEFAULT_INSPECTOR_TIMEOUT_MS, onProgress = null } = {}) {
  const resolved = resolveWindowsCliInvocation(inv.cmd, inv.args);
  const isMimo = String(inv?.cmd || '').toLowerCase() === 'mimo'
    || /mimo(?:\.exe)?$/i.test(path.basename(String(resolved.cmd || '')));
  try {
    if (inv.closeStdin || inv.stdin || inv.loopGuard || inv.idleTimeoutMs || process.platform === 'win32') {
      return await runWithStdin(resolved.cmd, resolved.args, {
        stdin: inv.stdin || '',
        cwd,
        timeoutMs,
        idleTimeoutMs: Number(inv.idleTimeoutMs) || 0,
        loopGuard: inv.loopGuard || null,
        onProgress,
      });
    }
    try {
      const res = await execFileAsync(resolved.cmd, resolved.args, {
        cwd: cwd || undefined,
        env: cleanChildEnv(),
        windowsHide: true,
        shell: false,
        timeout: timeoutMs,
        maxBuffer: 1024 * 1024,
      });
      return { ok: true, stdout: res.stdout || '', stderr: res.stderr || '', exitCode: 0 };
    } catch (err) {
      return {
        ok: false,
        stdout: String(err?.stdout || ''),
        stderr: String(err?.stderr || err?.message || 'CLI_ERROR'),
        exitCode: typeof err?.code === 'number' ? err.code : 1,
      };
    }
  } finally {
    if (isMimo && cwd) cleanupMimoResidue(cwd);
  }
}

export async function runBlindTribunal({
  item,
  kbCheck = null,
  tier = 'auto',
  maxInspectors = 2,
  cwd = '',
  pluginRoot = '',
  timeoutMs = DEFAULT_INSPECTOR_TIMEOUT_MS,
  cliExecutor = null,
} = {}) {
  const prompt = buildBlindInspectionPrompt(item, kbCheck);
  const blindPromptHash = crypto.createHash('sha256').update(prompt, 'utf8').digest('hex');
  const selection = selectInspectorPanel({
    finderVendor: item?.finderVendor || 'unknown',
    severity: item?.severity || 'P2',
    category: item?.category || 'bug',
    tier,
    maxInspectors,
  });

  const execFn = typeof cliExecutor === 'function' ? cliExecutor : defaultCliExecutor;
  const results = await Promise.all(selection.inspectors.map(async (inspector) => {
    const inv = buildInspectorInvocation(inspector, prompt, { cwd, pluginRoot });
    if (!inv) {
      return {
        ok: false,
        unavailable: true,
        inspectorProvider: inspector.id,
        inspectorVendor: inspector.vendor,
        inspectorModel: inspector.model,
        tier: inspector.tier,
        verdict: 'NEEDS_EVIDENCE',
        confidence: 0,
        rationale: `Инспектор ${inspector.id} не поддерживается.`,
        risks: [],
        blindPromptHash,
      };
    }
    const raw = await execFn(inv, { cwd, timeoutMs, inspector, prompt });
    if (!raw?.ok) {
      const reason = redactSecrets(String(raw?.stderr || `exit=${raw?.exitCode}`)).slice(0, 180);
      return {
        ok: false,
        unavailable: true,
        inspectorProvider: inspector.id,
        inspectorVendor: inspector.vendor,
        inspectorModel: inspector.model,
        tier: inspector.tier,
        verdict: 'NEEDS_EVIDENCE',
        confidence: 0,
        rationale: `Инспектор недоступен (${reason})`,
        risks: [],
        blindPromptHash,
      };
    }
    const parsed = extractInspectorVerdict(raw.stdout || '');
    return {
      ...parsed,
      unavailable: false,
      inspectorProvider: inspector.id,
      inspectorVendor: inspector.vendor,
      inspectorModel: inspector.model,
      tier: inspector.tier,
      blindPromptHash,
    };
  }));

  return {
    effectiveTier: selection.effectiveTier,
    finderVendor: selection.finderVendor,
    blindPromptHash,
    inspectors: results,
  };
}
