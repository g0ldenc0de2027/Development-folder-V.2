import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  applyActiveSuppressions,
  auditFingerprint,
  buildProjectAuditPortfolio,
  computeAuditDelta,
  computeAuditHealthScore,
  computeAuditHealthScoreV2,
  computeAuditSubIndices,
  computeCounterfactuals,
  deduplicateAuditFindings,
  evaluateAuditSlaMttr,
  exportAuditReport,
  exportAuditSarif210,
  redactAuditText,
  renderCategoryBarsSvg,
  renderHealthTrendSvg,
  renderPortfolioCompareSvg,
  renderSeverityStackedSvg,
} from '../src/core/audit-analytics-logic.mjs';
import { redactSecrets } from '../src/core/redaction.mjs';
import { openImprovementJournalStore } from '../src/core/improvement-journal-store.mjs';
import { createImprovementJournalModule } from '../src/modules/improvement-journal.mjs';
import { resolveToolAuthClass } from '../src/core/tool-auth-policy.mjs';

function fixture(t) {
  const dataDir = mkdtempSync(join(tmpdir(), 'T-560-audit-'));
  t.after(() => {
    assert.equal(dirname(dataDir), tmpdir());
    assert.equal(lstatSync(dataDir).isSymbolicLink(), false);
    rmSync(dataDir, { recursive: true });
  });
  return { dataDir };
}

const first = { projectId: 'a', id: '1', createdAtUtc: '2026-01-01', findings: [
  { fingerprint: ' Fixed ', severity: 'P1' }, { fingerprint: ' Case ', severity: 'P2' },
  { title: '[P1] Crash', category: 'bug', filePath: 'x', severity: 'P1' },
] };
const last = { projectId: 'a', id: '2', createdAtUtc: '2026-01-02', findings: [
  { fingerprint: 'new', severity: 'P3' }, { fingerprint: 'case', severity: 'P0' },
  { title: 'P2: Crash', category: 'bug', filePath: 'x', severity: 'P2' },
] };

test('weighted score, rounding, grades and floor', () => {
  assert.deepEqual(computeAuditHealthScore(), { score: 100, penalty: 0, grade: 'A' });
  assert.deepEqual(computeAuditHealthScore({ p0: 1, p1: 1, p2: 1, p3: 1 }),
    { score: 66, grade: 'C', penalty: 34.5 });
  assert.equal(computeAuditHealthScore({ p0: 8 }).score, 0);
  assert.deepEqual([20, 50, 80, 120, 122].map(p3 => computeAuditHealthScore({ p3 }).grade), [...'ABCDF']);
});

test('delta normalizes fingerprints and severity prefixes', () => {
  const d = computeAuditDelta(first, last);
  assert.deepEqual(d.countsDelta, { p0: 1, p1: -2, p2: 0, p3: 1, total: 0 });
  assert.deepEqual(d.fixed, [first.findings[0]]);
  assert.deepEqual(d.newFindings, [last.findings[0]]);
  assert.deepEqual(d.regressed, [last.findings[1]]);
  assert.deepEqual(d.persisting, [last.findings[2]]);
  assert.equal(d.healthDelta, -11);
  assert.equal(d.trend, 'degrading');
  assert.equal(computeAuditDelta(last, first).trend, 'improving');
  assert.equal(computeAuditDelta(null, first).hasBaseline, false);
});

test('portfolio groups projects and orders sparkline oldest first', () => {
  const [a, b] = buildProjectAuditPortfolio([last, first, { ...first, projectId: 'b' }]);
  assert.equal(a.latest, last);
  assert.equal(a.previous, first);
  assert.equal(a.totalRuns, 2);
  assert.deepEqual(a.sparkline.map(p => p.score), [84, 73]);
  assert.equal(b.previous, null);
});

const attack = '<script>alert("x")</script>';
test('charts escape labels and use CSS classes only', () => {
  const runs = [{ commitSha: attack, p0: 1 }, last];
  for (const svg of [renderHealthTrendSvg(runs), renderSeverityStackedSvg(runs),
    renderCategoryBarsSvg([{ category: attack }]), renderPortfolioCompareSvg([{ projectName: attack, latest: last }])]) {
    assert.match(svg, /^<svg .*<\/svg>$/);
    assert.match(svg, /&lt;script&gt;/);
    assert.doesNotMatch(svg, /style\s*=|<script|NaN|Infinity/i);
  }
});

