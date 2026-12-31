import fs from 'node:fs';
import path from 'node:path';

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'yield', 'await', 'of', 'in', 'new', 'typeof', 'void', 'delete', 'else', 'do', 'export', 'default',
]);

/**
 * Tokenizes JS/MJS source into executable code with comments, string literals,
 * template literal bodies, and regex literals stripped out so identifier analysis
 * never produces false matches from prose or strings.
 */
export function stripNonExecutableSyntax(src) {
  const s = String(src || '');
  const n = s.length;
  let i = 0;
  let out = '';
  let canStartRegex = true;

  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch);

  const scanTemplate = () => {
    out += ' ';
    while (i < n) {
      const ch = s[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '`') {
        i += 1;
        out += ' ';
        canStartRegex = false;
        return;
      }
      if (ch === '$' && s[i + 1] === '{') {
        i += 2;
        out += ' (';
        canStartRegex = true;
        scanCode(true);
        out += ') ';
        continue;
      }
      if (ch === '\n') out += '\n';
      i += 1;
    }
    out += ' ';
    canStartRegex = false;
  };

  const scanCode = (stopAtBrace) => {
    let braceDepth = 0;
    while (i < n) {
      const ch = s[i];
      const next = s[i + 1];

      if (ch === '/' && next === '/') {
        i += 2;
        while (i < n && s[i] !== '\n') i += 1;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < n && !(s[i] === '*' && s[i + 1] === '/')) {
          if (s[i] === '\n') out += '\n';
          i += 1;
        }
        i += 2;
        out += ' ';
        continue;
      }
      if (ch === "'" || ch === '"') {
        const q = ch;
        i += 1;
        while (i < n && s[i] !== q) {
          if (s[i] === '\\') i += 2;
          else if (s[i] === '\n') break;
          else i += 1;
        }
        if (i < n && s[i] === q) i += 1;
        out += `${q}${q}`;
        canStartRegex = false;
        continue;
      }
      if (ch === '`') {
        i += 1;
        scanTemplate();
        continue;
      }
      if (ch === '/' && canStartRegex) {
        i += 1;
        let inCharClass = false;
        while (i < n) {
          const rc = s[i];
          if (rc === '\\') { i += 2; continue; }
          if (rc === '\n') break;
          if (rc === '[') { inCharClass = true; i += 1; continue; }
          if (rc === ']' && inCharClass) { inCharClass = false; i += 1; continue; }
          if (rc === '/' && !inCharClass) {
            i += 1;
            while (i < n && /[a-z]/i.test(s[i])) i += 1;
            break;
          }
          i += 1;
        }
        out += '/(?:)/';
        canStartRegex = false;
        continue;
      }
      if (isIdentStart(ch)) {
        const start = i;
        i += 1;
        while (i < n && isIdentPart(s[i])) i += 1;
        const word = s.slice(start, i);
        out += word;
        canStartRegex = REGEX_PREV_KEYWORDS.has(word);
        continue;
      }
      if (/[0-9]/.test(ch)) {
        const start = i;
        i += 1;
        while (i < n && /[0-9A-Za-z_.]/.test(s[i])) i += 1;
        out += s.slice(start, i);
        canStartRegex = false;
        continue;
      }
      if (stopAtBrace && ch === '}') {
        if (braceDepth === 0) {
          i += 1;
          return;
        }
        braceDepth -= 1;
      } else if (stopAtBrace && ch === '{') {
        braceDepth += 1;
      }
      out += ch;
      if (!/\s/.test(ch)) {
        canStartRegex = '=([{:;,!?&|^~+-*%<>'.includes(ch) || ch === '}';
      }
      i += 1;
    }
  };

  scanCode(false);
  return out;
}

