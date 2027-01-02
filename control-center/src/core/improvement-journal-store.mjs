import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  classifyFindingTriage,
  computeFindingFingerprint,
  computeTribunalVerdict,
  IMPROVEMENT_STATUSES,
  inferProjectAttribution,
  KB_TIERS,
  TRIBUNAL_VERDICTS,
  normalizeCategory,
  normalizeSeverity,
  normalizeTextField,
  normalizeVendor,
} from './improvement-journal-logic.mjs';
import { createWalValve, withImmediateTransaction } from './sqlite-wal-valve.mjs';

import { redactSecrets, resolveScopedPath } from './redaction.mjs';

import {
  applyActiveSuppressions,
  auditCounts,
  auditFingerprint,
  buildProjectAuditPortfolio,
  computeAuditDelta,
  computeAuditHealthScore,
  computeAuditHealthScoreV2,
  computeAuditSubIndices,
  computeCounterfactuals,
  deduplicateAuditFindings,
  evaluateAuditSlaMttr,
  redactAuditText,
} from './audit-analytics-logic.mjs';

const AUDIT_COLUMNS = `id, seq, project_id AS projectId, project_name AS projectName,
  commit_sha AS commitSha, audit_level AS auditLevel, scope_summary AS scopeSummary,
  health_score AS healthScore, health_grade AS healthGrade,
  health_score_v2 AS healthScoreV2, health_grade_v2 AS healthGradeV2,
  penalty, manifest_json AS manifestJson, sub_indices_json AS subIndicesJson,
  p0_count AS p0Count, p1_count AS p1Count, p2_count AS p2Count, p3_count AS p3Count,
  total_findings AS totalFindings, vendors_json AS vendorsJson, notes, created_at_utc AS createdAtUtc`;

const SEVERITY_RANK = Object.freeze({ P0: 3, P1: 2, P2: 1, P3: 0 });
const AUTONOMY_RANK = Object.freeze({ L3: 3, L2: 2, L1: 1 });
const SUPPRESSION_KINDS = Object.freeze(['false_positive', 'risk_accepted', 'not_useful']);

function hydrateAudit({ vendorsJson, manifestJson, subIndicesJson, ...row }) {
  const counts = auditCounts(row);
  const v2Fallback = computeAuditHealthScoreV2(counts);
  return {
    ...row,
    counts,
    healthScoreV2: Number.isFinite(Number(row.healthScoreV2)) && row.healthScoreV2 !== null ? Number(row.healthScoreV2) : v2Fallback.score,
    healthGradeV2: row.healthGradeV2 || v2Fallback.grade,
    penalty: Number.isFinite(Number(row.penalty)) && row.penalty !== null ? Number(row.penalty) : v2Fallback.penalty,
    manifest: safeJsonParse(manifestJson, {}),
    subIndices: safeJsonParse(subIndicesJson, {}),
    vendors: safeJsonParse(vendorsJson, []),
  };
}

function hydrateSuppression(row) {
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    fingerprint: row.fingerprint,
    kind: row.kind,
    actor: row.actor,
    reason: row.reason,
    evidenceHash: row.evidence_hash,
    vendor: row.vendor,
    createdAtUtc: row.created_at_utc,
    expiresAtUtc: row.expires_at_utc,
    revokedAtUtc: row.revoked_at_utc,
  };
}

const auditText = value => redactAuditText(redactSecrets(String(value ?? '').trim()));
const auditIdText = (value, maxLen = 160) => {
  const s = String(value ?? '').trim().slice(0, maxLen);
  return /^[A-Za-z0-9._:/-]+$/.test(s) ? s : auditText(s).slice(0, maxLen);
};

