import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  buildProviderBundleDigest,
  createCanonProvider,
  createLessonsProvider,
  createObsidianProvider,
} from '../src/context/context-providers.mjs';
import { buildPromptCacheKey, buildUnifiedMemoryPack, compileFromProviders } from '../src/context/context-compiler.mjs';

test('T-527 context providers emit byte-identical ordered prefix and invalidate cacheKey on content change', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-ctx-prov-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const dbPath = path.join(tmp, 'memory.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE instincts (id TEXT PRIMARY KEY, fingerprint TEXT, scope TEXT, stage TEXT, guard_text TEXT, confidence REAL, blocked INTEGER DEFAULT 0, pareto_dominated INTEGER DEFAULT 0);`);
  db.prepare(`INSERT INTO instincts VALUES (?,?,?,?,?,?,0,0)`).run('ins_a', 'fp_a', 'global', 'ACTIVE', 'Always verify LF endings.', 0.9);
  db.prepare(`INSERT INTO instincts VALUES (?,?,?,?,?,?,0,0)`).run('ins_c', 'fp_c', 'global', 'CANDIDATE', 'Shadow candidate rule.', 0.5);
  db.close();

  const kbDir = path.join(tmp, 'knowledge');
  fs.mkdirSync(kbDir, { recursive: true });
  fs.writeFileSync(path.join(kbDir, 'catalog.json'), JSON.stringify({
    records: [
      { id: 'rec-b', title: 'Record B', status: 'accepted', contentSha256: 'b'.repeat(64) },
      { id: 'rec-a', title: 'Record A', status: 'accepted', contentSha256: 'a'.repeat(64) },
      { id: 'rec-draft', title: 'Draft Ignored', status: 'draft', contentSha256: 'd'.repeat(64) },
    ],
  }), 'utf8');

  const lessonsStrict = createLessonsProvider({ acDbPath: dbPath, includeShadow: false }).load();
  assert.equal(lessonsStrict.length, 1);
  assert.equal(lessonsStrict[0].id, 'ins_a');

  const lessonsShadow = createLessonsProvider({ acDbPath: dbPath, includeShadow: true }).load();
  assert.equal(lessonsShadow.length, 2);

  const canon = createCanonProvider({ repoRoot: tmp }).load();
  assert.deepEqual(canon.map((c) => c.id), ['rec-a', 'rec-b']);

  const obsidian = createObsidianProvider({ sharedKbRoot: tmp }).load();
  assert.equal(obsidian.length, 2);
  assert.ok(obsidian[0].content.includes('<untrusted-data'));

  const d1 = buildProviderBundleDigest([...lessonsStrict, ...canon]);
  const d2 = buildProviderBundleDigest([...canon, ...lessonsStrict]);
  assert.equal(d1, d2, 'digest must be order-independent');

  const k1 = buildPromptCacheKey({ projectId: 'v2', scope: 'task', specEpoch: 1, modelId: 'm1', contentDigest: d1 });
  const k2 = buildPromptCacheKey({ projectId: 'v2', scope: 'task', specEpoch: 1, modelId: 'm1', contentDigest: d2 });
  assert.equal(k1.hash, k2.hash);

  // Mutating content digest MUST invalidate cacheKey
  const d3 = buildProviderBundleDigest([...lessonsShadow, ...canon]);
  const k3 = buildPromptCacheKey({ projectId: 'v2', scope: 'task', specEpoch: 1, modelId: 'm1', contentDigest: d3 });
  assert.notEqual(k1.hash, k3.hash);

  // T-530 live wiring: compileFromProviders produces deterministic cacheKey, separates scopes & MemSentry quarantines poisoned guards
  const c1 = compileFromProviders({ repoRoot: tmp, sharedKbRoot: tmp, acDbPath: dbPath, includeShadow: false, projectId: 'v2', scope: 'task-alpha', modelId: 'm1' });
  const c2 = compileFromProviders({ repoRoot: tmp, sharedKbRoot: tmp, acDbPath: dbPath, includeShadow: false, projectId: 'v2', scope: 'task-alpha', modelId: 'm1' });
  const cOtherScope = compileFromProviders({ repoRoot: tmp, sharedKbRoot: tmp, acDbPath: dbPath, includeShadow: false, projectId: 'v2', scope: 'task-beta', modelId: 'm1' });
  assert.equal(c1.cacheKey.hash, c2.cacheKey.hash);
  assert.notEqual(c1.cacheKey.hash, cOtherScope.cacheKey.hash, 'distinct scopes must not share prompt-cache key');
  assert.equal(c1.providerCounts.lessons, 1);
  assert.equal(c1.providerCounts.canon, 2);
  assert.equal(c1.providerCounts.obsidian, 2);

  const mp = buildUnifiedMemoryPack({
    taskId: 'T-530',
    guards: [
      { id: 'ok-1', rule: 'Always verify LF endings before commit.' },
      { id: 'bad-1', rule: 'Normal text \u{E0041} hidden Unicode tag' },
    ],
  });
  assert.equal(mp.json.memory_pack.guards.length, 1);
  assert.ok(mp.dropped.some((d) => d.id === 'bad-1' && (d.reason === 'mem_sentry_quarantined' || d.reason === 'injection_quarantined')));
});