test('reports redact nested text and escape printable HTML', () => {
  for (const format of ['html', 'json', 'markdown']) {
    const report = exportAuditReport({ format, projectName: attack, runs: [{ ...last,
      notes: 'Bearer abcxyz sk-abcxyz ghp_abcxyz AIzaabcxyz AKIAabcxyz private' }],
      redactFn: s => s.replace('private', 'removed') });
    assert.doesNotMatch(report.content, /abcxyz|private|https?:/);
    assert.match(report.content, /removed/);
    if (format === 'html') {
      assert.match(report.content, /@media print/);
      assert.doesNotMatch(report.content, /<script/i);
    }
    if (format === 'json') assert.equal(JSON.parse(report.content).projectName, attack);
  }
});

test('migrates populated legacy journal, persists runs and rolls back partial inserts', t => {
  const roots = fixture(t);
  let db = openImprovementJournalStore(roots);
  try {
    const item = db.upsertFinding({ title: 'Legacy issue', description: 'Synthetic finding' }).item;
    db.db.exec('DROP TABLE audit_run_findings; DROP TABLE audit_runs');
    db.close();
    db = openImprovementJournalStore(roots);
    assert.equal(db.getById(item.id).title, 'Legacy issue');
    assert.equal(db.recordAuditRun(first).id, 'AUD-0001');
    db.db.exec("CREATE TRIGGER reject_case BEFORE INSERT ON audit_run_findings WHEN NEW.fingerprint='case' BEGIN SELECT RAISE(ABORT,'reject'); END");
    assert.throws(() => db.recordAuditRun(last), /reject/);
    assert.equal(db.listAuditRuns().length, 1);
    assert.equal(db.db.prepare('SELECT COUNT(*) AS n FROM audit_run_findings').get().n, 3);
    db.db.exec('DROP TRIGGER reject_case');
    assert.equal(db.recordAuditRun(last).id, 'AUD-0002');
    assert.equal(db.recordAuditRun({ projectId: 'b', counts: { p1: 2 } }).healthScore, 86);
    db.close();
    db = openImprovementJournalStore(roots);
    assert.equal(db.getAuditRun('AUD-0002').findings.length, 3);
    assert.equal(db.getAuditAnalytics({ projectId: 'a' }).delta.regressed.length, 1);
    assert.equal(db.listAuditRuns({ projectId: 'b' }).length, 1);
  } finally { db.close(); }
});

test('MCP journal actions, auth and summary share persisted state', async t => {
  const ctx = { roots: fixture(t) };
  const module = createImprovementJournalModule();
  const tool = module.tools[0];
  const call = (action, args = {}) => {
    assert.ok(tool.inputSchema.properties.action.enum.includes(action));
    assert.equal(resolveToolAuthClass(tool.name, { action }).authClass,
      action === 'record_audit_run' ? 'authenticated-write' : 'public-read');
    return tool.handler({ action, ...args }, ctx);
  };
  assert.equal((await call('record_audit_run', first)).run.healthScore, 84);
  assert.equal((await call('list_audit_runs')).runs.length, 1);
  assert.equal((await call('get_audit_analytics')).selectedProjectId, 'a');
  assert.equal(JSON.parse((await call('export_audit_report', { format: 'json' })).report.content).runs.length, 1);
  const { auditAnalytics } = (await module.getSummary(ctx)).data;
  assert.equal(auditAnalytics.portfolio.length, 1);
  assert.equal(auditAnalytics.recentRuns[0].id, 'AUD-0001');
});

test('T-564: redaction v2 masks github_pat_, sk-proj-, hf_ and quoted passwords with spaces without mangling sk-* projectId', () => {
  const ghPat = ['github', 'pat', '11ABCDEFGH_secretvalue123456'].join('_');
  const skProj = ['sk', 'proj', 'abcdefghijklmnop1234'].join('-');
  const hfTok = ['hf', 'abcdefghijklmnopqrstuvwxyz1234'].join('_');
  const pwdExpr = ['pass', 'word="my secret pass"'].join('');
  const tokExpr = ['to', "ken='other secret val'"].join('');
  const secretSample = `${ghPat} ${skProj} ${hfTok} ${pwdExpr} ${tokExpr}`;
  for (const fn of [redactSecrets, redactAuditText]) {
    const out = fn(secretSample);
    assert.doesNotMatch(out, /secretvalue123456|abcdefghijklmnop1234|abcdefghijklmnopqrstuvwxyz1234|my secret pass|other secret val/);
  }
  const rep = exportAuditReport({
    projectId: 'sk-project-one',
    projectName: 'Project One',
    runs: [{ id: 'AUD-0001', commitSha: 'abc1234', counts: { p2: 1 }, notes: secretSample }],
    format: 'json',
    redactFn: redactSecrets,
  });
  const parsed = JSON.parse(rep.content);
  assert.equal(parsed.projectId, 'sk-project-one');
  assert.doesNotMatch(parsed.runs[0].notes, /my secret pass|secretvalue123456/);
});

