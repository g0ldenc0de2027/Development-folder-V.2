import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJsonSafe, writeJsonAtomic } from '../core/config-store.mjs';
import { runBlindTribunal } from '../core/improvement-inspector-runner.mjs';
import {
  evaluateSharedKbPromotionGates,
  IMPROVEMENT_CATEGORIES,
  IMPROVEMENT_SEVERITIES,
  IMPROVEMENT_STATUSES,
  INSPECTOR_ROSTER,
  normalizeTextField,
  parseAuditFindingsPayload,
  runKbMemoryFilter,
} from '../core/improvement-journal-logic.mjs';
import { openImprovementJournalStore, readCodeGraphEdgesReadOnly } from '../core/improvement-journal-store.mjs';
import { runShelfwareAudit } from '../core/shelfware-audit-bridge.mjs';
import { redactSecrets } from '../core/redaction.mjs';

import { auditFingerprint, exportAuditReport } from '../core/audit-analytics-logic.mjs';
import { collectGitChurnMap, runCombineAudit, verifyAuditFindingsAgainstDisk } from '../core/audit-harvester.mjs';
import { buildAuditTraceLinks, computeHotspotMap, planRemediationWaves } from '../core/audit-remediation-logic.mjs';
import { buildImmunityLockPayload, buildPreTaskRecallBlock } from '../core/audit-immunity-logic.mjs';
import { computeVendorPrecisionScoreboard, runFaultInjectionRecallEval } from '../core/audit-verifier-logic.mjs';
import {
  classifyMemorySentenceZeroLlm,
  computeVersionFreeStackSig,
  reconcileDeathCondition,
} from '../core/kb-provenance-consolidation.mjs';

const countSchema = { type: 'integer', minimum: 0, maximum: 100000000 };
const countFields = { p0: countSchema, p1: countSchema, p2: countSchema, p3: countSchema };

const SUPPORTED_ACTIONS = [
  'record_audit_run', 'list_audit_runs', 'get_audit_analytics', 'export_audit_report',
  'diff_audit_runs', 'suppress_audit_finding', 'list_audit_suppressions', 'revoke_audit_suppression', 'reconcile_ci_gate',
  'run_combine_audit', 'verify_audit_findings', 'get_vendor_scoreboard',
  'get_hotspot_map', 'plan_remediation_waves', 'get_audit_trace_links', 'run_live_hygiene',
  'build_immunity_lock', 'get_pre_task_recall',
  'list', 'get', 'stats', 'kb_check', 'preview_kb_promotion',
  'add_finding', 'record_fast_fix', 'import_audit_findings',
  'run_ai_inspection', 'update_status', 'record_fix_outcome',
  'save_to_local_kb', 'auto_promote_local_kb', 'promote_to_shared_kb', 'reconcile_shared_kb', 'approve_l3_gate',
  'audit_shelfware', 'seed_shelfware_findings', 'run_nightly_audit',
];

const NIGHTLY_SIDECAR_ID = 'df-nightly-improvement-audit';

