#!/usr/bin/env node
/**
 * Deterministic 7-Wire "No-Shelfware" Scanner & CI Ratchet Gate (T-537 / T-544 v2).
 * Checks:
 *  Wire 1: Static ES import/export reachability from live runtime entrypoints.
 *  Wire 1b: Directed BFS reachability graph for scripts/ (no closed dead islands;
 *           ignores --self-test / -SelfTest-only invocation lines).
 *  Wire 2: UI data-action="*" parity (no dead/unhandled click actions).
 *  Wire 3: Control Center capabilities.json -> registered UI view parity.
 *  Wire 4: scripts/install-control-center.ps1 ships control-center/src/.
 *  Wire 5: Ratchet baseline (ZERO control-center/src or control-center-tools entries allowed).
 *  Wire 6: MCP tool <-> capabilities.json & UI/CLI parity (explicit modelOnlyTools opt-out).
 *  Wire 7: Strict non-growing ratchet ceiling (baseline.maxAllowedUnwired).
 *  Wire 8: Semantic export-call wiring (no zero-call core/ modules or dead/typeof-only imports).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertNoRawScriptOrHandler } from './lib/dom-contract.mjs';
import { buildEsmExportGraph } from './lib/esm-export-graph.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(HERE, '..');

function parseArgs(argv) {
  const opts = { repoRoot: DEFAULT_REPO_ROOT, baseline: '', mode: 'block', json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo-root') {
      if (!argv[i + 1]) throw new Error('MISSING_VALUE:--repo-root');
      opts.repoRoot = path.resolve(argv[i + 1]); i += 1;
    } else if (a.startsWith('--repo-root=')) {
      opts.repoRoot = path.resolve(a.slice('--repo-root='.length));
    } else if (a === '--baseline') {
      if (!argv[i + 1]) throw new Error('MISSING_VALUE:--baseline');
      opts.baseline = path.resolve(argv[i + 1]); i += 1;
    } else if (a.startsWith('--baseline=')) {
      opts.baseline = path.resolve(a.slice('--baseline='.length));
    } else if (a === '--mode') {
      if (!argv[i + 1]) throw new Error('MISSING_VALUE:--mode');
      opts.mode = String(argv[i + 1]).toLowerCase(); i += 1;
    } else if (a.startsWith('--mode=')) {
      opts.mode = a.slice('--mode='.length).toLowerCase();
    } else if (a === '--json') {
      opts.json = true;
    } else {
      throw new Error(`UNKNOWN_ARG:${a}`);
    }
  }
  if (!['shadow', 'block'].includes(opts.mode)) {
    throw new Error(`INVALID_MODE:${opts.mode}`);
  }
  return opts;
}

const relPosix = (root, p) => path.relative(root, p).replace(/\\/g, '/');

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', '.worktrees'].includes(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkFiles(full, exts));
    else if (ent.isFile() && exts.some((x) => ent.name.endsWith(x))) out.push(path.resolve(full));
  }
  return out;
}

function stripComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

const REGEX_PREV_KEYWORDS = new Set([
  'return', 'throw', 'case', 'yield', 'await', 'of', 'in', 'new', 'typeof', 'void', 'delete', 'else', 'do', 'export', 'default',
]);

function stripCommentsAndStrings(src) {
  const s = String(src || '');
  const n = s.length;
  let i = 0;
  let out = '';
  let canStartRegex = true;

  const isIdentStart = (ch) => /[A-Za-z_$]/.test(ch);
  const isIdentPart = (ch) => /[A-Za-z0-9_$]/.test(ch);

  const scanTemplate = () => {
    // Opening backtick already consumed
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
        while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i += 1;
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

function stripImportAndTypeofLines(src) {
  return stripCommentsAndStrings(
    stripComments(src)
      .replace(/^\s*import\s+['"][^'"]+['"]\s*;?\s*$/gm, '')
      .replace(/^\s*(?:import|export)\s+(?:type\s+)?[^;]*?\bfrom\s+['"][^'"]+['"]\s*;?/gm, '')
      .replace(/typeof\s+[A-Za-z0-9_$.]+\s*[!=]==?\s*['"]function['"]/g, 'false')
      .replace(/['"]function['"]\s*[!=]==?\s*typeof\s+[A-Za-z0-9_$.]+/g, 'false'),
  );
}

function resolveImportGraph(entryFiles) {
  const visited = new Set();
  const queue = entryFiles.map((f) => path.resolve(f)).filter((f) => fs.existsSync(f));
  while (queue.length > 0) {
    const cur = queue.pop();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const src = stripComments(fs.readFileSync(cur, 'utf8'));
    const re = /(?:import|export)\s+[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|import\s+['"]([^'"]+)['"]/g;
    for (const m of src.matchAll(re)) {
      const spec = m[1] || m[2] || m[3];
      if (!spec || !spec.startsWith('.')) continue;
      let target = path.resolve(path.dirname(cur), spec);
      if (!fs.existsSync(target) && fs.existsSync(`${target}.mjs`)) target = `${target}.mjs`;
      if (!fs.existsSync(target) && fs.existsSync(`${target}.js`)) target = `${target}.js`;
      if (!fs.existsSync(target) && fs.existsSync(path.join(target, 'index.mjs'))) target = path.join(target, 'index.mjs');
      if (fs.existsSync(target) && fs.statSync(target).isFile()) queue.push(target);
    }
  }
  return visited;
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return fallback;
  }
}

function stripSelfTestOnlyLines(src) {
  return String(src || '')
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return false;
      const hasSelfTest = /(?:--self-test|-SelfTest)\b/i.test(trimmed);
      if (!hasSelfTest) return true;
      // Ignore lines that purely invoke a script in self-test mode.
      return false;
    })
    .join('\n');
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function referencesScriptBase(corpus, base) {
  if (!corpus || !base) return false;
  const re = new RegExp(`(?<![A-Za-z0-9._-])${escapeRegex(base)}(?![A-Za-z0-9._-])`);
  return re.test(corpus);
}

function extractRegisteredModuleTools(ccRoot) {
  const modDir = path.join(ccRoot, 'src', 'modules');
  const modFiles = walkFiles(modDir, ['.mjs']);
  const toolSet = new Set();
  for (const f of modFiles) {
    const src = stripComments(fs.readFileSync(f, 'utf8'));
    for (const m of src.matchAll(/\bname\s*:\s*['"]((?:app|df)_[a-z0-9_]+)['"]/g)) {
      toolSet.add(m[1]);
    }
  }
  return [...toolSet].sort();
}

export function scanNoShelfware(repoRoot, baselinePath = '') {
  const ccRoot = path.join(repoRoot, 'control-center');
  const ccEntrypoints = [
    'src/server/mcp-server.mjs',
    'src/ui/app.mjs',
    'src/ui/token-watch-app.mjs',
    'scripts/build-ui.mjs',
    'scripts/todo-cli.mjs',
    'scripts/improvement-journal-cli.mjs',
    'scripts/install-fleet-mcp.mjs',
    'scripts/zcode-cli.mjs',
    'scripts/fleet-run.mjs',
    'design-system/generate.mjs',
    'design-system/validate.mjs',
  ].map((p) => path.join(ccRoot, p));

  const ccReach = resolveImportGraph(ccEntrypoints);
  const ccAll = walkFiles(path.join(ccRoot, 'src'), ['.mjs']);

  const orchReach = resolveImportGraph([path.join(repoRoot, 'orchestrator', 'src', 'cli.mjs')]);
  const orchAll = walkFiles(path.join(repoRoot, 'orchestrator', 'src'), ['.mjs']);

  const deskReach = resolveImportGraph([path.join(repoRoot, 'desktop', 'src', 'main.mjs')]);
  const deskAll = walkFiles(path.join(repoRoot, 'desktop', 'src'), ['.mjs']);

  const scriptFiles = walkFiles(path.join(repoRoot, 'scripts'), ['.ps1', '.psm1', '.mjs'])
    .filter((f) => !f.endsWith('.test.mjs'));

  const qgPath = path.join(repoRoot, 'scripts', 'quality-gate.ps1');
  const qgRunners = [];
  if (fs.existsSync(qgPath)) {
    const qgText = stripSelfTestOnlyLines(fs.readFileSync(qgPath, 'utf8'));
    for (const m of qgText.matchAll(/['"](tests\/[A-Za-z0-9._\/-]+\.(?:mjs|js))['"]/g)) {
      const fullRunner = path.join(repoRoot, m[1]);
      if (fs.existsSync(fullRunner)) qgRunners.push(fullRunner);
    }
  }
  const seedCorpuses = [
    ...walkFiles(path.join(repoRoot, '.githooks'), ['pre-commit', 'pre-push', 'commit-msg', 'pre-auto-gc']),
    ...walkFiles(path.join(repoRoot, '.github', 'workflows'), ['.yml', '.yaml']),
    ...walkFiles(path.join(ccRoot, 'src'), ['.mjs']),
    ...walkFiles(path.join(ccRoot, 'scripts'), ['.mjs']),
    ...qgRunners,
  ].map((f) => stripSelfTestOnlyLines(f.endsWith('.mjs') ? stripComments(fs.readFileSync(f, 'utf8')) : fs.readFileSync(f, 'utf8')));

  const pkgScripts = [
    path.join(repoRoot, 'package.json'),
    path.join(ccRoot, 'package.json'),
    path.join(repoRoot, 'orchestrator', 'package.json'),
    path.join(repoRoot, 'desktop', 'package.json'),
  ].filter((f) => fs.existsSync(f)).map((f) => stripSelfTestOnlyLines(fs.readFileSync(f, 'utf8')));

  const seedCorpus = [...seedCorpuses, ...pkgScripts].join('\n');
  const rawScriptRoots = new Set([
    'df.ps1',
    'kb.ps1',
    'quality-gate.ps1',
    'install-control-center.ps1',
    'project-viewer.ps1',
    'studio-readiness.ps1',
    'df-mcp.ps1',
    'verify-no-shelfware.mjs',
  ]);

  const items = [];
  const checkGroup = (files, reach, subsystem) => {
    for (const f of files) {
      const rp = relPosix(repoRoot, f);
      const isLive = reach.has(f);
      items.push({ id: rp, subsystem, kind: 'module', status: isLive ? 'live' : 'unwired' });
    }
  };
  checkGroup(ccAll, ccReach, 'control-center');
  checkGroup(orchAll, orchReach, 'orchestrator');
  checkGroup(deskAll, deskReach, 'desktop');

  // Wire 1b: Directed BFS reachability graph for scripts/ (eliminates dead islands & self-test-only credit).
  const scriptRecords = scriptFiles.map((f) => {
    const rp = relPosix(repoRoot, f);
    const base = path.basename(f);
    const raw = fs.readFileSync(f, 'utf8');
    const stripped = stripSelfTestOnlyLines(f.endsWith('.mjs') ? stripComments(raw) : raw);
    return { f, rp, base, stripped };
  });
  const byBase = new Map();
  for (const rec of scriptRecords) {
    if (!byBase.has(rec.base)) byBase.set(rec.base, []);
    byBase.get(rec.base).push(rec);
  }
  const reachableScripts = new Set();
  const bfsQueue = [];
  for (const rec of scriptRecords) {
    if (rawScriptRoots.has(rec.base) || referencesScriptBase(seedCorpus, rec.base)) {
      if (!reachableScripts.has(rec.rp)) {
        reachableScripts.add(rec.rp);
        bfsQueue.push(rec);
      }
    }
  }
  while (bfsQueue.length > 0) {
    const cur = bfsQueue.pop();
    if (!cur.stripped) continue;
    for (const [base, recs] of byBase) {
      if (base === cur.base) continue;
      if (referencesScriptBase(cur.stripped, base)) {
        for (const target of recs) {
          if (!reachableScripts.has(target.rp)) {
            reachableScripts.add(target.rp);
            bfsQueue.push(target);
          }
        }
      }
    }
  }
  for (const rec of scriptRecords) {
    items.push({
      id: rec.rp,
      subsystem: 'scripts',
      kind: 'script',
      status: reachableScripts.has(rec.rp) ? 'live' : 'unwired',
    });
  }

  // Wire 2: UI data-action parity + inline-handler DOM contract scan
  const uiFiles = walkFiles(path.join(ccRoot, 'src', 'ui'), ['.mjs']);
  const uiText = uiFiles.map((f) => stripComments(fs.readFileSync(f, 'utf8'))).join('\n');
  for (const uf of uiFiles) {
    const rawUi = stripComments(fs.readFileSync(uf, 'utf8'));
    if (/\son(?:click|change|error|load)\s*=\s*["']/i.test(rawUi)) {
      const check = assertNoRawScriptOrHandler(rawUi);
      if (!check?.ok) {
        items.push({ id: `ui-inline-handler:${relPosix(repoRoot, uf)}`, subsystem: 'control-center-ui', kind: 'ui_action', status: 'unwired' });
      }
    }
  }
  const dataActions = new Set([...uiText.matchAll(/data-action=["']([^"']+)["']/g)].map((m) => m[1]));
  const deadUiActions = [];
  for (const act of [...dataActions].sort()) {
    if (act.includes('${')) continue;
    const stripped = uiText
      .replaceAll(`data-action="${act}"`, '')
      .replaceAll(`data-action='${act}'`, '');
    if (!stripped.includes(`'${act}'`) && !stripped.includes(`"${act}"`)) {
      deadUiActions.push(act);
      items.push({ id: `ui-action:${act}`, subsystem: 'control-center-ui', kind: 'ui_action', status: 'unwired' });
    }
  }

  // Wire 3: capabilities.json -> registered UI view parity
  const capsPath = path.join(ccRoot, 'capabilities.json');
  const caps = readJsonSafe(capsPath, null);
  const viewIds = new Set([...uiText.matchAll(/registerView\(\s*\{\s*id\s*:\s*['"]([a-z0-9-]+)['"]/g)].map((m) => m[1]));
  const missingViews = [];
  if (!caps || !Array.isArray(caps.modules)) {
    items.push({ id: 'capabilities:missing-or-invalid', subsystem: 'control-center-ui', kind: 'view_parity', status: 'unwired' });
  } else {
    for (const mod of caps.modules) {
      if (mod?.id && !viewIds.has(mod.id)) {
        missingViews.push(mod.id);
        items.push({ id: `ui-view-missing:${mod.id}`, subsystem: 'control-center-ui', kind: 'view_parity', status: 'unwired' });
      }
    }
  }

  // Wire 6: MCP tool <-> capabilities.json & UI/CLI parity
  const ccScriptsText = walkFiles(path.join(ccRoot, 'scripts'), ['.mjs'])
    .map((f) => stripComments(fs.readFileSync(f, 'utf8'))).join('\n');
  const registeredTools = extractRegisteredModuleTools(ccRoot);
  const documentedTools = new Set([
    ...((caps?.modules || []).flatMap((m) => (Array.isArray(m?.tools) ? m.tools : []))),
    ...(Array.isArray(caps?.modelOnlyTools) ? caps.modelOnlyTools : []),
  ]);
  const modelOnlyTools = new Set(Array.isArray(caps?.modelOnlyTools) ? caps.modelOnlyTools : []);
  const unwiredToolNames = new Set();
  if (caps && Array.isArray(caps.modules)) {
    for (const toolName of registeredTools) {
      if (!documentedTools.has(toolName)) {
        unwiredToolNames.add(toolName);
        items.push({ id: `tool-undocumented:${toolName}`, subsystem: 'control-center-tools', kind: 'tool_parity', status: 'unwired' });
      }
      if (!modelOnlyTools.has(toolName)) {
        const usedInUiOrCli = uiText.includes(toolName) || ccScriptsText.includes(toolName);
        if (!usedInUiOrCli) {
          unwiredToolNames.add(toolName);
          items.push({ id: `tool-unwired:${toolName}`, subsystem: 'control-center-tools', kind: 'tool_parity', status: 'unwired' });
        }
      }
    }
  }
  const unwiredTools = unwiredToolNames.size;

  // Wire 4: installer ships control-center/src
  const installerPath = path.join(repoRoot, 'scripts', 'install-control-center.ps1');
  let installerShipsSrc = false;
  if (fs.existsSync(installerPath)) {
    const inst = fs.readFileSync(installerPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    installerShipsSrc = (
      /^\s*['"]src['"]\s*,?\s*$/m.test(inst) && /\bCopy-Item\b/i.test(inst)
    ) || /(?:Copy-Item|Join-Path)[^\r\n]*['"]src['"]/.test(inst) || inst.includes('control-center/src');
  }
  if (!installerShipsSrc) {
    items.push({ id: 'installer:missing-cc-src', subsystem: 'installer', kind: 'installer', status: 'unwired' });
  }

  // Wire 8: Semantic export-call wiring (catches import-only & typeof-only theatre wiring)
  const semanticFiles = [
    ...ccAll.filter((f) => ccReach.has(f)),
    ...walkFiles(path.join(ccRoot, 'scripts'), ['.mjs']),
    ...deskAll.filter((f) => deskReach.has(f)),
  ];
  const strippedSemanticMap = new Map();
  for (const f of semanticFiles) {
    strippedSemanticMap.set(f, stripImportAndTypeofLines(fs.readFileSync(f, 'utf8')));
  }
  const ccCoreDir = path.join(ccRoot, 'src', 'core');
  const coreReachableFiles = ccAll.filter((f) => ccReach.has(f) && f.startsWith(ccCoreDir + path.sep));
  const testFilesForGraph = [
    ...walkFiles(path.join(ccRoot, 'test'), ['.mjs']),
    ...walkFiles(path.join(repoRoot, 'desktop', 'test'), ['.mjs']),
    ...walkFiles(path.join(repoRoot, 'orchestrator', 'test'), ['.mjs']),
  ];
  const exportGraph = buildEsmExportGraph({
    repoRoot,
    targetFiles: coreReachableFiles,
    prodFiles: semanticFiles,
    testFiles: testFilesForGraph,
  });
  let semanticUnwired = 0;
  for (const cf of coreReachableFiles) {
    const syms = exportGraph.targetExportsByFile.get(path.resolve(cf)) || [];
    if (syms.length === 0) continue;
    const relCf = relPosix(repoRoot, cf);
    const hasLiveOrTestedSym = syms.some((sym) => (
      exportGraph.prodUsed.some((x) => x.file === relCf && x.symbol === sym)
      || exportGraph.testOnlyInternal.some((x) => x.file === relCf && x.symbol === sym)
      || exportGraph.testOnlyUnreferenced.some((x) => x.file === relCf && x.symbol === sym)
    ));
    if (!hasLiveOrTestedSym) {
      semanticUnwired += 1;
      items.push({
        id: `semantic-unwired:${relCf}`,
        subsystem: 'control-center',
        kind: 'semantic_wiring',
        status: 'unwired',
      });
    }
  }
  const unusedExportsCount = exportGraph.trulyDead.length;
  const trulyDeadExportsCount = exportGraph.trulyDead.length;
  const testOnlyUnreferencedExportsCount = exportGraph.testOnlyUnreferenced.length;
  const testOnlyInternalExportsCount = exportGraph.testOnlyInternal.length;
  const prodImportCoveragePct = exportGraph.prodImportCoveragePct;
  const coreExportCoveragePct = exportGraph.coreExportCoveragePct;
  // Expand dead-import checks across orchestrator/src and desktop/src as well.
  const extraDeadImportDirs = [
    { files: orchAll.filter((f) => orchReach.has(f)), subsystem: 'orchestrator' },
    { files: deskAll.filter((f) => deskReach.has(f)), subsystem: 'desktop' },
  ];
  for (const group of extraDeadImportDirs) {
    for (const ef of group.files) {
      const raw = stripComments(fs.readFileSync(ef, 'utf8'));
      const body = stripImportAndTypeofLines(raw);
      for (const m of raw.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]\.\.?\/[^'"]+['"]/g)) {
        for (const part of m[1].split(',')) {
          const clean = part.trim();
          if (!clean) continue;
          const asParts = clean.split(/\s+as\s+/);
          const localName = (asParts[1] || asParts[0]).trim();
          if (!localName) continue;
          const re = new RegExp(`\\b${escapeRegex(localName)}\\b`);
          if (!re.test(body)) {
            semanticUnwired += 1;
            items.push({
              id: `dead-import:${relPosix(repoRoot, ef)}:${localName}`,
              subsystem: group.subsystem,
              kind: 'semantic_wiring',
              status: 'unwired',
            });
          }
        }
      }
    }
  }
  const ccServerDir = path.join(ccRoot, 'src', 'server');
  const ccModulesDir = path.join(ccRoot, 'src', 'modules');
  for (const cf of ccAll) {
    if (!ccReach.has(cf)) continue;
    if (!cf.startsWith(ccServerDir + path.sep) && !cf.startsWith(ccModulesDir + path.sep)) continue;
    const raw = stripComments(fs.readFileSync(cf, 'utf8'));
    const body = strippedSemanticMap.get(cf) ?? stripImportAndTypeofLines(raw);
    for (const m of raw.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"](?:[^'"]*\/)?core\/[^'"]+['"]/g)) {
      for (const part of m[1].split(',')) {
        const clean = part.trim();
        if (!clean) continue;
        const asParts = clean.split(/\s+as\s+/);
        const localName = (asParts[1] || asParts[0]).trim();
        if (!localName) continue;
        const re = new RegExp(`\\b${escapeRegex(localName)}\\b`);
        if (!re.test(body)) {
          semanticUnwired += 1;
          items.push({
            id: `dead-import:${relPosix(repoRoot, cf)}:${localName}`,
            subsystem: 'control-center',
            kind: 'semantic_wiring',
            status: 'unwired',
          });
        }
      }
    }
  }

  // Wire 5 & Wire 7: Ratchet baseline (ZERO control-center/src or control-center-tools allowed + strict maxAllowedUnwired ceiling!)
  const baseline = baselinePath ? readJsonSafe(baselinePath, null) : { allowedUnwired: [], maxAllowedUnwired: 0 };
  const allowedRaw = Array.isArray(baseline?.allowedUnwired) ? baseline.allowedUnwired : [];
  const allowedList = allowedRaw
    .map((x) => (typeof x === 'string' ? x : x?.id))
    .filter(Boolean);
  const isForbiddenBaselineId = (id) => (
    id.startsWith('control-center/src/')
    || id.startsWith('tool-unwired:')
    || id.startsWith('tool-undocumented:')
    || id.startsWith('ui-action:')
    || id.startsWith('ui-view-missing:')
    || id.startsWith('semantic-unwired:')
    || id.startsWith('dead-import:')
  );
  const forbiddenBaselineEntries = allowedList.filter(isForbiddenBaselineId);
  const allowedSet = new Set(allowedList.filter((id) => !isForbiddenBaselineId(id)));

  const unwiredAll = items.filter((it) => it.status === 'unwired');
  const sleeping = [];
  const regressions = [];
  if (baselinePath) {
    const ceiling = baseline?.maxAllowedUnwired;
    if (!Number.isInteger(ceiling) || ceiling < 0) {
      regressions.push({ id: 'baseline-ceiling-missing', subsystem: 'baseline', kind: 'baseline_policy', status: 'unwired' });
    } else if (allowedList.length > ceiling) {
      regressions.push({ id: `baseline-ceiling-exceeded:${allowedList.length}>${ceiling}`, subsystem: 'baseline', kind: 'baseline_policy', status: 'unwired' });
    }
    if (Number.isInteger(baseline?.maxAllowedTrulyDeadExports) && trulyDeadExportsCount > baseline.maxAllowedTrulyDeadExports) {
      regressions.push({
        id: `truly-dead-exports-exceeded:${trulyDeadExportsCount}>${baseline.maxAllowedTrulyDeadExports}`,
        subsystem: 'control-center',
        kind: 'semantic_wiring',
        status: 'unwired',
      });
    }
    if (Number.isInteger(baseline?.maxAllowedTestOnlyUnreferencedExports) && testOnlyUnreferencedExportsCount > baseline.maxAllowedTestOnlyUnreferencedExports) {
      regressions.push({
        id: `test-only-unreferenced-exports-exceeded:${testOnlyUnreferencedExportsCount}>${baseline.maxAllowedTestOnlyUnreferencedExports}`,
        subsystem: 'control-center',
        kind: 'semantic_wiring',
        status: 'unwired',
      });
    }
  }
  for (const id of forbiddenBaselineEntries) {
    regressions.push({ id: `baseline-forbidden:${id}`, subsystem: 'control-center', kind: 'baseline_policy', status: 'unwired' });
  }
  for (const it of unwiredAll) {
    if (allowedSet.has(it.id)) sleeping.push(it);
    else regressions.push(it);
  }
  const liveIds = new Set(items.filter((it) => it.status === 'live').map((it) => it.id));
  const ratchetSuggestions = [...allowedSet].filter((id) => liveIds.has(id) || !items.some((x) => x.id === id));

  const bySubsystem = {};
  for (const it of items) {
    if (!bySubsystem[it.subsystem]) bySubsystem[it.subsystem] = { live: 0, sleeping: 0, unwired: 0 };
    if (it.status === 'live') bySubsystem[it.subsystem].live += 1;
    else if (allowedSet.has(it.id)) bySubsystem[it.subsystem].sleeping += 1;
    else bySubsystem[it.subsystem].unwired += 1;
  }

  return {
    schema: 'no-shelfware-audit/v1',
    repoRoot,
    status: regressions.length === 0 ? 'pass' : 'fail',
    totals: {
      scanned: items.length,
      live: items.filter((x) => x.status === 'live').length,
      sleeping: sleeping.length,
      unwired: regressions.length,
      deadUiActions: deadUiActions.length,
      missingViews: missingViews.length,
      unwiredTools,
      semanticUnwired,
      unusedExportsCount,
      trulyDeadExportsCount,
      testOnlyUnreferencedExportsCount,
      testOnlyInternalExportsCount,
      prodImportCoveragePct,
      coreExportCoveragePct,
      installerShipsSrc,
    },
    bySubsystem,
    regressions,
    sleeping,
    ratchetSuggestions,
    unusedExports: exportGraph.trulyDead.slice(0, 100),
    testOnlyUnreferencedExports: exportGraph.testOnlyUnreferenced.slice(0, 100),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`NO-SHELFWARE=ERROR (${err?.message || err})`);
    process.exit(2);
  }
  const report = scanNoShelfware(opts.repoRoot, opts.baseline);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const tag = report.status === 'pass' ? 'PASS' : 'FAIL';
    console.log(`NO-SHELFWARE=${tag} (mode=${opts.mode}; scanned=${report.totals.scanned}; live=${report.totals.live}; sleeping=${report.totals.sleeping}; unwired=${report.totals.unwired}; deadUiActions=${report.totals.deadUiActions}; unwiredTools=${report.totals.unwiredTools}; semanticUnwired=${report.totals.semanticUnwired}; ratchetSuggestions=${report.ratchetSuggestions.length})`);
    for (const r of report.regressions.slice(0, 20)) {
      const label = r.kind === 'ui_action'
        ? 'DEAD_UI_ACTION_DETECTED'
        : (r.kind === 'tool_parity' ? 'UNWIRED_TOOL_DETECTED' : 'ORPHAN_MODULE_DETECTED');
      console.log(`  [${label}] ${r.id}`);
    }
  }
  if (opts.mode === 'block' && report.status !== 'pass') {
    process.exit(1);
  }
}
