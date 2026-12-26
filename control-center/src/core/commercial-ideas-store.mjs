import fsSync from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { IDEA_MARKETS, IDEA_STAGES, IDEA_VERDICTS, WTP_STAGES } from './commercial-ideas-logic.mjs';
import { createWalValve, withImmediateTransaction } from './sqlite-wal-valve.mjs';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS commercial_ideas (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  hypothesis TEXT NOT NULL DEFAULT '',
  target_audience TEXT NOT NULL DEFAULT '',
  monetization_model TEXT NOT NULL DEFAULT '',
  market TEXT NOT NULL DEFAULT 'ru_intl',
  estimated_mvp_weeks INTEGER NOT NULL DEFAULT 4,
  stage TEXT NOT NULL DEFAULT 'draft',
  verdict TEXT NOT NULL DEFAULT 'PENDING',
  score INTEGER NOT NULL DEFAULT 0,
  wtp_stage TEXT NOT NULL DEFAULT 'W0',
  competitor_count INTEGER NOT NULL DEFAULT 0,
  risk_score INTEGER NOT NULL DEFAULT 50,
  radar_mode TEXT NOT NULL DEFAULT '',
  radar_card_id TEXT NOT NULL DEFAULT '',
  radar_summary_json TEXT NOT NULL DEFAULT '{}',
  mini_tz_markdown TEXT NOT NULL DEFAULT '',
  watchlist_id TEXT NOT NULL DEFAULT '',
  refusal_reason TEXT NOT NULL DEFAULT '',
  created_at_utc TEXT NOT NULL,
  updated_at_utc TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ci_stage ON commercial_ideas(stage, updated_at_utc DESC);
CREATE INDEX IF NOT EXISTS idx_ci_verdict ON commercial_ideas(verdict, score DESC);
CREATE TABLE IF NOT EXISTS commercial_ideas_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

const clampText = (v, max = 2000) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const safeJson = (raw, fb) => {
  if (!raw) return fb;
  try { return JSON.parse(String(raw)); } catch { return fb; }
};

function hydrate(row) {
  if (!row) return null;
  return {
    seq: row.seq,
    id: row.id,
    title: row.title,
    hypothesis: row.hypothesis,
    targetAudience: row.target_audience,
    monetizationModel: row.monetization_model,
    market: row.market,
    estimatedMvpWeeks: Number(row.estimated_mvp_weeks) || 4,
    stage: row.stage,
    verdict: row.verdict,
    score: Number(row.score) || 0,
    wtpStage: row.wtp_stage,
    competitorCount: Number(row.competitor_count) || 0,
    riskScore: Number(row.risk_score) || 0,
    radarMode: row.radar_mode,
    radarCardId: row.radar_card_id,
    radarSummary: safeJson(row.radar_summary_json, null),
    miniTzMarkdown: row.mini_tz_markdown,
    watchlistId: row.watchlist_id,
    refusalReason: row.refusal_reason,
    createdAtUtc: row.created_at_utc,
    updatedAtUtc: row.updated_at_utc,
  };
}

export class CommercialIdeasStore {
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

  allocateNextSeq() {
    if (!this.db.isTransaction) return this.#mutate(() => this.allocateNextSeq());
    const meta = this.db.prepare("SELECT value FROM commercial_ideas_meta WHERE key = 'next_seq'").get();
    const maxRow = this.db.prepare('SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM commercial_ideas').get();
    const cur = Math.max(Number(meta?.value) || 0, Number(maxRow?.maxSeq) || 0);
    const next = cur + 1;
    this.db.prepare("INSERT INTO commercial_ideas_meta (key, value) VALUES ('next_seq', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(next));
    return next;
  }

  createIdea(input = {}) {
    const title = clampText(input.title, 200);
    if (!title) throw new Error('IDEA_TITLE_REQUIRED');
    const now = new Date().toISOString();
    const market = IDEA_MARKETS.includes(input.market) ? input.market : 'ru_intl';
    const mvpWeeks = Math.max(1, Math.min(52, Math.round(Number(input.estimatedMvpWeeks) || 4)));
    return this.#mutate(() => {
      const nextSeq = this.allocateNextSeq();
      const id = `IDEA-${String(nextSeq).padStart(4, '0')}`;
      this.db.prepare(`
        INSERT INTO commercial_ideas (
          id, title, hypothesis, target_audience, monetization_model, market,
          estimated_mvp_weeks, stage, verdict, created_at_utc, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', 'PENDING', ?, ?)
      `).run(
        id,
        title,
        clampText(input.hypothesis, 2000),
        clampText(input.targetAudience, 300),
        clampText(input.monetizationModel, 300),
        market,
        mvpWeeks,
        now,
        now,
      );
      return this.getById(id);
    });
  }

  updateIdea(id, patch = {}) {
    return this.#mutate(() => {
      const cur = this.db.prepare('SELECT * FROM commercial_ideas WHERE id = ?').get(String(id));
      if (!cur) throw new Error(`IDEA_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      const market = IDEA_MARKETS.includes(patch.market) ? patch.market : cur.market;
      const mvpWeeks = patch.estimatedMvpWeeks !== undefined
        ? Math.max(1, Math.min(52, Math.round(Number(patch.estimatedMvpWeeks) || 4)))
        : cur.estimated_mvp_weeks;
      this.db.prepare(`
        UPDATE commercial_ideas
        SET title = ?, hypothesis = ?, target_audience = ?, monetization_model = ?,
            market = ?, estimated_mvp_weeks = ?, updated_at_utc = ?
        WHERE id = ?
      `).run(
        patch.title !== undefined ? (clampText(patch.title, 200) || cur.title) : cur.title,
        patch.hypothesis !== undefined ? clampText(patch.hypothesis, 2000) : cur.hypothesis,
        patch.targetAudience !== undefined ? clampText(patch.targetAudience, 300) : cur.target_audience,
        patch.monetizationModel !== undefined ? clampText(patch.monetizationModel, 300) : cur.monetization_model,
        market,
        mvpWeeks,
        now,
        cur.id,
      );
      return this.getById(cur.id);
    });
  }

  deleteIdea(id) {
    return this.#mutate(() => {
      const res = this.db.prepare('DELETE FROM commercial_ideas WHERE id = ?').run(String(id));
      return res.changes > 0;
    });
  }

  recordRadarEvaluation(id, ev = {}) {
    return this.#mutate(() => {
      const cur = this.db.prepare('SELECT * FROM commercial_ideas WHERE id = ?').get(String(id));
      if (!cur) throw new Error(`IDEA_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      const verdict = IDEA_VERDICTS.includes(ev.verdict) ? ev.verdict : 'WATCH';
      const wtp = WTP_STAGES.includes(String(ev.wtpStage || '').toUpperCase()) ? String(ev.wtpStage).toUpperCase() : 'W0';
      this.db.prepare(`
        UPDATE commercial_ideas
        SET stage = 'verdict_ready', verdict = ?, score = ?, wtp_stage = ?,
            competitor_count = ?, risk_score = ?, radar_mode = ?, radar_card_id = ?,
            radar_summary_json = ?, mini_tz_markdown = ?, updated_at_utc = ?
        WHERE id = ?
      `).run(
        verdict,
        Math.max(0, Math.min(100, Math.round(Number(ev.score) || 0))),
        wtp,
        Math.max(0, Math.round(Number(ev.competitorCount) || 0)),
        Math.max(0, Math.min(100, Math.round(Number(ev.riskScore) || 50))),
        clampText(ev.radarMode, 40),
        clampText(ev.radarCardId, 120),
        JSON.stringify(ev.radarSummary || {}),
        clampText(ev.miniTzMarkdown, 12000),
        now,
        cur.id,
      );
      return this.getById(cur.id);
    });
  }

  transitionStage(id, { stage, watchlistId = '', refusalReason = '' } = {}) {
    return this.#mutate(() => {
      if (!IDEA_STAGES.includes(stage)) throw new Error(`INVALID_IDEA_STAGE:${stage}`);
      const cur = this.db.prepare('SELECT * FROM commercial_ideas WHERE id = ?').get(String(id));
      if (!cur) throw new Error(`IDEA_NOT_FOUND:${id}`);
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE commercial_ideas
        SET stage = ?,
            watchlist_id = CASE WHEN ? != '' THEN ? ELSE watchlist_id END,
            refusal_reason = CASE WHEN ? != '' THEN ? ELSE refusal_reason END,
            updated_at_utc = ?
        WHERE id = ?
      `).run(
        stage,
        clampText(watchlistId, 120),
        clampText(watchlistId, 120),
        clampText(refusalReason, 600),
        clampText(refusalReason, 600),
        now,
        cur.id,
      );
      return this.getById(cur.id);
    });
  }

  getById(id) {
    return hydrate(this.db.prepare('SELECT * FROM commercial_ideas WHERE id = ?').get(String(id)));
  }

  query({ stage = '', verdict = '', market = '', search = '', limit = 60 } = {}) {
    const where = [];
    const params = [];
    if (stage && stage !== 'all') { where.push('stage = ?'); params.push(String(stage)); }
    if (verdict && verdict !== 'all') { where.push('verdict = ?'); params.push(String(verdict)); }
    if (market && market !== 'all') { where.push('market = ?'); params.push(String(market)); }
    const q = String(search || '').trim().toLowerCase();
    if (q) {
      where.push('(LOWER(id) LIKE ? OR LOWER(title) LIKE ? OR LOWER(hypothesis) LIKE ?)');
      const pat = `%${q}%`;
      params.push(pat, pat, pat);
    }
    const maxRows = Math.max(1, Math.min(200, Number(limit) || 60));
    const sql = `SELECT * FROM commercial_ideas ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY CASE verdict WHEN 'GO' THEN 0 WHEN 'WATCH' THEN 1 WHEN 'PENDING' THEN 2 ELSE 3 END, score DESC, updated_at_utc DESC LIMIT ?`;
    return this.db.prepare(sql).all(...params, maxRows).map(hydrate);
  }

  getStats() {
    const rows = this.db.prepare('SELECT stage, verdict FROM commercial_ideas').all();
    const byStage = {};
    const byVerdict = { PENDING: 0, GO: 0, WATCH: 0, NO_GO: 0 };
    for (const r of rows) {
      byStage[r.stage] = (byStage[r.stage] || 0) + 1;
      if (byVerdict[r.verdict] !== undefined) byVerdict[r.verdict] += 1;
    }
    return {
      total: rows.length,
      go: byVerdict.GO,
      watch: byVerdict.WATCH,
      noGo: byVerdict.NO_GO,
      inDevelopment: byStage.in_development || 0,
      watchlist: byStage.watchlist || 0,
      archived: byStage.archived || 0,
      byStage,
      byVerdict,
    };
  }
}

export function openCommercialIdeasStore(roots = {}) {
  const baseDir = roots?.dataDir || roots?.pluginRoot || '';
  if (!baseDir) throw new Error('IDEAS_DATA_DIR_REQUIRED');
  return new CommercialIdeasStore(path.join(baseDir, 'commercial-ideas.sqlite'));
}