function stripCommentsOnly(src) {
  const s = String(src || '');
  let out = '';
  let i = 0;
  const n = s.length;
  let canStartRegex = true;
  while (i < n) {
    const ch = s[i];
    const next = s[i + 1];
    if (ch === "'" || ch === '"' || ch === '`') {
      const q = ch;
      out += q;
      i += 1;
      while (i < n) {
        const c = s[i];
        out += c;
        if (c === '\\' && i + 1 < n) {
          i += 1;
          out += s[i];
        } else if (c === q) {
          i += 1;
          break;
        }
        i += 1;
      }
      canStartRegex = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && s[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) {
        if (s[i] === '\n') out += '\n';
        i += 1;
      }
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === '/' && canStartRegex) {
      out += ch;
      i += 1;
      let inCharClass = false;
      while (i < n) {
        const rc = s[i];
        out += rc;
        if (rc === '\\' && i + 1 < n) {
          i += 1;
          out += s[i];
          i += 1;
          continue;
        }
        if (rc === '\n') { i += 1; break; }
        if (rc === '[') inCharClass = true;
        else if (rc === ']' && inCharClass) inCharClass = false;
        else if (rc === '/' && !inCharClass) {
          i += 1;
          while (i < n && /[a-z]/i.test(s[i])) {
            out += s[i];
            i += 1;
          }
          break;
        }
        i += 1;
      }
      canStartRegex = false;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < n && /[A-Za-z0-9_$]/.test(s[i])) i += 1;
      const word = s.slice(start, i);
      out += word;
      canStartRegex = REGEX_PREV_KEYWORDS.has(word);
      continue;
    }
    out += ch;
    if (!/\s/.test(ch)) {
      canStartRegex = '=([{:;,!?&|^~+-*%<>'.includes(ch) || ch === '}';
    }
    i += 1;
  }
  return out;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveModuleSpecifier(fromFile, specifier) {
  if (!specifier || !specifier.startsWith('.')) return null;
  let candidate = path.resolve(path.dirname(fromFile), specifier);
  const probes = [
    candidate,
    `${candidate}.mjs`,
    `${candidate}.js`,
    `${candidate}.cjs`,
    `${candidate}.ts`,
    `${candidate}.jsx`,
    `${candidate}.json`,
    path.join(candidate, 'index.mjs'),
    path.join(candidate, 'index.js'),
  ];
  for (const p of probes) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return path.resolve(p);
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Extracts declared export symbols (excluding `default` and pure type exports)
 * and re-export clauses from an ESM source file.
 */
export function parseModuleExports(src, filePath = '') {
  const clean = stripCommentsOnly(src);
  const symbols = new Set();
  const reExports = [];

  for (const m of clean.matchAll(/^\s*export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][A-Za-z0-9_$]*)/gm)) {
    symbols.add(m[1]);
  }
  for (const m of clean.matchAll(/^\s*export\s+(?:const|let|var|class)\s+([A-Za-z_$][A-Za-z0-9_$]*)/gm)) {
    symbols.add(m[1]);
  }
  for (const m of clean.matchAll(/^\s*export\s*\{([^}]+)\}(?!\s*from)/gm)) {
    for (const part of m[1].split(',')) {
      const p = part.trim().replace(/^type\s+/, '');
      if (!p) continue;
      const asParts = p.split(/\s+as\s+/);
      const name = (asParts[1] || asParts[0]).trim();
      if (name && name !== 'default') symbols.add(name);
    }
  }
  for (const m of clean.matchAll(/^\s*export\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gm)) {
    const target = filePath ? resolveModuleSpecifier(filePath, m[2]) : null;
    for (const part of m[1].split(',')) {
      const p = part.trim().replace(/^type\s+/, '');
      if (!p) continue;
      const asParts = p.split(/\s+as\s+/);
      const imported = asParts[0].trim();
      const exported = (asParts[1] || asParts[0]).trim();
      if (exported && exported !== 'default') symbols.add(exported);
      if (target && imported) {
        reExports.push({ target, imported, exported });
      }
    }
  }
  for (const m of clean.matchAll(/^\s*export\s*\*\s*from\s*['"]([^'"]+)['"]/gm)) {
    const target = filePath ? resolveModuleSpecifier(filePath, m[1]) : null;
    if (target) reExports.push({ target, star: true });
  }
  return { symbols: [...symbols], reExports };
}

/**
 * Extracts resolved ES imports and verifies whether each local binding is actually
 * referenced in executable code (ignoring import headers and typeof-only guards).
 */
