import fs from 'node:fs';
import { builtinModules } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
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
const IO_NODE_BUILTINS = new Set([
  'fs', 'fs/promises', 'child_process', 'worker_threads', 'net', 'http', 'https',
  'http2', 'tls', 'dgram', 'dns', 'sqlite', 'readline', 'zlib', 'os',
]);
const NON_PURE_GLOBAL_CORE_ALLOWLIST = new Set([
  'multi-account-telemetry.mjs', // zero IO, uses Date.now() default parameter for bucket windowing
  'mcp-hygiene.mjs', // runtime watchdog/teardown helper using process.ppid/kill/stdin and Date.now()
]);
const FALLBACK_L1B_BASENAMES = new Set([
  'config-store.mjs', 'todo-store.mjs', 'telemetry-collector.mjs', 'process-supervisor.mjs',
  'mimo-gateway-client.mjs', 'project-viewer-bridge.mjs', 'df-runner.mjs', 'platform-adapters.mjs',
  'cache-engine.mjs', 'evidence-read-model.mjs', 'context-xray.mjs', 'shared-kb-vault.mjs',
  'shared-kb-inbox.mjs', 'arbiter-bridge.mjs', 'auto-calibrate-telemetry.mjs',
  'cross-ide-worktree-reader.mjs', 'redaction.mjs', 'telemetry-providers-extra.mjs',
  'telemetry-providers-ide.mjs', 'token-craft-telemetry.mjs', 'adapters.mjs',
]);
const NODE_BUILTIN_SET = new Set(
  builtinModules.flatMap((m) => (m.startsWith('node:') ? [m, m.slice(5)] : [m, `node:${m}`])),
);

