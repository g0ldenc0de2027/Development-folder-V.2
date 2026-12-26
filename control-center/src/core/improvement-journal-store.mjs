import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyFindingTriage,
  computeFindingFingerprint,
  computeTribunalVerdict,
  IMPROVEMENT_STATUSES,
  KB_TIERS,
  TRIBUNAL_VERDICTS,
  normalizeCategory,
  normalizeSeverity,
  normalizeTextField,
  normalizeVendor,
} from './improvement-journal-logic.mjs';
import { createWalValve, withImmediateTransaction } from './sqlite-wal-valve.mjs';

import { redactSecrets } from './redaction.mjs';

import { auditCounts, auditFingerprint, buildProjectAuditPortfolio, computeAuditHealthScore, redactAuditText } from './audit-analytics-logic.mjs';

const AUDIT_COLUMNS = `id, seq, project_id AS projectId, project_name AS projectName,
  commit_sha AS commitSha, audit_level AS auditLevel, scope_summary AS scopeSummary,
  health_score AS healthScore, health_grade AS healthGrade, p0_count AS p0Count,
  p1_count AS p1Count, p2_count AS p2Count, p3_count AS p3Count, total_findings AS totalFindings,
  vendors_json AS vendorsJson, notes, created_at_utc AS createdAtUtc`;

function hydrateAudit({ vendorsJson, ...row }) {
  return { ...row, counts: auditCounts(row), vendors: safeJsonParse(vendorsJson, []) };
}

const auditText = value => redactAuditText(redactSecrets(String(value ?? '').trim()));

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS audit_runs (
  id TEXT PRIMARY KEY, seq INTEGER UNIQUE, project_id TEXT, project_name TEXT, commit_sha TEXT,
  audit_level TEXT, scope_summary TEXT, health_score INTEGER, health_grade TEXT,
  p0_count INTEGER, p1_count INTEGER, p2_count INTEGER, p3_count INTEGER, total_findings INTEGER,
  vendors_json TEXT, notes TEXT, created_at_utc TEXT
);
CREATE TABLE IF NOT EXISTS audit_run_findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT REFERENCES audit_runs(id),
  fingerprint TEXT, severity TEXT, category TEXT, title TEXT, file_path TEXT, status TEXT, vendor TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_project ON audit_runs(project_id, created_at_utc DESC, seq DESC);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_runs(created_at_utc DESC, seq DESC);
