/**
 * DF Defect Immunity Engine v2 rules (`IMM-08..13`) and strictly-decreasing debt-register loader.
 * Extracted from `scripts/df-defect-immunity.mjs` to keep both modules concise and auditable.
 *
 * Zero external npm dependencies (Node 24 stdlib only).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readUtf8StripBom, relPosix, walkRepoFiles } from './gate-utils.mjs';

const ALLOWED_IMP_RE = /^IMP-03(?:39|4[0-9]|5[0-8])$/;
const CRITICAL_MUTATION_OWNERS = Object.freeze([
  'control-center/src/modules/registry.mjs',
  'orchestrator/src/scheduler/dag-scheduler.mjs',
  'orchestrator/src/ledger/state-machine.mjs',
  'control-center/src/core/execution-intent-store.mjs',
  'control-center/src/core/win-safe-io.mjs',
  'orchestrator/src/adapters/credential-broker.mjs',
]);

const IMM10_DETECTOR_ALLOWLIST = new Set([
  'scripts/df-defect-immunity.mjs',
  'scripts/lib/defect-immunity-v2.mjs',
  'scripts/verify-anti-fake-green.ps1',
  'scripts/verify-sast-canaries.ps1',
]);

const KNOWN_SHARED_PS_HELPERS = new Set([
  'tests/git-fixture-temp.ps1',
  'tests/quality-gate-regressions.ps1',
]);

function readTextIfExists(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).isFile()
      ? readUtf8StripBom(filePath)
      : null;
  } catch {
    return null;
  }
}

function readJsonIfExists(filePath) {
  const txt = readTextIfExists(filePath);
  if (txt === null) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return { __parseError: true };
  }
}

function listFiles(dir, predicate, opts = undefined) {
  if (!fs.existsSync(dir)) return [];
  return walkRepoFiles(dir, predicate, opts).sort();
}

function makeFileReader(repoRoot, stagedOverrides) {
  return (filePath) => {
    if (stagedOverrides && stagedOverrides.size > 0) {
      const rel = relPosix(repoRoot, filePath);
      if (stagedOverrides.has(rel)) {
        const val = stagedOverrides.get(rel);
        return val === null ? null : String(val).replace(/^\uFEFF/, '');
      }
    }
    return readTextIfExists(filePath);
  };
}

function readJsonWithReader(reader, filePath) {
  const txt = reader(filePath);
  if (txt === null) return null;
  try {
    return JSON.parse(txt);
  } catch {
    return { __parseError: true };
  }
}

export function loadDebtRegister(repoRoot, reader = readTextIfExists) {
  const regPath = path.join(repoRoot, 'config', 'remediation-debt-register.json');
  const raw = readJsonWithReader(reader, regPath);
  if (raw === null) return { exists: false, data: null, entryMap: new Map(), error: null };
  if (raw.__parseError) return { exists: true, data: null, entryMap: new Map(), error: 'INVALID_JSON' };
  const entries = Array.isArray(raw.entries) ? raw.entries : [];
  const entryMap = new Map();
  for (const e of entries) {
    const key = `${e?.ruleId}|${String(e?.file || '').replace(/\\/g, '/')}|${e?.code || ''}`;
    entryMap.set(key, e);
  }
  return { exists: true, data: raw, entryMap, error: null };
}

function stripCommentsAndLiterals(src) {
  const s = String(src || '');
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    const next = s[i + 1];
    if (ch === '/' && next === '/') {
      while (i < s.length && s[i] !== '\n') i += 1;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') out += '\n';
        i += 1;
      }
      i += 1;
      out += ' ';
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      i += 1;
      out += ' ';
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') { i += 2; continue; }
        if (s[i] === '\n') out += '\n';
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
  }
  return out;
}

function hasUnsafeInlineScriptCsp(html) {
  for (const m of String(html || '').matchAll(/<meta\b[^>]*http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*>/gi)) {
    const tag = m[0];
    const contentMatch = tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i);
    if (!contentMatch) continue;
    for (const dir of contentMatch[1].split(';')) {
      const tokens = dir.trim().split(/\s+/);
      if (tokens[0] && tokens[0].toLowerCase() === 'script-src') {
        if (tokens.slice(1).some((t) => t.toLowerCase() === "'unsafe-inline'")) {
          return true;
        }
      }
    }
  }
  return false;
}

function stripCommentsForScan(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function checkImm08EntryPointTests(repoRoot, readFile, addFinding) {
  const testRoots = ['tests', 'control-center/test', 'orchestrator/test', 'desktop/test'];
  const entryPointRe = /\binvokeTool\s*\(|\/api\/ui\/tool|createControlCenterServer|createDesktopServer/;
  for (const rootRel of testRoots) {
    const files = listFiles(path.join(repoRoot, rootRel), (_p, n) => /\.(?:test|spec)\.mjs$/i.test(n));
    for (const f of files) {
      const rel = relPosix(repoRoot, f);
      const raw = readFile(f);
      if (raw === null) continue;
      const src = stripCommentsAndLiterals(raw);
      if (/\.\s*handler\s*\(/.test(src) && !entryPointRe.test(stripCommentsForScan(raw))) {
        addFinding(
          'IMM-08',
          rel,
          'Test calls .handler(...) directly without a paired entry-point invocation (invokeTool / HTTP / Desktop server)',
          'DIRECT_HANDLER_WITHOUT_ENTRYPOINT',
        );
      }
    }
  }
}

function checkImm09ProbeAndExecutionPath(repoRoot, readFile, addFinding) {
  const srcRoots = ['control-center/src', 'orchestrator/src', 'desktop/src'];
  const allSrcFiles = srcRoots.flatMap((r) => listFiles(path.join(repoRoot, r), (_p, n) => /\.(?:mjs|js)$/i.test(n)));
  const strippedByRel = new Map();

  for (const f of allSrcFiles) {
    const rel = relPosix(repoRoot, f);
    const raw = readFile(f);
    if (raw === null) continue;
    const src = stripCommentsForScan(raw);
    strippedByRel.set(rel, src);

    if (/['"]T-PROBE['"]/.test(src)) {
      addFinding('IMM-09', rel, 'Hardcoded T-PROBE readiness probe forbidden in production source', 'T_PROBE');
    }
    if (/\bprobeKey\b/.test(src)) {
      addFinding('IMM-09', rel, 'Constant probeKey self-probe forbidden in production source', 'PROBE_KEY');
    }
    if (/\{[^}\n]*\bok\s*:\s*true\b[^}\n]*\bNOT_INITIALIZED\b[^}\n]*\}|\{[^}\n]*\bNOT_INITIALIZED\b[^}\n]*\bok\s*:\s*true\b[^}\n]*\}/.test(src)) {
      addFinding('IMM-09', rel, 'NOT_INITIALIZED must fail closed instead of returning ok: true', 'NOT_INITIALIZED_OK_TRUE');
    }

    // Unawaited async boolean theatre: `const p = fn(...); p.catch(...); ... Boolean(p)` or `Boolean(asyncFn(...))`
    let unawaitedBool = false;
    for (const m of src.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*[A-Za-z_$][\w$.]*\s*\(/g)) {
      const v = m[1];
      const hasCatch = new RegExp(`\\b${v}\\s*\\.\\s*catch\\s*\\(`).test(src);
      const hasBool = new RegExp(`\\bBoolean\\s*\\(\\s*${v}\\s*\\)`).test(src);
      if (hasCatch && hasBool) {
        unawaitedBool = true;
        break;
      }
    }
    if (!unawaitedBool) {
      for (const m of src.matchAll(/\basync\s+function\s+([A-Za-z_$][\w$]*)\s*\(/g)) {
        const fn = m[1];
        if (new RegExp(`\\bBoolean\\s*\\(\\s*${fn}\\s*\\(`).test(src)) {
          unawaitedBool = true;
          break;
        }
      }
    }
    if (unawaitedBool) {
      addFinding('IMM-09', rel, 'Boolean(unawaitedPromise) always evaluates true; await the async call first', 'UNAWAITED_ASYNC_BOOLEAN');
    }
  }

  // Guard execution-path reachability checks (skip on tiny synthetic fixtures that do not contain the module)
  const specGateRel = 'control-center/src/modules/spec-gate-security.mjs';
  if (strippedByRel.has(specGateRel) && /\brunExecutionIntentAdmission\b/.test(strippedByRel.get(specGateRel))) {
    const callers = [...strippedByRel.entries()].filter(([rel, src]) => (
      rel !== specGateRel && /\brunExecutionIntentAdmission\s*\(/.test(src)
    ));
    if (callers.length === 0) {
      addFinding('IMM-09', specGateRel, 'Guard runExecutionIntentAdmission has 0 production callers outside its module', 'GUARD_UNWIRED:runExecutionIntentAdmission');
    }
  }

  const brokerOwnerRel = 'orchestrator/src/adapters/credential-broker.mjs';
  const adaptersDiagRel = 'orchestrator/src/runtime/cli-subcommands-extra.mjs';
  const canaryRel = 'orchestrator/src/runtime/canary.mjs';
  if (strippedByRel.has(adaptersDiagRel) && /\bnew\s+CredentialBroker\s*\(/.test(strippedByRel.get(adaptersDiagRel))) {
    const liveCallers = [...strippedByRel.entries()].filter(([rel, src]) => (
      rel !== brokerOwnerRel && rel !== adaptersDiagRel && rel !== canaryRel && /\bnew\s+CredentialBroker\s*\(/.test(src)
    ));
    if (liveCallers.length === 0) {
      addFinding('IMM-09', adaptersDiagRel, 'CredentialBroker is only instantiated in diagnostic runAdaptersCommand/canary (0 live worker callers)', 'GUARD_UNWIRED:CredentialBroker');
    }
  }

  const fprRel = 'control-center/src/core/fleet-prompt-runner.mjs';
  if (strippedByRel.has(fprRel) && /\bbudgetGate\s*=\s*null\b/.test(strippedByRel.get(fprRel))) {
    addFinding('IMM-09', fprRel, 'budgetGate must not default to null (mandatory FinOps choke-point)', 'GUARD_UNWIRED:budgetGate');
  }

  const efRel = 'control-center/src/server/engine-factory.mjs';
  if (strippedByRel.has(efRel)) {
    const efSrc = strippedByRel.get(efRel);
    const hasPolicyInit = /\bemergencyState\b/.test(efSrc) && /\bpolicySubject\b/.test(efSrc) && /\bapprovalStore\b/.test(efSrc);
    if (!hasPolicyInit) {
      addFinding('IMM-09', efRel, 'createControlCenterContext omits PolicyKernel initialization (emergencyState/policySubject/approvalStore)', 'GUARD_UNWIRED:PolicyKernel');
    }
  }
}

function checkImm10CrossLanguageSecurity(repoRoot, readFile, addFinding) {
  const roots = ['control-center/src', 'orchestrator/src', 'desktop/src', 'scripts'];
  const exts = new Set(['.ps1', '.psm1', '.mjs', '.js', '.html']);
  for (const r of roots) {
    const files = listFiles(path.join(repoRoot, r), (full, name) => (
      exts.has(path.extname(name).toLowerCase()) && !/local-ci[\\/]runs[\\/]/.test(full)
    ));
    for (const f of files) {
      const rel = relPosix(repoRoot, f);
      if (IMM10_DETECTOR_ALLOWLIST.has(rel)) continue;
      const ext = path.extname(rel).toLowerCase();
      const raw = readFile(f);
      if (raw === null) continue;

      if ((ext === '.mjs' || ext === '.js') && /Add-Type\s+-TypeDefinition/i.test(raw)) {
        addFinding('IMM-10', rel, 'Inline Add-Type -TypeDefinition hidden inside JS/MJS string bypasses PS AST G04', 'ADD_TYPE_IN_JS');
      }
      if (ext === '.mjs' || ext === '.js' || ext === '.ps1' || ext === '.psm1') {
        if (/\blpEnvironment\s*=\s*IntPtr\.Zero\b/.test(raw) || /CreateProcessW\s*\((?:[^,()]+,){6}\s*IntPtr\.Zero\b/.test(raw)) {
          addFinding('IMM-10', rel, 'CreateProcessW passes lpEnvironment = IntPtr.Zero (leaks full host environment)', 'LP_ENV_ZERO');
        }
        const cmdLines = raw.split(/\r?\n/).filter((line) => (
          /\bcmd(?:\.exe)?\b[^\n]{0,40}\/c\b/i.test(line)
          && !/AppLaunched\s*=\s*cmd\s+\/c\b/i.test(line)
          && !/^\s*(?:\/\/|#)/.test(line)
        ));
        if (cmdLines.length > 0) {
          addFinding('IMM-10', rel, 'Direct cmd /c shell invocation detected (prefer direct executable argv)', 'CMD_SLASH_C');
        }
        if ((rel.startsWith('control-center/src/') || rel.startsWith('desktop/src/')) && (ext === '.mjs' || ext === '.js')) {
          const codeOnly = stripCommentsAndLiterals(raw);
          if (/\bAtomics\s*\.\s*wait\s*\(/.test(codeOnly)) {
            addFinding('IMM-10', rel, 'Blocking Atomics.wait() forbidden in server/UI runtime code', 'BLOCKING_ATOMICS_WAIT');
          }
        }
        if (ext === '.mjs' || ext === '.js') {
          const codeOnly = stripCommentsForScan(raw);
          if (/\bimport\s*\([^)]*\b(?:flags|argv)\b[^)]*(?:projectRoot|project-root|repoRoot)?/i.test(codeOnly)) {
            addFinding('IMM-10', rel, 'Untrusted dynamic import() derived from CLI flags/argv is forbidden', 'UNTRUSTED_DYNAMIC_IMPORT');
          }
        }
      }
      if (ext === '.html' && hasUnsafeInlineScriptCsp(raw)) {
        addFinding('IMM-10', rel, "HTML CSP allows script-src 'unsafe-inline'", 'CSP_UNSAFE_INLINE_SCRIPT');
      }
    }
  }
}

function checkImm11ZeroExclusionDiscovery(repoRoot, readFile, addFinding) {
  // 1. control-center/package.json ds:audit covers all src/ui/**/*.{mjs,css,html}
  const ccPkg = readJsonWithReader(readFile, path.join(repoRoot, 'control-center', 'package.json'));
  if (ccPkg && !ccPkg.__parseError) {
    const dsAudit = String(ccPkg?.scripts?.['ds:audit'] || '');
    const uiDir = path.join(repoRoot, 'control-center', 'src', 'ui');
    if (fs.existsSync(uiDir) && !/--scan\s+src\/ui(?:\s|$)/.test(dsAudit)) {
      const uiFiles = listFiles(uiDir, (_p, n) => /\.(?:mjs|css|html)$/i.test(n));
      const missing = uiFiles
        .map((f) => path.relative(path.join(repoRoot, 'control-center'), f).replace(/\\/g, '/'))
        .filter((r) => !dsAudit.includes(r));
      if (missing.length > 0) {
        addFinding('IMM-11', 'control-center/package.json', `ds:audit excludes ${missing.length} UI file(s): ${missing.slice(0, 5).join(', ')}`, 'DS_AUDIT_EXCLUDED_UI_FILES');
      }
    }
    // 2. control-center/package.json scripts.test lists every control-center/test/*.test.mjs
    const testScript = String(ccPkg?.scripts?.test || '');
    const ccTestDir = path.join(repoRoot, 'control-center', 'test');
    if (fs.existsSync(ccTestDir)) {
      const unlisted = listFiles(ccTestDir, (_p, n) => /\.test\.mjs$/i.test(n))
        .map((f) => path.basename(f))
        .filter((name) => !testScript.includes(`test/${name}`));
      if (unlisted.length > 0) {
        addFinding('IMM-11', 'control-center/package.json', `scripts.test omits ${unlisted.length} test file(s): ${unlisted.slice(0, 5).join(', ')}`, 'UNLISTED_CC_TEST');
      }
    }
  }

  // 3. Every tests/*.ps1 is accounted for by quality-gate.ps1 or invoked by a registered suite or opt-in contract list
  const qgPath = path.join(repoRoot, 'scripts', 'quality-gate.ps1');
  const qgBatchPath = path.join(repoRoot, 'scripts', 'lib', 'QualityGateBatch.psm1');
  const qgText = readFile(qgPath) || '';
  const qgBatchText = readFile(qgBatchPath) || '';
  const testsDir = path.join(repoRoot, 'tests');
  if (fs.existsSync(testsDir) && qgText) {
    const psTests = listFiles(testsDir, (_p, n) => n.endsWith('.ps1'));
    const allTestCorpus = psTests.map((f) => ({ rel: relPosix(repoRoot, f), name: path.basename(f), src: readFile(f) || '' }));
    const combinedQg = `${qgText}\n${qgBatchText}`;
    const hasAutoDiscovery = /Assert-AllPsTestsCovered/.test(qgText) || /uncovered checks script\(s\)/.test(qgText);
    const uncovered = [];
    for (const t of allTestCorpus) {
      if (KNOWN_SHARED_PS_HELPERS.has(t.rel)) continue;
      if (combinedQg.includes(t.name)) continue;
      if (hasAutoDiscovery && /-checks\.ps1$/i.test(t.name)) {
        const invoked = allTestCorpus.some((other) => other.name !== t.name && other.src.includes(t.name));
        if (invoked) continue;
      }
      const invokedByOther = allTestCorpus.some((other) => other.name !== t.name && other.src.includes(t.name));
      if (invokedByOther) continue;
      uncovered.push(t.rel);
    }
    if (uncovered.length > 0) {
      addFinding('IMM-11', 'scripts/quality-gate.ps1', `Orphaned tests/*.ps1 not covered by quality-gate: ${uncovered.join(', ')}`, 'UNCOVERED_PS_TEST');
    }
  }

  // 4. Desktop allowlist parity against control-center/capabilities.json
  const mainPath = path.join(repoRoot, 'desktop', 'src', 'main.mjs');
  const capsPath = path.join(repoRoot, 'control-center', 'capabilities.json');
  const mainSrc = readFile(mainPath);
  const caps = readJsonWithReader(readFile, capsPath);
  if (mainSrc && caps && !caps.__parseError) {
    const allowMatch = mainSrc.match(/export\s+const\s+DESKTOP_ALLOWED_UI_TOOLS\s*=\s*Object\.freeze\s*\(\s*\[([\s\S]*?)\]\s*\)/);
    const knownTools = new Set([
      'app_get_dashboard',
      ...((caps.modules || []).flatMap((m) => (Array.isArray(m?.tools) ? m.tools : []))),
      ...(Array.isArray(caps.modelOnlyTools) ? caps.modelOnlyTools : []),
    ]);
    if (!allowMatch) {
      addFinding('IMM-11', 'desktop/src/main.mjs', 'Unable to parse DESKTOP_ALLOWED_UI_TOOLS allowlist structurally', 'DESKTOP_ALLOWLIST_UNPARSEABLE');
    } else {
      const allowedTools = [...allowMatch[1].matchAll(/['"]([a-z0-9_]+)['"]/g)].map((m) => m[1]);
      const unknown = allowedTools.filter((t) => !knownTools.has(t));
      if (unknown.length > 0) {
        addFinding('IMM-11', 'desktop/src/main.mjs', `DESKTOP_ALLOWED_UI_TOOLS references unknown tools: ${unknown.join(', ')}`, 'DESKTOP_UNKNOWN_TOOL');
      }
      const appMjsSrc = readFile(path.join(repoRoot, 'control-center', 'src', 'ui', 'app.mjs')) || '';
      const createProjectAdvertised = /\bcanCreateProject\s*:\s*(?:!allowLan|true)\b/.test(mainSrc)
        || /const\s+canCreateProject\s*=.*app_workspace_action/.test(appMjsSrc);
      if (createProjectAdvertised) {
        const missingCreate = ['app_factory_action', 'app_save_project_plan'].filter((t) => !allowedTools.includes(t));
        if (missingCreate.length > 0) {
          addFinding('IMM-11', 'desktop/src/main.mjs', `Desktop advertises canCreateProject while omitting ${missingCreate.join(', ')} from DESKTOP_ALLOWED_UI_TOOLS`, 'DESKTOP_ALLOWLIST_PARITY:canCreateProject');
        }
      }
    }
  }
}

function checkImm12RatchetsAndDebtRegister(repoRoot, debtInfo, readFile, addFinding) {
  const shelfBase = readJsonWithReader(readFile, path.join(repoRoot, 'config', 'shelfware-baseline.json'));
  const debtCap = Number.isInteger(debtInfo?.data?.maxTestOnlyUnreferencedExports)
    ? debtInfo.data.maxTestOnlyUnreferencedExports
    : 27;
  if (shelfBase && !shelfBase.__parseError) {
    const cap = shelfBase.maxAllowedTestOnlyUnreferencedExports;
    if (!Number.isInteger(cap) || cap < 0 || cap > debtCap) {
      addFinding('IMM-12', 'config/shelfware-baseline.json', `maxAllowedTestOnlyUnreferencedExports (${cap}) missing or exceeds debt register ceiling (${debtCap})`, 'EXPORT_RATCHET_INVALID');
    }
  }

  const oraclesSrc = readFile(path.join(repoRoot, 'scripts', 'verify-test-oracles.mjs'));
  if (oraclesSrc !== null && !oraclesSrc.includes('vm\\.runIn(?:New)?Context')) {
    addFinding('IMM-12', 'scripts/verify-test-oracles.mjs', 'ORACLE011 lacks vm.runInContext / vm.runInNewContext execution recognition', 'ORACLE011_FIX_MISSING');
  }

  const qgSrc = readFile(path.join(repoRoot, 'scripts', 'quality-gate.ps1'));
  if (qgSrc !== null && /PASS-PARTIAL/.test(qgSrc)) {
    addFinding('IMM-12', 'scripts/quality-gate.ps1', 'QUALITY-GATE=PASS-PARTIAL is forbidden (must emit INCOMPLETE and fail closed in CI)', 'PASS_PARTIAL_FORBIDDEN');
  }

  if (debtInfo.exists) {
    if (debtInfo.error || !debtInfo.data) {
      addFinding('IMM-12', 'config/remediation-debt-register.json', `Invalid debt register: ${debtInfo.error || 'parse_error'}`, 'DEBT_REGISTER_INVALID');
    } else if (!Array.isArray(debtInfo.data.entries)) {
      addFinding('IMM-12', 'config/remediation-debt-register.json', 'entries must be an array', 'DEBT_REGISTER_INVALID');
    } else {
      const entries = debtInfo.data.entries;
      const maxEntries = debtInfo.data.maxEntries;
      if (!Number.isInteger(maxEntries) || maxEntries < 0) {
        addFinding('IMM-12', 'config/remediation-debt-register.json', 'Missing non-negative integer maxEntries', 'DEBT_REGISTER_INVALID');
      } else if (entries.length > maxEntries) {
        addFinding('IMM-12', 'config/remediation-debt-register.json', `entries.length (${entries.length}) exceeds maxEntries (${maxEntries})`, 'DEBT_REGISTER_CEILING_EXCEEDED');
      }
      const seenIds = new Set();
      const seenKeys = new Set();
      for (const e of entries) {
        if (!/^DEBT-\d{3,}$/.test(String(e?.id || '')) || seenIds.has(e.id)) {
          addFinding('IMM-12', 'config/remediation-debt-register.json', `Duplicate or malformed debt id: ${e?.id}`, 'DEBT_REGISTER_DUPLICATE_ID');
        }
        seenIds.add(e?.id);
        const wKey = `${e?.ruleId}|${String(e?.file || '').replace(/\\/g, '/')}|${e?.code || ''}`;
        if (seenKeys.has(wKey)) {
          addFinding('IMM-12', 'config/remediation-debt-register.json', `Duplicate waiver key in debt register: ${wKey}`, 'DEBT_REGISTER_DUPLICATE_KEY');
        }
        seenKeys.add(wKey);
        if (!ALLOWED_IMP_RE.test(String(e?.impId || ''))) {
          addFinding('IMM-12', 'config/remediation-debt-register.json', `Unauthorized impId in debt register: ${e?.impId} (only IMP-0339..IMP-0358 allowed)`, 'DEBT_REGISTER_UNAUTHORIZED_IMP');
        }
        if (e?.ruleId === 'IMM-13') {
          const fl = e?.floorKillRatePct;
          if (typeof fl !== 'number' || !Number.isFinite(fl) || fl < 0 || fl > 100) {
            addFinding('IMM-12', 'config/remediation-debt-register.json', `IMM-13 entry ${e?.id} requires numeric floorKillRatePct in [0,100]`, 'DEBT_REGISTER_INVALID_FLOOR');
          }
        }
      }
    }
  } else if (fs.existsSync(path.join(repoRoot, 'control-center', 'capabilities.json'))) {
    // Real repository layout requires an explicit debt register file (can have 0 entries in Phase 2/3).
    addFinding('IMM-12', 'config/remediation-debt-register.json', 'Missing config/remediation-debt-register.json', 'DEBT_REGISTER_MISSING');
  }
}

function checkImm13MutationGateWired(repoRoot, readFile, addFinding) {
  const mutPath = path.join(repoRoot, 'scripts', 'verify-targeted-mutation.mjs');
  const mutRaw = readFile(mutPath);
  if (mutRaw === null) {
    addFinding('IMM-13', 'scripts/verify-targeted-mutation.mjs', 'Missing targeted mutation gate script', 'MUTATION_GATE_MISSING');
    return;
  }
  const mutCodeOnly = stripCommentsForScan(mutRaw);
  const missingOwners = CRITICAL_MUTATION_OWNERS.filter((owner) => !mutCodeOnly.includes(owner));
  if (missingOwners.length > 0) {
    addFinding('IMM-13', 'scripts/verify-targeted-mutation.mjs', `Missing critical state owner(s): ${missingOwners.join(', ')}`, 'MUTATION_OWNER_MISSING');
  }
  const rateMatch = mutCodeOnly.match(/export\s+const\s+MIN_KILL_RATE_PCT\s*=\s*(\d+)/)
    || mutCodeOnly.match(/\bMIN_KILL_RATE_PCT\s*=\s*(\d+)/);
  if (!rateMatch || Number(rateMatch[1]) < 75) {
    addFinding('IMM-13', 'scripts/verify-targeted-mutation.mjs', 'MIN_KILL_RATE_PCT must be >= 75', 'MUTATION_THRESHOLD_TOO_LOW');
  }
  const qgSrc = (readFile(path.join(repoRoot, 'scripts', 'quality-gate.ps1')) || '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  if (!qgSrc.includes('verify-targeted-mutation.mjs') || !/verify-targeted-mutation\.mjs[^\n]*block/i.test(qgSrc)) {
    addFinding('IMM-13', 'scripts/quality-gate.ps1', 'verify-targeted-mutation.mjs must be wired in --mode block inside quality-gate.ps1', 'MUTATION_GATE_UNWIRED');
  }
}

export function runImmunityV2Rules({ repoRoot, addFinding, debtInfo, stagedOverrides = null }) {
  const readFile = makeFileReader(repoRoot, stagedOverrides);
  checkImm08EntryPointTests(repoRoot, readFile, addFinding);
  checkImm09ProbeAndExecutionPath(repoRoot, readFile, addFinding);
  checkImm10CrossLanguageSecurity(repoRoot, readFile, addFinding);
  checkImm11ZeroExclusionDiscovery(repoRoot, readFile, addFinding);
  checkImm12RatchetsAndDebtRegister(repoRoot, debtInfo, readFile, addFinding);
  checkImm13MutationGateWired(repoRoot, readFile, addFinding);
}