const FORBIDDEN_PATTERNS = [
  { id: 'G01-GET-BUILTIN', re: /\bgetBuiltinModule\b|\[\s*['"`]get['"`]\s*\+\s*['"`]BuiltinModule['"`]\s*\]|['"`]getBuiltin['"`]\s*\+\s*['"`]Module['"`]|['"`]get['"`]\s*\+\s*['"`]Builtin/i, msg: 'getBuiltinModule bypasses import restrictions' },
  { id: 'G01-GLOBAL-PROCESS', re: /(^|[^.\w$])process\b|\.\s*process\s*\[|['"`]pro['"`]\s*\+\s*['"`]cess['"`]/, msg: 'Global process identifier or computed process access forbidden in pure L1a/L2 module' },
  { id: 'G01-GLOBAL-OBJECT', re: /(^|[^.\w$])(?:globalThis|global|window|self)\b/, msg: 'Global object access forbidden in pure L1a/L2 module' },
  { id: 'G01-EVAL', re: /(^|[^.\w$])eval\b/, msg: 'eval identifier is forbidden in pure L1a/L2 module' },
  { id: 'G01-FUNCTION-CTOR', re: /(^|[^.\w$])Function\b/, msg: 'Dynamic Function constructor is forbidden in pure layer' },
  { id: 'G01-CREATE-REQUIRE', re: /\bcreateRequire\b/, msg: 'createRequire bypasses ESM import restrictions' },
  { id: 'G01-REFLECT-PROCESS', re: /\bReflect\s*(?:\.\s*(?:get|construct)\s*\(|\[)/, msg: 'Reflect.get/construct or computed Reflect access is forbidden in pure L1a/L2 module' },
  { id: 'G01-DATE-NOW', re: /\bDate\s*(?:\.\s*now\s*\(|\[)/, msg: 'Direct Date.now() or computed Date access forbidden in pure module; inject clock' },
  { id: 'G01-MATH-RANDOM', re: /\bMath\s*(?:\.\s*random\s*\(|\[)/, msg: 'Direct Math.random() or computed Math access forbidden in pure module' },
  { id: 'G01-DYNAMIC-IMPORT', re: /\bimport\s*\(/, msg: 'Dynamic import() forbidden in pure module' },
  { id: 'G01-CONSTRUCTOR-ESCAPE', re: /\.\s*constructor\b|\[\s*['"`]constructor['"`]\s*\]|\[\s*['"`][^'"`]*['"`]\s*\+\s*['"`][^'"`]*['"`]\s*\]|\b(?:const|let|var)\s*\{[^}]*\b(?:constructor|__proto__|prototype)\b[^}]*\}\s*=|\]\s*\[\s*[A-Za-z_$][\w$]*\s*\]|\(\s*\{\s*\}\s*\)\s*\[\s*[A-Za-z_$][\w$]*\s*\]|\[\s*\]\s*\[\s*[A-Za-z_$][\w$]*\s*\]/, msg: 'Dynamic constructor/computed-key escape forbidden in pure L1a/L2 module (Function escape)' },
  { id: 'G01-PROTO-ESCAPE', re: /\bObject\s*\.\s*(?:getPrototypeOf|getOwnPropertyDescriptor|getOwnPropertyDescriptors|setPrototypeOf)\b/, msg: 'Prototype/descriptor reflection forbidden in pure L1a/L2 module' },
  { id: 'G01-CHARCODE-ESCAPE', re: /\bString\s*\.\s*fromCharCode\b|\bString\s*\.\s*fromCodePoint\b/, msg: 'Dynamic char-code string construction forbidden in pure L1a/L2 module' },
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

function extractStaticImportSpecs(cleanedSource) {
  const specs = [];
  const importRe = /(?:^|[;})])\s*(import|export)\b(?!\s+type\b)(?:[^;'"]*?\bfrom\s*)?['"]([^'"]+)['"]/gm;
  let match;
  while ((match = importRe.exec(cleanedSource))) {
    specs.push(match[2]);
  }
  return specs;
}

export function discoverCoreLayerGraph(repoRoot) {
  const coreDir = path.join(repoRoot, 'control-center', 'src', 'core');
  if (!fs.existsSync(coreDir)) {
    return { coreFiles: [], ioModules: new Set(FALLBACK_L1B_BASENAMES), pureModules: [], clockHelpers: [] };
  }
  const allJsFiles = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith('.mjs')) allJsFiles.push(full);
    }
  };
  walk(coreDir);

  const directIo = new Set();
  const edges = new Map();
  for (const abs of allJsFiles) {
    const raw = fs.readFileSync(abs, 'utf8');
    const cleaned = decodeUnicodeEscapes(stripCommentsLexical(raw));
    const specs = extractStaticImportSpecs(cleaned);
    const deps = [];
    for (const spec of specs) {
      const canonical = spec.startsWith('node:') ? spec.slice(5) : spec;
      if (IO_NODE_BUILTINS.has(canonical)) {
        directIo.add(abs);
      } else if (spec.startsWith('.')) {
        const resolved = path.resolve(path.dirname(abs), spec);
        if (fs.existsSync(resolved)) deps.push(resolved);
      }
    }
    edges.set(abs, deps);
  }

  const ioClosure = new Set(directIo);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [abs, deps] of edges) {
      if (ioClosure.has(abs)) continue;
      if (deps.some((d) => ioClosure.has(d))) {
        ioClosure.add(abs);
        changed = true;
      }
    }
  }

  const coreFiles = allJsFiles
    .map((abs) => path.relative(repoRoot, abs).replace(/\\/g, '/'))
    .sort();
  const ioModules = new Set();
  const ioRelModules = new Set();
  const pureModules = [];
  const clockHelpers = [];
  for (const abs of allJsFiles.sort()) {
    const rel = path.relative(repoRoot, abs).replace(/\\/g, '/');
    const name = path.basename(abs);
    if (ioClosure.has(abs)) {
      ioModules.add(name);
      ioRelModules.add(rel);
    } else if (NON_PURE_GLOBAL_CORE_ALLOWLIST.has(name)) {
      clockHelpers.push(rel);
    } else {
      pureModules.push(rel);
    }
  }
  return { coreFiles, ioModules, ioRelModules, pureModules, clockHelpers };
}

export function scanPureModuleSource(relPath, source, allowBuiltins = ALLOWED_PURE_NODE_BUILTINS, ioModuleBasenames = FALLBACK_L1B_BASENAMES) {
  const findings = [];
  const cleaned = decodeUnicodeEscapes(stripCommentsLexical(source));
  const specs = extractStaticImportSpecs(cleaned);

  for (const spec of specs) {
    if (spec.startsWith('node:') || NODE_BUILTIN_SET.has(spec)) {
      const canonical = spec.startsWith('node:') ? spec : `node:${spec}`;
      if (!allowBuiltins.has(canonical)) {
        findings.push({ ruleId: 'G01-NODE-IMPORT', file: relPath, message: `Forbidden built-in import '${spec}'` });
      }
    }
    const baseName = path.posix.basename(spec.replace(/\\/g, '/'));
    const normalizedBase = baseName.endsWith('.mjs') ? baseName : `${baseName}.mjs`;
    if (ioModuleBasenames.has(normalizedBase) || ioModuleBasenames.has(baseName)) {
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
    ['l1b-cache-engine-qdr-new02', `import { LocalCasCache } from './cache-engine.mjs';`, 'G01-L1B-IMPORT'],
    ['ctor-computed-chain-qdr-new01', `const k = 'constructor'; const g = [][k][k]('return this')(); const fs = g.process['get' + 'BuiltinModule']('node:fs');`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['ctor-concat-bracket-ant2', `const f = ({})["con" + "structor"]("return 1")();`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['ctor-destructure-ant2', `const { constructor: C } = {}; const f = C("return 1")();`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['ctor-param-call-ant2', `function h(k){ return ({})[k]("return 1")(); } h("constructor");`, 'G01-CONSTRUCTOR-ESCAPE'],
    ['process-bracket-concat', `const fs = g.process['get' + 'BuiltinModule']('node:fs');`, 'G01-GLOBAL-PROCESS'],
    ['proto-getPrototypeOf-ze4', `const F = Object.getPrototypeOf(() => {}); const x = F('return 1')();`, 'G01-PROTO-ESCAPE'],
    ['proto-getOwnPropDesc-ze4', `const d = Object.getOwnPropertyDescriptor(Object.prototype, '__proto__');`, 'G01-PROTO-ESCAPE'],
    ['charcode-ze4', `const c = String.fromCharCode(112, 114, 111, 99, 101, 115, 115);`, 'G01-CHARCODE-ESCAPE'],
  ];

  for (const [label, src, expectedRule] of badCases) {
    const res = scanPureModuleSource(`virtual/${label}.mjs`, src);
    const ids = res.map((r) => r.ruleId);
    if (!ids.includes(expectedRule)) {
      console.error(`SELFTEST_FAIL:${label}: expected ${expectedRule}, got [${ids.join(', ')}]`);
      process.exit(1);
    }
  }

  // Isolated vm null-prototype negative check (Zero-Escape v3.0):
  const sandbox = vm.createContext(Object.create(null));
  const vmResult = vm.runInContext(
    `(() => { const k = 'constructor'; const g = [][k][k]('return this')(); return typeof g?.process; })()`,
    sandbox,
    { timeout: 1000 },
  );
  if (vmResult !== 'undefined') {
    console.error(`SELFTEST_FAIL:vm-null-proto: expected undefined process, got ${vmResult}`);
    process.exit(1);
  }

  const goodSrc = `
    import crypto from 'node:crypto';
    import type { Something } from 'node:fs';
    // Date.now() inside comment must be ignored
    /* import fs from 'node:fs'; process.getBuiltinModule('node:fs'); */
    export const URL_PREFIX = 'https://example.com/';
    export const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    export const hasOwn = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
    export function ratio(a, b) { return a / b; }
    export function hash(x) { return crypto.createHash('sha256').update(String(x)).digest('hex'); }
  `;
  const goodRes = scanPureModuleSource('virtual/clean.mjs', goodSrc);
  if (goodRes.length > 0) {
    console.error(`SELFTEST_FAIL:clean: false positives ${JSON.stringify(goodRes)}`);
    process.exit(1);
  }

  console.log(`LAYER-BOUNDARY-SELFTEST=PASS cases=${badCases.length + 2}`);
}

function runPermissionCanary() {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const coreDir = path.resolve(selfDir, '..', 'control-center', 'src', 'core');
  const probeTarget = path.join(os.tmpdir(), `__df_perm_canary_never_exists_${process.pid}__`);
  const allowReadArgs = [selfDir, coreDir].filter((d) => fs.existsSync(d)).map((d) => `--allow-fs-read=${d}`);
  const script = `
    import { pathToFileURL } from 'node:url';
    import path from 'node:path';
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
    const coreDir = ${JSON.stringify(coreDir)};
    const loadedPure = [];
    for (const modName of ['kernel-primitives.mjs', 'claim-grounding.mjs', 'kb-contradiction-guard.mjs']) {
      const modUrl = pathToFileURL(path.join(coreDir, modName)).href;
      const mod = await import(modUrl);
      if (mod && Object.keys(mod).length > 0) loadedPure.push(modName);
    }
    console.log(JSON.stringify({ ok: true, hasRead, hasWrite, hasChild, blockedGetBuiltinWrite: denied, loadedPure }));
  `;
  try {
    const proc = spawnSync(process.execPath, ['--permission', ...allowReadArgs, '--input-type=module', '-e', script], {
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

function loadPureL1aTargets(repoRoot) {
  const manifestPath = path.join(repoRoot, 'config', 'pure-l1a-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('PURE_L1A_MANIFEST_MISSING: config/pure-l1a-manifest.json');
  }
  const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
  if (!parsed || !Array.isArray(parsed.targets) || parsed.targets.length === 0) {
    throw new Error('PURE_L1A_MANIFEST_INVALID: targets must be a non-empty array');
  }
  return Object.freeze(parsed.targets.map((x) => String(x)));
}

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PURE_L1A_TARGETS = loadPureL1aTargets(DEFAULT_REPO_ROOT);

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

  const graph = discoverCoreLayerGraph(repoRoot);
  const declaredSet = new Set(PURE_L1A_TARGETS);
  const allFindings = [];
  let scanned = 0;

  // Closed-world completeness check: every pure module in core/ (including subdirs) must be declared in PURE_L1A_TARGETS
  for (const rel of graph.pureModules) {
    if (!declaredSet.has(rel)) {
      allFindings.push({
        ruleId: 'G01-UNDECLARED-PURE',
        file: rel,
        message: 'Pure core module is not declared in PURE_L1A_TARGETS (closed-world completeness failure)',
      });
    }
  }

  // Zero-Escape v4.0: prevent silent escape from PURE_L1A_TARGETS via new IO import tainting ioClosure
  for (const rel of PURE_L1A_TARGETS) {
    if (graph.ioRelModules && graph.ioRelModules.has(rel)) {
      allFindings.push({
        ruleId: 'G01-PURE-TAINTED-BY-IO',
        file: rel,
        message: 'Declared pure L1a module was tainted by an IO import/dependency (cannot silently move to ioClosure)',
      });
    }
  }

  for (const rel of PURE_L1A_TARGETS) {
    const abs = path.join(repoRoot, rel);
    if (!fs.existsSync(abs)) {
      allFindings.push({ ruleId: 'G01-MISSING-TARGET', file: rel, message: 'Declared pure L1a target module is missing (fail-closed)' });
      continue;
    }
    scanned++;
    const content = fs.readFileSync(abs, 'utf8');
    allFindings.push(...scanPureModuleSource(rel, content, ALLOWED_PURE_NODE_BUILTINS, graph.ioModules));
  }

  if (scanned === 0) {
    console.error(JSON.stringify({ status: 'fail', scanned: 0, error: 'NO_PURE_TARGETS_FOUND' }, null, 2));
    process.exit(1);
  }
  if (allFindings.length > 0) {
    console.error(JSON.stringify({ status: 'fail', scanned, ioModulesCount: graph.ioModules.size, findings: allFindings }, null, 2));
    process.exit(1);
  }
  console.log(`LAYER-BOUNDARY=PASS scanned=${scanned} ioModules=${graph.ioModules.size} findings=0`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
