import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { buildProjectEvidenceReadModel } from '../src/core/evidence-read-model.mjs';
import { OPERATOR_SCREENS, renderOperatorWorkbench } from '../src/ui/views/operator-desk-view.mjs';

test('T-420 (P08): buildProjectEvidenceReadModel tracks defined/linked/pass, STALE_SHA, conflicts, and G9/G10 separation', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'df-ev-rm-'));
  t.after(() => fs.rm(tmpDir, { recursive: true, force: true }));

  await fs.mkdir(path.join(tmpDir, 'spec/acceptance'), { recursive: true });
  await fs.mkdir(path.join(tmpDir, 'plan'), { recursive: true });
  await fs.writeFile(path.join(tmpDir, 'spec/spec.md'), '# Spec\n### FR-001 Export\n### NFR-001 Speed\n', 'utf8');
  await fs.writeFile(path.join(tmpDir, 'spec/acceptance/fr-001.feature'), '@FR-001\nFeature: Exp\n  Scenario: S1\n    Given a\n    When b\n    Then c\n', 'utf8');

  const sha1 = '1'.repeat(40);
  const sha2 = '2'.repeat(40);
  await fs.writeFile(
    path.join(tmpDir, 'plan/traceability.csv'),
    `req_id,adr_id,task_id,ac_id,test_id,ev_id,ev_sha,ev_status,status\nFR-001,ADR-1,T-1,AC-001,tests/t1,EV-1,${sha1},PASS,done\nNFR-001,ADR-1,T-1,AC-002,tests/t2,EV-2,${sha1},NOT_RUN,done\n`,
    'utf8',
  );
  await fs.writeFile(
    path.join(tmpDir, 'project-viewer-v2-owner-decisions.json'),
    JSON.stringify({ events: [{ type: 'accepted', itemId: 'G10_UAT' }] }),
    'utf8',
  );

  // Case 1: G10 without G9 + NFR done without PASS evidence -> conflicts detected, customerAccepted false
  const rm1 = buildProjectEvidenceReadModel({
    projectId: 'demo',
    projectRoot: tmpDir,
    currentHeadSha: sha1,
    nowUtc: '2026-12-18T12:00:00Z',
  });
  assert.equal(rm1.counts.defined, 2);
  assert.equal(rm1.counts.linked, 1);
  assert.ok(rm1.globalConflicts.includes('G10_WITHOUT_G9'));
  const nfrRow = rm1.rows.find((r) => r.requirement === 'NFR-001');
  assert.ok(nfrRow.conflicts.includes('TRACE_DONE_WITHOUT_PASS_EVIDENCE'));
  assert.equal(rm1.gateStatus.customerAccepted, false);

  // Case 2: head SHA advances -> prior PASS becomes STALE
  const rm2 = buildProjectEvidenceReadModel({
    projectId: 'demo',
    projectRoot: tmpDir,
    currentHeadSha: sha2,
    nowUtc: '2026-12-18T12:01:00Z',
  });
  const frRow2 = rm2.rows.find((r) => r.requirement === 'FR-001');
  assert.equal(frRow2.execution, 'STALE');
  assert.equal(frRow2.staleReason, 'HEAD_SHA_CHANGED');
  assert.equal(rm2.counts.staleCount, 2);
});

test('T-420 (P09 / A18): renderOperatorWorkbench exposes 5 accessible tabs, preserves escaped draft, and forbids generic Approve All', () => {
  assert.deepEqual(OPERATOR_SCREENS.map((s) => s.id), ['today', 'task', 'decision', 'verify', 'live']);

  const dash = {
    version: '1.0.0-v3.27',
    alerts: [],
    summaries: {
      'queue-workbenches': { tickets: [{ id: 'T-1', title: 'Экспорт отчёта', status: 'NEEDS_OWNER', durationMinutes: null }] },
      'project-analytics': { projects: [{ id: 'p1', name: 'Demo', weightedProgress: { percent: 50, status: 'ON_TRACK' }, riskFlags: [] }] },
      'backup-handover': { lastDrillStatus: 'pass', lastRtoMs: 1200 },
    },
  };

  for (const scr of OPERATOR_SCREENS) {
    const html = renderOperatorWorkbench(dash, {
      operatorScreen: scr.id,
      operatorDraft: 'Черновик <script>alert(1)</script>',
      evidenceReadModel: {
        counts: { defined: 2, linked: 1, executedPass: 1, staleCount: 0, conflictCount: 0 },
        gateStatus: { g9Authorized: true, g10Accepted: false },
        rows: [{ requirement: 'FR-001', scenarioLinked: true, execution: 'PASS', decision: 'AWAITING_G9_G10', nextAction: 'Запросить G10' }],
      },
    });
    assert.ok(html.includes('role="tablist"'));
    assert.ok(html.includes(`id="op-tab-${scr.id}" aria-selected="true"`));
    assert.ok(html.includes('aria-live="polite"'));
    assert.ok(!html.includes('Одобрить всё'));
    if (scr.id === 'task') {
      assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      assert.ok(!html.includes('<script>alert(1)</script>'));
    }
    if (scr.id === 'decision') {
      assert.ok(html.includes('Согласовать срез ТЗ (G4)'));
      assert.ok(html.includes('Разрешить передачу пакета (G9)'));
    }
    if (scr.id === 'verify') {
      assert.ok(html.includes('G9 Выдача: Разрешена'));
      assert.ok(html.includes('G10 Заказчик: Ожидает приёмки'));
    }
  }
});
