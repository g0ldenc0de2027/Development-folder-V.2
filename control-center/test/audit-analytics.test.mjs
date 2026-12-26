import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import {
  computeAuditHealthScore, computeAuditDelta, buildProjectAuditPortfolio, renderHealthTrendSvg,
  renderSeverityStackedSvg, renderCategoryBarsSvg, renderPortfolioCompareSvg, exportAuditReport,
} from '../src/core/audit-analytics-logic.mjs';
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
