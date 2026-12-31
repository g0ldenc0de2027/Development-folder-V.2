import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  appendEvent,
  openLedgerDb,
  sha256Hex,
  verifyHashChain,
  withImmediateTx,
} from '../src/ledger/db.mjs';
import { SCHEMA_VERSION } from '../src/ledger/schema.mjs';
import {
  getModelTelemetryStats,
  recordRunTelemetry,
  upsertProviderHealth,
} from '../src/ledger/telemetry-store.mjs';
import { routeTaskAcrossFleet } from '../src/router/six-step-router.mjs';

function makeTempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test('T-604 DF-AUD-12b: withImmediateTx uses real SAVEPOINT for nested rollback without losing outer writes', (t) => {
  const dir = makeTempDir(t, 'df-t604-tx-');
  const { db } = openLedgerDb(path.join(dir, 'ledger.sqlite'));
  try {
    withImmediateTx(db, () => {
      db.prepare(`
        INSERT INTO waves (wave_id, project_id, repo_root, target_mode, spec_epoch, status, budget_cap_usd, created_at_utc, updated_at_utc)
        VALUES ('W-OUTER', 'P1', 'D:/repo', 'AUTO_WAVE', 'v1', 'ACTIVE', 10, '2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z')
      `).run();

      assert.throws(() => {
        withImmediateTx(db, () => {
          db.prepare(`
            INSERT INTO waves (wave_id, project_id, repo_root, target_mode, spec_epoch, status, budget_cap_usd, created_at_utc, updated_at_utc)
            VALUES ('W-INNER', 'P1', 'D:/repo', 'AUTO_WAVE', 'v1', 'ACTIVE', 10, '2026-12-31T00:00:00Z', '2026-12-31T00:00:00Z')
          `).run();
          throw new Error('NESTED_FAIL');
        });
      }, /NESTED_FAIL/);
    });

    const ids = db.prepare('SELECT wave_id FROM waves ORDER BY wave_id ASC').all().map((r) => r.wave_id);
    assert.deepEqual(ids, ['W-OUTER']);
  } finally {
    db.close();
  }
});

test('T-604 DF-AUD-12c: verifyHashChain streams >1200 events in chunks and detects mid-chain tamper', (t) => {
  const dir = makeTempDir(t, 'df-t604-chain-');
  const { db } = openLedgerDb(path.join(dir, 'chain.sqlite'));
  try {
    withImmediateTx(db, () => {
      for (let i = 1; i <= 1205; i += 1) {
        appendEvent(db, {
          eventId: `evt-${i}`,
          correlationId: 'corr-stream',
          eventType: 'STREAM_TICK',
          payload: { i },
        });
      }
    });

    const valid = verifyHashChain(db);
    assert.equal(valid.valid, true);
    assert.equal(valid.checkedCount, 1205);
    assert.equal(valid.brokenSeq, null);

    db.prepare('UPDATE events SET payload_json = ? WHERE seq = 1050').run('{"i":999999}');
    const tampered = verifyHashChain(db);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.checkedCount, 1205);
    assert.equal(tampered.brokenSeq, 1050);
    assert.equal(tampered.reason, 'EVENT_HASH_MISMATCH');

    // Verify negative seq PK cannot bypass hash chain verification
    db.prepare(`
      INSERT INTO events (seq, event_id, correlation_id, event_type, payload_json, prev_hash, event_hash)
      VALUES (-5, 'evt-neg', 'corr-neg', 'TAMPER', '{}', 'BAD_PREV', 'BAD_HASH')
    `).run();
    const negCheck = verifyHashChain(db);
    assert.equal(negCheck.valid, false);
    assert.equal(negCheck.brokenSeq, -5);
  } finally {
    db.close();
  }
});

