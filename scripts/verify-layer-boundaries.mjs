import fs from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/**
 * Zero-Audit-Debt v2.1 (Wave 4 / T-500, hardened in T-502 after Qoder review):
 *  - G-01 static allowlist boundary verifier for pure L1a/L2 JS/MJS/TS modules.
 *  - Uses a recursive-descent JS lexer (nested template `${ ... }`, regex `[...]`
 *    char classes, strings, line & block comments) so comments inside literals
 *    never swallow trailing code (fixes QDR-01, Qoder B1 & B2).
 *  - Token-level bans independent of access spelling: `process`, `globalThis`,
 *    `global`, `window`, `self`, `getBuiltinModule`, `eval(`, `Function(`,
 *    `createRequire(`, `import(`, `Date.now(`, `Math.random(` (fixes QDR-02b & B3).
 *  - Matches static `import`/`export` anywhere in statement position, not only
 *    at line start (fixes Qoder B4).
 *  - `--canary-permission` probes os.tmpdir() and cleans up in `finally` (N5).
 */

const ALLOWED_PURE_NODE_BUILTINS = new Set(['node:crypto']);
const NODE_BUILTIN_SET = new Set(
  builtinModules.flatMap((m) => (m.startsWith('node:') ? [m, m.slice(5)] : [m, `node:${m}`])),
);

