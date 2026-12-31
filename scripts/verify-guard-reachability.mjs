import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonSafe, relPosix } from './lib/gate-utils.mjs';

/**
 * Zero-Escape v4.0 — Production Security Guard Reachability Verifier (pure Node 24 built-ins).
 * Ensures every security guard module and export declared in config/gate-policy.json
 * is imported AND actually referenced/called (not merely dead-imported or hidden behind `import *`)
 * from at least one reachable non-test production file.
 */

function stripCommentsAndStrings(src, { keepStrings = true } = {}) {
  const n = src.length;
  let out = '';
  let i = 0;
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : '';
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n) {
        if (src[i] === '*' && i + 1 < n && src[i + 1] === '/') {
          i += 2;
          break;
        }
        out += src[i] === '\n' ? '\n' : ' ';
        i++;
      }
      continue;
    }
    if (ch === '/' && next !== '/' && next !== '*') {
      const prevNonWs = out.trimEnd().slice(-1);
      if (!prevNonWs || '(=,:[!&|?{};~+-*%^<>'.includes(prevNonWs)) {
        out += keepStrings ? '/' : ' ';
        i++;
        let inClass = false;
        while (i < n && src[i] !== '\n') {
          const c = src[i];
          if (c === '\\' && i + 1 < n) {
            out += keepStrings ? c + src[i + 1] : '  ';
            i += 2;
            continue;
          }
          if (c === '[') inClass = true;
          else if (c === ']') inClass = false;
          out += keepStrings ? c : ' ';
          i++;
          if (c === '/' && !inClass) break;
        }
        continue;
      }
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const q = ch;
      out += keepStrings ? ch : ' ';
      i++;
      while (i < n) {
        const c = src[i];
        if (c === '\\' && i + 1 < n) {
          out += keepStrings ? c + src[i + 1] : '  ';
          i += 2;
          continue;
        }
        out += keepStrings ? c : (c === '\n' ? '\n' : ' ');
        i++;
        if (c === q) break;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseEsmImports(source) {
  const cleaned = stripCommentsAndStrings(source, { keepStrings: true });
  const records = [];
  const re = /\b(?:import|export)\s+([\s\S]*?)\s+from\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(cleaned))) {
    const isReExport = m[0].trimStart().startsWith('export');
    const clause = m[1];
    const spec = m[2];
    if (!spec.startsWith('.')) continue;
    const bindings = [];
    const brace = /\{([^}]*)\}/.exec(clause);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const token = part.trim();
        if (!token) continue;
        const pieces = token.split(/\s+as\s+/i);
        const imported = pieces[0].trim();
        const local = (pieces[1] || imported).trim();
        if (imported) bindings.push({ imported, local, isReExport, namespace: false });
      }
    }
    const nsMatch = /\*\s+as\s+([A-Za-z_$][\w$]*)/i.exec(clause);
    if (nsMatch) {
      bindings.push({ imported: '*', local: nsMatch[1], isReExport, namespace: true });
    }
    records.push({ spec, bindings, rawSpan: [m.index, m.index + m[0].length] });
  }
  const sideEffectRe = /(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]/g;
  while ((m = sideEffectRe.exec(cleaned))) {
    if (m[1].startsWith('.')) records.push({ spec: m[1], bindings: [], rawSpan: [m.index, m.index + m[0].length] });
  }
  return records;
}

function stripImportRanges(codeNoStrings, rawSpans) {
  if (!rawSpans.length) return codeNoStrings;
  const sorted = [...rawSpans].sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of sorted) {
    if (start > cursor) out += codeNoStrings.slice(cursor, start);
    out += ' '.repeat(Math.max(0, end - start));
    cursor = Math.max(cursor, end);
  }
  if (cursor < codeNoStrings.length) out += codeNoStrings.slice(cursor);
  return out;
}

function resolveRelative(fromFile, spec) {
  const base = path.resolve(path.dirname(fromFile), spec);
  if (fs.existsSync(base) && fs.statSync(base).isFile()) return base;
  for (const ext of ['.mjs', '.js']) {
    if (fs.existsSync(base + ext)) return base + ext;
  }
  return null;
}

function normalizePosix(root, abs) {
  return relPosix(root, abs);
}

function isTestPath(rel) {
  return /(?:^|\/)(?:test|tests|__tests__)\/|\.test\.|\.spec\./i.test(rel);
}