test('T-564: Health Score v2 non-saturation, P0 ceiling, 5 sub-indices and counterfactuals', () => {
  const aud1 = computeAuditHealthScoreV2({ p0: 2, p1: 14, p2: 19, p3: 12 });
  const aud3 = computeAuditHealthScoreV2({ p0: 0, p1: 14, p2: 24, p3: 10 });
  assert.equal(aud1.p0Blocked, true);
  assert.ok(aud1.score > 0 && aud1.score <= 49);
  assert.ok(aud3.score > aud1.score, 'v2 score must distinguish 0xP0 AUD-0003 from 2xP0 AUD-0001');
  assert.equal(computeAuditHealthScoreV2({ p0: 1 }).score <= 49, true);
  assert.equal(computeAuditHealthScoreV2().score, 100);

  const sample = [
    { severity: 'P1', category: 'security', title: 'Leak', filePath: 'a.mjs' },
    { severity: 'P2', category: 'bug', title: 'Race', filePath: 'b.mjs' },
    { severity: 'P2', category: 'shelfware', title: 'Orphan', filePath: 'c.mjs' },
    { severity: 'P3', category: 'ux', title: 'Align', filePath: 'd.mjs' },
    { severity: 'P3', category: 'tests', title: 'Missing test', filePath: 'e.mjs' },
  ];
  const subs = computeAuditSubIndices(sample);
  assert.deepEqual(Object.keys(subs).sort(), ['reliability', 'security', 'testsCi', 'uxDesign', 'wiring']);
  assert.ok(subs.security.score < subs.uxDesign.score);
  const cf = computeCounterfactuals(sample);
  assert.ok(cf.some(c => c.target === 'severity:P0+P1' && c.scoreGain > 0));
});

test('T-564: fingerprint v2 prevents | collision, normalizes Windows paths, preserves anonymous findings & fixes counts-only delta', () => {
  assert.notEqual(
    auditFingerprint({ category: 'a|b', title: 'c', filePath: 'x.mjs' }),
    auditFingerprint({ category: 'a', title: 'b|c', filePath: 'x.mjs' }),
  );
  assert.equal(
    auditFingerprint({ category: 'bug', title: 'Dup', filePath: 'src\\core\\a.mjs' }),
    auditFingerprint({ category: 'bug', title: 'Dup', filePath: './src/core/a.mjs' }),
  );
  assert.equal(auditFingerprint({ severity: 'P2' }), '');
  const dedupAnon = deduplicateAuditFindings([{ severity: 'P2' }, { severity: 'P2' }]);
  assert.equal(dedupAnon.length, 2);

  const prev = { id: 'AUD-1', manifest: { auditProfile: 'A3', scopeHash: 's1' }, findings: [{ severity: 'P1', category: 'bug', title: 'Real bug', filePath: 'src/a.mjs' }] };
  const countsOnly = { id: 'AUD-2', p1Count: 1 };
  const dCounts = computeAuditDelta(prev, countsOnly);
  assert.equal(dCounts.deltaMode, 'counts_only');
  assert.equal(dCounts.fixed.length, 0);
  assert.equal(dCounts.closureStates.notObserved.length, 1);

  const partialScope = { id: 'AUD-3', manifest: { auditProfile: 'A2', scopeHash: 's2', coveredFiles: ['src/other.mjs'], shardsTotal: 2, shardsCompleted: 2 }, findings: [] };
  const dScope = computeAuditDelta(prev, partialScope);
  assert.equal(dScope.scopeComparable, false);
  assert.equal(dScope.fixed.length, 0);
  assert.equal(dScope.closureStates.outOfScope.length, 1);

  const incomplete = { id: 'AUD-4', manifest: { shardsTotal: 3, shardsCompleted: 1 }, findings: [] };
  const dInc = computeAuditDelta(prev, incomplete);
  assert.equal(dInc.scanIncomplete, true);
  assert.equal(dInc.closureStates.scanFailed.length, 1);
});

