import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';

function safeParseJson(raw, fallback) {
  try {
    const parsed = JSON.parse(String(raw ?? ''));
    if (parsed === null || parsed === undefined) return fallback;
    if (Array.isArray(fallback)) return Array.isArray(parsed) ? parsed : fallback;
    if (typeof fallback === 'object' && fallback !== null) {
      return (typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : fallback;
    }
    return parsed;
  } catch {
    return fallback;
  }
}

export function openReadOnlySqliteSafe(dbFile, validateSafeLocalFile) {
  if (!dbFile || typeof validateSafeLocalFile !== 'function') {
    return { ok: false, reason: 'missing', db: null };
  }
  let safeDb = '';
  try {
    if (!existsSync(dbFile)) return { ok: false, reason: 'missing', db: null };
    safeDb = validateSafeLocalFile(dbFile);
  } catch {
    return { ok: false, reason: 'unsafe_path_blocked', db: null };
  }
  if (!safeDb) return { ok: false, reason: 'missing', db: null };
  try {
    return { ok: true, reason: 'ok', db: new DatabaseSync(safeDb, { readOnly: true }) };
  } catch {
    return { ok: false, reason: 'read_error', db: null };
  }
}

export function sqliteTableExists(db, tableName) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(String(tableName || '')));
}

