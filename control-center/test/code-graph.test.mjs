import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  detectLanguage,
  extractFileGraph,
  renderNumberedSnippet,
  stripCommentsAndStringsPreserveOffsets,
} from '../src/core/code-graph-parser.mjs';
import { openCodeGraphStore } from '../src/core/code-graph-store.mjs';
import { createWalValve } from '../src/core/sqlite-wal-valve.mjs';
import { TodoStore } from '../src/core/todo-store.mjs';
import { BUILTIN_TOOL_AUTH_MANIFEST } from '../src/core/tool-auth-policy.mjs';
import { createModuleRegistry } from '../src/modules/registry.mjs';
import { createSpecStudioModule } from '../src/modules/spec-studio.mjs';
import { renderCodeGraphPanel } from '../src/ui/views/code-graph-panel.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '../..');
const { assertAriaValid, assertNoRawScriptOrHandler } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'dom-contract.mjs')).href
);

test('T-535: SQLite WAL valve triggers PASSIVE at softCap, TRUNCATE + backpressure at hardCap, and wires TodoStore', async (t) => {
  const execLog = [];
  let fakeWalBytes = 0;
  const fakeDb = { exec: (sql) => execLog.push(sql) };
  const valve = createWalValve({
    db: fakeDb,
    dbPath: 'fake.sqlite',
    softCapBytes: 1000,
    hardCapBytes: 2000,
    statSyncFn: () => ({ size: fakeWalBytes }),
  });
  assert.ok(execLog.includes('PRAGMA journal_mode = WAL;'));
  assert.ok(execLog.includes('PRAGMA wal_autocheckpoint = 0;'));

  fakeWalBytes = 500;
  assert.equal(valve.maybeCheckpoint().mode, 'NONE');

  fakeWalBytes = 1200;
  const p = valve.maybeCheckpoint();
  assert.equal(p.mode, 'PASSIVE');
  assert.equal(p.backpressure, false);

  fakeWalBytes = 2500;
  const tr = valve.maybeCheckpoint();
  assert.equal(tr.mode, 'TRUNCATE');
  assert.equal(tr.backpressure, true);
  assert.equal(tr.stats.backpressureEvents, 1);
  assert.equal(tr.stats.passiveCheckpoints, 1);
  assert.equal(tr.stats.truncateCheckpoints, 1);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-todo-wal-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));
  const todo = new TodoStore({ dbPath: path.join(tmpDir, 'todo.sqlite') });
  try {
    assert.ok(todo.walValve);
    const st = todo.walValve.getStats();
    assert.equal(st.softCapBytes, 16 * 1024 * 1024);
    assert.equal(st.hardCapBytes, 32 * 1024 * 1024);
  } finally {
    todo.close();
  }
});

test('T-535: pure parser extracts JS/TS/Py/PS1/SQL symbols, ignores comments/strings, and detects dynamic boundaries', () => {
  assert.equal(detectLanguage('a/b.mjs'), 'js');
  assert.equal(detectLanguage('a/b.py'), 'py');
  assert.equal(detectLanguage('a/b.ps1'), 'ps1');
  assert.equal(detectLanguage('a/b.sql'), 'sql');

  const jsSrc = [
    '// function fakeComment() { fakeCall(); }',
    'export function processOrder(order) {',
    '  const label = "doNotCallMe()";',
    '  validateOrder(order);',
    '  return handlers[order.type](order);',
    '}',
  ].join('\n');
  const clean = stripCommentsAndStringsPreserveOffsets(jsSrc, 'js');
  assert.equal(clean.split('\n').length, jsSrc.split('\n').length);
  assert.equal(clean.includes('fakeComment'), false);
  assert.equal(clean.includes('doNotCallMe'), false);

  const g = extractFileGraph('src/orders.mjs', jsSrc);
  assert.equal(g.symbols.length, 1);
  assert.equal(g.symbols[0].name, 'processOrder');
  assert.equal(g.symbols[0].exported, true);
  assert.ok(g.calls.some((c) => c.calleeName === 'validateOrder'));
  assert.equal(g.calls.some((c) => c.calleeName === 'doNotCallMe'), false);
  assert.ok(g.dynamicBoundaries.some((b) => b.form === 'bracket-dispatch'));

  const pyG = extractFileGraph('app.py', 'def run_job(x):\n    return helper_fn(x)\n');
  assert.equal(pyG.symbols[0].name, 'run_job');
  assert.ok(pyG.calls.some((c) => c.calleeName === 'helper_fn'));

  const psG = extractFileGraph('mod.ps1', 'function Invoke-Thing {\n  Build-Result\n}\n');
  assert.equal(psG.symbols[0].name, 'Invoke-Thing');
  assert.ok(psG.calls.some((c) => c.calleeName === 'Build-Result'));

  const sqlG = extractFileGraph('schema.sql', 'CREATE TABLE IF NOT EXISTS nodes (id TEXT);\n');
  assert.equal(sqlG.symbols[0].name, 'nodes');

  const snip = renderNumberedSnippet(jsSrc, 2, 4);
  assert.ok(snip.includes('L2: export function processOrder(order) {'));
  assert.ok(snip.includes('L4:   validateOrder(order);'));
});

