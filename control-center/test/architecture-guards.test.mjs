import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createControlCenterContext } from '../src/server/mcp-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CC_ROOT = path.resolve(HERE, '..');
const SRC_ROOT = path.join(CC_ROOT, 'src');

async function walkMjsFiles(dir) {
  const out = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await walkMjsFiles(full));
    else if (e.isFile() && e.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const rel = (p) => path.relative(SRC_ROOT, p).replace(/\\/g, '/');

test('Guard 1: only approved gateway stores may import node:sqlite', async () => {
  const allowed = new Set([
    'core/todo-store.mjs',
    'core/arbiter-bridge.mjs',
    'core/code-graph-store.mjs',
    'core/improvement-journal-store.mjs',
    'core/commercial-ideas-store.mjs',
    'core/execution-intent-store.mjs',
    'core/adapters/ide-cursor.mjs',
    'core/adapters/ide-providers.mjs',
    'core/auto-calibrate-telemetry.mjs',
    'core/cache-engine.mjs',
    'core/llm-circuit-breaker-store.mjs',
    'core/platform-adapters.mjs',
    'core/telemetry-collector.mjs',
    'core/token-craft-telemetry.mjs',
  ]);
  const files = await walkMjsFiles(SRC_ROOT);
  const offenders = [];
  for (const f of files) {
    const src = await fs.readFile(f, 'utf8');
    if (/\bfrom\s+['"]node:sqlite['"]|import\(\s*['"]node:sqlite['"]\s*\)/.test(src) && !allowed.has(rel(f))) {
      offenders.push(rel(f));
    }
  }
  assert.deepEqual(offenders, [], `Unauthorized node:sqlite imports: ${offenders.join(', ')}`);
});

test('Guard 2: browser UI modules must never import node:* built-ins', async () => {
  const uiFiles = await walkMjsFiles(path.join(SRC_ROOT, 'ui'));
  const offenders = [];
  for (const f of uiFiles) {
    const src = await fs.readFile(f, 'utf8');
    if (/\bfrom\s+['"]node:[^'"]+['"]|import\(\s*['"]node:[^'"]+['"]\s*\)/.test(src)) {
      offenders.push(rel(f));
    }
  }
  assert.deepEqual(offenders, [], `Node built-in leaked into UI layer: ${offenders.join(', ')}`);
});

test('Guard 3: Control Center modules spawning git must sanitize GIT_* env vars', async () => {
  const files = await walkMjsFiles(SRC_ROOT);
  const offenders = [];
  for (const f of files) {
    const r = rel(f);
    const src = await fs.readFile(f, 'utf8');
    const spawnsGit = /(?:execFile|execFileSync|spawn|spawnSync)\s*\(\s*['"]git['"]/.test(src);
    if (!spawnsGit) continue;
    const sanitizes = /cleanGitEnv|startsWith\(['"]GIT_['"]\)|GIT_DIR/.test(src);
    if (!sanitizes) offenders.push(r);
  }
  assert.deepEqual(offenders, [], `Git spawn without GIT_* sanitization: ${offenders.join(', ')}`);
});

test('Guard 4: every registered MCP tool has 100% explicit auth classification', () => {
  const ctx = createControlCenterContext({
    pluginRoot: CC_ROOT,
    v2Root: CC_ROOT,
    devFolderRoot: CC_ROOT,
    dataDir: CC_ROOT,
  });
  const report = ctx.registry.getAuthCoverageReport();
  assert.equal(report.coveragePct, 100);
  assert.deepEqual(report.unclassifiedTools, []);
});

test('Guard 5: mcp-server.mjs keeps recoverable guidance free of isError: true', async () => {
  const src = await fs.readFile(path.join(SRC_ROOT, 'server', 'mcp-server.mjs'), 'utf8');
  assert.match(src, /result\?\.recoverable\s*&&\s*result\?\.guidance/);
  const okReturnBlock = src.slice(src.indexOf('result?.recoverable'), src.indexOf('UNKNOWN_TOOL'));
  assert.equal(okReturnBlock.includes('isError: true'), false);
});

test('Guard 6: repository passes 7-wire No-Shelfware v2 gate with zero unwired control-center modules or tools', () => {
  const repoRoot = process.env.DF_CONTROL_V2_ROOT ? path.resolve(process.env.DF_CONTROL_V2_ROOT) : path.resolve(CC_ROOT, '..');
  const script = path.join(repoRoot, 'scripts', 'verify-no-shelfware.mjs');
  const baseline = path.join(repoRoot, 'config', 'shelfware-baseline.json');
  const raw = execFileSync(process.execPath, [script, '--repo-root', repoRoot, '--baseline', baseline, '--mode', 'block', '--json'], { encoding: 'utf8' });
  const report = JSON.parse(raw);
  assert.equal(report.status, 'pass');
  assert.equal(report.totals.unwired, 0);
  assert.equal(report.totals.deadUiActions, 0);
  assert.equal(report.totals.unwiredTools, 0);
  assert.equal(report.bySubsystem['control-center']?.unwired ?? 0, 0);
  assert.equal(report.bySubsystem['control-center']?.sleeping ?? 0, 0);
  assert.equal(report.bySubsystem['control-center-tools']?.unwired ?? 0, 0);
});