export function readDesktopJournalFromDisk(dataRoot, { detailId = '', validateSafeLocalFile } = {}) {
  const emptyStats = { total: 0, fastFixed: 0, awaitingDecision: 0, inspectionsCount: 0, totalRepeatsPrevented: 0, byKbTier: {}, projects: [] };
  const emptyMissing = { available: false, reason: 'missing', stats: emptyStats, items: [], detail: null };
  const emptyErr = { available: false, reason: 'read_error', stats: emptyStats, items: [], detail: null };
  if (!dataRoot || typeof validateSafeLocalFile !== 'function') return emptyMissing;
  const dbFile = path.join(dataRoot, 'improvement-journal.sqlite');
  const opened = openReadOnlySqliteSafe(dbFile, validateSafeLocalFile);
  if (!opened.ok) return opened.reason === 'missing' ? emptyMissing : emptyErr;
  const db = opened.db;
  try {
    if (!sqliteTableExists(db, 'improvements')) return emptyMissing;
    const rows = db.prepare('SELECT * FROM improvements ORDER BY seq DESC LIMIT 100').all();
    const aggRow = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN track = 'fast_fix' THEN 1 ELSE 0 END) AS fast_fixed,
        SUM(CASE WHEN COALESCE(status, 'new') NOT IN ('fixed', 'auto_fixed', 'rejected', 'deferred') THEN 1 ELSE 0 END) AS awaiting_decision,
        SUM(CASE WHEN repeat_count > 1 THEN repeat_count - 1 ELSE 0 END) AS repeats_prevented
      FROM improvements
    `).get() || {};
    const tierRows = db.prepare("SELECT COALESCE(NULLIF(kb_tier, ''), 'journal') AS tier, COUNT(*) AS c FROM improvements GROUP BY tier").all();
    const projRows = db.prepare("SELECT COALESCE(NULLIF(project_id, ''), 'default') AS id, COALESCE(NULLIF(project_name, ''), NULLIF(project_id, ''), 'default') AS name FROM improvements GROUP BY id, name ORDER BY id").all();
    const byKbTier = {};
    for (const tr of tierRows) byKbTier[String(tr.tier)] = Number(tr.c || 0);
    const projects = projRows.map((pr) => ({ id: String(pr.id), name: String(pr.name) }));
    const mapRow = (r) => ({
      id: String(r.id || ''),
      projectId: String(r.project_id || 'default'),
      projectName: String(r.project_name || r.project_id || 'default'),
      title: String(r.title || ''),
      description: String(r.description || ''),
      category: String(r.category || 'bug'),
      severity: String(r.severity || 'P2'),
      track: String(r.track || 'journal'),
      autonomyLevel: String(r.autonomy_level || 'L2'),
      status: String(r.status || 'new'),
      filePaths: safeParseJson(r.file_paths_json, []),
      repeatCount: Number(r.repeat_count || 1),
      kbCheck: safeParseJson(r.kb_check_json, {}),
      verdict: safeParseJson(r.verdict_json, {}),
      kbTier: String(r.kb_tier || 'journal'),
      guardTest: String(r.guard_test || ''),
      afterMetric: String(r.after_metric || ''),
      createdAtUtc: String(r.created_at_utc || ''),
      updatedAtUtc: String(r.updated_at_utc || ''),
    });
    const items = rows.map(mapRow);
    const hasInsp = sqliteTableExists(db, 'improvement_inspections');
    const hasTl = sqliteTableExists(db, 'improvement_timeline');
    const inspectionsCount = hasInsp ? Number(db.prepare('SELECT COUNT(*) AS c FROM improvement_inspections').get()?.c || 0) : 0;
    let detail = null;
    if (detailId) {
      const target = db.prepare('SELECT * FROM improvements WHERE id = ?').get(String(detailId));
      if (target) {
        detail = mapRow(target);
        detail.inspections = hasInsp
          ? db.prepare('SELECT * FROM improvement_inspections WHERE improvement_id = ? ORDER BY id DESC LIMIT 50').all(detail.id).map((x) => ({
            id: Number(x.id || 0),
            inspectorProvider: String(x.inspector_provider || ''),
            inspectorVendor: String(x.inspector_vendor || ''),
            inspectorModel: String(x.inspector_model || ''),
            tier: String(x.tier || ''),
            verdict: String(x.verdict || ''),
            confidence: Number(x.confidence || 0),
            rationale: String(x.rationale || ''),
            risks: safeParseJson(x.risks_json, []),
            tokensUsed: Number(x.tokens_used || 0),
            costUsd: Number(x.cost_usd || 0),
            createdAtUtc: String(x.created_at_utc || ''),
          }))
          : [];
        detail.timeline = hasTl
          ? db.prepare('SELECT * FROM improvement_timeline WHERE improvement_id = ? ORDER BY id DESC LIMIT 50').all(detail.id).map((x) => ({
            id: Number(x.id || 0),
            actor: String(x.actor || ''),
            action: String(x.action || ''),
            summary: String(x.summary || ''),
            createdAtUtc: String(x.created_at_utc || ''),
          }))
          : [];
      }
    }
    const totalCount = Number(aggRow.total || 0);
    return {
      available: true,
      truncated: items.length < totalCount,
      stats: {
        total: totalCount,
        fastFixed: Number(aggRow.fast_fixed || 0),
        awaitingDecision: Number(aggRow.awaiting_decision || 0),
        inspectionsCount,
        totalRepeatsPrevented: Number(aggRow.repeats_prevented || 0),
        byKbTier,
        projects,
      },
      items,
      detail,
    };
  } catch {
    return emptyErr;
  } finally {
    try { db?.close(); } catch {}
  }
}

export function readDesktopCommercialIdeasFromDisk(dataRoot, { detailId = '', validateSafeLocalFile } = {}) {
  const emptyStats = { total: 0, go: 0, watch: 0, inDevelopment: 0 };
  const emptyMissing = { available: false, reason: 'missing', stats: emptyStats, items: [], detail: null };
  const emptyErr = { available: false, reason: 'read_error', stats: emptyStats, items: [], detail: null };
  if (!dataRoot || typeof validateSafeLocalFile !== 'function') return emptyMissing;
  const dbFile = path.join(dataRoot, 'commercial-ideas.sqlite');
  const opened = openReadOnlySqliteSafe(dbFile, validateSafeLocalFile);
  if (!opened.ok) return opened.reason === 'read_error' ? emptyErr : emptyMissing;
  const db = opened.db;
  try {
    if (!sqliteTableExists(db, 'commercial_ideas')) return emptyMissing;
    const rows = db.prepare('SELECT * FROM commercial_ideas ORDER BY seq DESC LIMIT 100').all();
    const aggRow = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN verdict = 'GO' THEN 1 ELSE 0 END) AS go_cnt,
        SUM(CASE WHEN verdict = 'WATCH' THEN 1 ELSE 0 END) AS watch_cnt,
        SUM(CASE WHEN stage = 'in_development' THEN 1 ELSE 0 END) AS in_dev_cnt
      FROM commercial_ideas
    `).get() || {};
    const mapRow = (r) => ({
      id: String(r.id || ''),
      title: String(r.title || ''),
      hypothesis: String(r.hypothesis || ''),
      targetAudience: String(r.target_audience || ''),
      monetizationModel: String(r.monetization_model || ''),
      market: String(r.market || 'ru_intl'),
      estimatedMvpWeeks: Number(r.estimated_mvp_weeks || 4),
      stage: String(r.stage || 'draft'),
      verdict: String(r.verdict || 'PENDING'),
      score: Number(r.score || 0),
      wtpStage: String(r.wtp_stage || 'W0'),
      competitorCount: Number(r.competitor_count || 0),
      riskScore: Number(r.risk_score || 0),
      radarMode: String(r.radar_mode || ''),
      radarSummary: safeParseJson(r.radar_summary_json, {}),
      miniTzMarkdown: String(r.mini_tz_markdown || ''),
      refusalReason: String(r.refusal_reason || ''),
      createdAtUtc: String(r.created_at_utc || ''),
      updatedAtUtc: String(r.updated_at_utc || ''),
    });
    const items = rows.map(mapRow);
    const stats = {
      total: Number(aggRow.total || 0),
      go: Number(aggRow.go_cnt || 0),
      watch: Number(aggRow.watch_cnt || 0),
      inDevelopment: Number(aggRow.in_dev_cnt || 0),
    };
    const target = detailId ? db.prepare('SELECT * FROM commercial_ideas WHERE id = ?').get(String(detailId)) : null;
    const detail = target ? mapRow(target) : null;
    return { available: true, truncated: items.length < stats.total, stats, items, detail };
  } catch {
    return emptyErr;
  } finally {
    try { db?.close(); } catch {}
  }
}