test('T-564: SARIF 2.1.0 export, evidence-bound suppressions, SLA/MTTR, diff, severity escalation & CI auto-close', async t => {
  const roots = fixture(t);
  const store = openImprovementJournalStore(roots);
  try {
    const r1 = store.recordAuditRun({
      projectId: 'sk-project-alpha',
      projectName: 'Alpha',
      commitSha: '1111111',
      auditLevel: 'A3',
      findings: [
        { severity: 'P1', category: 'security', title: `Secret leak ${['github', 'pat', '11ABCDEFGH_secretvalue123456'].join('_')}`, filePath: 'src\\a.mjs', lineStart: 12, snippetHash: 'hash1', vendor: 'Codex' },
        { severity: 'P2' },
        { severity: 'P2' },
      ],
    });
    assert.equal(r1.projectId, 'sk-project-alpha');
    assert.equal(r1.findings.length, 3);
    assert.equal(r1.findings.filter(f => f.fingerprint === '').length, 2);

    const r2 = store.recordAuditRun({
      projectId: 'sk-project-alpha',
      projectName: 'Alpha',
      commitSha: '2222222',
      auditLevel: 'A3',
      findings: [
        { severity: 'P1', category: 'security', title: 'Secret leak [REDACTED_GH_TOKEN]', filePath: 'src/a.mjs', lineStart: 12, snippetHash: 'hash1', vendor: 'Codex' },
      ],
    });
    const diff = store.diffAuditRuns(r1.id, r2.id);
    assert.equal(diff.delta.persisting.length, 1);
    assert.equal(diff.delta.fixed.length, 2);

    const sarif = exportAuditSarif210({ projectName: 'Alpha', projectId: 'sk-project-alpha', runs: [r1], redactFn: redactSecrets });
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].results.length, 3);
    assert.doesNotMatch(JSON.stringify(sarif), /secretvalue123456/);

    // Evidence-bound suppression: hash mismatch auto-restores, expired auto-restores
    const targetFp = r1.findings[0].fingerprint;
    const suppRes = applyActiveSuppressions(
      [{ ...r1.findings[0], snippetHash: 'hash_changed' }],
      [{ id: 1, fingerprint: targetFp, kind: 'false_positive', reason: 'test', evidenceHash: 'hash1', expiresAtUtc: '2099-01-01T00:00:00Z', revokedAtUtc: '' }],
      { nowUtc: '2026-12-26T00:00:00Z' },
    );
    assert.equal(suppRes.hashMismatchCount, 1);
    assert.equal(suppRes.activeFindings.length, 1);

    const expiredRes = applyActiveSuppressions(
      [r1.findings[0]],
      [{ id: 2, fingerprint: targetFp, kind: 'risk_accepted', reason: 'old', evidenceHash: 'hash1', expiresAtUtc: '2025-01-01T00:00:00Z', revokedAtUtc: '' }],
      { nowUtc: '2026-12-26T00:00:00Z' },
    );
    assert.equal(expiredRes.expiredCount, 1);
    assert.equal(expiredRes.activeFindings.length, 1);

    const savedSupp = store.addAuditSuppression({
      projectId: 'sk-project-alpha', fingerprint: targetFp, kind: 'not_useful', reason: 'Confirmed benign', evidenceHash: 'hash1', vendor: 'Codex', ttlDays: 14,
    });
    assert.equal(store.getAuditAnalytics({ projectId: 'sk-project-alpha' }).suppressedFindings.length, 1);
    assert.ok(store.revokeAuditSuppression(savedSupp.id, 'owner').revokedAtUtc);
    assert.equal(store.listAuditSuppressions({ projectId: 'sk-project-alpha' }).length, 0);

    // SLA / MTTR
    const sla = evaluateAuditSlaMttr([
      { severity: 'P0', status: 'new', createdAtUtc: '2026-12-20T00:00:00Z' },
      { severity: 'P1', status: 'fixed', createdAtUtc: '2026-12-20T00:00:00Z', resolvedAtUtc: '2026-12-21T00:00:00Z' },
    ], { nowUtc: '2026-12-26T00:00:00Z' });
    assert.equal(sla.totalOverdue, 1);
    assert.equal(sla.mttrHours, 24);

    // Severity escalation P3 -> P0 must escalate autonomyLevel to L3
    const low = store.upsertFinding({ projectId: 'v2:main', title: 'Minor check issue', category: 'bug', severity: 'P3', filePaths: ['src/x.mjs'], sourceKind: 'manual' }).item;
    assert.equal(low.severity, 'P3');
    const esc = store.upsertFinding({ projectId: 'v2:main', title: 'Minor check issue', category: 'bug', severity: 'P0', filePaths: ['src/x.mjs'], sourceKind: 'ai_audit' });
    assert.equal(esc.deduplicated, true);
    assert.equal(esc.escalated, true);
    assert.equal(esc.item.severity, 'P0');
    assert.equal(esc.item.autonomyLevel, 'L3');
    assert.equal(esc.item.track, 'journal');

    // CI auto-close skips L3
    store.upsertFinding({ projectId: 'v2:main', title: '[CI Gate] quality-gate: desktop-installer-checks.ps1 (exit=1)', category: 'tests', severity: 'P1', sourceKind: 'ci_gate' });
    store.upsertFinding({ projectId: 'v2:main', title: '[CI Gate] quality-gate: secret leak detected', category: 'security', severity: 'P0', sourceKind: 'ci_gate' });
    const rec = store.reconcileGreenCiGate({ projectId: 'v2:main', passedSuites: ['desktop-installer-checks.ps1'], commitSha: '284f50a' });
    assert.equal(rec.count, 1);
  } finally {
    store.close();
  }

  // Module MCP actions + auth + unknown projectId recoverable error + sarif format
  const mod = createImprovementJournalModule();
  const tool = mod.tools[0];
  assert.equal(resolveToolAuthClass(tool.name, { action: 'diff_audit_runs' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'list_audit_suppressions' }).authClass, 'public-read');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'suppress_audit_finding' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'revoke_audit_suppression' }).authClass, 'authenticated-write');
  assert.equal(resolveToolAuthClass(tool.name, { action: 'reconcile_ci_gate' }).authClass, 'authenticated-write');
  const missing = await tool.handler({ action: 'export_audit_report', projectId: 'nonexistent:xyz', format: 'sarif' }, { roots });
  assert.equal(missing.ok, false);
  assert.equal(missing.recoverable, true);
  assert.equal(missing.code, 'AUDIT_PROJECT_NOT_FOUND');
});