export function verifyGuardReachability(repoRoot, policyOverride = null) {
  const policyPath = path.join(repoRoot, 'config', 'gate-policy.json');
  const policy = policyOverride ?? readJsonSafe(policyPath, {});
  const guards = Array.isArray(policy?.securityGuards) ? policy.securityGuards : [];
  if (guards.length === 0) {
    return { status: 'fail', checked: 0, findings: [{ code: 'GR-EMPTY-POLICY', message: 'securityGuards list is empty' }] };
  }

  const findings = [];
  let checkedExports = 0;

  for (const g of guards) {
    const targetAbs = path.resolve(repoRoot, g.module);
    if (!fs.existsSync(targetAbs)) {
      findings.push({ code: 'GR-MISSING-GUARD', module: g.module, message: 'Declared security guard module does not exist' });
      continue;
    }

    const queue = [];
    for (const ep of g.entrypoints || []) {
      const epAbs = path.resolve(repoRoot, ep);
      if (!fs.existsSync(epAbs)) {
        findings.push({ code: 'GR-MISSING-ENTRYPOINT', module: g.module, entrypoint: ep, message: 'Declared entrypoint does not exist' });
        continue;
      }
      queue.push(epAbs);
    }

    const visited = new Set();
    const usedSymbols = new Set();
    const importedOnlySymbols = new Set();
    const namespaceLocals = [];
    let moduleReached = false;

    while (queue.length > 0) {
      const cur = queue.pop();
      if (visited.has(cur)) continue;
      visited.add(cur);
      const rel = normalizePosix(repoRoot, cur);
      if (isTestPath(rel)) continue;
      let text;
      try {
        text = fs.readFileSync(cur, 'utf8');
      } catch {
        continue;
      }
      const imports = parseEsmImports(text);
      const codeNoStrings = stripCommentsAndStrings(text, { keepStrings: false });
      const importSpans = imports.map((imp) => imp.rawSpan);
      const bodyOnly = stripImportRanges(codeNoStrings, importSpans);

      for (const imp of imports) {
        const resolved = resolveRelative(cur, imp.spec);
        if (!resolved) continue;
        if (path.resolve(resolved) === path.resolve(targetAbs)) {
          moduleReached = true;
          for (const b of imp.bindings) {
            if (b.namespace) {
              namespaceLocals.push({ bodyOnly, local: b.local, file: rel });
            } else if (b.isReExport) {
              usedSymbols.add(b.imported);
            } else {
              const identRe = new RegExp(`(?<![.\\w$])${escapeRegExp(b.local)}(?![\\w$])`);
              if (identRe.test(bodyOnly)) {
                usedSymbols.add(b.imported);
              } else {
                importedOnlySymbols.add(b.imported);
              }
            }
          }
        }
        if (!visited.has(resolved) && !isTestPath(normalizePosix(repoRoot, resolved))) {
          queue.push(resolved);
        }
      }
    }

    if (!moduleReached) {
      findings.push({ code: 'GR-UNREACHABLE-MODULE', module: g.module, message: 'Guard module is not reachable from any production entrypoint' });
      continue;
    }

    const moduleText = fs.readFileSync(targetAbs, 'utf8');
    for (const expName of g.exports || []) {
      checkedExports++;
      const exportedRe = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${escapeRegExp(expName)}\\b|export\\s*\\{[^}]*\\b${escapeRegExp(expName)}\\b`);
      if (!exportedRe.test(moduleText)) {
        findings.push({ code: 'GR-MISSING-EXPORT', module: g.module, export: expName, message: `Declared export '${expName}' not found in guard module` });
        continue;
      }
      let usedViaNamespace = false;
      for (const ns of namespaceLocals) {
        const memberRe = new RegExp(`(?<![.\\w$])${escapeRegExp(ns.local)}\\s*(?:\\.\\s*${escapeRegExp(expName)}|\\[\\s*['"\`]${escapeRegExp(expName)}['"\`]\\s*\\])`);
        if (memberRe.test(ns.bodyOnly)) {
          usedViaNamespace = true;
          break;
        }
      }
      if (!usedSymbols.has(expName) && !usedViaNamespace) {
        if (importedOnlySymbols.has(expName)) {
          findings.push({ code: 'GR-DEAD-IMPORT', module: g.module, export: expName, message: `Security guard export '${expName}' is imported but never referenced in production code` });
        } else {
          findings.push({ code: 'GR-DEAD-EXPORT', module: g.module, export: expName, message: `Security guard export '${expName}' is not used by any reachable production file` });
        }
      }
    }
  }

  return {
    status: findings.length === 0 ? 'pass' : 'fail',
    guardsChecked: guards.length,
    exportsChecked: checkedExports,
    findings,
  };
}

function main() {
  const args = process.argv.slice(2);
  const rootIdx = args.indexOf('--repo-root');
  const repoRoot = rootIdx >= 0 && args[rootIdx + 1]
    ? path.resolve(args[rootIdx + 1])
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  const result = verifyGuardReachability(repoRoot);
  if (result.status !== 'pass') {
    console.error(JSON.stringify(result, null, 2));
    process.exit(1);
  }
  console.log(`GUARD-REACHABILITY=PASS guards=${result.guardsChecked} exports=${result.exportsChecked} findings=0`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