export function parseModuleImports(src, filePath) {
  const clean = stripCommentsOnly(src);
  const body = stripNonExecutableSyntax(
    clean
      .replace(/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
      .replace(/^\s*import\s+(?:type\s+)?(?:[A-Za-z_$][A-Za-z0-9_$]*\s*,\s*)?(?:\{[^}]*\}|\*\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*|[A-Za-z_$][A-Za-z0-9_$]*)\s*\bfrom\s*['"][^'"]+['"]\s*;?/gm, '')
      .replace(/^\s*export\s+(?:type\s+)?(?:\*(?:\s+as\s+[A-Za-z_$][A-Za-z0-9_$]*)?|\{[^}]*\})\s*\bfrom\s*['"][^'"]+['"]\s*;?/gm, '')
      .replace(/typeof\s+[A-Za-z0-9_$.]+\s*[!=]==?\s*['"]function['"]/g, 'false')
      .replace(/['"]function['"]\s*[!=]==?\s*typeof\s+[A-Za-z0-9_$.]+/g, 'false'),
  );

  const imports = [];
  const namedRe = /^\s*import\s+(?:([A-Za-z_$][A-Za-z0-9_$]*)\s*,\s*)?\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gm;
  for (const m of clean.matchAll(namedRe)) {
    const target = resolveModuleSpecifier(filePath, m[3]);
    if (!target) continue;
    if (m[1]) {
      const used = new RegExp(`(?<![.\\w$])${escapeRe(m[1])}(?![\\w$])`).test(body);
      imports.push({ target, imported: 'default', local: m[1], used });
    }
    for (const part of m[2].split(',')) {
      const p = part.trim().replace(/^type\s+/, '');
      if (!p) continue;
      const asParts = p.split(/\s+as\s+/);
      const imported = asParts[0].trim();
      const local = (asParts[1] || asParts[0]).trim();
      if (!local) continue;
      const used = new RegExp(`(?<![.\\w$])${escapeRe(local)}(?![\\w$])`).test(body);
      imports.push({ target, imported, local, used });
    }
  }

  const nsRe = /^\s*import\s*\*\s*as\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*from\s*['"]([^'"]+)['"]/gm;
  for (const m of clean.matchAll(nsRe)) {
    const target = resolveModuleSpecifier(filePath, m[2]);
    if (!target) continue;
    const ns = m[1];
    const used = new RegExp(`(?<![.\\w$])${escapeRe(ns)}(?![\\w$])`).test(body);
    imports.push({ target, namespace: true, local: ns, used });
  }

  // Dynamic destructured imports: const { a, b: c } = await import('./mod.mjs')
  const dynRe = /\b(?:const|let|var)\s*\{([^}]+)\}\s*=\s*await\s+import\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of clean.matchAll(dynRe)) {
    const target = resolveModuleSpecifier(filePath, m[2]);
    if (!target) continue;
    for (const part of m[1].split(',')) {
      const p = part.trim();
      if (!p) continue;
      const kv = p.split(/\s*:\s*/);
      const imported = kv[0].trim();
      const local = (kv[1] || kv[0]).trim();
      if (!imported || !local) continue;
      const matches = body.match(new RegExp(`(?<![.\\w$])${escapeRe(local)}(?![\\w$])`, 'g')) || [];
      imports.push({ target, imported, local, used: matches.length >= 2 });
    }
  }

  return { imports, body };
}

/**
 * Classifies every exported symbol in `targetFiles` by real ESM import-use graph
 * across `prodFiles` and `testFiles` (knip-style zero-dependency analyzer):
 * - prodUsed: imported AND referenced in executable prod code (or re-exported & used)
 * - testOnlyInternal: NOT imported in prod, used internally in its own file, AND imported in tests
 * - testOnlyUnreferenced: NOT imported in prod and NOT used internally; only referenced in tests
 * - trulyDead: NOT imported in prod OR test files (or only dead-imported)
 */
export function buildEsmExportGraph({
  repoRoot,
  targetFiles = [],
  prodFiles = [],
  testFiles = [],
} = {}) {
  const relPosix = (p) => path.relative(repoRoot, p).replace(/\\/g, '/');
  const prodUsedByTarget = new Map(); // absTarget -> Set(symbol | '*')
  const testUsedByTarget = new Map(); // absTarget -> Set(symbol | '*')
  const reExportEdges = new Map(); // absTarget -> Array<{ fromFile, imported, exported, star }>

  const addUse = (map, target, sym) => {
    let set = map.get(target);
    if (!set) {
      set = new Set();
      map.set(target, set);
    }
    set.add(sym);
  };

  for (const pf of prodFiles) {
    const abs = path.resolve(pf);
    const src = fs.readFileSync(abs, 'utf8');
    const { imports } = parseModuleImports(src, abs);
    for (const imp of imports) {
      if (!imp.used) continue;
      if (imp.namespace) addUse(prodUsedByTarget, imp.target, '*');
      else addUse(prodUsedByTarget, imp.target, imp.imported);
    }
    const { reExports } = parseModuleExports(src, abs);
    for (const rx of reExports) {
      let arr = reExportEdges.get(rx.target);
      if (!arr) {
        arr = [];
        reExportEdges.set(rx.target, arr);
      }
      arr.push({ fromFile: abs, ...rx });
    }
  }

  // Propagate live prod uses backward across re-export chains
  for (let pass = 0; pass < 4; pass += 1) {
    let changed = false;
    for (const [target, edges] of reExportEdges.entries()) {
      for (const edge of edges) {
        const parentUses = prodUsedByTarget.get(edge.fromFile);
        if (!parentUses) continue;
        if (edge.star) {
          for (const sym of parentUses) {
            if (!prodUsedByTarget.get(target)?.has(sym)) {
              addUse(prodUsedByTarget, target, sym);
              changed = true;
            }
          }
        } else if (parentUses.has('*') || parentUses.has(edge.exported)) {
          if (!prodUsedByTarget.get(target)?.has(edge.imported)) {
            addUse(prodUsedByTarget, target, edge.imported);
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  for (const tf of testFiles) {
    const abs = path.resolve(tf);
    const src = fs.readFileSync(abs, 'utf8');
    const { imports } = parseModuleImports(src, abs);
    for (const imp of imports) {
      if (!imp.used) continue;
      if (imp.namespace) addUse(testUsedByTarget, imp.target, '*');
      else addUse(testUsedByTarget, imp.target, imp.imported);
    }
  }

  const prodUsed = [];
  const testOnlyInternal = [];
  const testOnlyUnreferenced = [];
  const trulyDead = [];
  const targetExportsByFile = new Map();

  for (const tf of targetFiles) {
    const abs = path.resolve(tf);
    const src = fs.readFileSync(abs, 'utf8');
    const { symbols } = parseModuleExports(src, abs);
    if (symbols.length === 0) continue;
    targetExportsByFile.set(abs, symbols);
    const execBody = stripNonExecutableSyntax(src);
    const prodUses = prodUsedByTarget.get(abs);
    const testUses = testUsedByTarget.get(abs);
    const rel = relPosix(abs);

    for (const sym of symbols) {
      if (prodUses && (prodUses.has('*') || prodUses.has(sym))) {
        prodUsed.push({ file: rel, symbol: sym });
        continue;
      }
      const selfMatches = execBody.match(new RegExp(`(?<![.\\w$])${escapeRe(sym)}(?![\\w$])`, 'g')) || [];
      const usedInternally = selfMatches.length >= 2;
      const usedInTests = Boolean(testUses && (testUses.has('*') || testUses.has(sym)));
      if (usedInTests && usedInternally) {
        testOnlyInternal.push({ file: rel, symbol: sym });
      } else if (usedInTests) {
        testOnlyUnreferenced.push({ file: rel, symbol: sym, kind: 'test_only_unreferenced' });
      } else {
        trulyDead.push({ file: rel, symbol: sym, kind: usedInternally ? 'dead_internal_export' : 'truly_dead' });
      }
    }
  }

  const totalExports = prodUsed.length + testOnlyInternal.length + testOnlyUnreferenced.length + trulyDead.length;
  const prodImportCoveragePct = totalExports > 0
    ? Math.round((prodUsed.length / totalExports) * 1000) / 10
    : 100;
  const coreExportCoveragePct = totalExports > 0
    ? Math.round(((prodUsed.length + testOnlyInternal.length) / totalExports) * 1000) / 10
    : 100;

  return {
    totalExports,
    prodUsed,
    testOnlyInternal,
    testOnlyUnreferenced,
    trulyDead,
    unusedExportsCount: trulyDead.length + testOnlyUnreferenced.length,
    prodImportCoveragePct,
    coreExportCoveragePct,
    targetExportsByFile,
  };
}