function sanitizeJsonObject(obj, depth = 0, budget = { left: 40 }) {
  if (depth > 4 || budget.left <= 0 || !obj || typeof obj !== 'object') return {};
  if (Array.isArray(obj)) {
    return obj.slice(0, 12).map(item => (typeof item === 'object' && item !== null ? sanitizeJsonObject(item, depth + 1, budget) : (typeof item === 'string' ? auditText(item).slice(0, 240) : item)));
  }
  const out = {};
  for (const [k, v] of Object.entries(obj).slice(0, 16)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    budget.left -= 1;
    if (budget.left < 0) break;
    const sk = auditText(k).slice(0, 80);
    if (typeof v === 'string') out[sk] = auditText(v).slice(0, 240);
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[sk] = v;
    else if (typeof v === 'object') out[sk] = sanitizeJsonObject(v, depth + 1, budget);
  }
  return out;
}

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
CREATE TABLE IF NOT EXISTS audit_suppressions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'owner',
  reason TEXT NOT NULL,
  evidence_hash TEXT NOT NULL DEFAULT '',
  vendor TEXT NOT NULL DEFAULT '',
  created_at_utc TEXT NOT NULL,
  expires_at_utc TEXT NOT NULL DEFAULT '',
  revoked_at_utc TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_audit_supp_proj ON audit_suppressions(project_id, fingerprint);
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
      this.#ensureAdditiveMigrations();
      this.walValve = createWalValve({ db: this.db, dbPath: this.dbPath });
      this.walValve.init();
    } catch (err) {
      this.close();
      throw err;
    }
  }

  #ensureAdditiveMigrations() {
    withImmediateTransaction(this.db, () => {
      const ensureCols = (table, cols) => {
        const existing = new Set(this.db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name));
        for (const [name, ddl] of cols) {
          if (!existing.has(name)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
          }
        }
      };
      ensureCols('audit_runs', [
        ['manifest_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['health_score_v2', 'INTEGER'],
        ['health_grade_v2', "TEXT NOT NULL DEFAULT ''"],
        ['penalty', 'REAL'],
        ['sub_indices_json', "TEXT NOT NULL DEFAULT '{}'"],
      ]);
      ensureCols('audit_run_findings', [
        ['line_start', 'INTEGER'],
        ['symbol', "TEXT NOT NULL DEFAULT ''"],
        ['snippet_hash', "TEXT NOT NULL DEFAULT ''"],
        ['verification_state', "TEXT NOT NULL DEFAULT 'UNVERIFIED'"],
        ['evidence_json', "TEXT NOT NULL DEFAULT '{}'"],
      ]);
    });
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
    const projectId = auditIdText(input.projectId, 120) || 'v2:main';
    const rawFindings = input.findings ?? [];
    if (!Array.isArray(rawFindings)) throw new TypeError('Expected findings array');
    const dedupFindings = rawFindings.length > 0 ? deduplicateAuditFindings(rawFindings) : [];
    const countsSource = dedupFindings.length > 0 ? { findings: dedupFindings } : input;
    const { p0, p1, p2, p3, total } = auditCounts(countsSource);
    const { score, grade } = computeAuditHealthScore({ p0, p1, p2, p3 });
    const v2 = computeAuditHealthScoreV2({ p0, p1, p2, p3 });
    const subIndices = computeAuditSubIndices(dedupFindings);
    const rawManifest = input.manifest && typeof input.manifest === 'object' ? input.manifest : {};
    const manifest = {
      commitSha: auditIdText(rawManifest.commitSha ?? input.commitSha, 128),
      dirtyTreeDigest: auditIdText(rawManifest.dirtyTreeDigest, 128),
      scopeHash: auditIdText(rawManifest.scopeHash, 128),
      auditProfile: auditIdText(rawManifest.auditProfile ?? input.auditLevel, 64),
      shardsCompleted: Number.isInteger(rawManifest.shardsCompleted) ? rawManifest.shardsCompleted : 0,
      shardsTotal: Number.isInteger(rawManifest.shardsTotal) ? rawManifest.shardsTotal : 0,
      coveredFiles: Array.isArray(rawManifest.coveredFiles)
        ? rawManifest.coveredFiles.map(p => String(p || '').replace(/\\/g, '/').trim().slice(0, 300)).filter(Boolean).slice(0, 2000)
        : [],
      toolVersions: rawManifest.toolVersions && typeof rawManifest.toolVersions === 'object' ? sanitizeJsonObject(rawManifest.toolVersions) : {},
      rawFindingsCount: rawFindings.length,
      uniqueFindingsCount: dedupFindings.length,
    };
    const vendors = (input.vendors ?? [...new Set(dedupFindings.map(f => f.vendor).filter(Boolean))]).map(auditText);
    return this.#mutate(() => {
      const { seq } = this.db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM audit_runs').get();
      const id = 'AUD-' + String(seq).padStart(4, '0');
      this.db.prepare(`INSERT INTO audit_runs
        (id, seq, project_id, project_name, commit_sha, audit_level, scope_summary, health_score,
         health_grade, health_score_v2, health_grade_v2, penalty, manifest_json, sub_indices_json,
         p0_count, p1_count, p2_count, p3_count, total_findings, vendors_json, notes, created_at_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, seq, projectId, auditText(input.projectName) || projectId, auditIdText(input.commitSha, 128),
        auditText(input.auditLevel), auditText(input.scopeSummary), score, grade,
        v2.score, v2.grade, v2.penalty, JSON.stringify(manifest), JSON.stringify(subIndices),
        p0, p1, p2, p3, total, JSON.stringify(vendors), auditText(input.notes), new Date().toISOString());
      const insert = this.db.prepare(`INSERT INTO audit_run_findings
        (run_id, fingerprint, severity, category, title, file_path, status, vendor, line_start, symbol, snippet_hash, verification_state, evidence_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const f of dedupFindings) {
        const cleanFilePath = auditText(f.filePath ?? f.file_path ?? '');
        const rawFp = auditFingerprint({
          fingerprint: f.fingerprint,
          category: f.category,
          title: f.title,
          filePath: cleanFilePath,
        });
        const lineStart = Number.isInteger(Number(f.lineStart)) && Number(f.lineStart) > 0 ? Number(f.lineStart) : null;
        const safeVer = ['VERIFIED', 'UNVERIFIED', 'DISPUTED', 'REFUTED'].includes(String(f.verificationState || '').toUpperCase())
          ? String(f.verificationState).toUpperCase()
          : 'UNVERIFIED';
        const evJson = f.evidence && typeof f.evidence === 'object' ? JSON.stringify(sanitizeJsonObject(f.evidence)) : '{}';
        insert.run(
          id,
          rawFp ? auditText(rawFp) : '',
          auditIdText(f.severity, 8).toUpperCase(),
          auditText(f.category),
          auditText(f.title),
          cleanFilePath,
          auditText(f.status),
          auditText(f.vendor),
          lineStart,
          auditText(f.symbol || ''),
          auditIdText(f.snippetHash || '', 128),
          safeVer,
          evJson,
        );
      }
      return this.getAuditRun(id);
    });
  }

  listAuditRuns({ projectId = '', limit = 100 } = {}) {
    const normProjectId = auditIdText(projectId, 120);
    const filter = normProjectId ? 'WHERE project_id = ?' : '';
    const size = Number.isInteger(limit) ? Math.max(1, Math.min(200, limit)) : 100;
    return this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs ${filter}
      ORDER BY created_at_utc DESC, seq DESC LIMIT ?`).all(...(normProjectId ? [normProjectId] : []), size).map(hydrateAudit);
  }

  getAuditRun(id) {
    const row = this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs WHERE id = ?`).get(auditIdText(id, 32));
    if (!row) return null;
    const findings = this.db.prepare(`SELECT fingerprint, severity, category, title, file_path AS filePath,
      status, vendor, line_start AS lineStart, symbol, snippet_hash AS snippetHash,
      verification_state AS verificationState, evidence_json AS evidenceJson
      FROM audit_run_findings WHERE run_id = ? ORDER BY id`).all(row.id).map(({ evidenceJson, ...f }) => ({
      ...f,
      evidence: safeJsonParse(evidenceJson, {}),
    }));
    return { ...hydrateAudit(row), findings };
  }

  diffAuditRuns(runIdA, runIdB) {
    const runA = this.getAuditRun(runIdA);
    const runB = this.getAuditRun(runIdB);
    if (!runA || !runB) return null;
    return { runA, runB, delta: computeAuditDelta(runA, runB) };
  }

  addAuditSuppression({ projectId = 'v2:main', fingerprint, kind = 'false_positive', actor = 'owner', reason, evidenceHash = '', vendor = '', ttlDays = 30 } = {}) {
    const safeProject = auditIdText(projectId, 120) || 'v2:main';
    const safeFp = auditIdText(fingerprint, 512).toLowerCase();
    const safeKind = String(kind || '').trim().toLowerCase();
    const safeReason = auditText(reason).slice(0, 600);
    if (!safeFp) throw new Error('SUPPRESSION_FINGERPRINT_REQUIRED');
    if (!SUPPRESSION_KINDS.includes(safeKind)) throw new Error(`INVALID_SUPPRESSION_KIND:${safeKind}`);
    if (!safeReason) throw new Error('SUPPRESSION_REASON_REQUIRED');
    const days = Number.isFinite(Number(ttlDays)) ? Math.max(1, Math.min(365, Math.round(Number(ttlDays)))) : 30;
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const expiresAtUtc = new Date(nowMs + days * 86_400_000).toISOString();
    return this.#mutate(() => {
      const res = this.db.prepare(`INSERT INTO audit_suppressions
        (project_id, fingerprint, kind, actor, reason, evidence_hash, vendor, created_at_utc, expires_at_utc, revoked_at_utc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '')`).run(
        safeProject, safeFp, safeKind, auditIdText(actor, 80) || 'owner', safeReason,
        auditIdText(evidenceHash, 128).toLowerCase(), auditText(vendor).slice(0, 80), now, expiresAtUtc,
      );
      const row = this.db.prepare('SELECT * FROM audit_suppressions WHERE id = ?').get(res.lastInsertRowid);
      return hydrateSuppression(row);
    });
  }

  listAuditSuppressions({ projectId = '', includeRevoked = false } = {}) {
    const where = [];
    const params = [];
    const safeProject = auditIdText(projectId, 120);
    if (safeProject) { where.push('project_id = ?'); params.push(safeProject); }
    if (!includeRevoked) where.push("revoked_at_utc = ''");
    const sql = `SELECT * FROM audit_suppressions ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC${includeRevoked ? ' LIMIT 500' : ''}`;
    return this.db.prepare(sql).all(...params).map(hydrateSuppression);
  }

  revokeAuditSuppression(id, actor = 'owner') {
    const numId = Number(id);
    if (!Number.isInteger(numId) || numId < 1) return null;
    return this.#mutate(() => {
      const existing = this.db.prepare('SELECT * FROM audit_suppressions WHERE id = ?').get(numId);
      if (!existing) return null;
      if (existing.revoked_at_utc) return hydrateSuppression(existing);
      const now = new Date().toISOString();
      this.db.prepare('UPDATE audit_suppressions SET revoked_at_utc = ? WHERE id = ? AND revoked_at_utc = ?')
        .run(now, numId, '');
      return hydrateSuppression(this.db.prepare('SELECT * FROM audit_suppressions WHERE id = ?').get(numId));
    });
  }

  getAuditAnalytics({ projectId = '', maxRuns = 200 } = {}) {
    const cap = Number.isInteger(Number(maxRuns)) ? Math.max(1, Math.min(500, Number(maxRuns))) : 200;
    const requestedProjectId = auditIdText(projectId, 120);
    const history = this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs
      ORDER BY created_at_utc DESC, seq DESC LIMIT ?`).all(cap).map(hydrateAudit);
    const selectedProjectId = requestedProjectId || history[0]?.projectId || '';
    const runs = requestedProjectId
      ? this.db.prepare(`SELECT ${AUDIT_COLUMNS} FROM audit_runs WHERE project_id = ?
          ORDER BY created_at_utc DESC, seq DESC LIMIT ?`).all(requestedProjectId, cap).map(hydrateAudit)
      : history.filter(r => r.projectId === selectedProjectId);
    const seen = new Map();
    for (const run of history) {
      const n = seen.get(run.projectId) ?? 0;
      seen.set(run.projectId, n + 1);
      if (n < 2) run.findings = this.getAuditRun(run.id).findings;
    }
    for (let i = 0; i < Math.min(2, runs.length); i += 1) {
      if (!runs[i].findings) runs[i].findings = this.getAuditRun(runs[i].id).findings;
    }
    const portfolio = buildProjectAuditPortfolio(history);
    const selected = requestedProjectId
      ? buildProjectAuditPortfolio(runs)[0] ?? null
      : portfolio.find(p => p.projectId === selectedProjectId) ?? null;
    const latestFindings = selected?.latest?.findings ?? [];
    const suppressions = selectedProjectId ? this.listAuditSuppressions({ projectId: selectedProjectId }) : [];
    const nowUtc = new Date().toISOString();
    const suppResult = applyActiveSuppressions(latestFindings, suppressions, { nowUtc });
    const subIndices = computeAuditSubIndices(suppResult.activeFindings);
    const counterfactuals = computeCounterfactuals(suppResult.activeFindings);
    const sla = evaluateAuditSlaMttr(this.query({ projectId: selectedProjectId || undefined, limit: 200 }), { nowUtc });
    return {
      portfolio,
      selectedProjectId,
      runs,
      latestRun: selected?.latest ?? null,
      previousRun: selected?.previous ?? null,
      delta: selected?.delta ?? null,
      findings: latestFindings,
      activeFindings: suppResult.activeFindings,
      suppressedFindings: suppResult.suppressedFindings,
      suppressions,
      subIndices,
      counterfactuals,
      sla,
    };
  }

  reconcileGreenCiGate({ projectId = 'v2:main', passedSuites = [], commitSha = '', actor = 'quality-gate' } = {}) {
    const safeProj = auditIdText(projectId, 120) || 'v2:main';
    const suites = (Array.isArray(passedSuites) ? passedSuites : [])
      .map(s => String(s || '').trim().toLowerCase())
      .filter(s => s && /^[a-z0-9._-]+\.(?:ps1|mjs|js|test\.mjs)$/.test(s));
    if (suites.length === 0) return { closedIds: [], count: 0 };
    const closedStatuses = new Set(['fixed', 'auto_fixed', 'rejected', 'deferred']);
    return this.#mutate(() => {
      const openCi = this.db.prepare("SELECT * FROM improvements WHERE project_id = ? AND source_kind = 'ci_gate'").all(safeProj);
      const closedIds = [];
      const now = new Date().toISOString();
      const shaLabel = auditIdText(commitSha, 40);
      for (const row of openCi) {
        if (closedStatuses.has(row.status) || row.autonomy_level === 'L3') continue;
        const hay = `${row.title} ${row.description}`.toLowerCase();
        const matched = suites.some((s) => {
          const escaped = s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          return new RegExp(`(?:^|[^a-z0-9._-])${escaped}(?=$|[^a-z0-9._-])`, 'i').test(hay);
        });
        if (!matched) continue;
        this.db.prepare('UPDATE improvements SET status = ?, updated_at_utc = ?, guard_test = CASE WHEN guard_test = ? THEN ? ELSE guard_test END WHERE id = ?')
          .run('fixed', now, '', 'scripts/quality-gate.ps1', row.id);
        this.appendTimeline(row.id, {
          actor: auditIdText(actor, 80) || 'quality-gate',
          action: 'auto_resolved_by_ci',
          summary: `Автозакрыто зелёным прогоном quality-gate${shaLabel ? ` @ ${shaLabel}` : ''}.`,
          meta: { passedSuites: suites.slice(0, 12), commitSha: shaLabel },
        });
        closedIds.push(row.id);
      }
      return { closedIds, count: closedIds.length };
    });
  }

  runLiveHygiene({ projectId = 'v2:main', passedSuites = [], closeStaleShelfware = false, activeShelfwareKeys = [], commitSha = '', actor = 'live-hygiene' } = {}) {
    const safeProj = auditIdText(projectId, 120) || 'v2:main';
    const before = this.getStats();
    const ciRes = this.reconcileGreenCiGate({ projectId: safeProj, passedSuites, commitSha, actor });
    const shelfwareClosedIds = [];
    const skippedL3Ids = [];
    if (closeStaleShelfware) {
      const activeSet = new Set((Array.isArray(activeShelfwareKeys) ? activeShelfwareKeys : []).map((k) => String(k || '').trim()).filter(Boolean));
      const closedStatuses = new Set(['fixed', 'auto_fixed', 'rejected', 'deferred']);
      this.#mutate(() => {
        const rows = this.db.prepare("SELECT * FROM improvements WHERE project_id = ? AND source_kind = 'shelfware_audit'").all(safeProj);
        const now = new Date().toISOString();
        for (const row of rows) {
          if (closedStatuses.has(row.status)) continue;
          if (row.autonomy_level === 'L3') { skippedL3Ids.push(row.id); continue; }
          const m = String(row.title || '').match(/^(?:Неподключённый элемент|Спящий модуль \(baseline\)):\s*(.+)$/);
          const key = (m?.[1] || '').trim();
          if (!key || activeSet.has(key)) continue;
          this.db.prepare('UPDATE improvements SET status = ?, updated_at_utc = ?, guard_test = CASE WHEN guard_test = ? THEN ? ELSE guard_test END WHERE id = ?')
            .run('fixed', now, '', 'scripts/verify-no-shelfware.mjs', row.id);
          this.appendTimeline(row.id, {
            actor: auditIdText(actor, 80) || 'live-hygiene',
            action: 'auto_resolved_by_hygiene',
            summary: 'Автозакрыто Live Hygiene: модуль больше не числится в baseline/unwired.',
            meta: { commitSha: auditIdText(commitSha, 40) },
          });
          shelfwareClosedIds.push(row.id);
        }
      });
    }
    const after = this.getStats();
    return {
      projectId: safeProj,
      beforeAwaiting: before.awaitingDecision,
      afterAwaiting: after.awaitingDecision,
      ciClosedIds: ciRes.closedIds,
      shelfwareClosedIds,
      skippedL3Ids,
      totalClosed: ciRes.closedIds.length + shelfwareClosedIds.length,
      stats: after,
    };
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
      const title = normalizeTextField(input.title, 240);
      if (!title) throw new Error('IMPROVEMENT_TITLE_REQUIRED');
      const description = normalizeTextField(input.description || title, 4000);
      const filePaths = (Array.isArray(input.filePaths) ? input.filePaths : [])
        .map((f) => String(f || '').trim().slice(0, 300)).filter(Boolean).slice(0, 20);
      const attributed = inferProjectAttribution({
        projectId: input.projectId,
        projectName: input.projectName,
        title,
        filePaths,
      });
      const projectId = attributed.projectId;
      const projectName = attributed.projectName;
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
        const sevEscalated = (SEVERITY_RANK[triage.severity] ?? 0) > (SEVERITY_RANK[existing.severity] ?? 0);
        const autEscalated = (AUTONOMY_RANK[triage.autonomyLevel] ?? 0) > (AUTONOMY_RANK[existing.autonomy_level] ?? 0);
        const nextSeverity = sevEscalated ? triage.severity : existing.severity;
        const nextAutonomy = autEscalated ? triage.autonomyLevel : existing.autonomy_level;
        const nextTrack = (sevEscalated || autEscalated) && ['L2', 'L3'].includes(nextAutonomy) ? 'journal' : existing.track;
        const reopened = (sevEscalated || autEscalated) && ['fixed', 'auto_fixed', 'rejected', 'deferred'].includes(existing.status);
        const nextStatus = input.forceStatus && IMPROVEMENT_STATUSES.includes(input.forceStatus)
          ? input.forceStatus
          : (reopened ? 'new' : existing.status);
        this.db.prepare(`
          UPDATE improvements
          SET repeat_count = COALESCE(repeat_count, 1) + 1, last_seen_utc = ?, updated_at_utc = ?, status = ?,
              severity = ?, autonomy_level = ?, track = ?,
              before_metric = CASE WHEN ? != '' THEN ? ELSE before_metric END,
              after_metric = CASE WHEN ? != '' THEN ? ELSE after_metric END,
              guard_test = CASE WHEN ? != '' THEN ? ELSE guard_test END
          WHERE id = ?
        `).run(
          now, now, nextStatus, nextSeverity, nextAutonomy, nextTrack,
          normalizeTextField(input.beforeMetric, 200), normalizeTextField(input.beforeMetric, 200),
          normalizeTextField(input.afterMetric, 200), normalizeTextField(input.afterMetric, 200),
          normalizeTextField(input.guardTest, 300), normalizeTextField(input.guardTest, 300),
          existing.id,
        );
        if (sevEscalated || autEscalated) {
          this.appendTimeline(existing.id, {
            actor: input.actor || finderModel || finderVendor || 'system',
            action: 'severity_escalated',
            summary: `Эскалация при повторе: ${existing.severity}/${existing.autonomy_level} → ${nextSeverity}/${nextAutonomy}.`,
            meta: { fromSeverity: existing.severity, toSeverity: nextSeverity, fromAutonomy: existing.autonomy_level, toAutonomy: nextAutonomy },
          });
        }
        this.appendTimeline(existing.id, {
          actor: input.actor || finderModel || finderVendor || 'system',
          action: 'repeat_detected',
          summary: `Повторная фиксация находки (×${nextCount}, источник: ${sourceKind}).`,
          meta: { repeatCount: nextCount, sourceKind },
        });
        return { created: false, deduplicated: true, escalated: sevEscalated || autEscalated, item: this.getById(existing.id) };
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

const THIS_PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const DEFAULT_CANONICAL_IJ_DATA_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'df-control-center');

function lexicalInside(candPath, parentPath) {
  let cand = path.resolve(String(candPath));
  let parent = path.resolve(String(parentPath));
  if (process.platform === 'win32') {
    cand = cand.toLowerCase();
    parent = parent.toLowerCase();
  }
  const sep = path.sep;
  const normParent = parent.endsWith(sep) ? parent.slice(0, -1) : parent;
  return cand === normParent || cand.startsWith(normParent + sep);
}

function resolveRealPathNearest(targetPath) {
  const realpathFn = fsSync.realpathSync.native || fsSync.realpathSync;
  let cur = path.resolve(String(targetPath));
  const tail = [];
  for (;;) {
    try {
      const realBase = realpathFn(cur);
      return tail.length > 0 ? path.join(realBase, ...tail.reverse()) : realBase;
    } catch (err) {
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        return cur;
      }
      const parent = path.dirname(cur);
      if (parent === cur) return path.resolve(String(targetPath));
      tail.push(path.basename(cur));
      cur = parent;
    }
  }
}

export function isPathInsideDir(candidate, parentDir) {
  if (!candidate || !parentDir) return false;
  if (lexicalInside(candidate, parentDir)) return true;
  return lexicalInside(resolveRealPathNearest(candidate), resolveRealPathNearest(parentDir));
}

function looksLikeRealPluginRoot(dir) {
  if (!dir) return false;
  return (
    fsSync.existsSync(path.join(dir, 'src', 'core', 'improvement-journal-store.mjs'))
    || fsSync.existsSync(path.join(dir, 'plugin.json'))
    || fsSync.existsSync(path.join(dir, 'mcp_config.json'))
  );
}

export function openImprovementJournalStore(roots = {}) {
  const explicitDataDir = String(roots?.dataDir || '').trim();
  const baseDir = explicitDataDir || String(process.env.DF_CONTROL_DATA_DIR || process.env.PLUGIN_DATA || '').trim();
  if (!baseDir) {
    throw new Error('IJ_DATA_DIR_REQUIRED: refusing to write improvement-journal.sqlite outside dataDir');
  }
  const resolvedBase = path.resolve(baseDir);
  if (isPathInsideDir(resolvedBase, THIS_PLUGIN_ROOT)) {
    throw new Error('IJ_PLUGIN_ROOT_FORBIDDEN: refusing to write improvement-journal.sqlite inside pluginRoot');
  }
  const rawPluginRoot = String(roots?.pluginRoot || '').trim();
  if (rawPluginRoot) {
    const resolvedPlugin = path.resolve(rawPluginRoot);
    if (isPathInsideDir(resolvedBase, resolvedPlugin) && (looksLikeRealPluginRoot(resolvedPlugin) || !explicitDataDir)) {
      throw new Error('IJ_PLUGIN_ROOT_FORBIDDEN: refusing to write improvement-journal.sqlite inside pluginRoot');
    }
  }
  return new ImprovementJournalStore(path.join(resolvedBase, 'improvement-journal.sqlite'));
}

export function readSqliteCountsReadOnly(root, relPath) {
  let safe;
  try {
    safe = resolveScopedPath(root, relPath);
    const st = fsSync.lstatSync(safe);
    if (!st.isFile() || st.isSymbolicLink()) return null;
  } catch {
    return null;
  }
  let db;
  try {
    db = new DatabaseSync(safe, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all().map(r => r.name);
    const counts = {};
    for (const t of tables.slice(0, 30)) {
      if (!/^[a-zA-Z0-9_]+$/.test(t)) continue;
      try {
        counts[t] = Number(db.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get()?.c || 0);
      } catch {
        counts[t] = null;
      }
    }
    return counts;
  } catch {
    return null;
  } finally {
    try { db?.close(); } catch { /* ignore close error */ }
  }
}

export function readCodeGraphEdgesReadOnly(root, relPath = '.index/code-graph.sqlite', { limit = 2000 } = {}) {
  let safe;
  try {
    safe = resolveScopedPath(root, relPath);
    const st = fsSync.lstatSync(safe);
    if (!st.isFile() || st.isSymbolicLink()) return [];
  } catch {
    return [];
  }
  let db;
  try {
    db = new DatabaseSync(safe, { readOnly: true });
    const hasEdges = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='edges'").get();
    if (!hasEdges) return [];
    const cols = new Set(db.prepare('PRAGMA table_info("edges")').all().map((r) => String(r.name || '')));
    const cap = Number.isInteger(Number(limit)) ? Math.max(1, Math.min(5000, Number(limit))) : 2000;
    if (cols.has('from_file') && cols.has('to_file')) {
      return db.prepare('SELECT from_file AS fromFile, to_file AS toFile FROM edges LIMIT ?').all(cap);
    }
    const hasNodes = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nodes'").get();
    if (hasNodes && cols.has('src_id') && cols.has('dst_id')) {
      return db.prepare(`
        SELECT n1.file_path AS fromFile, n2.file_path AS toFile
        FROM edges e
        JOIN nodes n1 ON n1.id = e.src_id
        JOIN nodes n2 ON n2.id = e.dst_id
        WHERE n1.file_path != '' AND n2.file_path != '' AND n1.file_path != n2.file_path
        LIMIT ?
      `).all(cap);
    }
    return [];
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* ignore close error */ }
  }
}