test('T-535: code graph store indexes incrementally, auto-resolves unresolved_refs, and explores blast radius', async (t) => {
  const projDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cg-proj-'));
  t.after(() => fs.rm(projDir, { recursive: true, force: true }));
  await fs.mkdir(path.join(projDir, 'src'), { recursive: true });

  // Before indexing: recoverable guidance without throwing
  const s0 = openCodeGraphStore(projDir);
  try {
    const empty = s0.explore({ query: 'alpha' });
    assert.equal(empty.ok, false);
    assert.equal(empty.recoverable, true);
    assert.equal(empty.code, 'CODE_GRAPH_NOT_INDEXED');
  } finally {
    s0.close();
  }

  // Write initial caller referencing a symbol that does not exist yet
  await fs.writeFile(
    path.join(projDir, 'src', 'entry.mjs'),
    'export function entryFlow(x) {\n  return middleStep(x);\n}\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(projDir, 'src', 'middle.mjs'),
    'export function middleStep(x) {\n  return lateHelper(x);\n}\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(projDir, 'src', 'temp.mjs'),
    'export function goneSoon() { return 1; }\n',
    'utf8',
  );

  const s1 = openCodeGraphStore(projDir);
  try {
    const r1 = s1.indexProject();
    assert.equal(r1.ok, true);
    assert.equal(r1.indexedFiles, 3);
    assert.equal(r1.stats.unresolved, 1);

    // Second run with no changes skips everything
    const r2 = s1.indexProject();
    assert.equal(r2.indexedFiles, 0);
    assert.equal(r2.skippedUnchanged, 3);

    // Add missing exported symbol lateHelper + delete temp.mjs
    await fs.writeFile(
      path.join(projDir, 'src', 'late.mjs'),
      'export function lateHelper(v) {\n  return v + 1;\n}\n',
      'utf8',
    );
    await fs.rm(path.join(projDir, 'src', 'temp.mjs'));

    const r3 = s1.indexProject();
    assert.equal(r3.indexedFiles, 1);
    assert.equal(r3.removedFiles, 1);
    assert.equal(r3.reResolved, 1);
    assert.equal(r3.stats.unresolved, 0);
    assert.equal(r3.stats.resolvedLater, 1);

    // 1-round-trip explore with blast radius through middleStep -> entryFlow
    const ex = s1.explore({ query: 'lateHelper', maxDepth: 3 });
    assert.equal(ex.ok, true);
    assert.equal(ex.matchCount, 1);
    assert.ok(ex.results[0].snippet.includes('L1: export function lateHelper'));
    assert.equal(ex.blastRadius.impactedNodeCount, 2);
    assert.ok(ex.blastRadius.impactedFiles.includes('src/middle.mjs'));
    assert.ok(ex.blastRadius.impactedFiles.includes('src/entry.mjs'));
  } finally {
    s1.close();
  }
});