function formatScheduleLabel(cronExpr) {
  const raw = String(cronExpr || '').trim();
  const m = raw.match(/^(?:CRON_TZ=(\S+)\s+)?(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/);
  if (!m) return raw.slice(0, 32);
  const tz = m[1] || '';
  const mm = String(Number(m[2])).padStart(2, '0');
  const hh = String(Number(m[3])).padStart(2, '0');
  const tzShort = tz === 'Europe/Moscow' ? 'MSK' : (tz ? tz.split('/').pop() : 'UTC');
  return `${hh}:${mm} ${tzShort}`;
}

export function readNightlyScheduleStatus({ homeDir = os.homedir() } = {}) {
  const fallback = { configured: false, sidecarId: NIGHTLY_SIDECAR_ID, displayName: 'DF Nightly Improvement Audit', scheduleLabel: '' };
  try {
    const file = path.join(homeDir, '.gemini', 'config', 'sidecars', NIGHTLY_SIDECAR_ID, 'sidecar.json');
    if (!fsSync.existsSync(file)) return fallback;
    assertNoSymlink(file);
    const st = fsSync.statSync(file);
    if (!st.isFile() || st.size > 32768) return fallback;
    const parsed = JSON.parse(fsSync.readFileSync(file, 'utf8'));
    const cronArg = Array.isArray(parsed?.args) ? String(parsed.args[0] || '') : '';
    return {
      configured: true,
      sidecarId: NIGHTLY_SIDECAR_ID,
      displayName: String(parsed?.display_name || fallback.displayName).slice(0, 80),
      scheduleLabel: formatScheduleLabel(cronArg),
    };
  } catch {
    return fallback;
  }
}

function recoverable(code, guidance, extra = {}) {
  return { ok: false, recoverable: true, code, guidance, ...extra };
}

function assertNoSymlink(targetPath) {
  let cur = path.resolve(targetPath);
  for (let i = 0; i < 64; i += 1) {
    try {
      if (fsSync.lstatSync(cur).isSymbolicLink()) throw new Error('KB_PATH_SYMLINK_BLOCKED');
    } catch (err) {
      if (err?.message === 'KB_PATH_SYMLINK_BLOCKED') throw err;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') throw err;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
}

async function loadKbCorpusRecords(roots = {}) {
  const out = [];
  const sources = [
    { scope: 'local_kb', file: roots?.v2Root ? path.join(roots.v2Root, 'knowledge', 'catalog.json') : '' },
    { scope: 'shared_kb', file: roots?.kbRoot ? path.join(roots.kbRoot, 'knowledge', 'catalog.json') : '' },
  ];
  let sharedProjectId = 'shared-kb';
  for (const src of sources) {
    if (!src.file || !fsSync.existsSync(src.file)) continue;
    const cat = await readJsonSafe(src.file, null);
    if (src.scope === 'shared_kb' && typeof cat?.projectId === 'string' && cat.projectId.trim()) {
      sharedProjectId = cat.projectId.trim();
    }
    const records = Array.isArray(cat?.records) ? cat.records : [];
    for (const r of records) {
      if (!r?.id) continue;
      out.push({
        id: String(r.id),
        scope: src.scope,
        title: String(r.title || r.id),
        summary: String(r.summary || ''),
        body: String(r.body || r.summary || ''),
        tags: Array.isArray(r.tags) ? r.tags : [],
        status: String(r.status || 'accepted'),
      });
    }
  }
  const localInbox = roots?.v2Root ? path.join(roots.v2Root, 'knowledge', 'inbox') : '';
  if (localInbox && fsSync.existsSync(localInbox)) {
    const entries = await fs.readdir(localInbox, { withFileTypes: true }).catch(() => []);
    for (const e of entries.slice(0, 40)) {
      if (!e.isFile() || !e.name.endsWith('.md')) continue;
      const body = await fs.readFile(path.join(localInbox, e.name), 'utf8').catch(() => '');
      const titleLine = body.split(/\r?\n/).find((l) => l.startsWith('# ')) || e.name;
      out.push({
        id: `local-inbox:${e.name.replace(/\.md$/i, '')}`,
        scope: 'local_kb_inbox',
        title: titleLine.replace(/^#\s*/, '').slice(0, 140),
        body: body.slice(0, 1500),
        status: 'accepted',
      });
    }
  }
  const sharedInbox = roots?.kbRoot ? path.join(roots.kbRoot, 'data', 'knowledge', 'inbox') : '';
  if (sharedInbox && fsSync.existsSync(sharedInbox)) {
    const entries = await fs.readdir(sharedInbox, { withFileTypes: true }).catch(() => []);
    for (const e of entries.slice(0, 40)) {
      if (!e.isFile() || !e.name.endsWith('.json')) continue;
      const doc = await readJsonSafe(path.join(sharedInbox, e.name), null);
      if (!doc?.id || !doc?.title) continue;
      out.push({
        id: String(doc.id),
        scope: 'shared_kb_inbox',
        title: String(doc.title).slice(0, 140),
        body: String(doc.text || doc.summary || '').slice(0, 1500),
        status: 'accepted',
      });
    }
  }
  return { records: out, sharedProjectId };
}

async function renameWithRetry(src, dst) {
  for (let i = 0; i < 4; i += 1) {
    try {
      await fs.rename(src, dst);
      return;
    } catch (err) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(err?.code) || i === 3) throw err;
      await new Promise((r) => setTimeout(r, 40 * (i + 1)));
    }
  }
}

export function createImprovementJournalModule({ cliExecutor = null } = {}) {
  function withStore(roots, fn) {
    const journal = openImprovementJournalStore(roots);
    try {
      return fn(journal);
    } finally {
      journal.close();
    }
  }

  return {
    id: 'improvement-journal',
    tools: [
      {
        name: 'app_improvement_journal_action',
        title: 'Improvement Journal, AI Inspector Tribunal & 3-Tier KB Accounting',
        description: 'Records fast-fixes and serious/audit findings (IMP-NNNN) with fingerprint deduplication, runs 0-token Local/Shared KB filtering, executes blind cross-vendor AI inspection, enforces L3 human gates, saves project lessons to Local KB2 inbox, and promotes repeated/high-impact error classes to Shared KB quarantine.',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', enum: SUPPORTED_ACTIONS },
            format: { type: 'string', enum: ['markdown', 'html', 'json', 'sarif'] },
            runIdA: { type: 'string', maxLength: 32 },
            runIdB: { type: 'string', maxLength: 32 },
            fingerprint: { type: 'string', maxLength: 512 },
            suppressionId: { type: 'integer', minimum: 1 },
            kind: { type: 'string', enum: ['false_positive', 'risk_accepted', 'not_useful'] },
            reason: { type: 'string', maxLength: 600 },
            evidenceHash: { type: 'string', maxLength: 128 },
            vendor: { type: 'string', maxLength: 80 },
            ttlDays: { type: 'integer', minimum: 1, maximum: 365 },
            includeRevoked: { type: 'boolean' },
            passedSuites: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 120 } },
            profile: { type: 'string', enum: ['A1', 'A2', 'A3'] },
            maxShards: { type: 'integer', minimum: 1, maximum: 8 },
            maxCommits: { type: 'integer', minimum: 10, maximum: 400 },
            maxFilesPerWave: { type: 'integer', minimum: 1, maximum: 30 },
            maxItemsPerWave: { type: 'integer', minimum: 1, maximum: 20 },
            maxTokens: { type: 'integer', minimum: 24, maximum: 250 },
            targetFiles: { type: 'array', maxItems: 40, items: { type: 'string', maxLength: 300 } },
            closeStaleBaseline: { type: 'boolean' },
            prs: {
              type: 'array', maxItems: 100,
              items: {
                type: 'object', additionalProperties: false,
                properties: {
                  number: { type: 'integer', minimum: 1 },
                  title: { type: 'string', maxLength: 240 },
                  headRefName: { type: 'string', maxLength: 160 },
                  branch: { type: 'string', maxLength: 160 },
                  state: { type: 'string', maxLength: 32 },
                  url: { type: 'string', maxLength: 300 },
                },
              },
            },
            projectDir: { type: 'string', maxLength: 500 },
            manifest: { type: 'object', additionalProperties: true },
            commitSha: { type: 'string', maxLength: 128 },
            auditLevel: { type: 'string', maxLength: 64 },
            scopeSummary: { type: 'string', maxLength: 2000 },
            notes: { type: 'string', maxLength: 4000 },
            vendors: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 100 } },
            ...countFields,
            counts: { type: 'object', additionalProperties: false, properties: countFields },
            findings: {
              type: 'array', maxItems: 2000,
              items: {
                type: 'object', additionalProperties: false, required: ['severity'],
                properties: {
                  fingerprint: { type: 'string', maxLength: 512 },
                  severity: { type: 'string', enum: ['P0', 'P1', 'P2', 'P3'] },
                  category: { type: 'string', maxLength: 128 },
                  title: { type: 'string', maxLength: 500 },
                  filePath: { type: 'string', maxLength: 500 },
                  status: { type: 'string', maxLength: 64 },
                  vendor: { type: 'string', maxLength: 100 },
                  lineStart: { type: 'integer', minimum: 1, maximum: 10000000 },
                  symbol: { type: 'string', maxLength: 160 },
                  snippetHash: { type: 'string', maxLength: 128 },
                  verificationState: { type: 'string', enum: ['VERIFIED', 'UNVERIFIED', 'DISPUTED', 'REFUTED'] },
                  evidence: { type: 'object', additionalProperties: true },
                },
              },
            },
            id: { type: 'string', maxLength: 32 },
            projectId: { type: 'string', maxLength: 120 },
            projectName: { type: 'string', maxLength: 160 },
            title: { type: 'string', maxLength: 240 },
            description: { type: 'string', maxLength: 4000 },
            category: { type: 'string', enum: IMPROVEMENT_CATEGORIES },
            severity: { type: 'string', enum: IMPROVEMENT_SEVERITIES },
            status: { type: 'string', enum: IMPROVEMENT_STATUSES },
            track: { type: 'string', enum: ['fast_fix', 'journal'] },
            kbTier: { type: 'string', maxLength: 40 },
            sourceKind: { type: 'string', maxLength: 48 },
            finderVendor: { type: 'string', maxLength: 64 },
            finderModel: { type: 'string', maxLength: 120 },
            filePaths: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: 20 },
            payload: { type: 'string', maxLength: 32000 },
            tier: { type: 'string', enum: ['auto', 'cheap', 'heavy'] },
            maxInspectors: { type: 'integer', minimum: 1, maximum: 4 },
            maxItems: { type: 'integer', minimum: 0, maximum: 10 },
            seed: { type: 'boolean' },
            note: { type: 'string', maxLength: 500 },
            beforeMetric: { type: 'string', maxLength: 200 },
            afterMetric: { type: 'string', maxLength: 200 },
            guardTest: { type: 'string', maxLength: 300 },
            search: { type: 'string', maxLength: 160 },
            dryRun: { type: 'boolean' },
            limit: { type: 'integer', minimum: 1, maximum: 200 },
          },
          required: ['action'],
        },
        visibility: ['model', 'app'],
        async handler(args, ctx) {
          const { roots, store: cfgStore } = ctx;
          const action = String(args?.action || '');

          if (action === 'record_audit_run') {
            return withStore(roots, journal => ({ ok: true, run: journal.recordAuditRun(args) }));
          }
          if (action === 'list_audit_runs') {
            return withStore(roots, journal => ({ ok: true, runs: journal.listAuditRuns(args) }));
          }
          if (action === 'get_audit_analytics' || action === 'export_audit_report') {
            return withStore(roots, journal => {
              const analytics = journal.getAuditAnalytics(args);
              if (action === 'export_audit_report' && String(args?.projectId || '').trim() && analytics.runs.length === 0) {
                return recoverable('AUDIT_PROJECT_NOT_FOUND', `История аудитов для проекта "${String(args.projectId).trim()}" не найдена.`);
              }
              if (action === 'get_audit_analytics') return { ok: true, ...analytics };
              const report = exportAuditReport({
                projectName: analytics.latestRun?.projectName, projectId: analytics.selectedProjectId,
                runs: analytics.runs.slice(0, 50).map(run => run.findings ? run : journal.getAuditRun(run.id)),
                delta: analytics.delta, format: args.format, redactFn: redactSecrets,
              });
              return { ok: true, report, truncated: analytics.runs.length > 50, totalRuns: analytics.runs.length };
            });
          }
          if (action === 'diff_audit_runs') {
            return withStore(roots, journal => {
              const diff = journal.diffAuditRuns(args?.runIdA, args?.runIdB);
              if (!diff) return recoverable('AUDIT_RUN_NOT_FOUND', 'Один или оба запуска аудита не найдены.');
              return { ok: true, ...diff };
            });
          }
          if (action === 'suppress_audit_finding') {
            return withStore(roots, journal => {
              const suppression = journal.addAuditSuppression(args);
              return { ok: true, suppression };
            });
          }
          if (action === 'list_audit_suppressions') {
            return withStore(roots, journal => ({ ok: true, suppressions: journal.listAuditSuppressions(args) }));
          }
          if (action === 'revoke_audit_suppression') {
            return withStore(roots, journal => {
              const suppression = journal.revokeAuditSuppression(args?.suppressionId, 'owner');
              if (!suppression) return recoverable('SUPPRESSION_NOT_FOUND', 'Запись подавления не найдена.');
              return { ok: true, suppression };
            });
          }
          if (action === 'reconcile_ci_gate') {
            return withStore(roots, journal => {
              const res = journal.reconcileGreenCiGate(args);
              return { ok: true, ...res, stats: journal.getStats() };
            });
          }
          if (action === 'run_combine_audit') {
            const pDir = String(args?.projectDir || roots?.v2Root || '').trim();
            if (!pDir) return recoverable('PROJECT_DIR_REQUIRED', 'Укажите каталог проекта для запуска аудита.');
            const res = await runCombineAudit({
              profile: args?.profile || 'A1',
              projectDir: pDir,
              projectId: args?.projectId || 'v2:main',
              projectName: args?.projectName || 'Development folder V.2',
              roots,
              cliExecutor,
              maxShards: args?.maxShards || 3,
            });
            await cfgStore?.appendOperatorAudit?.('run_combine_audit', args?.projectId || 'v2:main', `profile=${res.profile};shards=${res.shardStats.completed}/${res.shardStats.planned}`);
            return res;
          }
          if (action === 'verify_audit_findings') {
            const pDir = String(args?.projectDir || roots?.v2Root || '').trim();
            if (!pDir) return recoverable('PROJECT_DIR_REQUIRED', 'Укажите каталог проекта для проверки находок.');
            const verification = await verifyAuditFindingsAgainstDisk(args?.findings || [], { projectDir: pDir });
            return { ok: true, ...verification };
          }
          if (action === 'get_vendor_scoreboard') {
            return withStore(roots, journal => {
              const rawRuns = journal.listAuditRuns({ projectId: args?.projectId || '', limit: 50 });
              const runsWithFindings = rawRuns.map(r => journal.getAuditRun(r.id)).filter(Boolean);
              const suppressions = journal.listAuditSuppressions({ projectId: args?.projectId || '' });
              const vendors = computeVendorPrecisionScoreboard(runsWithFindings, suppressions);
              const recallEval = runFaultInjectionRecallEval();
              return { ok: true, vendors, recallEval, recallEvalMode: 'synthetic_selftest', runsAnalyzed: runsWithFindings.length };
            });
          }
          if (action === 'get_hotspot_map') {
            const trustedRoot = roots?.v2Root ? path.resolve(roots.v2Root) : '';
            if (args?.projectDir && (!trustedRoot || path.resolve(String(args.projectDir)) !== trustedRoot)) {
              return recoverable('UNREGISTERED_PROJECT_DIR', 'Для public-read действия разрешён только зарегистрированный корень проекта.');
            }
            const pDir = trustedRoot;
            const churnRes = pDir ? await collectGitChurnMap(pDir, { maxCommits: args?.maxCommits || 120 }) : { ok: false, churn: {} };
            const graphEdges = pDir ? readCodeGraphEdgesReadOnly(pDir) : [];
            return withStore(roots, (journal) => {
              const analytics = journal.getAuditAnalytics({ projectId: args?.projectId || '' });
              const items = journal.query({ projectId: args?.projectId || undefined, limit: 200 });
              const combined = [...(analytics.activeFindings || []), ...items];
              const map = computeHotspotMap([], {
                gitChurn: churnRes.churn,
                graphEdges,
                findings: combined,
                limit: args?.limit || 30,
              });
              return { ok: true, gitChurnOk: churnRes.ok, graphEdgesCount: graphEdges.length, ...map };
            });
          }
          if (action === 'plan_remediation_waves') {
            const trustedRoot = roots?.v2Root ? path.resolve(roots.v2Root) : '';
            if (args?.projectDir && (!trustedRoot || path.resolve(String(args.projectDir)) !== trustedRoot)) {
              return recoverable('UNREGISTERED_PROJECT_DIR', 'Для public-read действия разрешён только зарегистрированный корень проекта.');
            }
            const pDir = trustedRoot;
            const graphEdges = pDir ? readCodeGraphEdgesReadOnly(pDir) : [];
            return withStore(roots, (journal) => {
              const analytics = journal.getAuditAnalytics({ projectId: args?.projectId || '' });
              const items = journal.query({ projectId: args?.projectId || undefined, limit: 200 });
              const openItems = items.filter((it) => !['fixed', 'auto_fixed', 'rejected', 'deferred'].includes(it.status));
              const merged = [];
              const seenFp = new Set();
              for (const entry of [...openItems, ...(analytics.activeFindings || [])]) {
                const fp = String(entry?.fingerprint || auditFingerprint(entry) || '').trim().toLowerCase();
                if (fp && seenFp.has(fp)) continue;
                if (fp) seenFp.add(fp);
                merged.push(entry);
              }
              const plan = planRemediationWaves(merged, {
                graphEdges,
                maxFilesPerWave: args?.maxFilesPerWave || 8,
                maxItemsPerWave: args?.maxItemsPerWave || 5,
              });
              return { ok: true, sourceCount: merged.length, graphEdgesCount: graphEdges.length, ...plan };
            });
          }
          if (action === 'get_audit_trace_links') {
            return withStore(roots, (journal) => {
              const rawRuns = journal.listAuditRuns({ projectId: args?.projectId || '', limit: 30 });
              const runs = rawRuns.map((r) => journal.getAuditRun(r.id)).filter(Boolean);
              const items = journal.query({ projectId: args?.projectId || undefined, limit: 200 });
              const trace = buildAuditTraceLinks({ runs, items, prs: Array.isArray(args?.prs) ? args.prs : [] });
              return { ok: true, ...trace };
            });
          }
          if (action === 'run_live_hygiene') {
            const targetProjectId = String(args?.projectId || 'v2:main').trim() || 'v2:main';
            let activeShelfwareKeys = [];
            let shelfwareChecked = false;
            if (args?.closeStaleBaseline) {
              if (targetProjectId !== 'v2:main') {
                return recoverable('HYGIENE_PROJECT_UNSUPPORTED', 'Авто-сверка baseline No-Shelfware поддерживается только для v2:main.');
              }
              const sw = await runShelfwareAudit(roots);
              if (!sw?.ok) return recoverable('SHELFWARE_AUDIT_FAILED', sw?.guidance || 'Не удалось проверить baseline No-Shelfware.');
              shelfwareChecked = true;
              activeShelfwareKeys = [
                ...(Array.isArray(sw.regressions) ? sw.regressions : []),
                ...(Array.isArray(sw.sleeping) ? sw.sleeping : []),
              ].map((x) => String(x?.id || '').trim()).filter(Boolean);
            }
            const res = withStore(roots, (journal) => journal.runLiveHygiene({
              projectId: targetProjectId,
              passedSuites: Array.isArray(args?.passedSuites) ? args.passedSuites : [],
              closeStaleShelfware: Boolean(args?.closeStaleBaseline && shelfwareChecked),
              activeShelfwareKeys,
              commitSha: args?.commitSha || '',
              actor: 'live-hygiene',
            }));
            await cfgStore?.appendOperatorAudit?.('run_live_hygiene', res.projectId, `closed=${res.totalClosed}`);
            return { ok: true, shelfwareChecked, ...res };
          }
          if (action === 'build_immunity_lock') {
            return withStore(roots, (journal) => {
              const item = journal.getById(args?.id || '');
              if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
              const lock = buildImmunityLockPayload(item, { maxTokens: args?.maxTokens ?? 70, redactFn: redactSecrets });
              return { ok: true, itemId: item.id, lock };
            });
          }
          if (action === 'get_pre_task_recall') {
            return withStore(roots, (journal) => {
              const items = journal.query({ projectId: args?.projectId || undefined, limit: 200 });
              const recall = buildPreTaskRecallBlock(items, {
                targetFiles: Array.isArray(args?.targetFiles) ? args.targetFiles : [],
                maxTokens: args?.maxTokens ?? 250,
                maxItems: args?.maxItems ?? 5,
                redactFn: redactSecrets,
              });
              return { ok: true, ...recall };
            });
          }
          if (action === 'stats') {
            return withStore(roots, (journal) => ({ ok: true, stats: journal.getStats(), roster: INSPECTOR_ROSTER }));
          }
          if (action === 'audit_shelfware') {
            return await runShelfwareAudit(roots);
          }
          const seedShelfwareIntoJournal = async (report) => {
            const allCandidates = [
              ...(Array.isArray(report.regressions) ? report.regressions : []).map((r) => ({ ...r, severity: 'P1', group: 'unwired' })),
              ...(Array.isArray(report.sleeping) ? report.sleeping : []).map((s) => ({ ...s, severity: 'P2', group: 'sleeping' })),
            ];
            const candidates = allCandidates.slice(0, 50);
            const totalCandidates = allCandidates.length;
            const truncated = totalCandidates > candidates.length;
            const activeKeys = new Set(allCandidates.map((c) => String(c.id || '').trim()).filter(Boolean));
            const corpus = await loadKbCorpusRecords(roots);
            const seeded = withStore(roots, (journal) => {
              let createdCount = 0;
              let deduplicatedCount = 0;
              let autoClosedCount = 0;
              for (const c of candidates) {
                const res = journal.upsertFinding({
                  projectId: 'v2:main',
                  projectName: 'Development folder V.2',
                  title: c.group === 'unwired'
                    ? `Неподключённый элемент: ${c.id}`
                    : `Спящий модуль (baseline): ${c.id}`,
                  description: `Обнаружен сканером verify-no-shelfware.mjs (${c.subsystem}/${c.kind}, статус: ${c.group}). Требуется решение: подключить в живой рантайм, оставить в плане v2.0 или удалить.`,
                  category: 'shelfware',
                  severity: c.severity,
                  filePaths: c.id.includes('/') ? [c.id] : [],
                  sourceKind: 'shelfware_audit',
                  finderVendor: 'unknown',
                  finderModel: 'verify-no-shelfware',
                });
                if (res.created) createdCount += 1;
                if (res.deduplicated) deduplicatedCount += 1;
                const kbCheck = runKbMemoryFilter(res.item, corpus.records);
                journal.saveKbCheck(res.item.id, kbCheck, 'kb-filter');
              }
              if (!truncated && report.status === 'pass') {
                const closedStatuses = new Set(['fixed', 'auto_fixed', 'rejected', 'deferred']);
                const openAll = journal.query({ limit: 200 });
                for (const item of openAll) {
                  if (item.sourceKind !== 'shelfware_audit' || closedStatuses.has(item.status) || item.autonomyLevel === 'L3') continue;
                  const titleMatch = String(item.title || '').match(/^(?:Неподключённый элемент|Спящий модуль \(baseline\)):\s*(.+)$/);
                  const targetKey = (titleMatch?.[1] || item.filePaths?.[0] || '').trim();
                  if (!targetKey || activeKeys.has(targetKey)) continue;
                  journal.transitionStatus(item.id, {
                    status: 'fixed',
                    actor: 'verify-no-shelfware',
                    guardTest: 'scripts/verify-no-shelfware.mjs',
                    note: 'Авто-закрыто: элемент подключён и прошёл verify-no-shelfware.',
                  });
                  autoClosedCount += 1;
                }
              }
              return { createdCount, deduplicatedCount, autoClosedCount, stats: journal.getStats() };
            });
            return { totals: report.totals, seededCount: candidates.length, totalCandidates, truncated, ...seeded };
          };

          if (action === 'seed_shelfware_findings') {
            const report = await runShelfwareAudit(roots);
            if (!report.ok) return report;
            const seeded = await seedShelfwareIntoJournal(report);
            await cfgStore?.appendOperatorAudit?.('seed_shelfware_findings', 'verify-no-shelfware', `created=${seeded.createdCount} dedup=${seeded.deduplicatedCount} autoClosed=${seeded.autoClosedCount}`);
            return { ok: true, ...seeded };
          }
          if (action === 'run_nightly_audit') {
            const shelfware = await runShelfwareAudit(roots);
            const seeded = shelfware.ok && args?.seed !== false ? await seedShelfwareIntoJournal(shelfware) : null;
            const safeMax = Math.max(0, Math.min(10, Math.round(Number(args?.maxItems ?? 3))));
            const safeInspectors = Math.max(1, Math.min(3, Math.round(Number(args?.maxInspectors ?? 2))));
            const safeTier = ['auto', 'cheap', 'heavy'].includes(args?.tier) ? args.tier : 'cheap';
            const pending = safeMax > 0 ? withStore(roots, (j) => j.query({ status: 'new', limit: safeMax })) : [];
            const corpus = pending.length > 0 ? await loadKbCorpusRecords(roots) : { records: [] };
            let inspectedCount = 0;
            let unavailableCount = 0;
            let failedCount = 0;
            let skippedCount = 0;
            const results = [];
            for (const candidate of pending) {
              try {
                let target = candidate;
                if (!target.kbCheck) {
                  const kbCheck = runKbMemoryFilter(target, corpus.records);
                  target = withStore(roots, (j) => j.saveKbCheck(target.id, kbCheck, 'kb-filter'));
                }
                if (target.status === 'kb_filtered') {
                  skippedCount += 1;
                  results.push({ id: target.id, title: target.title, skipped: true, reason: 'kb_filtered' });
                  continue;
                }
                const tribunal = await runBlindTribunal({
                  item: target,
                  kbCheck: target.kbCheck,
                  tier: safeTier,
                  maxInspectors: safeInspectors,
                  cwd: roots?.v2Root || process.cwd(),
                  pluginRoot: roots?.pluginRoot || roots?.v2Root || process.cwd(),
                  cliExecutor,
                });
                const updated = withStore(roots, (j) => {
                  let cur = target;
                  for (const insp of tribunal.inspectors) cur = j.recordInspection(target.id, insp);
                  return cur;
                });
                const avail = tribunal.inspectors.filter((x) => x && !x.unavailable && x.ok).length;
                if (avail > 0) inspectedCount += 1;
                else unavailableCount += 1;
                results.push({
                  id: target.id,
                  title: target.title,
                  ok: avail > 0,
                  verdict: updated.verdict?.verdict || 'NEEDS_EVIDENCE',
                  status: updated.status,
                  availableInspectors: avail,
                  unavailableInspectors: tribunal.inspectors.length - avail,
                });
              } catch (err) {
                failedCount += 1;
                results.push({ id: candidate.id, title: candidate.title, ok: false, error: redactSecrets(err?.message || String(err)).slice(0, 180) });
              }
            }
            const stats = withStore(roots, (j) => j.getStats());
            await cfgStore?.appendOperatorAudit?.('run_nightly_audit', 'nightly', `inspected=${inspectedCount} unavail=${unavailableCount} failed=${failedCount}`);
            return {
              ok: Boolean(shelfware?.ok) && failedCount === 0 && unavailableCount === 0 && results.every((r) => r.skipped || r.ok !== false),
              ranAtUtc: new Date().toISOString(),
              shelfware,
              seeded,
              inspection: { inspectedCount, unavailableCount, failedCount, skippedCount, results },
              nightlySchedule: readNightlyScheduleStatus(),
              stats,
            };
          }
          if (action === 'list') {
            return withStore(roots, (journal) => {
              const items = journal.query({
                projectId: args?.projectId || '',
                status: args?.status || '',
                severity: args?.severity || '',
                category: args?.category || '',
                track: args?.track || '',
                kbTier: args?.kbTier || '',
                search: args?.search || '',
                limit: args?.limit || 60,
              });
              return { ok: true, items, stats: journal.getStats() };
            });
          }
          if (action === 'get') {
            return withStore(roots, (journal) => {
              const item = journal.getById(args?.id || '');
              if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись с таким ID не найдена в Журнале улучшений.');
              return {
                ok: true,
                item,
                promotionGates: evaluateSharedKbPromotionGates(item),
                deathCondition: reconcileDeathCondition(item, item.verifications || [], { nowMs: Date.now() }),
                memoryClass: classifyMemorySentenceZeroLlm(item.title),
                stackSig: computeVersionFreeStackSig(item.description || item.title),
              };
            });
          }
          if (action === 'preview_kb_promotion') {
            return withStore(roots, (journal) => {
              const item = journal.getById(args?.id || '');
              if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
              return {
                ok: true,
                id: item.id,
                ...evaluateSharedKbPromotionGates(item),
                deathCondition: reconcileDeathCondition(item, item.verifications || [], { nowMs: Date.now() }),
                memoryClass: classifyMemorySentenceZeroLlm(item.title),
              };
            });
          }
          if (action === 'kb_check') {
            const item = withStore(roots, (j) => j.getById(args?.id || ''));
            if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
            const corpus = await loadKbCorpusRecords(roots);
            const kbCheck = runKbMemoryFilter(item, corpus.records);
            const updated = withStore(roots, (j) => j.saveKbCheck(item.id, kbCheck));
            return { ok: true, kbCheck, item: updated };
          }

          if (action === 'add_finding' || action === 'record_fast_fix') {
            const res = withStore(roots, (j) => j.upsertFinding({
              ...args,
              title: redactSecrets(String(args?.title || '')),
              description: redactSecrets(String(args?.description || args?.title || '')),
              track: action === 'record_fast_fix' ? 'fast_fix' : (args?.track || 'journal'),
              sourceKind: args?.sourceKind || (action === 'record_fast_fix' ? 'fast_fix' : 'manual'),
            }));
            const corpus = await loadKbCorpusRecords(roots);
            const kbCheck = runKbMemoryFilter(res.item, corpus.records);
            const saved = withStore(roots, (j) => ({
              updated: j.saveKbCheck(res.item.id, kbCheck),
              stats: j.getStats(),
            }));
            await cfgStore?.appendOperatorAudit?.(action, saved.updated.id, `${saved.updated.severity}/${saved.updated.track}/${saved.updated.status}`);
            return { ok: true, created: res.created, deduplicated: res.deduplicated, kbCheck, item: saved.updated, stats: saved.stats };
          }

          if (action === 'import_audit_findings') {
            const parsed = parseAuditFindingsPayload(args?.payload || '', {
              projectId: args?.projectId || 'v2:main',
              projectName: args?.projectName || 'Development folder V.2',
              finderVendor: args?.finderVendor || 'unknown',
              finderModel: args?.finderModel || '',
              sourceKind: args?.sourceKind || 'ai_audit',
            });
            if (parsed.length === 0) {
              return recoverable('AUDIT_PAYLOAD_EMPTY', 'Не удалось извлечь ни одной находки из JSON или Markdown-списка.');
            }
            const corpus = await loadKbCorpusRecords(roots);
            const summary = withStore(roots, (journal) => {
              let createdCount = 0;
              let deduplicatedCount = 0;
              const items = [];
              for (const f of parsed) {
                const res = journal.upsertFinding({
                  ...f,
                  title: redactSecrets(f.title),
                  description: redactSecrets(f.description),
                });
                if (res.created) createdCount += 1;
                if (res.deduplicated) deduplicatedCount += 1;
                const kbCheck = runKbMemoryFilter(res.item, corpus.records);
                items.push(journal.saveKbCheck(res.item.id, kbCheck, 'kb-filter'));
              }
              return { createdCount, deduplicatedCount, items, stats: journal.getStats() };
            });
            await cfgStore?.appendOperatorAudit?.('import_audit_findings', args?.finderModel || args?.finderVendor || 'audit', `created=${summary.createdCount} dedup=${summary.deduplicatedCount}`);
            return { ok: true, importedCount: parsed.length, ...summary };
          }

          if (action === 'run_ai_inspection') {
            const item = withStore(roots, (j) => j.getById(args?.id || ''));
            if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
            const tribunal = await runBlindTribunal({
              item,
              kbCheck: item.kbCheck,
              tier: args?.tier || 'auto',
              maxInspectors: args?.maxInspectors || 2,
              cwd: roots?.v2Root || process.cwd(),
              pluginRoot: roots?.pluginRoot || roots?.v2Root || process.cwd(),
              cliExecutor,
            });
            const saved = withStore(roots, (journal) => {
              let updated = item;
              for (const insp of tribunal.inspectors) {
                updated = journal.recordInspection(item.id, insp);
              }
              return { updated, stats: journal.getStats() };
            });
            const inspectors = Array.isArray(tribunal.inspectors) ? tribunal.inspectors : [];
            const availableInspectorsCount = inspectors.filter((i) => !i?.unavailable && i?.ok !== false).length;
            const unavailableCount = inspectors.filter((i) => i?.unavailable).length;
            await cfgStore?.appendOperatorAudit?.('run_ai_inspection', item.id, `tier=${tribunal.effectiveTier} avail=${availableInspectorsCount} verdict=${saved.updated.verdict?.verdict || '—'}`);
            if (availableInspectorsCount === 0) {
              return { ok: false, errorCode: 'NO_INSPECTORS_AVAILABLE', availableInspectorsCount, unavailableCount, tribunal, item: saved.updated, stats: saved.stats };
            }
            return { ok: true, availableInspectorsCount, unavailableCount, tribunal, item: saved.updated, stats: saved.stats };
          }

          if (action === 'approve_l3_gate') {
            const saved = withStore(roots, (journal) => {
              const item = journal.getById(args?.id || '');
              if (!item) return null;
              const nextStatus = args?.status || 'approved';
              journal.transitionStatus(item.id, {
                status: nextStatus,
                actor: 'owner-l3-gate',
                note: args?.note || 'Human Gate L3 подтверждён владельцем',
                beforeMetric: args?.beforeMetric || '',
                afterMetric: args?.afterMetric || '',
                guardTest: args?.guardTest || '',
              });
              journal.appendTimeline(item.id, {
                actor: 'owner-l3-gate',
                action: 'l3_gate_approved',
                summary: `Human Gate L3 подтверждён для перехода в ${nextStatus}.`,
                meta: { status: nextStatus },
              });
              return { item: journal.getById(item.id), stats: journal.getStats(), nextStatus };
            });
            if (!saved) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
            await cfgStore?.appendOperatorAudit?.('approve_l3_gate', saved.item.id, `status=${saved.nextStatus}`);
            return { ok: true, item: saved.item, stats: saved.stats };
          }

          if (action === 'update_status' || action === 'record_fix_outcome') {
            const targetStatus = action === 'record_fix_outcome' ? (args?.status || 'fixed') : String(args?.status || '');
            const saved = withStore(roots, (journal) => {
              const item = journal.getById(args?.id || '');
              if (!item) return { missing: true };
              if (item.autonomyLevel === 'L3' && ['in_progress', 'fixed'].includes(targetStatus) && !journal.hasL3GateApproval(item.id)) {
                return { blocked: true, item };
              }
              const updated = journal.transitionStatus(item.id, {
                status: targetStatus,
                actor: 'owner',
                note: args?.note || '',
                beforeMetric: args?.beforeMetric || '',
                afterMetric: args?.afterMetric || '',
                guardTest: args?.guardTest || '',
              });
              return { item: updated, stats: journal.getStats() };
            });
            if (saved.missing) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
            if (saved.blocked) {
              return recoverable(
                'L3_HUMAN_GATE_REQUIRED',
                'Для L3 (безопасность / P0 / ломающий риск) сначала подтвердите Human Gate (approve_l3_gate).',
                { item: saved.item },
              );
            }
            await cfgStore?.appendOperatorAudit?.(action, saved.item.id, `status=${targetStatus}`);
            const immunitySuggestion = buildImmunityLockPayload(saved.item, { maxTokens: 70, redactFn: redactSecrets });
            return {
              ok: true,
              item: saved.item,
              promotionGates: evaluateSharedKbPromotionGates(saved.item),
              immunitySuggestion: immunitySuggestion.eligible ? immunitySuggestion : null,
              stats: saved.stats,
            };
          }

          if (action === 'save_to_local_kb') {
            const item = withStore(roots, (j) => j.getById(args?.id || ''));
            if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
            if (!roots?.v2Root) return recoverable('V2_ROOT_NOT_CONFIGURED', 'Корень проекта (v2Root) не настроен.');
            const inboxDir = path.join(roots.v2Root, 'data', 'knowledge', 'inbox');
            assertNoSymlink(inboxDir);
            await fs.mkdir(inboxDir, { recursive: true });
            assertNoSymlink(inboxDir);
            const safeSlug = item.id.toLowerCase().replace(/[^a-z0-9-]/g, '-');
            const draftId = `imp-${safeSlug}`;
            const outFile = path.join(inboxDir, `${draftId}.json`);
            assertNoSymlink(outFile);
            const draftDoc = {
              schemaVersion: 2,
              draftId,
              id: draftId,
              title: redactSecrets(normalizeTextField(item.title, 240)),
              scope: 'local',
              author: 'df-control-center',
              createdAt: new Date().toISOString(),
              status: 'draft',
              source: 'df-improvement-journal',
              sourceItemId: item.id,
              projectId: redactSecrets(item.projectId),
              category: item.category,
              severity: item.severity,
              autonomyLevel: item.autonomyLevel,
              repeatCount: item.repeatCount,
              guardTest: redactSecrets(item.guardTest || ''),
              afterMetric: redactSecrets(item.afterMetric || ''),
              summary: redactSecrets(normalizeTextField(item.description, 1500)),
              text: [
                redactSecrets(item.description),
                item.guardTest ? `Guard: ${redactSecrets(item.guardTest)}` : '',
                item.afterMetric ? `Metric: ${redactSecrets(item.afterMetric)}` : '',
                item.verdict?.summary ? `Verdict: ${redactSecrets(item.verdict.summary)}` : '',
              ].filter(Boolean).join('\n'),
              tags: [item.category, item.severity.toLowerCase(), 'improvement-journal'],
            };
            let prevRaw = null;
            try {
              prevRaw = await fs.readFile(outFile, 'utf8');
            } catch (readErr) {
              if (readErr?.code !== 'ENOENT') throw readErr;
            }
            const relRef = `data/knowledge/inbox/${draftId}.json`;
            let saved;
            try {
              await writeJsonAtomic(outFile, draftDoc);
              saved = withStore(roots, (j) => ({
                item: j.updateKbTier(item.id, {
                  kbTier: 'local_kb',
                  kbRecordRef: relRef,
                  actor: 'owner',
                  summary: `Сохранено в локальный карантин KB2 (${relRef}, Schema-2 JSON).`,
                }),
                stats: j.getStats(),
              }));
            } catch (err) {
              try {
                if (prevRaw === null) {
                  await fs.rm(outFile, { force: true });
                } else {
                  await fs.writeFile(outFile, prevRaw, 'utf8');
                }
              } catch (rbErr) {
                console.error(`[improvement-journal] rollback failed for ${outFile}:`, rbErr?.message || rbErr);
              }
              throw err;
            }
            try {
              await cfgStore?.appendOperatorAudit?.('save_to_local_kb', item.id, relRef);
            } catch (auditErr) {
              console.error(`[improvement-journal] audit failed for ${item.id}:`, auditErr?.message || auditErr);
            }
            return { ok: true, ref: relRef, item: saved.item, stats: saved.stats };
          }

          if (action === 'auto_promote_local_kb') {
            if (!roots?.v2Root) return recoverable('V2_ROOT_NOT_CONFIGURED', 'Корень проекта (v2Root) не настроен.');
            const maxItems = Math.max(1, Math.min(50, Math.trunc(Number(args?.limit || 20))));
            const dryRun = args?.dryRun === true;
            const candidates = withStore(roots, (j) => j.query({
              projectId: args?.projectId || '',
              kbTier: 'journal',
              limit: 200,
            })).filter((it) => ['fixed', 'auto_fixed'].includes(it.status) && Boolean(it.guardTest || it.afterMetric))
              .slice(0, maxItems);
            if (dryRun) {
              return {
                ok: true,
                dryRun: true,
                candidateCount: candidates.length,
                candidateIds: candidates.map((c) => c.id),
              };
            }
            const inboxDir = path.join(roots.v2Root, 'data', 'knowledge', 'inbox');
            assertNoSymlink(inboxDir);
            await fs.mkdir(inboxDir, { recursive: true });
            assertNoSymlink(inboxDir);
            const promotedIds = [];
            let skippedCount = 0;
            for (const item of candidates) {
              const safeSlug = item.id.toLowerCase().replace(/[^a-z0-9-]/g, '-');
              const draftId = `imp-${safeSlug}`;
              const outFile = path.join(inboxDir, `${draftId}.json`);
              assertNoSymlink(outFile);
              const draftDoc = {
                schemaVersion: 2,
                draftId,
                id: draftId,
                title: redactSecrets(normalizeTextField(item.title, 240)),
                scope: 'local',
                author: 'df-control-center',
                createdAt: new Date().toISOString(),
                status: 'draft',
                source: 'df-improvement-journal',
                sourceItemId: item.id,
                projectId: redactSecrets(item.projectId),
                category: item.category,
                severity: item.severity,
                guardTest: redactSecrets(item.guardTest || ''),
                afterMetric: redactSecrets(item.afterMetric || ''),
                summary: redactSecrets(normalizeTextField(item.description, 1500)),
                text: [
                  redactSecrets(item.description),
                  item.guardTest ? `Guard: ${redactSecrets(item.guardTest)}` : '',
                  item.afterMetric ? `Metric: ${redactSecrets(item.afterMetric)}` : '',
                ].filter(Boolean).join('\n'),
                tags: [item.category, item.severity.toLowerCase(), 'improvement-journal'],
              };
              const relRef = `data/knowledge/inbox/${draftId}.json`;
              try {
                await writeJsonAtomic(outFile, draftDoc);
                withStore(roots, (j) => j.updateKbTier(item.id, {
                  kbTier: 'local_kb',
                  kbRecordRef: relRef,
                  actor: 'auto-promote',
                  summary: `Авто-промоут в локальный карантин KB2 (${relRef}, Schema-2 JSON).`,
                }));
                promotedIds.push(item.id);
              } catch {
                skippedCount += 1;
              }
            }
            const stats = withStore(roots, (j) => j.getStats());
            await cfgStore?.appendOperatorAudit?.('auto_promote_local_kb', 'kb2', `promoted=${promotedIds.length} skipped=${skippedCount}`);
            return { ok: true, dryRun: false, promotedCount: promotedIds.length, promotedIds, skippedCount, stats };
          }

          if (action === 'promote_to_shared_kb') {
            const item = withStore(roots, (j) => j.getById(args?.id || ''));
            if (!item) return recoverable('IMPROVEMENT_NOT_FOUND', 'Запись не найдена.');
            const check = evaluateSharedKbPromotionGates(item);
            if (!check.eligible) {
              return recoverable(
                'SHARED_KB_GATE_NOT_MET',
                'Запись не прошла 3 гейта для Общей БЗ (чистота/портативность, повтор >= 2 или P0/P1/security, подтверждённое исправление + тест/метрика).',
                { gates: check.gates, failedGates: check.failedGates },
              );
            }
            if (!roots?.kbRoot || roots.kbVaultStatus !== 'connected') {
              return recoverable(
                'SHARED_KB_DISCONNECTED',
                'Общая БЗ не подключена — подключите хранилище в окне БЗ перед отправкой в карантин.',
              );
            }
            const inboxDir = path.join(roots.kbRoot, 'data', 'knowledge', 'inbox');
            assertNoSymlink(inboxDir);
            await fs.mkdir(inboxDir, { recursive: true });
            assertNoSymlink(inboxDir);
            const corpus = await loadKbCorpusRecords(roots);
            const shortHash = crypto.createHash('sha256').update(item.fingerprint).digest('hex').slice(0, 8);
            const inboxId = `imp-${item.id.toLowerCase()}-${shortHash}`;
            const outFile = path.join(inboxDir, `${inboxId}.json`);
            assertNoSymlink(outFile);
            const safeTitle = redactSecrets(normalizeTextField(item.title, 240));
            const safeSummary = redactSecrets(normalizeTextField(item.description, 1500));
            const quarantineDoc = {
              schemaVersion: 2,
              id: inboxId,
              projectId: corpus.sharedProjectId || 'shared-kb',
              createdAt: new Date().toISOString(),
              status: 'draft',
              title: safeTitle,
              text: `${safeSummary}${item.guardTest ? `\nGuard: ${redactSecrets(item.guardTest)}` : ''}${item.afterMetric ? `\nMetric: ${redactSecrets(item.afterMetric)}` : ''}`,
              source: 'df-improvement-journal',
              scope: 'shared',
              author: 'df-control-center',
              runtime: 'node',
              improvementId: item.id,
              fingerprint: item.fingerprint,
              category: item.category,
              severity: item.severity,
              repeatCount: item.repeatCount,
            };
            await writeJsonAtomic(outFile, quarantineDoc);
            const relRef = `data/knowledge/inbox/${inboxId}.json`;
            const saved = withStore(roots, (j) => ({
              item: j.updateKbTier(item.id, {
                kbTier: 'shared_kb_quarantine',
                kbRecordRef: relRef,
                actor: 'owner',
                summary: `Отправлено в карантин Общей БЗ (${relRef}) после прохождения 3 гейтов.`,
              }),
              stats: j.getStats(),
            }));
            await cfgStore?.appendOperatorAudit?.('promote_to_shared_kb', item.id, relRef);
            return { ok: true, ref: relRef, item: saved.item, gates: check.gates, stats: saved.stats };
          }

          if (action === 'reconcile_shared_kb') {
            if (!roots?.kbRoot || roots.kbVaultStatus !== 'connected') {
              return recoverable(
                'SHARED_KB_DISCONNECTED',
                'Общая БЗ не подключена — подключите хранилище в окне БЗ перед сверкой.',
              );
            }
            const catPath = path.join(roots.kbRoot, 'knowledge', 'catalog.json');
            const catalog = await readJsonSafe(catPath, { records: [] });
            const normRef = (v) => String(v || '').trim().replace(/\\/g, '/').toLowerCase();
            const acceptedRecords = (Array.isArray(catalog?.records) ? catalog.records : [])
              .filter((r) => r && r.status === 'accepted');
            const acceptedIds = new Set(
              acceptedRecords
                .flatMap((r) => [
                  String(r.id || '').toLowerCase(),
                  String(r.sourceItemId || '').toLowerCase(),
                  String(r.improvementId || '').toLowerCase(),
                  String(r.sourceId || '').toLowerCase(),
                ])
                .filter(Boolean),
            );
            const acceptedRefs = new Set(
              acceptedRecords
                .flatMap((r) => [
                  normRef(r.sourcePath),
                  normRef(r.sourceRef),
                  normRef(r.ref),
                ])
                .filter(Boolean),
            );
            const candidates = withStore(roots, (j) => j.query({
              kbTier: 'shared_kb_quarantine',
              limit: 200,
            }));
            const promotedIds = [];
            for (const item of candidates) {
              const fullRef = normRef(item.kbRecordRef);
              const refStem = path.basename(fullRef, '.json').toLowerCase();
              const itemIdLow = String(item.id || '').toLowerCase();
              const exactMatch = acceptedIds.has(itemIdLow)
                || (Boolean(refStem) && acceptedIds.has(refStem))
                || (Boolean(fullRef) && acceptedRefs.has(fullRef));
              if (exactMatch) {
                withStore(roots, (j) => j.updateKbTier(item.id, {
                  kbTier: 'shared_kb_promoted',
                  kbRecordRef: item.kbRecordRef || `knowledge/catalog.json#${item.id}`,
                  actor: 'reconcile-shared-kb',
                  summary: 'Подтверждено в принятом каталоге Общей БЗ (shared_kb_promoted).',
                }));
                promotedIds.push(item.id);
              }
            }
            const stats = withStore(roots, (j) => j.getStats());
            await cfgStore?.appendOperatorAudit?.('reconcile_shared_kb', 'kb', `promoted=${promotedIds.length}`);
            return { ok: true, checkedCount: candidates.length, promotedCount: promotedIds.length, promotedIds, stats };
          }

          throw new Error(`UNSUPPORTED_IMPROVEMENT_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const { stats, items, auditAnalytics } = withStore(ctx.roots, (journal) => {
        const analytics = journal.getAuditAnalytics({ maxRuns: 50 });
        return {
          auditAnalytics: {
            portfolio: analytics.portfolio,
            selectedProjectId: analytics.selectedProjectId,
            latestRun: analytics.latestRun,
            previousRun: analytics.previousRun,
            delta: analytics.delta,
            subIndices: analytics.subIndices,
            counterfactuals: analytics.counterfactuals,
            sla: analytics.sla,
            suppressionsCount: Array.isArray(analytics.suppressions) ? analytics.suppressions.length : 0,
            recentRuns: journal.listAuditRuns({ limit: 50 }),
          },
          stats: journal.getStats(),
          items: journal.query({ limit: 120 }),
        };
      });
      const alerts = [];
      const openP0 = items.filter((i) => i.severity === 'P0' && !['fixed', 'auto_fixed', 'rejected', 'deferred'].includes(i.status));
      if (openP0.length > 0) {
        alerts.push({
          severity: 'warn',
          code: 'IMP_OPEN_P0',
          title: `Открыто P0 в Журнале улучшений: ${openP0.length}`,
          message: openP0.slice(0, 3).map((x) => `${x.id}: ${x.title}`).join(' · '),
        });
      }
      return {
        descriptor: {
          id: 'improvement-journal',
          group: 'engineering',
          title: 'Журнал улучшений',
          shortTitle: 'Улучшения',
          icon: '✦',
          order: 75,
          status: 'active',
          badge: stats.awaitingDecision > 0 ? `${stats.awaitingDecision}` : `${stats.total}`,
        },
        alerts,
        data: {
          stats,
          items,
          auditAnalytics,
          selectedDefaultId: items[0]?.id || '',
          roster: INSPECTOR_ROSTER,
          nightlySchedule: readNightlyScheduleStatus(),
        },
      };
    },
  };
}