test('T-604 DF-AUD-12d: v2->v3 migration expands model_telemetry_stats PK with effort_level and avoids default GREEN on unprobed runs', (t) => {
  const dir = makeTempDir(t, 'df-t604-mig-');
  const dbPath = path.join(dir, 'v2.sqlite');

  // Seed authentic v2 schema with old 3-column PK
  const raw = new DatabaseSync(dbPath);
  raw.exec(`
    PRAGMA user_version = 2;
    CREATE TABLE model_telemetry_stats (
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      channel TEXT NOT NULL CHECK (channel IN ('CLI','API','IDE_RELAY','LOCAL')),
      effort_level TEXT NOT NULL DEFAULT 'default',
      enabled INTEGER NOT NULL DEFAULT 1,
      health_light TEXT NOT NULL CHECK (health_light IN ('GREEN','RED')) DEFAULT 'RED',
      health_reason TEXT NOT NULL DEFAULT 'NOT_PROBED',
      cli_version TEXT,
      cli_latest_version TEXT,
      cli_freshness_status TEXT NOT NULL DEFAULT 'NOT_CHECKED',
      cli_last_checked_utc TEXT,
      runs_total INTEGER NOT NULL DEFAULT 0,
      runs_succeeded INTEGER NOT NULL DEFAULT 0,
      first_pass_count INTEGER NOT NULL DEFAULT 0,
      reworks_count INTEGER NOT NULL DEFAULT 0,
      scope_violations INTEGER NOT NULL DEFAULT 0,
      oracle_failures INTEGER NOT NULL DEFAULT 0,
      timeouts_or_crashes INTEGER NOT NULL DEFAULT 0,
      tokens_in_total INTEGER NOT NULL DEFAULT 0,
      tokens_cached_total INTEGER NOT NULL DEFAULT 0,
      tokens_out_total INTEGER NOT NULL DEFAULT 0,
      cost_usd_total REAL NOT NULL DEFAULT 0,
      cache_savings_total REAL NOT NULL DEFAULT 0,
      avg_duration_sec REAL NOT NULL DEFAULT 0,
      avg_tokens_per_sec REAL NOT NULL DEFAULT 0,
      composite_score REAL NOT NULL DEFAULT 0,
      waste_ratio_avg REAL NOT NULL DEFAULT 0,
      domain_scores_json TEXT NOT NULL DEFAULT '{}',
      last_run_utc TEXT,
      updated_at_utc TEXT NOT NULL,
      PRIMARY KEY (provider_id, model_id, channel)
    );
    INSERT INTO model_telemetry_stats (provider_id, model_id, channel, effort_level, enabled, health_light, health_reason, runs_total, runs_succeeded, updated_at_utc)
    VALUES ('codex', 'gpt-6.3-astra', 'CLI', 'LOW', 1, 'GREEN', 'READY', 4, 4, '2026-12-30T00:00:00Z');
  `);
  raw.close();

  const { db, pragmas } = openLedgerDb(dbPath);
  try {
    assert.equal(pragmas.schemaVersion, SCHEMA_VERSION);
    const cols = db.prepare('PRAGMA table_info(model_telemetry_stats)').all();
    const effortCol = cols.find((c) => c.name === 'effort_level');
    assert.ok(effortCol && Number(effortCol.pk) > 0);

    // Separate rows for 'low' and 'xhigh' coexist without overwriting each other
    upsertProviderHealth(db, {
      providerId: 'codex',
      modelId: 'gpt-6.3-astra',
      channel: 'CLI',
      effortLevel: 'xhigh',
      enabled: true,
      healthLight: 'GREEN',
      healthReason: 'READY',
    });
    const stats = getModelTelemetryStats(db, { providerId: 'codex', modelId: 'gpt-6.3-astra' });
    assert.equal(stats.rows.length, 2);
    assert.equal(stats.rows.find((r) => r.effort_level === 'low').runs_total, 4);
    assert.equal(stats.rows.find((r) => r.effort_level === 'xhigh').runs_total, 0);

    // Unprobed brand-new model does NOT default to GREEN / READY
    const unprobed = recordRunTelemetry(db, {
      providerId: 'new-provider',
      modelId: 'm1',
      channel: 'CLI',
      effortLevel: 'medium',
      succeeded: true,
    });
    assert.equal(unprobed.health_light, 'RED');
    assert.equal(unprobed.health_reason, 'NOT_PROBED');
  } finally {
    db.close();
  }
});

test('T-604 DF-AUD-12e: routeTaskAcrossFleet filters by contextWindow and ranks using complexityBucket + effortLevel', () => {
  const candidates = [
    {
      providerId: 'too-small',
      vendor: 'v1',
      modelId: 'm-small',
      channel: 'CLI',
      tier: 'subscription',
      enabled: true,
      healthLight: 'GREEN',
      contextWindow: 16_000,
      effortLevel: 'high',
      localScore: 99,
      arenaScore: 99,
    },
    {
      providerId: 'low-effort',
      vendor: 'v2',
      modelId: 'm-low',
      channel: 'CLI',
      tier: 'subscription',
      enabled: true,
      healthLight: 'GREEN',
      contextWindow: 200_000,
      effortLevel: 'low',
      localScore: 80,
      arenaScore: 80,
    },
    {
      providerId: 'high-effort',
      vendor: 'v3',
      modelId: 'm-high',
      channel: 'CLI',
      tier: 'subscription',
      enabled: true,
      healthLight: 'GREEN',
      contextWindow: 200_000,
      effortLevel: 'high',
      localScore: 80,
      arenaScore: 80,
    },
  ];

  const large = routeTaskAcrossFleet(candidates, { dataClass: 'INTERNAL', estimatedTokens: 40_000 });
  assert.equal(large.vector.complexityBucket, 'L');
  assert.ok(large.rejected.some((r) => r.providerId === 'too-small' && r.reason === 'context-window'));
  assert.equal(large.selected.providerId, 'high-effort');
  assert.equal(large.selected.complexityFitBonus, 4);

  const small = routeTaskAcrossFleet(candidates.slice(1), { dataClass: 'INTERNAL', estimatedTokens: 1_000 });
  assert.equal(small.vector.complexityBucket, 'S');
  assert.equal(small.selected.providerId, 'low-effort');
  assert.equal(small.selected.complexityFitBonus, 3);
});