test('T-535: df_code_explore enforces Default-Deny auth and UI panel passes ARIA/XSS checks', async (t) => {
  const fn = BUILTIN_TOOL_AUTH_MANIFEST.df_code_explore;
  assert.equal(fn({ action: 'explore' }), 'public-read');
  assert.equal(fn({ action: 'stats' }), 'public-read');
  assert.equal(fn({ action: 'index' }), 'authenticated-write');
  assert.equal(fn({ action: 'checkpoint_wal' }), 'authenticated-write');

  const projDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-cg-mcp-'));
  t.after(() => fs.rm(projDir, { recursive: true, force: true }));
  await fs.writeFile(path.join(projDir, 'demo.mjs'), 'export function demoFn() { return 42; }\n', 'utf8');

  const mod = createSpecStudioModule();
  const reg = createModuleRegistry([mod]);
  const ctx = {
    roots: { v2Root: projDir, devFolderRoot: projDir, pluginRoot: projDir, dataDir: projDir },
    sessionToken: 'test-session-cg',
    store: { getConfig: () => ({ activeWorkspacePath: projDir }), appendOperatorAudit: async () => {} },
  };
  await assert.rejects(() => reg.invokeTool('df_code_explore', { action: 'index' }, ctx), /WRITE_ACTION_UNAUTHORIZED/);
  const idx = await reg.invokeTool('df_code_explore', { action: 'index', _appToken: ctx.sessionToken }, ctx);
  assert.equal(idx.ok, true);
  const ex = await reg.invokeTool('df_code_explore', { action: 'explore', query: 'demoFn' }, ctx);
  assert.equal(ex.ok, true);
  assert.equal(ex.matchCount, 1);

  const xss = '<script>alert(1)</script>';
  const html = renderCodeGraphPanel({
    codeGraph: {
      query: 'demoFn',
      stats: ex.stats,
      lastResult: {
        ...ex,
        results: [{ ...ex.results[0], name: `demoFn ${xss}`, snippet: `L1: ${xss}` }],
      },
    },
  });
  assertNoRawScriptOrHandler(html, 'code-graph-panel');
  assertAriaValid(html, 'code-graph-panel');
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('style='), false);
});

test('T-558: partial walks retain files and literal wildcard paths isolate edges', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-t558-g-'));
  const { default: cp } = await import('node:child_process');
  const { syncBuiltinESMExports } = await import('node:module');
  t.mock.method(cp, 'execFileSync', (_, args) => {
    if (args.includes('symbolic-ref')) throw new Error('detached');
    if (args.includes('--show-toplevel')) return dir;
    return args.includes('--git-common-dir') ? '.git' : 'abcdef0';
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const store = openCodeGraphStore(dir);
  try {
    const source = 'export function first() {\n  return second();\n}\nfunction second() { return 1; }';
    for (const name of ['a_%.mjs', 'abc.mjs']) await fs.writeFile(path.join(dir, name), source);
    assert.equal(store.indexProject().stats.edges, 2);
    const partial = store.indexProject({ maxFiles: 1 });
    assert.equal(partial.walkComplete, false);
    assert.equal(partial.stats.files, 2);
    await fs.unlink(path.join(dir, 'a_%.mjs'));
    const sync = (await import('node:fs')).default;
    const fail = t.mock.method(sync, 'readdirSync', () => { throw new Error('unreadable'); });
    assert.equal(store.indexProject().removedFiles, 0);
    fail.mock.restore();
    const full = store.indexProject();
    assert.equal(full.removedFiles, 1);
    assert.equal(full.stats.edges, 1);
  } finally {
    store.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('T-558: WAL valve exposes busy and page counts', () => {
  const db = { prepare: () => ({ get: () => ({ busy: 1, log: 7, checkpointed: 3 }) }) };
  const result = createWalValve({ db }).maybeCheckpoint({ force: true });
  assert.deepEqual([result.checkpointBusy, result.logPages, result.checkpointedPages], [true, 7, 3]);
});