CREATE INDEX IF NOT EXISTS idx_audit_findings ON audit_run_findings(run_id, fingerprint);
CREATE TABLE IF NOT EXISTS improvements (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL DEFAULT 'v2:main',
  project_name TEXT NOT NULL DEFAULT 'Development folder V.2',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'bug',
  severity TEXT NOT NULL DEFAULT 'P2',
  track TEXT NOT NULL DEFAULT 'journal',
  autonomy_level TEXT NOT NULL DEFAULT 'L2',
  status TEXT NOT NULL DEFAULT 'new',
  source_kind TEXT NOT NULL DEFAULT 'manual',
  finder_vendor TEXT NOT NULL DEFAULT 'unknown',
  finder_model TEXT NOT NULL DEFAULT '',
  file_paths_json TEXT NOT NULL DEFAULT '[]',
  repeat_count INTEGER NOT NULL DEFAULT 1,
  kb_check_json TEXT NOT NULL DEFAULT '{}',
  verdict_json TEXT NOT NULL DEFAULT '{}',
  kb_tier TEXT NOT NULL DEFAULT 'journal',
  kb_record_ref TEXT NOT NULL DEFAULT '',
  before_metric TEXT NOT NULL DEFAULT '',
  after_metric TEXT NOT NULL DEFAULT '',
  guard_test TEXT NOT NULL DEFAULT '',
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL,
  last_seen_utc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS improvement_inspections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  improvement_id TEXT NOT NULL,
  inspector_provider TEXT NOT NULL,
  inspector_vendor TEXT NOT NULL,
  inspector_model TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'cheap',
  verdict TEXT NOT NULL,
  confidence REAL NOT NULL DEFAULT 0.5,
  rationale TEXT NOT NULL DEFAULT '',
  risks_json TEXT NOT NULL DEFAULT '[]',
  tokens_used INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  blind_prompt_hash TEXT NOT NULL DEFAULT '',
  unavailable INTEGER NOT NULL DEFAULT 0,
  created_at_utc TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS improvement_timeline (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  improvement_id TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  summary TEXT NOT NULL,
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_imp_project ON improvements(project_id, status);
CREATE INDEX IF NOT EXISTS idx_imp_status ON improvements(status, updated_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_imp_insp_item ON improvement_inspections(improvement_id, created_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_imp_time_item ON improvement_timeline(improvement_id, id DESC);
`;

function safeJsonParse(raw, fallback) {
  if (!raw) return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function hydrateRow(row) {
  if (!row) return null;
  return {
    seq: row.seq,
    id: row.id,
    fingerprint: row.fingerprint,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    description: row.description,
    category: row.category,
    severity: row.severity,
    track: row.track,
    autonomyLevel: row.autonomy_level,
    status: row.status,
    sourceKind: row.source_kind,
    finderVendor: row.finder_vendor,
    finderModel: row.finder_model,
    filePaths: safeJsonParse(row.file_paths_json, []),
    repeatCount: Number(row.repeat_count) || 1,
    kbCheck: safeJsonParse(row.kb_check_json, null),
    verdict: safeJsonParse(row.verdict_json, null),
    kbTier: row.kb_tier,
    kbRecordRef: row.kb_record_ref,
    beforeMetric: row.before_metric,
    afterMetric: row.after_metric,
    guardTest: row.guard_test,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
    lastSeenUtc: row.last_seen_utc,
  };
}

function hydrateInspection(row) {
  return {
    id: row.id,
    improvementId: row.improvement_id,
    inspectorProvider: row.inspector_provider,
    inspectorVendor: row.inspector_vendor,
    inspectorModel: row.inspector_model,
    tier: row.tier,
    verdict: row.verdict,
    confidence: Number(row.confidence) || 0,
    rationale: row.rationale,
    risks: safeJsonParse(row.risks_json, []),
    tokensUsed: Number(row.tokens_used) || 0,
    costUsd: Number(row.cost_usd) || 0,
    blindPromptHash: row.blind_prompt_hash,
    unavailable: Boolean(row.unavailable),
    createdAtUtc: row.created_at_utc,
  };
}

function hydrateTimeline(row) {
  return {
    id: row.id,
    improvementId: row.improvement_id,
    actor: row.actor,
    action: row.action,
    summary: row.summary,
    meta: safeJsonParse(row.meta_json, {}),
    createdAtUtc: row.created_at_utc,
  };
}

export class ImprovementJournalStore {
  constructor(dbPath) {
    this.dbPath = path.resolve(dbPath);
    fsSync.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    try {
      this.db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
      this.db.exec(SCHEMA_SQL);
      this.walValve = createWalValve({ db: this.db, dbPath: this.dbPath });
      this.walValve.init();
    } catch (err) {
      this.close();
      throw err;
    }
  }

  #mutate(fn) {
    const result = withImmediateTransaction(this.db, fn);
    this.walValve.maybeCheckpoint();
    return result;
  }

  close() {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  recordAuditRun(input = {}) {
    const projectId = auditText(input.projectId) || 'v2:main';
    const findings = input.findings ?? [];
    if (!Array.isArray(findings)) throw new TypeError('Expected findings array');
    const { p0, p1, p2, p3, total } = auditCounts(input);
    const { score, grade } = computeAuditHealthScore({ p0, p1, p2, p3 });
    const vendors = (input.vendors ?? [...new Set(findings.map(f => f.vendor).filter(Boolean))]).map(auditText);
    return this.#mutate(() => {
      const { seq } = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM audit_runs').get();
      const id = 'AUD-' + String(seq).padStart(4, '0');
      this.db.prepare(`INSERT INTO audit_runs
        (id, seq, project_id, project_name, commit_sha, audit_level, scope_summary, health_score,
         health_grade, p0_count, p1_count, p2_count, p3_count, total_findings, vendors_json, notes, created_at_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, seq, projectId, auditText(input.projectName) || projectId, auditText(input.commitSha),
        auditText(input.auditLevel), auditText(input.scopeSummary), score, grade, p0, p1, p2, p3, total,
        JSON.stringify(vendors), auditText(input.notes), new Date().toISOString());
      const insert = this.db.prepare(`INSERT INTO audit_run_findings
        (run_id, fingerprint, severity, category, title, file_path, status, vendor) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const f of findings) {
        insert.run(id, auditText(auditFingerprint(f)), auditText(f.severity).toUpperCase(),
          auditText(f.category), auditText(f.title), auditText(f.filePath), auditText(f.status), auditText(f.vendor));
      }
      return this.getAuditRun(id);
    });
  }

  listAuditRuns({ projectId = '', limit = 100 } = {}) {
    const normProjectId = auditText(projectId);
    const filter = normProjectId ? 'WHERE project_id = ?' : '';
    const size = Number.isInteger(limit) ? Math.max(1, Math.min(200, limit)) : 100;
    return this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs ${filter}
      ORDER BY created_at_utc DESC, seq DESC LIMIT ?`).all(...(normProjectId ? [normProjectId] : []), size).map(hydrateAudit);
  }

  getAuditRun(id) {
    const row = this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs WHERE id = ?`).get(id);
    if (!row) return null;
    const findings = this.db.prepare(`SELECT fingerprint, severity, category, title, file_path AS filePath,
      status, vendor FROM audit_run_findings WHERE run_id = ? ORDER BY id`).all(id).map(f => ({ ...f }));
    return { ...hydrateAudit(row), findings };
  }

  getAuditAnalytics({ projectId = '' } = {}) {
    const history = this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs
      ORDER BY created_at_utc DESC, seq DESC`).all().map(hydrateAudit);
    const selectedProjectId = auditText(projectId) || history[0]?.projectId || '';
    const seen = new Map();
    const runs = [];
    for (const run of history) {
      const n = seen.get(run.projectId) ?? 0;
      seen.set(run.projectId, n + 1);
      if (n < 2) run.findings = this.getAuditRun(run.id).findings;
      if (run.projectId === selectedProjectId) runs.push(run);
    }
    const portfolio = buildProjectAuditPortfolio(history);
    const selected = portfolio.find(p => p.projectId === selectedProjectId);
    return { portfolio, selectedProjectId, runs, latestRun: selected?.latest ?? null,
      previousRun: selected?.previous ?? null, delta: selected?.delta ?? null, findings: selected?.latest.findings ?? [] };
  }

  nextId() {
    const row = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM improvements').get();
    return `IMP-${String((Number(row?.maxSeq) || 0) + 1).padStart(4, '0')}`;
  }

  appendTimeline(improvementId, { actor = 'system', action = 'note', summary = '', meta = {} } = {}) {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO improvement_timeline (improvement_id, actor, action, summary, meta_json, created_at_utc)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      String(improvementId),
      normalizeTextField(actor, 80) || 'system',
      normalizeTextField(action, 64) || 'note',
      normalizeTextField(summary, 500),
      JSON.stringify(meta || {}),
      now,
    );
    if (!this.db.isTransaction) this.walValve.maybeCheckpoint();
  }

  upsertFinding(input = {}) {
    return this.#mutate(() => {
      const now = new Date().toISOString();
      const projectId = normalizeTextField(input.projectId || 'v2:main', 120) || 'v2:main';
      const projectName = normalizeTextField(input.projectName || projectId, 160) || projectId;
      const title = normalizeTextField(input.title, 240);
      if (!title) throw new Error('IMPROVEMENT_TITLE_REQUIRED');
      const description = normalizeTextField(input.description || title, 4000);
      const filePaths = (Array.isArray(input.filePaths) ? input.filePaths : [])
        .map((f) => String(f || '').trim().slice(0, 300)).filter(Boolean).slice(0, 20);
      const sourceKind = normalizeTextField(input.sourceKind || 'manual', 48) || 'manual';
      const finderVendor = normalizeVendor(input.finderVendor || 'unknown');
      const finderModel = normalizeTextField(input.finderModel || '', 120);

      const triage = classifyFindingTriage({
        category: input.category,
        severity: input.severity,
        title,
        description,
        filePaths,
        sourceKind,
        requestedTrack: input.track || '',
      });
      const fingerprint = computeFindingFingerprint({ projectId, category: triage.category, title, filePaths });

      const existing = this.db.prepare('SELECT * FROM improvements WHERE fingerprint = ?').get(fingerprint);
      if (existing) {
        const nextCount = (Number(existing.repeat_count) || 1) + 1;
        const nextStatus = input.forceStatus && IMPROVEMENT_STATUSES.includes(input.forceStatus) ? input.forceStatus : existing.status;
        this.db.prepare(`
          UPDATE improvements
          SET repeat_count = COALESCE(repeat_count, 1) + 1, last_seen_utc = ?, updated_at_utc = ?, status = ?,
              before_metric = CASE WHEN ? != '' THEN ? ELSE before_metric END,
              after_metric = CASE WHEN ? != '' THEN ? ELSE after_metric END,
              guard_test = CASE WHEN ? != '' THEN ? ELSE guard_test END
          WHERE id = ?
        `).run(
          now, now, nextStatus,
          normalizeTextField(input.beforeMetric, 200), normalizeTextField(input.beforeMetric, 200),
          normalizeTextField(input.afterMetric, 200), normalizeTextField(input.afterMetric, 200),
          normalizeTextField(input.guardTest, 300), normalizeTextField(input.guardTest, 300),
          existing.id,
        );
        this.appendTimeline(existing.id, {
          actor: input.actor || finderModel || finderVendor || 'system',
          action: 'repeat_detected',
          summary: `Повторная фиксация находки (×${nextCount}, источник: ${sourceKind}).`,
          meta: { repeatCount: nextCount, sourceKind },
        });
        return { created: false, deduplicated: true, item: this.getById(existing.id) };
      }

      const id = this.nextId();
      const initialStatus = input.forceStatus && IMPROVEMENT_STATUSES.includes(input.forceStatus)
        ? input.forceStatus
        : (triage.track === 'fast_fix' ? 'auto_fixed' : 'new');

      this.db.prepare(`
        INSERT INTO improvements (
          id, fingerprint, project_id, project_name, title, description,
          category, severity, track, autonomy_level, status, source_kind,
          finder_vendor, finder_model, file_paths_json, repeat_count,
          kb_check_json, verdict_json, kb_tier, kb_record_ref,
          before_metric, after_metric, guard_test,
          created_at_utc, updated_at_utc, last_seen_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '{}', '{}', 'journal', '', ?, ?, ?, ?, ?, ?)
      `).run(
        id, fingerprint, projectId, projectName, title, description,
        triage.category, triage.severity, triage.track, triage.autonomyLevel, initialStatus, sourceKind,
        finderVendor, finderModel, JSON.stringify(filePaths),
        normalizeTextField(input.beforeMetric, 200),
        normalizeTextField(input.afterMetric, 200),
        normalizeTextField(input.guardTest, 300),
        now, now, now,
      );
      this.appendTimeline(id, {
        actor: input.actor || finderModel || finderVendor || 'system',
        action: triage.track === 'fast_fix' ? 'fast_fix_logged' : 'finding_recorded',
        summary: triage.track === 'fast_fix'
          ? `Локально исправлено на месте (Fast-Fix ${triage.autonomyLevel}).`
          : `Записано в Журнал улучшений (${triage.severity} · ${triage.autonomyLevel} · ${sourceKind}).`,
        meta: { reasons: triage.reasons, sourceKind, filePaths },
      });
      return { created: true, deduplicated: false, item: this.getById(id) };
    });
  }

  saveKbCheck(id, kbCheck, actor = 'kb-filter') {
    return this.#mutate(() => {
      const item = this.db.prepare('SELECT * FROM improvements WHERE id = ?').get(String(id));
      if (!item) throw new Error(`IMPROVEMENT_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      const nextStatus = item.status === 'new' && (kbCheck?.alreadyKnown || kbCheck?.hasConflict) ? 'kb_filtered' : item.status;
      this.db.prepare('UPDATE improvements SET kb_check_json = ?, status = ?, updated_at_utc = ? WHERE id = ?')
        .run(JSON.stringify(kbCheck || {}), nextStatus, now, item.id);
      this.appendTimeline(item.id, {
        actor,
        action: 'kb_filter_checked',
        summary: `Фильтр БЗ (0 ток.): совпадений ${kbCheck?.matches?.length || 0}, конфликтов ${kbCheck?.contradictions?.length || 0} → ${kbCheck?.recommendation || 'OK'}.`,
        meta: { recommendation: kbCheck?.recommendation || 'PROCEED_TO_INSPECTION' },
      });
      return this.getById(item.id);
    });
  }

  recordInspection(id, insp = {}) {
    return this.#mutate(() => {
      const item = this.db.prepare('SELECT * FROM improvements WHERE id = ?').get(String(id));
      if (!item) throw new Error(`IMPROVEMENT_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      const rawVerdict = String(insp.verdict || 'NEEDS_EVIDENCE').trim().toUpperCase();
      const safeVerdict = TRIBUNAL_VERDICTS.includes(rawVerdict) ? rawVerdict : 'NEEDS_EVIDENCE';
      const isUnavailable = Boolean(insp.unavailable);
      this.db.prepare(`
        INSERT INTO improvement_inspections (
          improvement_id, inspector_provider, inspector_vendor, inspector_model,
          tier, verdict, confidence, rationale, risks_json,
          tokens_used, cost_usd, blind_prompt_hash, unavailable, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        normalizeTextField(insp.inspectorProvider || 'unknown', 64),
        normalizeVendor(insp.inspectorVendor || insp.inspectorProvider),
        normalizeTextField(insp.inspectorModel || '', 120),
        insp.tier === 'heavy' ? 'heavy' : 'cheap',
        safeVerdict,
        Number.isFinite(Number(insp.confidence)) ? Math.max(0, Math.min(1, Number(insp.confidence))) : 0.5,
        normalizeTextField(insp.rationale || '', 1200),
        JSON.stringify(Array.isArray(insp.risks) ? insp.risks.slice(0, 8) : []),
        Math.max(0, Math.round(Number(insp.tokensUsed) || 0)),
        Math.max(0, Number(insp.costUsd) || 0),
        normalizeTextField(insp.blindPromptHash || '', 64),
        isUnavailable ? 1 : 0,
        now,
      );
      const verdict = computeTribunalVerdict(this.listInspections(item.id));
      let nextStatus = item.status;
      if (!['auto_fixed', 'fixed', 'in_progress'].includes(item.status)) {
        if (verdict.quorumReached && verdict.verdict === 'APPROVE') nextStatus = 'approved';
        else if (verdict.quorumReached && verdict.verdict === 'APPROVE_LATER') nextStatus = 'approved_later';
        else if (verdict.quorumReached && verdict.verdict === 'REJECT') nextStatus = 'rejected';
        else nextStatus = 'inspecting';
      }
      this.db.prepare('UPDATE improvements SET verdict_json = ?, status = ?, updated_at_utc = ? WHERE id = ?')
        .run(JSON.stringify(verdict), nextStatus, now, item.id);
      this.appendTimeline(item.id, {
        actor: `${insp.inspectorProvider || 'inspector'}/${insp.inspectorModel || 'model'}`,
        action: 'ai_inspection',
        summary: `Слепая инспекция (${insp.tier || 'cheap'}): ${safeVerdict}${isUnavailable ? ' [недоступен]' : ''} (${Math.round((Number(insp.confidence) || 0) * 100)}%) — ${normalizeTextField(insp.rationale, 180)}`,
        meta: { verdict: safeVerdict, unavailable: isUnavailable, aggregateVerdict: verdict.verdict, quorumReached: verdict.quorumReached },
      });
      return this.getById(item.id);
    });
  }

  transitionStatus(id, { status, actor = 'owner', note = '', beforeMetric = '', afterMetric = '', guardTest = '' } = {}) {
    return this.#mutate(() => {
      if (!IMPROVEMENT_STATUSES.includes(status)) throw new Error(`INVALID_IMPROVEMENT_STATUS:${status}`);
      const item = this.db.prepare('SELECT * FROM improvements WHERE id = ?').get(String(id));
      if (!item) throw new Error(`IMPROVEMENT_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE improvements
        SET status = ?, updated_at_utc = ?,
            before_metric = CASE WHEN ? != '' THEN ? ELSE before_metric END,
            after_metric = CASE WHEN ? != '' THEN ? ELSE after_metric END,
            guard_test = CASE WHEN ? != '' THEN ? ELSE guard_test END
        WHERE id = ?
      `).run(
        status, now,
        normalizeTextField(beforeMetric, 200), normalizeTextField(beforeMetric, 200),
        normalizeTextField(afterMetric, 200), normalizeTextField(afterMetric, 200),
        normalizeTextField(guardTest, 300), normalizeTextField(guardTest, 300),
        item.id,
      );
      this.appendTimeline(item.id, {
        actor,
        action: 'status_changed',
        summary: `Статус: ${item.status} → ${status}${note ? ` (${normalizeTextField(note, 200)})` : ''}`,
        meta: { from: item.status, to: status, guardTest: normalizeTextField(guardTest, 200) },
      });
      return this.getById(item.id);
    });
  }

  updateKbTier(id, { kbTier, kbRecordRef = '', actor = 'owner', summary = '' } = {}) {
    return this.#mutate(() => {
      if (!KB_TIERS.includes(kbTier)) throw new Error(`INVALID_KB_TIER:${kbTier}`);
      const item = this.db.prepare('SELECT * FROM improvements WHERE id = ?').get(String(id));
      if (!item) throw new Error(`IMPROVEMENT_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      this.db.prepare('UPDATE improvements SET kb_tier = ?, kb_record_ref = ?, updated_at_utc = ? WHERE id = ?')
        .run(kbTier, normalizeTextField(kbRecordRef, 260), now, item.id);
      this.appendTimeline(item.id, {
        actor,
        action: 'kb_tier_updated',
        summary: summary || `Уровень памяти БЗ: ${item.kb_tier} → ${kbTier}${kbRecordRef ? ` (${kbRecordRef})` : ''}`,
        meta: { kbTier, kbRecordRef },
      });
      return this.getById(item.id);
    });
  }

  listInspections(improvementId) {
    return this.db.prepare('SELECT * FROM improvement_inspections WHERE improvement_id = ? ORDER BY id DESC LIMIT 20')
      .all(String(improvementId)).map(hydrateInspection);
  }

  listTimeline(improvementId) {
    return this.db.prepare('SELECT * FROM improvement_timeline WHERE improvement_id = ? ORDER BY id DESC LIMIT 40')
      .all(String(improvementId)).map(hydrateTimeline);
  }

  hasL3GateApproval(improvementId) {
    const row = this.db.prepare(
      "SELECT COUNT(*) AS c FROM improvement_timeline WHERE improvement_id = ? AND action = 'l3_gate_approved'",
    ).get(String(improvementId));
    return Number(row?.c || 0) > 0;
  }

  getById(id) {
    const row = this.db.prepare('SELECT * FROM improvements WHERE id = ?').get(String(id));
    if (!row) return null;
    const item = hydrateRow(row);
    item.inspections = this.listInspections(item.id);
    item.timeline = this.listTimeline(item.id);
    item.l3Approved = this.hasL3GateApproval(item.id);
    return item;
  }

  query({ projectId = '', status = '', severity = '', category = '', track = '', kbTier = '', search = '', limit = 60 } = {}) {
    const where = [];
    const params = [];
    if (projectId && projectId !== 'all') { where.push('project_id = ?'); params.push(String(projectId)); }
    if (status && status !== 'all') { where.push('status = ?'); params.push(String(status)); }
    if (severity && severity !== 'all') { where.push('severity = ?'); params.push(normalizeSeverity(severity)); }
    if (category && category !== 'all') { where.push('category = ?'); params.push(normalizeCategory(category)); }
    if (track && track !== 'all') { where.push('track = ?'); params.push(String(track)); }
    if (kbTier && kbTier !== 'all') { where.push('kb_tier = ?'); params.push(String(kbTier)); }
    const q = String(search || '').trim().toLowerCase();
    if (q) {
      where.push('(LOWER(id) LIKE ? OR LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(file_paths_json) LIKE ?)');
      const pat = `%${q}%`;
      params.push(pat, pat, pat, pat);
    }
    const maxRows = Math.max(1, Math.min(200, Number(limit) || 60));
    const sql = `SELECT * FROM improvements ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY CASE severity WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END, updated_at_utc DESC LIMIT ?`;
    return this.db.prepare(sql).all(...params, maxRows).map((r) => {
      const item = hydrateRow(r);
      item.inspectionCount = Number(this.db.prepare('SELECT COUNT(*) AS c FROM improvement_inspections WHERE improvement_id = ?').get(item.id)?.c || 0);
      item.timelineCount = Number(this.db.prepare('SELECT COUNT(*) AS c FROM improvement_timeline WHERE improvement_id = ?').get(item.id)?.c || 0);
      item.l3Approved = this.hasL3GateApproval(item.id);
      return item;
    });
  }

  getStats() {
    const rows = this.db.prepare('SELECT status, track, severity, kb_tier, repeat_count, project_id, project_name FROM improvements').all();
    const byStatus = {};
    const bySeverity = { P0: 0, P1: 0, P2: 0, P3: 0 };
    const byKbTier = { journal: 0, local_kb: 0, shared_kb_quarantine: 0, shared_kb_promoted: 0 };
    const projectsMap = new Map();
    let fastFixed = 0;
    let awaitingDecision = 0;
    let totalRepeatsPrevented = 0;
    for (const r of rows) {
      byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      if (bySeverity[r.severity] !== undefined) bySeverity[r.severity] += 1;
      if (byKbTier[r.kb_tier] !== undefined) byKbTier[r.kb_tier] += 1;
      if (r.track === 'fast_fix' || r.status === 'auto_fixed') fastFixed += 1;
      if (['new', 'kb_filtered', 'inspecting', 'approved', 'approved_later'].includes(r.status)) awaitingDecision += 1;
      totalRepeatsPrevented += Math.max(0, (Number(r.repeat_count) || 1) - 1);
      if (r.project_id && !projectsMap.has(r.project_id)) {
        projectsMap.set(r.project_id, { id: r.project_id, name: r.project_name || r.project_id });
      }
    }
    const inspectionsCount = Number(this.db.prepare('SELECT COUNT(*) AS c FROM improvement_inspections').get()?.c || 0);
    return {
      total: rows.length, fastFixed, awaitingDecision, totalRepeatsPrevented, inspectionsCount,
      byStatus, bySeverity, byKbTier, projects: [...projectsMap.values()],
    };
  }
}

export function openImprovementJournalStore(roots = {}) {
  const baseDir = roots?.dataDir || roots?.pluginRoot || process.cwd();
  return new ImprovementJournalStore(path.join(baseDir, 'improvement-journal.sqlite'));
}