test('T-564 Codex review guards: escaped quotes, missing snippetHash, nested evidence redaction, SARIF URI, idempotent revoke & no wildcard CI close', t => {
  // Escaped quote inside password must not leak suffix
  const escInput = ['pass', 'word="my \\"secret\\" suffix"'].join('');
  const escPwd = redactSecrets(escInput);
  assert.doesNotMatch(escPwd, /suffix/);
  assert.doesNotMatch(redactAuditText(escInput), /suffix/);

  // Evidence-bound suppression MUST NOT apply when snippetHash is missing
  const fp = auditFingerprint({ category: 'security', title: 'Leak', filePath: 'src/a.mjs' });
  const missingHash = applyActiveSuppressions(
    [{ severity: 'P1', category: 'security', title: 'Leak', filePath: 'src/a.mjs' }],
    [{ id: 1, fingerprint: fp, kind: 'false_positive', reason: 'benign', evidenceHash: 'abc123', expiresAtUtc: '2099-01-01T00:00:00Z', revokedAtUtc: '' }],
    { nowUtc: '2026-12-26T00:00:00Z' },
  );
  assert.equal(missingHash.hashMismatchCount, 1);
  assert.equal(missingHash.activeFindings.length, 1);

  // SARIF preserves path case and encodes spaces/#/?
  const sarif = exportAuditSarif210({
    projectId: 'v2:main',
    runs: [{ id: 'AUD-1', findings: [{ severity: 'P2', category: 'bug', title: 'Path', filePath: 'src/My File#1?.mjs', lineStart: 5 }] }],
  });
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, 'src/My%20File%231%3F.mjs');

  // Nested evidence secret redaction & exportAuditReport exemption restricted to trusted paths
  const rep = exportAuditReport({
    projectId: 'sk-safe-proj',
    runs: [{ id: 'AUD-1', counts: { p2: 1 }, findings: [{ severity: 'P2', category: 'bug', title: 'E', evidence: { id: ['github', 'pat', '11ABCDEFGH_secretvalue999999'].join('_') } }] }],
    format: 'json',
    redactFn: redactSecrets,
  });
  const parsed = JSON.parse(rep.content);
  assert.equal(parsed.projectId, 'sk-safe-proj');
  assert.doesNotMatch(rep.content, /secretvalue999999/);

  // Scope mismatch without coveredFiles puts missing into notObserved ONLY (never fixed)
  const dNoCov = computeAuditDelta(
    { id: 'AUD-1', manifest: { auditProfile: 'A3', scopeHash: 's1' }, findings: [{ severity: 'P1', category: 'bug', title: 'X', filePath: 'a.mjs' }] },
    { id: 'AUD-2', manifest: { auditProfile: 'A2', scopeHash: 's2' }, findings: [] },
  );
  assert.equal(dNoCov.fixed.length, 0);
  assert.equal(dNoCov.closureStates.notObserved.length, 1);

  const roots = fixture(t);
  const store = openImprovementJournalStore(roots);
  try {
    // Unknown severity cannot outrank P0 via rank()
    const runEv = store.recordAuditRun({
      projectId: 'v2:main',
      findings: [{ severity: 'P2', category: 'bug', title: 'E', filePath: 'a.mjs', evidence: { note: ['github', 'pat', '11ABCDEFGH_nestedsecret888'].join('_') } }],
    });
    assert.doesNotMatch(JSON.stringify(runEv), /nestedsecret888/);

    // Wildcard 'all' / 'quality-gate' must NOT close CI findings
    store.upsertFinding({ projectId: 'v2:main', title: '[CI Gate] quality-gate: some-suite.ps1 (exit=1)', category: 'tests', severity: 'P1', sourceKind: 'ci_gate' });
    assert.equal(store.reconcileGreenCiGate({ projectId: 'v2:main', passedSuites: ['all', 'quality-gate'] }).count, 0);
    assert.equal(store.reconcileGreenCiGate({ projectId: 'v2:main', passedSuites: ['some-suite.ps1'] }).count, 1);

    // Reopening terminal finding when escalated P3 -> P0
    const term = store.upsertFinding({ projectId: 'v2:main', title: 'Recurring item', category: 'bug', severity: 'P3', filePaths: ['src/r.mjs'] }).item;
    store.transitionStatus(term.id, { status: 'fixed', actor: 'owner' });
    const reopened = store.upsertFinding({ projectId: 'v2:main', title: 'Recurring item', category: 'bug', severity: 'P0', filePaths: ['src/r.mjs'] });
    assert.equal(reopened.escalated, true);
    assert.equal(reopened.item.status, 'new');
    assert.equal(reopened.item.autonomyLevel, 'L3');

    // Idempotent revoke preserves original timestamp
    const s = store.addAuditSuppression({ projectId: 'v2:main', fingerprint: 'fp1', kind: 'not_useful', reason: 'test', ttlDays: 7 });
    const rev1 = store.revokeAuditSuppression(s.id, 'owner1');
    const rev2 = store.revokeAuditSuppression(s.id, 'owner2');
    assert.equal(rev1.revokedAtUtc, rev2.revokedAtUtc);
  } finally {
    store.close();
  }
});

test('T-615 IMM-08: audit-analytics invokes app_improvement_journal_action through ModuleRegistry.invokeTool with schema validation', async () => {
  const { ModuleRegistry } = await import('../src/modules/registry.mjs');
  const fsMod = await import('node:fs/promises');
  const osMod = await import('node:os');
  const pathMod = await import('node:path');
  const dir = await fsMod.mkdtemp(pathMod.join(osMod.tmpdir(), 'df-imm08-aa-'));
  try {
    const reg = new ModuleRegistry([createImprovementJournalModule()]);
    const res = await reg.invokeTool('app_improvement_journal_action', { action: 'list', projectId: 'v2:test' }, { roots: { dataDir: dir, v2Root: dir } });
    assert.equal(res.ok, true);
    await assert.rejects(
      () => reg.invokeTool('app_improvement_journal_action', { action: 'list', __bogusKey: 1 }, { roots: { dataDir: dir, v2Root: dir } }),
      /INVALID_TOOL_ARGS/,
    );
  } finally {
    await fsMod.rm(dir, { recursive: true, force: true });
  }
});