const FORBIDDEN_PATTERNS = [
  { id: 'G01-GET-BUILTIN', re: /\bgetBuiltinModule\b/, msg: 'getBuiltinModule bypasses import restrictions' },
  { id: 'G01-GLOBAL-PROCESS', re: /(^|[^.\w$])process\b/, msg: 'Global process identifier forbidden in pure L1a/L2 module' },
  { id: 'G01-GLOBAL-OBJECT', re: /(^|[^.\w$])(?:globalThis|global|window|self)\b/, msg: 'Global object access forbidden in pure L1a/L2 module' },
  { id: 'G01-EVAL', re: /(^|[^.\w$])eval\b/, msg: 'eval identifier is forbidden in pure L1a/L2 module' },
  { id: 'G01-FUNCTION-CTOR', re: /(^|[^.\w$])Function\b/, msg: 'Dynamic Function constructor is forbidden in pure layer' },
  { id: 'G01-CREATE-REQUIRE', re: /\bcreateRequire\b/, msg: 'createRequire bypasses ESM import restrictions' },
  { id: 'G01-REFLECT-PROCESS', re: /\bReflect\s*(?:\.\s*(?:get|construct)\s*\(|\[)/, msg: 'Reflect.get/construct or computed Reflect access is forbidden in pure L1a/L2 module' },
  { id: 'G01-DATE-NOW', re: /\bDate\s*(?:\.\s*now\s*\(|\[)/, msg: 'Direct Date.now() or computed Date access forbidden in pure module; inject clock' },
  { id: 'G01-MATH-RANDOM', re: /\bMath\s*(?:\.\s*random\s*\(|\[)/, msg: 'Direct Math.random() or computed Math access forbidden in pure module' },
  { id: 'G01-DYNAMIC-IMPORT', re: /\bimport\s*\(/, msg: 'Dynamic import() forbidden in pure module' },
  { id: 'G01-CONSTRUCTOR-ESCAPE', re: /\.\s*constructor\b|\[\s*['"`]constructor['"`]\s*\]/, msg: 'Dynamic constructor property access forbidden in pure L1a/L2 module (Function escape)' },
];

const REGEX_PREV_KEYWORDS = new Set(['return', 'throw', 'case', 'in', 'of', 'typeof', 'void', 'delete', 'new', 'yield', 'await', 'else', 'do']);

/**
 * Strips single-line and block comments while properly lexing:
 *  - single/double strings
 *  - arbitrarily nested template literals `${ ... }` (brace stack)
 *  - regex literals including `[//]` character classes
 * Preserves newlines so error locations remain accurate.
 */
function stripCommentsLexical(source) {
  const n = source.length;
  let out = '';
  let i = 0;

  function scanCode(stopOnClosingBrace) {
    let canStartRegex = true;
    let braceDepth = 0;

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

      // String literal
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
        continue;
      }

      // Template literal (recursive for `${ ... }` expressions!)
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
          if (c === '$' && i + 1 < n && source[i + 1] === '{') {
            out += '${';
            i += 2;
            scanCode(true);
            continue;
          }
          out += c;
          i++;
          if (c === '`') break;
        }
        canStartRegex = false;
        continue;
      }

      // Regex literal — handle `/[//]/` even right after `)` (e.g. `if (x) /[//]/.test(x)`)
      if (ch === '/') {
        const looksLikeRegex = canStartRegex || hasRegexClosingSlashOnLine(source, i);
        if (looksLikeRegex && !canStartRegex && !isDefinitelyDivision(source, i)) {
          scanRegexLiteral();
          canStartRegex = false;
          continue;
        }
        if (canStartRegex) {
          scanRegexLiteral();
          canStartRegex = false;
          continue;
        }
      }

      if (ch === '{') {
        braceDepth++;
        out += ch;
        i++;
        canStartRegex = true;
        continue;
      }

      if (ch === '}') {
        out += ch;
        i++;
        if (stopOnClosingBrace && braceDepth === 0) {
          return;
        }
        if (braceDepth > 0) braceDepth--;
        canStartRegex = true;
        continue;
      }

      // Identifiers / keywords
      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < n && /[A-Za-z0-9_$]/.test(source[j])) j++;
        const word = source.slice(i, j);
        out += word;
        canStartRegex = REGEX_PREV_KEYWORDS.has(word);
        i = j;
        continue;
      }

      out += ch;
      if (!/\s/.test(ch)) {
        canStartRegex = '=([{,;?:!~&|^+-%<>*/'.includes(ch);
      }
      i++;
    }
  }

  function hasRegexClosingSlashOnLine(src, startIdx) {
    // Only treat as candidate regex if there's an unescaped `/` later on the same line
    let inClass = false;
    for (let k = startIdx + 1; k < src.length && src[k] !== '\n'; k++) {
      const c = src[k];
      if (c === '\\') { k++; continue; }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) return true;
    }
    return false;
  }

  function isDefinitelyDivision(src, slashIdx) {
    // Conservative: if immediately followed by space or digit/ident like `a / b`, assume division
    // unless inside `[...]` char class (e.g., `/[//]/`).
    const after = src.slice(slashIdx + 1);
    if (/^\[/.test(after)) return false;
    if (/^\s/.test(after)) return true;
    return false;
  }

  function scanRegexLiteral() {
    let inClass = false;
    out += source[i];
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
  }

  scanCode(false);
  return out;
}

function decodeUnicodeEscapes(src) {
  return src
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

export function scanPureModuleSource(relPath, source, allowBuiltins = ALLOWED_PURE_NODE_BUILTINS) {
  const findings = [];
  const cleaned = decodeUnicodeEscapes(stripCommentsLexical(source));

  // Match static ESM imports & exports anywhere in statement position (fixes Qoder B4)
  const importRe = /(?:^|[;})])\s*(import|export)\b(?!\s+type\b)(?:[^;'"]*?\bfrom\s*)?['"]([^'"]+)['"]/gm;
  let match;
  while ((match = importRe.exec(cleaned))) {
    const spec = match[2];
    if (spec.startsWith('node:') || NODE_BUILTIN_SET.has(spec)) {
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
    ['non-bol-import', `const a = 1; import { readFileSync } from 'node:fs';`, 'G01-NODE-IMPORT'],
    ['sqlite-import', `import { DatabaseSync } from 'node:sqlite';`, 'G01-NODE-IMPORT'],
    ['bare-cp', `import { spawn } from 'child_process';`, 'G01-NODE-IMPORT'],
    ['alias-fs', `import * as myStorage from 'node:fs/promises';`, 'G01-NODE-IMPORT'],
    ['compact-esm', `import{readFile}from'node:fs';`, 'G01-NODE-IMPORT'],
    ['get-builtin', `const x = process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['comment-in-string', `const p = 'a//b'; const fs = process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['comment-in-template', 'const u = `https://example.com`; const ts = Date.now();', 'G01-DATE-NOW'],
    ['nested-template-b1', 'const t = `A${`B//C`}D`; const fs = process.getBuiltinModule(\'node:fs\');', 'G01-GET-BUILTIN'],
    ['regex-charclass-b2', `const ok = (x) /[//]/.test(x); const fs = process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['regex-after-mul-qdr001', `const ok = a * / [//]/.test(x); process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['regex-after-div-qdr001', `const ok = a / / [//]/.test(x); process.getBuiltinModule('node:fs');`, 'G01-GET-BUILTIN'],
    ['ctor-chain-this-qdr002', `const fn = ''.constructor.constructor('return this')();`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['flat-ctor-qdr002', `const fn = [].flat.constructor('return 1')();`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['bracket-ctor-qdr002', `const fn = {}['constructor']['constructor']('return 1')();`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['unicode-ctor-dsh', `const fn = ({}).\\u0063onstructor;`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['module-bare-import-dsh', `import { createRequire as cr } from 'module'; const r = cr(import.meta.url);`, 'G01-NODE-IMPORT'],
    ['eval-alias-dsh', `const e = eval; e('1+1');`, 'G01-EVAL'],
    ['reflect-bracket-dsh', `const g = Reflect['get']({}, 'x');`, 'G01-REFLECT-PROCESS'],
    ['date-bracket-dsh', `const t = Date['now']();`, 'G01-DATE-NOW'],
    ['comment-in-regex', `const r = /a\\/\\/b/; const id = Math.random();`, 'G01-MATH-RANDOM'],
    ['global-bracket-destructure', `const { getBuiltinModule } = globalThis['process'];`, 'G01-GET-BUILTIN'],
    ['global-process-concat', `const p = globalThis['pro' + 'cess'];`, 'G01-GLOBAL-OBJECT'],
    ['eval-b3', `eval("require('node:fs')");`, 'G01-EVAL'],
    ['function-no-new-b3', `const f = Function('return 1');`, 'G01-FUNCTION-CTOR'],
    ['reflect-b3', `const p = Reflect.get(globalThis, 'process');`, 'G01-REFLECT-PROCESS'],
    ['dynamic-var-import-b3', `const s = 'node:fs'; await import(s);`, 'G01-DYNAMIC-IMPORT'],
    ['create-req', `const r = createRequire(import.meta.url);`, 'G01-CREATE-REQUIRE'],
    ['new-func', `const f = new Function('return require')('fs');`, 'G01-FUNCTION-CTOR'],
    ['date-now', `export const ts = Date.now();`, 'G01-DATE-NOW'],
    ['math-rand', `export const id = Math.random();`, 'G01-MATH-RANDOM'],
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
    export function ratio(a, b) { return a / b; }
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
  try {
    const proc = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${selfDir}`, '-e', script], {
      encoding: 'utf8',
      timeout: 15_000,
    });
    if (proc.status !== 0) {
      console.error(`PERMISSION_CANARY_FAIL rc=${proc.status} stderr=${proc.stderr || ''} stdout=${proc.stdout || ''}`);
      process.exit(1);
    }
    console.log(`PERMISSION-CANARY=PASS ${proc.stdout.trim()}`);
  } finally {
    try { fs.rmSync(probeTarget, { force: true }); } catch { /* ignore */ }
  }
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
  'control-center/src/core/claim-grounding.mjs',
  'control-center/src/core/kb-contradiction-guard.mjs',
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
      allFindings.push({ ruleId: 'G01-MISSING-TARGET', file: rel, message: 'Declared pure L1a target module is missing (fail-closed)' });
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
