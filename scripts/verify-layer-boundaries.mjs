import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Zero-Audit-Debt v2.1 (Wave 4 / T-500, hardened in T-502):
 *  - G-01 static allowlist boundary verifier for pure L1a/L2 JS/MJS/TS modules.
 *  - Uses a proper lexer to strip comments WITHOUT letting `//` or `/*` inside
 *    string, template, or regex literals truncate the rest of the line (fixes M-P0-01 / QDR-01).
 *  - Blocks `node:*` outside allowlist, `process.getBuiltinModule`, bracket/Reflect/
 *    destructuring bypasses (fixes QDR-02b), `createRequire`, `new Function`,
 *    global `process`, `Date.now()`, `Math.random()`, and L1b IO imports.
 *  - `--canary-permission` proves Node Permission Model blocks fs.write & child_process
 *    even via `process.getBuiltinModule('node:fs')`, probing os.tmpdir() instead of scripts/.
 *  - `--self-test` verifies every bypass channel fails and `import type` / real comments pass.
 */

const ALLOWED_PURE_NODE_BUILTINS = new Set(['node:crypto']);

const FORBIDDEN_PATTERNS = [
  { id: 'G01-GET-BUILTIN', re: /\bprocess\s*\.\s*getBuiltinModule\s*\(/, msg: 'process.getBuiltinModule bypasses import restrictions' },
  { id: 'G01-GET-BUILTIN-BRACKET', re: /\[\s*['"`]getBuiltinModule['"`]\s*\]/, msg: 'Bracket access to getBuiltinModule bypasses import restrictions' },
  { id: 'G01-DESTRUCTURE-BUILTIN', re: /\{[^}]*\bgetBuiltinModule\b[^}]*\}/, msg: 'Destructuring getBuiltinModule bypasses import restrictions' },
  { id: 'G01-GLOBAL-PROCESS-ACCESS', re: /\b(?:globalThis|window|self|global)\s*(?:\.\s*process\b|\[\s*['"`]process['"`]\s*\])/, msg: 'Global object process access forbidden in pure L1a/L2 module' },
  { id: 'G01-REFLECT-PROCESS', re: /\bReflect\s*\.\s*get\s*\([^)]*['"`](?:process|getBuiltinModule)['"`]/, msg: 'Reflect.get process/getBuiltinModule bypass is forbidden' },
  { id: 'G01-CREATE-REQUIRE', re: /\bcreateRequire\s*\(/, msg: 'createRequire bypasses ESM import restrictions' },
  { id: 'G01-NEW-FUNCTION', re: /\bnew\s+Function\s*\(/, msg: 'Dynamic code generation via new Function is forbidden in pure layer' },
  { id: 'G01-PROCESS-BINDING', re: /\bprocess\s*\.\s*binding\s*\(/, msg: 'process.binding is forbidden' },
  { id: 'G01-GLOBAL-PROCESS', re: /(^|[^.\w$])process\s*\./, msg: 'Global process access forbidden in pure L1a/L2 module' },
  { id: 'G01-DATE-NOW', re: /\bDate\s*\.\s*now\s*\(/, msg: 'Direct Date.now() forbidden in pure module; inject clock' },
  { id: 'G01-MATH-RANDOM', re: /\bMath\s*\.\s*random\s*\(/, msg: 'Direct Math.random() forbidden in pure module' },
  { id: 'G01-DYNAMIC-IMPORT', re: /\bimport\s*\(\s*['"`]node:/, msg: 'Dynamic node:* import forbidden in pure module' },
];

const REGEX_PREV_KEYWORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'new', 'yield', 'await', 'else', 'do']);

/**
 * Strips single-line and block comments while keeping string/template/regex literals intact
 * (and preserving newlines), so `'a//b'; process.getBuiltinModule(...)` can NEVER hide code.
 */
function stripCommentsLexical(source) {
  const n = source.length;
  let out = '';
  let i = 0;
  let canStartRegex = true;
  let lastWord = '';

  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n) {
        if (source[i] === '*' && i + 1 < n && source[i + 1] === '/') {
          i += 2;
          break;
        }
        out += source[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }

    // Single or double quoted string literal (keep contents so import specifiers & bracket keys stay visible)
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += source[i];
          i++;
        } else if (c === quote) {
          break;
        }
      }
      canStartRegex = false;
      lastWord = '';
      continue;
    }

    // Template literal (preserve contents and `${...}` expressions)
    if (ch === '`') {
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        if (c === '\\' && i + 1 < n) {
          out += c + source[i + 1];
          i += 2;
          continue;
        }
        out += c;
        i++;
        if (c === '`') break;
      }
      canStartRegex = false;
      lastWord = '';
      continue;
    }

    // Regex literal
    if (ch === '/' && canStartRegex) {
      let inClass = false;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        if (c === '\\' && i + 1 < n) {
          out += c + source[i + 1];
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        out += c;
        i++;
        if (c === '/' && !inClass) break;
        if (c === '\n') break;
      }
      canStartRegex = false;
      lastWord = '';
      continue;
    }

    // Identifiers / keywords
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j++;
      const word = source.slice(i, j);
      out += word;
      lastWord = word;
      canStartRegex = REGEX_PREV_KEYWORDS.has(word);
      i = j;
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) {
      lastWord = '';
      canStartRegex = '=([{,;?:!~&|^+-%<>'.includes(ch);
    }
    i++;
  }
  return out;
}

export function scanPureModuleSource(relPath, source, allowBuiltins = ALLOWED_PURE_NODE_BUILTINS) {
  const findings = [];
  const cleaned = stripCommentsLexical(source);

  // Check static ESM imports & exports (skip `import type` / `export type`),
  // supporting compact valid syntax like `import{readFile}from'node:fs'`.
  const importRe = /^\s*(import|export)\b(?!\s+type\b)(?:[^;'"]*?\bfrom\s*)?['"]([^'"]+)['"]/gm;
  let match;
  while ((match = importRe.exec(cleaned))) {
    const spec = match[2];
    if (spec.startsWith('node:') || ['fs', 'fs/promises', 'child_process', 'net', 'http', 'https', 'dns', 'tls', 'vm', 'worker_threads', 'sqlite', 'os'].includes(spec)) {
      const canonical = spec.startsWith('node:') ? spec : `node:${spec}`;
      if (!allowBuiltins.has(canonical)) {
        findings.push({ ruleId: 'G01-NODE-IMPORT', file: relPath, message: `Forbidden built-in import '${spec}'` });
      }
    }
    if (/(?:^|\/)(?:config-store|todo-store|telemetry-collector|process-supervisor|mimo-gateway-client|project-viewer-bridge|df-runner|platform-adapters)(?:\.mjs)?$/.test(spec)) {
      findings.push({ ruleId: 'G01-L1B-IMPORT', file: relPath, message: `Forbidden IO/L1b adapter import '${spec}' in pure module` });
    }
  }

  for (const rule of FORBIDDEN_PATTERNS) {
    if (rule.re.test(cleaned)) {
      findings.push({ ruleId: rule.id, file: relPath, message: rule.msg });
    }
  }

  return findings;
}

function runSelfTest() {
  const badCases = [
    ['fs-import', `import fs from 'node:fs';`, 'G01-NODE-IMPORT'],
    ['sqlite-import', `import { DatabaseSync } from 'node:sqlite';`, 'G01-NODE-IMPORT'],
    ['bare-cp', `import { spawn } from 'child_process';`, 'G01-NODE-IMPORT'],
    ['alias-fs', `import * as myStorage from 'node:fs/promises';`, 'G01-NODE-IMPORT'],
    ['compact-esm', `import{readFile}from'node:fs';`, 'G01-NODE-IMPORT'],
    ['get-builtin', `const x = process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['comment-in-string', `const p = 'a//b'; const fs = process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['comment-in-template', 'const u = `https://example.com`; const ts = Date.now();', 'G01-DATE-NOW'],
    ['comment-in-regex', `const r = /a\\/\\/b/; const id = Math.random();`, 'G01-MATH-RANDOM'],
    ['global-bracket-destructure', `const { getBuiltinModule } = globalThis['process'];`, 'G01-DESTRUCTURE-BUILTIN'],
    ['global-process-bracket', `const env = globalThis['process'].env;`, 'G01-GLOBAL-PROCESS-ACCESS'],
    ['reflect-process', `const p = Reflect.get(globalThis, 'process');`, 'G01-REFLECT-PROCESS'],
    ['bracket-builtin', `const f = p['getBuiltinModule']('node:fs');`, 'G01-GET-BUILTIN-BRACKET'],
    ['create-req', `const r = createRequire(import.meta.url);`, 'G01-CREATE-REQUIRE'],
    ['new-func', `const f = new Function('return require')('fs');`, 'G01-NEW-FUNCTION'],
    ['date-now', `export const ts = Date.now();`, 'G01-DATE-NOW'],
    ['math-rand', `export const id = Math.random();`, 'G01-MATH-RANDOM'],
    ['dyn-import', `const m = await import('node:os');`, 'G01-DYNAMIC-IMPORT'],
    ['l1b-import', `import { readCfg } from '../core/config-store.mjs';`, 'G01-L1B-IMPORT'],
    ['l1b-platform-adapters', `import { safeFetch } from '../core/platform-adapters.mjs';`, 'G01-L1B-IMPORT'],
  ];

  for (const [label, src, expectedRule] of badCases) {
    const res = scanPureModuleSource(`virtual/${label}.mjs`, src);
    const ids = res.map((r) => r.ruleId);
    if (!ids.includes(expectedRule)) {
      console.error(`SELFTEST_FAIL:${label}: expected ${expectedRule}, got [${ids.join(', ')}]`);
      process.exit(1);
    }
  }

  const goodSrc = `
    import crypto from 'node:crypto';
    import type { Something } from 'node:fs';
    // Date.now() inside comment must be ignored
    /* import fs from 'node:fs'; process.getBuiltinModule('node:fs'); */
    export const URL_PREFIX = 'https://example.com/';
    export function hash(x) { return crypto.createHash('sha256').update(String(x)).digest('hex'); }
  `;
  const goodRes = scanPureModuleSource('virtual/clean.mjs', goodSrc);
  if (goodRes.length > 0) {
    console.error(`SELFTEST_FAIL:clean: false positives ${JSON.stringify(goodRes)}`);
    process.exit(1);
  }

  console.log(`LAYER-BOUNDARY-SELFTEST=PASS cases=${badCases.length + 1}`);
}

function runPermissionCanary() {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const probeTarget = path.join(os.tmpdir(), `__df_perm_canary_never_exists_${process.pid}__`);
  const script = `
    const hasRead = process.permission.has('fs.read');
    const hasWrite = process.permission.has('fs.write');
    const hasChild = process.permission.has('child');
    if (hasWrite || hasChild) {
      console.error('CANARY_FAIL: unexpected write or child permission');
      process.exit(2);
    }
    const fs = process.getBuiltinModule('node:fs');
    let denied = false;
    try {
      fs.writeFileSync(${JSON.stringify(probeTarget)}, 'bad');
    } catch (err) {
      denied = err && err.code === 'ERR_ACCESS_DENIED';
    }
    if (!denied) {
      console.error('CANARY_FAIL: writeFileSync was NOT blocked by --permission');
      process.exit(3);
    }
    console.log(JSON.stringify({ ok: true, hasRead, hasWrite, hasChild, blockedGetBuiltinWrite: denied }));
  `;
  const proc = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${selfDir}`, '-e', script], {
    encoding: 'utf8',
    timeout: 15_000,
  });
  if (proc.status !== 0) {
    console.error(`PERMISSION_CANARY_FAIL rc=${proc.status} stderr=${proc.stderr || ''} stdout=${proc.stdout || ''}`);
    process.exit(1);
  }
  console.log(`PERMISSION-CANARY=PASS ${proc.stdout.trim()}`);
}

export const PURE_L1A_TARGETS = Object.freeze([
  'control-center/src/core/task-card-status.mjs',
  'control-center/src/core/token-craft-change.mjs',
  'control-center/src/core/tool-auth-policy.mjs',
  'control-center/src/core/kernel-primitives.mjs',
  'control-center/src/core/cross-ide-handoff.mjs',
  'control-center/src/core/project-lifecycle.mjs',
  'control-center/src/core/todo-exporters.mjs',
  'control-center/src/core/todo-nlp.mjs',
]);

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    runSelfTest();
    return;
  }
  if (args.includes('--canary-permission')) {
    runPermissionCanary();
    return;
  }

  const rootIdx = args.indexOf('--repo-root');
  const repoRoot = rootIdx >= 0 && args[rootIdx + 1]
    ? path.resolve(args[rootIdx + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  const allFindings = [];
  let scanned = 0;
  for (const rel of PURE_L1A_TARGETS) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      continue;
    }
    scanned++;
    const content = fs.readFileSync(abs, 'utf8');
    allFindings.push(...scanPureModuleSource(rel, content));
  }

  if (scanned === 0) {
    console.error(JSON.stringify({ status: 'fail', scanned: 0, error: 'NO_PURE_TARGETS_FOUND' }, null, 2));
    process.exit(1);
  }
  if (allFindings.length > 0) {
    console.error(JSON.stringify({ status: 'fail', scanned, findings: allFindings }, null, 2));
    process.exit(1);
  }
  console.log(`LAYER-BOUNDARY=PASS scanned=${scanned} findings=0`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
