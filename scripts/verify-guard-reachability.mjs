import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Zero-Escape v3.0 — Production Security Guard Reachability Verifier (pure Node 24 built-ins).
 * Ensures every security guard module and export declared in config/gate-policy.json
 * is imported from at least one reachable non-test production file.
 */

function stripCommentsQuick(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\r\n]*/g, '$1 ');
}

function parseEsmImports(source) {
  const cleaned = stripCommentsQuick(source);
  const records = [];
  const re = /\b(?:import|export)\s+([\s\S]*?)\s+from\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(cleaned))) {
    const clause = m[1];
    const spec = m[2];
    if (!spec.startsWith('.')) continue;
    const names = [];
    const brace = /\{([^}]*)\}/.exec(clause);
    if (brace) {
      for (const part of brace[1].split(',')) {
        const token = part.trim();
        if (!token) continue;
        const imported = token.split(/\s+as\s+/i)[0].trim();
        if (imported) names.push(imported);
      }
    }
    if (/\*\s+as\s+/i.test(clause)) {
      names.push('*');
    }
    records.push({ spec, names });
  }
  const sideEffectRe = /(?:^|[;\n])\s*import\s*['"]([^'"]+)['"]/g;
  while ((m = sideEffectRe.exec(cleaned))) {
    if (m[1].startsWith('.')) records.push({ spec: m[1], names: [] });
  }
  return records;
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
  return path.relative(root, abs).replace(/\\/g, '/');
}

function isTestPath(relPosix) {
  return /(?:^|\/)(?:test|tests|__tests__)\/|\.test\.|\.spec\./i.test(relPosix);
}

export function verifyGuardReachability(repoRoot, policyOverride = null) {
  const policyPath = path.join(repoRoot, 'config', 'gate-policy.json');
  const policy = policyOverride ?? JSON.parse(fs.readFileSync(policyPath, 'utf8'));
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
    const importedSymbols = new Set();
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
      for (const imp of imports) {
        const resolved = resolveRelative(cur, imp.spec);
        if (!resolved) continue;
        if (path.resolve(resolved) === path.resolve(targetAbs)) {
          moduleReached = true;
          for (const n of imp.names) importedSymbols.add(n);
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
      const exportedRe = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|var|class)\\s+${expName}\\b|export\\s*\\{[^}]*\\b${expName}\\b`);
      if (!exportedRe.test(moduleText)) {
        findings.push({ code: 'GR-MISSING-EXPORT', module: g.module, export: expName, message: `Declared export '${expName}' not found in guard module` });
        continue;
      }
      if (!importedSymbols.has('*') && !importedSymbols.has(expName)) {
        findings.push({ code: 'GR-DEAD-EXPORT', module: g.module, export: expName, message: `Security guard export '${expName}' is not imported by any reachable production file` });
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
