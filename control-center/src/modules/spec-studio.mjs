import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { openCodeGraphStore } from '../core/code-graph-store.mjs';
import { estimatePreRunCostAndQuota } from '../core/finops-governance.mjs';
import {
  getDefaultFleetModel,
  normalizeFleetProviderId,
  pickCrossVendorPartner,
  recallKbContext,
  resolveFleetBudgetGate,
  runFleetPrompt,
} from '../core/fleet-prompt-runner.mjs';
import { evaluateIdeaWithRadar } from '../core/radar-scout-bridge.mjs';
import {
  PRODUCT_TYPES,
  SPEC_BOOSTERS,
  SPEC_PRESETS,
  SPEC_SPECIALISTS,
  TRAP_GALLERY,
  buildAdaptiveInterviewBatch,
  buildBaselineManifest,
  buildCuratedDonorItems,
  buildTraceabilityRows,
  compileSpecToIr,
  computeCrImpact,
  detectDynamicBoundaries,
  detectGitWorktreeMismatch,
  estimateSpecSession,
  evaluateRiskProfile,
  evaluateTrapCoverageB01B12,
  importRadarScoutBlueprintToSpecDraft,
  lintSpecMarkdown,
  normalizeSpecConfig,
  renderSpecMarkdownDraft,
  resolvePresetBoosters,
  sanitizeUntrustedReconItem,
} from '../core/spec-studio-engine.mjs';

const VALID_ACTIONS = [
  'get_state',
  'save_config',
  'save_brief_intake',
  'run_boosters',
  'promote_recon_item',
  'answer_interview',
  'generate_spec',
  'save_spec',
  'approve_g4',
  'create_cr',
  'apply_cr',
  'estimate_session',
  'lint_spec',
  'detect_boundaries',
  'check_worktree',
  'import_radarscout_blueprint',
];

function recoverable(code, guidance, extra = {}) {
  return { ok: false, recoverable: true, code, guidance, ...extra };
}

function assertSafeLocalProjectDir(projectDir) {
  const raw = String(projectDir || '').trim();
  if (!raw || raw.startsWith('\\\\') || raw.startsWith('//')) {
    throw new Error('SPEC_STUDIO_INVALID_PROJECT_PATH');
  }
  const resolved = path.resolve(raw);
  const lst = fsSync.lstatSync(resolved);
  if (lst.isSymbolicLink()) throw new Error('SPEC_STUDIO_REPARSE_POINT');
  if (!lst.isDirectory()) throw new Error('SPEC_STUDIO_PROJECT_NOT_DIR');
  return resolved;
}

function resolveProjectRelFile(projectDir, relPath) {
  const rel = String(relPath || '').trim().replace(/\\/g, '/');
  if (!rel || rel.startsWith('/') || rel.includes('..') || /^[A-Za-z]:/.test(rel) || rel.includes('\0')) {
    throw new Error('SPEC_STUDIO_PATH_TRAVERSAL');
  }
  const target = path.resolve(projectDir, rel);
  const rootPrefix = projectDir.endsWith(path.sep) ? projectDir : `${projectDir}${path.sep}`;
  if (!target.toLowerCase().startsWith(rootPrefix.toLowerCase())) {
    throw new Error('SPEC_STUDIO_PATH_TRAVERSAL');
  }
  return target;
}

async function readTextSafe(filePath) {
  try { return await fs.readFile(filePath, 'utf8'); } catch { return ''; }
}

async function readJsonSafe(filePath, fallback = null) {
  try { return JSON.parse(await fs.readFile(filePath, 'utf8')); } catch { return fallback; }
}

async function writeTextAtomic(filePath, content) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, String(content ?? ''), 'utf8');
  await fs.rename(tmp, filePath);
}

async function writeJsonAtomic(filePath, value) {
  await writeTextAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function loadAcceptanceTexts(projectDir) {
  const accDir = resolveProjectRelFile(projectDir, 'spec/acceptance');
  try {
    const entries = await fs.readdir(accDir, { withFileTypes: true });
    const out = [];
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.feature')) {
        out.push(await fs.readFile(path.join(accDir, e.name), 'utf8'));
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function scanBaselines(projectDir) {
  const baseDir = resolveProjectRelFile(projectDir, 'spec/baselines');
  try {
    const dirs = (await fs.readdir(baseDir, { withFileTypes: true }))
      .filter((e) => e.isDirectory() && /^BL-\d+$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, '')));
    if (!dirs.length) return { maxNum: 0, latestDir: '', manifest: null, corrupt: false };
    const latestDir = dirs[dirs.length - 1];
    const maxNum = dirs.reduce((m, d) => {
      const n = Number(String(d).replace(/\D+/g, ''));
      return Number.isSafeInteger(n) && n > m ? n : m;
    }, 0);
    const manifest = await readJsonSafe(path.join(baseDir, latestDir, 'manifest.json'), null);
    const valid = Boolean(
      manifest
      && typeof manifest === 'object'
      && String(manifest.baselineId || '') === latestDir
      && typeof manifest.specSha256 === 'string'
      && manifest.specSha256.length >= 16,
    );
    return { maxNum, latestDir, manifest: valid ? manifest : null, corrupt: !valid };
  } catch (err) {
    if (err?.code === 'ENOENT') return { maxNum: 0, latestDir: '', manifest: null, corrupt: false };
    return { maxNum: 0, latestDir: '', manifest: null, corrupt: true };
  }
}

async function loadLatestBaseline(projectDir) {
  const scan = await scanBaselines(projectDir);
  return scan.manifest;
}

async function loadCrList(projectDir) {
  const crDir = resolveProjectRelFile(projectDir, 'spec/changes');
  try {
    const files = (await fs.readdir(crDir, { withFileTypes: true }))
      .filter((e) => e.isFile() && /^CR-\d+\.json$/i.test(e.name))
      .map((e) => e.name)
      .sort();
    const list = [];
    for (const f of files) {
      const parsed = await readJsonSafe(path.join(crDir, f), null);
      if (parsed) list.push(parsed);
    }
    return list;
  } catch {
    return [];
  }
}

function getActiveProjectDir(ctx) {
  const cfg = ctx?.store?.getConfig?.() || {};
  const candidate = String(cfg.activeWorkspacePath || ctx?.roots?.v2Root || '').trim();
  if (!candidate || !fsSync.existsSync(candidate)) return '';
  try { return assertSafeLocalProjectDir(candidate); } catch { return ''; }
}

async function readLocalKbRecords(ctx, queryText) {
  const recalled = await recallKbContext({
    roots: ctx?.roots || {},
    store: ctx?.store || null,
    queryText,
    limit: 4,
  });
  return recalled.refs.map((rec) => sanitizeUntrustedReconItem({
    booster: 'kb_recall',
    title: rec.title,
    quote: rec.summary,
    source: `${rec.source}:${rec.id}`,
    confidence: rec.score >= 2 ? 'high' : 'medium',
  }));
}

function parseBoosterJsonItems(text, boosterId, fallbackSource) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const candidates = [];
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  const firstArr = raw.indexOf('[');
  const lastArr = raw.lastIndexOf(']');
  if (firstArr >= 0 && lastArr > firstArr) candidates.push(raw.slice(firstArr, lastArr + 1));
  candidates.push(raw);

  for (const cand of candidates) {
    try {
      const parsed = JSON.parse(cand);
      const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.items) ? parsed.items : null);
      if (arr && arr.length > 0) {
        return arr.slice(0, 4)
          .filter((it) => it && typeof it === 'object' && (it.title || it.quote || it.summary))
          .map((it) => sanitizeUntrustedReconItem({
            booster: boosterId,
            title: String(it.title || boosterId).slice(0, 120),
            quote: String(it.quote || it.summary || it.title || '').slice(0, 240),
            source: String(it.source || fallbackSource).slice(0, 120),
            url: it.url || '',
            license: it.license || '',
            confidence: ['low', 'medium', 'high'].includes(it.confidence) ? it.confidence : 'medium',
          }));
      }
    } catch {
      // Try next JSON candidate
    }
  }
  return [sanitizeUntrustedReconItem({
    booster: boosterId,
    title: `Вывод ${boosterId}`,
    quote: raw.replace(/\s+/g, ' ').slice(0, 240),
    source: fallbackSource,
    confidence: 'medium',
  })];
}

function resolveDisplayProjectName(projectDir) {
  const base = path.basename(projectDir);
  const parent = path.dirname(projectDir);
  if (path.basename(parent) === '.worktrees') {
    const repoName = path.basename(path.dirname(parent));
    if (repoName) return `${repoName} (${base})`;
  }
  return base;
}

async function buildSnapshot(projectDir, ctx) {
  if (!projectDir) {
    return {
      ok: false,
      recoverable: true,
      code: 'PROJECT_NOT_SELECTED',
      guidance: 'Выберите или создайте папку проекта через кнопку «Создать проект» или в шапке панели.',
      presets: SPEC_PRESETS,
      boosters: SPEC_BOOSTERS,
      specialists: SPEC_SPECIALISTS,
      productTypes: PRODUCT_TYPES,
      traps: TRAP_GALLERY,
      config: normalizeSpecConfig({}),
      lifecycleState: 'INTAKE',
      estimate: estimateSpecSession({ config: normalizeSpecConfig({}) }),
      worktree: { checked: false, inGitRepo: false, mismatch: false, warning: '' },
    };
  }
  const projectName = resolveDisplayProjectName(projectDir);
  const storedCfg = await readJsonSafe(resolveProjectRelFile(projectDir, '.df-spec-studio.json'), {}) || {};
  const config = normalizeSpecConfig(storedCfg);
  const briefText = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'));
  const specText = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
  const acceptanceTexts = await loadAcceptanceTexts(projectDir);
  const reconDoc = await readJsonSafe(resolveProjectRelFile(projectDir, 'intake/recon.v1.json'), { items: [] });
  const reconItems = Array.isArray(reconDoc?.items) ? reconDoc.items : [];
  const baseline = await loadLatestBaseline(projectDir);
  const crs = await loadCrList(projectDir);
  const answers = storedCfg.answers && typeof storedCfg.answers === 'object' ? storedCfg.answers : {};
  const naRecords = Array.isArray(storedCfg.naRecords) ? storedCfg.naRecords : [];

  const combinedSource = `${briefText}\n${specText}`;
  const riskEval = evaluateRiskProfile(combinedSource, { manualProfile: config.manualProfile, naRecords });
  const lint = lintSpecMarkdown(specText, { profile: riskEval.effectiveProfile, acceptanceTexts });
  const boundaries = detectDynamicBoundaries(specText, crs.map((c) => c.description || '').join('\n'));
  const ir = specText.trim()
    ? compileSpecToIr(specText, { projectId: projectName.toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48) || 'project', profile: riskEval.effectiveProfile, acceptanceTexts })
    : null;
  const traceability = ir ? buildTraceabilityRows(ir, { acceptanceTexts, baselineManifest: baseline, crList: crs }) : [];
  const worktree = detectGitWorktreeMismatch(projectDir);
  const interview = buildAdaptiveInterviewBatch({ briefText, productType: config.productType, profile: riskEval.effectiveProfile, answers });
  const fleetSummary = ctx?.lastUsageSummary || null;
  const estimate = estimateSpecSession({ config, riskEval, fleetSummary });
  const hasStale = traceability.some((r) => r.status === 'STALE') || Boolean(baseline && ir && baseline.specSha256 !== ir.specSha256);
  const lifecycleState = crs.some((c) => c.status === 'open')
    ? 'CHANGE_REVIEW'
    : (baseline && !hasStale ? 'SPEC_READY' : (specText.trim() ? 'SCOPE_BASELINE' : (reconItems.length ? 'DISCOVERY' : 'INTAKE')));

  return {
    ok: true,
    projectDir,
    projectName,
    lifecycleState,
    presets: SPEC_PRESETS,
    boosters: SPEC_BOOSTERS,
    specialists: SPEC_SPECIALISTS,
    productTypes: PRODUCT_TYPES,
    traps: TRAP_GALLERY,
    config,
    answers,
    briefText,
    specText,
    hasSpec: Boolean(specText.trim()),
    hasBaselineDrift: Boolean(baseline && ir && baseline.specSha256 !== ir.specSha256),
    irMeta: ir ? { schemaVersion: ir.schemaVersion, specSha256: ir.specSha256.slice(0, 12), semanticSha256: ir.semanticSha256.slice(0, 12), reqCount: ir.requirements.length, asmCount: ir.assumptions.length } : null,
    riskEval,
    lint,
    boundaries,
    worktree,
    traceability,
    trapCoverage: evaluateTrapCoverageB01B12(specText, answers),
    reconItems,
    interview,
    estimate,
    baseline,
    crs,
  };
}

export function createSpecStudioModule() {
  return {
    id: 'spec-studio',
    tools: [
      {
        name: 'app_spec_studio_action',
        title: 'Spec Studio (Brief -> Boosters -> SPEC.md -> Baseline/CR)',
        description: 'Manages Spec Studio Wave 1 with 3 presets, 6 ON/OFF boosters, TAMAS quarantine, Spec Linter v2, dynamic boundaries, git worktree mismatch check, and Baseline Lock/CR.',
        authPolicy: (args) => {
          const a = String(args?.action || '');
          if (a === 'import_radarscout_blueprint' && args?.persist === true) return 'authenticated-write';
          if (['get_state', 'estimate_session', 'lint_spec', 'detect_boundaries', 'check_worktree', 'import_radarscout_blueprint'].includes(a)) return 'public-read';
          if (['approve_g4', 'apply_cr'].includes(a)) return 'confirmed-write';
          return 'authenticated-write';
        },
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: VALID_ACTIONS },
            projectDir: { type: 'string' },
            preset: { type: 'string', enum: ['lite', 'standard', 'max'] },
            boosters: { type: 'object', additionalProperties: true },
            specialists: { type: 'array', items: { type: 'string' } },
            productType: { type: 'string', enum: PRODUCT_TYPES.map((p) => p.id) },
            manualProfile: { type: 'string', enum: ['Lite', 'Standard', 'Full'] },
            briefText: { type: 'string', maxLength: 60000 },
            sourceKind: { type: 'string', enum: ['brief', 'chat', 'transcript'] },
            specText: { type: 'string', maxLength: 200000 },
            questionId: { type: 'string', maxLength: 40 },
            answer: { type: 'string', maxLength: 2000 },
            reconId: { type: 'string', maxLength: 64 },
            targetStatus: { type: 'string', enum: ['requirement', 'out_of_scope', 'assumption', 'dismissed', 'quarantined'] },
            crTitle: { type: 'string', maxLength: 160 },
            crDescription: { type: 'string', maxLength: 4000 },
            targetReqIds: { type: 'array', items: { type: 'string' } },
            changeId: { type: 'string', maxLength: 32 },
            approver: { type: 'string', maxLength: 80 },
            live: { type: 'boolean' },
            blueprint: {
              type: 'object',
              additionalProperties: true,
              properties: {
                title: { type: 'string', maxLength: 200 },
                name: { type: 'string', maxLength: 200 },
                pain: { type: 'string', maxLength: 2000 },
                summary: { type: 'string', maxLength: 2000 },
                wtp: { type: 'string', maxLength: 64 },
                wtpStage: { type: 'string', maxLength: 64 },
                monetizationModel: { type: 'string', maxLength: 80 },
                antiThesis: { type: 'array', items: { type: 'string' } },
                constraints: { type: 'array', items: { type: 'string' } },
                requirements: { type: 'array' },
                evidence: { type: 'array' },
                targetMarkets: { type: 'array', items: { type: 'string' } },
              },
            },
            projectName: { type: 'string', maxLength: 120 },
            profile: { type: 'string', enum: ['Lite', 'Standard', 'Full'] },
            persist: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '');
          if (action === 'import_radarscout_blueprint') {
            const draft = importRadarScoutBlueprintToSpecDraft(args?.blueprint, {
              projectName: args?.projectName,
              profile: args?.profile || 'Standard',
            });
            if (!draft.ok || args?.persist !== true) return draft;
            const targetDir = args?.projectDir ? assertSafeLocalProjectDir(args.projectDir) : getActiveProjectDir(ctx);
            if (!targetDir) {
              return recoverable('PROJECT_NOT_SELECTED', 'Выберите папку проекта перед сохранением импортированного SPEC.md.');
            }
            const briefLines = [
              `# BRIEF — ${draft.projectName}`,
              '',
              `WTP Stage: ${draft.wtpStage} · Источник: RadarScout (${draft.sourceFormat || 'blueprint'})`,
              '',
              ...draft.epistemicItems.map((it) => `- [${it.tag}] ${it.field}: ${it.text}`),
              '',
            ].join('\n');
            const featureText = `${draft.gherkinStubs.map((g) => g.featureText).join('\n\n')}\n`;
            await writeTextAtomic(resolveProjectRelFile(targetDir, 'spec/BRIEF.md'), briefLines);
            await writeTextAtomic(resolveProjectRelFile(targetDir, 'spec/SPEC.md'), draft.specMarkdown.endsWith('\n') ? draft.specMarkdown : `${draft.specMarkdown}\n`);
            await writeTextAtomic(resolveProjectRelFile(targetDir, 'spec/acceptance/radarscout-import.feature'), featureText);
            const ir = compileSpecToIr(draft.specMarkdown, {
              projectId: path.basename(targetDir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48) || 'project',
              profile: draft.profile,
              acceptanceTexts: [featureText],
            });
            await writeJsonAtomic(resolveProjectRelFile(targetDir, 'spec/spec-ir.v1.json'), ir);
            await ctx?.store?.appendOperatorAudit?.('spec_studio_import_radarscout', path.basename(targetDir), `format=${draft.sourceFormat || 'blueprint'};reqs=${draft.gherkinStubs.length};score=${draft.lint?.score ?? 0}`);
            return {
              ...draft,
              persisted: true,
              persistedFiles: ['spec/BRIEF.md', 'spec/SPEC.md', 'spec/acceptance/radarscout-import.feature', 'spec/spec-ir.v1.json'],
              snapshot: await buildSnapshot(targetDir, ctx),
            };
          }
          const explicitDir = args?.projectDir ? assertSafeLocalProjectDir(args.projectDir) : '';
          const projectDir = explicitDir || getActiveProjectDir(ctx);

          if (action === 'get_state' || action === 'check_worktree' || action === 'estimate_session') {
            return await buildSnapshot(projectDir, ctx);
          }

          if (!projectDir) {
            return recoverable('PROJECT_NOT_SELECTED', 'Откройте или создайте папку проекта перед запуском действия Spec Studio.');
          }

          const cfgPath = resolveProjectRelFile(projectDir, '.df-spec-studio.json');
          const storedCfg = await readJsonSafe(cfgPath, {}) || {};

          if (action === 'lint_spec') {
            const text = args.specText !== undefined ? String(args.specText) : await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
            const acc = await loadAcceptanceTexts(projectDir);
            const state = await readJsonSafe(resolveProjectRelFile(projectDir, '.df-spec-studio.json'), {}) || {};
            const risk = evaluateRiskProfile(`${await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'))}\n${text}`, { manualProfile: storedCfg.manualProfile || 'Standard' });
            return {
              ok: true,
              lint: lintSpecMarkdown(text, { profile: risk.effectiveProfile, acceptanceTexts: acc }),
              boundaries: detectDynamicBoundaries(text),
              riskEval: risk,
              trapCoverage: evaluateTrapCoverageB01B12(text, state?.answers || {}),
            };
          }

          if (action === 'detect_boundaries') {
            const text = args.specText !== undefined ? String(args.specText) : await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
            return { ok: true, ...detectDynamicBoundaries(text) };
          }

          if (action === 'save_config') {
            const presetBoosters = args.preset && !args.boosters ? resolvePresetBoosters(args.preset) : undefined;
            const next = normalizeSpecConfig({
              ...storedCfg,
              ...(args.preset ? { preset: args.preset } : {}),
              ...(presetBoosters ? { boosters: presetBoosters } : {}),
              ...(args.boosters ? { boosters: { ...(storedCfg.boosters || {}), ...args.boosters } } : {}),
              ...(Array.isArray(args.specialists) ? { specialists: args.specialists } : {}),
              ...(args.productType ? { productType: args.productType } : {}),
              ...(args.manualProfile ? { manualProfile: args.manualProfile } : {}),
            });
            const brief = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'));
            const spec = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
            const riskEval = evaluateRiskProfile(`${brief}\n${spec}`, { manualProfile: next.manualProfile, naRecords: storedCfg.naRecords || [] });
            if (riskEval.downgradeBlocked) {
              return recoverable(
                'RISK_DOWNGRADE_BLOCKED',
                `Сработали триггеры риска (${riskEval.escalations.join('; ')}). Эффективный профиль удержан на ${riskEval.effectiveProfile}.`,
                { snapshot: await buildSnapshot(projectDir, ctx) },
              );
            }
            await writeJsonAtomic(cfgPath, { ...storedCfg, ...next, riskFloor: riskEval.riskFloor, updatedAtUtc: new Date().toISOString() });
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'save_brief_intake') {
            const text = String(args.briefText || '').trim();
            if (!text) return recoverable('EMPTY_BRIEF', 'Введите минимум 1–3 строки описания проекта, переписку или транскрипт.');
            await writeTextAtomic(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'), `${text}\n`);
            if (args.sourceKind === 'chat' || args.sourceKind === 'transcript') {
              const stamp = new Date().toISOString().replace(/[:.]/g, '-');
              await writeTextAtomic(resolveProjectRelFile(projectDir, `intake/raw/${args.sourceKind}-${stamp}.txt`), `${text}\n`);
            }
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'answer_interview') {
            const qid = String(args.questionId || '').trim();
            if (!qid) return recoverable('QUESTION_ID_REQUIRED', 'Укажите идентификатор вопроса.');
            const answers = { ...(storedCfg.answers || {}), [qid]: String(args.answer || '').trim().slice(0, 1500) };
            await writeJsonAtomic(cfgPath, { ...storedCfg, answers, updatedAtUtc: new Date().toISOString() });
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'run_boosters') {
            const cfg = normalizeSpecConfig({ ...storedCfg, ...(args.preset ? { preset: args.preset } : {}), ...(args.boosters ? { boosters: { ...(storedCfg.boosters || {}), ...args.boosters } } : {}) });
            const brief = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'));
            const spec = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
            const riskEval = evaluateRiskProfile(`${brief}\n${spec}`, { manualProfile: cfg.manualProfile });
            const est = estimateSpecSession({ config: cfg, riskEval });
            const liveMode = args?.live === true;
            let liveBudgetGate = null;
            const newItems = [];
            const boosterReport = [];

            if (cfg.boosters.kb_recall) {
              const kbItems = await readLocalKbRecords(ctx, `${brief} ${spec}`);
              if (kbItems.length > 0) {
                newItems.push(...kbItems);
              } else {
                newItems.push(sanitizeUntrustedReconItem({ booster: 'kb_recall', title: 'Чеклист БЗ: обязательные негативные сценарии', quote: 'Подтвердить ≥30% негативных/граничных AC и запрет Won\'t + MUST до G4.', source: 'kb-policy:baseline', confidence: 'high' }));
              }
              boosterReport.push({ id: 'kb_recall', mode: kbItems.length > 0 ? 'local_kb' : 'policy_baseline', provider: 'kb', added: Math.max(1, kbItems.length), error: '' });
            }

            if (!liveMode) {
              if (cfg.boosters.github_donors) {
                const donors = buildCuratedDonorItems(cfg.productType);
                newItems.push(...donors);
                boosterReport.push({ id: 'github_donors', mode: 'offline_draft', provider: 'curated', added: donors.length, error: '' });
              }
              if (cfg.boosters.osint_competitors) {
                newItems.push(sanitizeUntrustedReconItem({ booster: 'osint_competitors', title: 'OSINT-анти-требование: молчаливая потеря данных', quote: 'Частая жалоба 1–2★ у аналогов: перезапись/удаление без предпросмотра и подтверждения.', source: 'osint:analog-complaints', confidence: 'medium' }));
                boosterReport.push({ id: 'osint_competitors', mode: 'offline_draft', provider: 'offline', added: 1, error: '' });
              }
              if (cfg.boosters.deep_research) {
                const triggerHint = riskEval.escalations.length ? riskEval.escalations.join('; ') : 'ESEM 2026 / SpecMine / TAMAS';
                newItems.push(sanitizeUntrustedReconItem({ booster: 'deep_research', title: 'Deep Research: защита от Spec Decay и ложных тестов', quote: `Триггеры: ${triggerHint}. Держать детали реализации в ADR/OpenAPI, не в SPEC.md.`, source: 'research:2026-12-24', confidence: 'high' }));
                boosterReport.push({ id: 'deep_research', mode: 'offline_draft', provider: 'offline', added: 1, error: '' });
              }
              if (cfg.boosters.brainstorm_specialists) {
                const roles = SPEC_SPECIALISTS.filter((s) => cfg.specialists.includes(s.id)).map((s) => `${s.name} (${s.role})`).join(', ') || 'WorkBuddy AI';
                newItems.push(sanitizeUntrustedReconItem({ booster: 'brainstorm_specialists', title: `Пакет совета (${cfg.specialists.length} ИИ)`, quote: `Готовы роли для мозгового штурма: ${roles}. Запуск идёт строго по согласованному бюджету.`, source: 'fleet:council', confidence: 'medium' }));
                boosterReport.push({ id: 'brainstorm_specialists', mode: 'offline_draft', provider: 'offline', added: 1, error: '' });
              }
              if (cfg.boosters.adversarial_critic) {
                const lint = lintSpecMarkdown(spec, { profile: riskEval.effectiveProfile });
                const topFinding = lint.findings[0]?.message || 'Необходимо проверить наличие измеримых NFR и Out-of-Scope.';
                newItems.push(sanitizeUntrustedReconItem({ booster: 'adversarial_critic', title: `Замечание Критика (score ${lint.score}/100)`, quote: topFinding, source: 'critic:structured-disagreement', confidence: 'high' }));
                boosterReport.push({ id: 'adversarial_critic', mode: 'offline_draft', provider: 'linter', added: 1, error: '' });
              }
            } else {
              let projectedWaveUsd = 0;
              let perBoosterProjectedUsd = 0;
              let controlConfig = ctx?.controlConfig || {};
              let hasBudgetLimit = true;
              try {
                if (ctx?.store) {
                  controlConfig = typeof ctx.store.readControlConfig === 'function'
                    ? await ctx.store.readControlConfig()
                    : (ctx.store.getConfig?.() || {});
                }
                const limRaw = controlConfig?.finopsBudget?.monthlyLimitUsd;
                hasBudgetLimit = limRaw !== undefined && limRaw !== null && limRaw !== '';
              } catch {
                // Fail closed if config read rejects.
                hasBudgetLimit = true;
                projectedWaveUsd = NaN;
                perBoosterProjectedUsd = NaN;
              }

              if (hasBudgetLimit && Number.isFinite(projectedWaveUsd)) {
                try {
                  const pricingCatalog = typeof ctx?.store?.readPricingCatalog === 'function'
                    ? await ctx.store.readPricingCatalog()
                    : null;
                  const dispatchedProviders = [];
                  if (cfg.boosters.osint_competitors) dispatchedProviders.push('kimi');
                  if (cfg.boosters.github_donors) dispatchedProviders.push('workbuddy');
                  if (cfg.boosters.deep_research) dispatchedProviders.push('mimo');
                  if (cfg.boosters.brainstorm_specialists) {
                    const chosen = SPEC_SPECIALISTS
                      .filter((s) => cfg.specialists.includes(s.id) && normalizeFleetProviderId(s.id))
                      .slice(0, 2);
                    const targets = chosen.length ? chosen : [SPEC_SPECIALISTS[1]];
                    for (const t of targets) dispatchedProviders.push(normalizeFleetProviderId(t.id) || 'workbuddy');
                  }
                  if (cfg.boosters.adversarial_critic) {
                    const primaryRunner = normalizeFleetProviderId(cfg.specialists[0] || '') || 'workbuddy';
                    dispatchedProviders.push(pickCrossVendorPartner(primaryRunner));
                  }
                  if (dispatchedProviders.length === 0) {
                    dispatchedProviders.push('workbuddy');
                  }
                  const totalEstTokens = Math.max(0, Number(est?.estimatedTokens) || 0);
                  const perAgentTokens = Math.ceil(totalEstTokens / dispatchedProviders.length);
                  let totalCost = 0;
                  let maxPerCall = 0;
                  for (const pid of dispatchedProviders) {
                    const preRun = estimatePreRunCostAndQuota({
                      providerId: pid,
                      modelId: getDefaultFleetModel(pid) || 'default',
                      estimatedInputTokens: Math.round(perAgentTokens * 0.8),
                      estimatedCachedInputTokens: 0,
                      estimatedOutputTokens: Math.round(perAgentTokens * 0.2),
                      agentCount: 1,
                      pricingCatalog,
                      customPricing: controlConfig?.customPricing || {},
                      atUtc: new Date().toISOString(),
                    });
                    if (preRun.rateSource === 'unconfigured') {
                      totalCost = NaN;
                      maxPerCall = NaN;
                      break;
                    }
                    totalCost += preRun.totalEstimatedCostUsd;
                    maxPerCall = Math.max(maxPerCall, preRun.perAgentCostUsd);
                  }
                  projectedWaveUsd = totalCost;
                  perBoosterProjectedUsd = maxPerCall;
                } catch {
                  projectedWaveUsd = NaN;
                  perBoosterProjectedUsd = NaN;
                }
              }
              liveBudgetGate = await resolveFleetBudgetGate({
                store: ctx?.store,
                ctx,
                projectedAddUsd: projectedWaveUsd,
              });
              if (!liveBudgetGate.allowed) {
                return recoverable(
                  'FINOPS_BUDGET_BLOCKED',
                  `Запуск усилений заблокирован FinOps budget gate (${liveBudgetGate.tier || 'BLOCK_100'}).`,
                  { budgetGate: liveBudgetGate },
                );
              }
              const cliOpts = {
                cwd: projectDir,
                pluginRoot: ctx?.roots?.pluginRoot || '',
                timeoutMs: 45000,
                cliExecutor: ctx?.cliExecutor || null,
                budgetGate: liveBudgetGate,
                projectedAddUsd: perBoosterProjectedUsd,
                store: ctx?.store || null,
                ctx,
              };
              const briefSnippet = brief.replace(/\s+/g, ' ').trim().slice(0, 600);
              const briefFirstLine = brief.split(/\r?\n/).map((l) => l.trim()).find(Boolean) || path.basename(projectDir);
              const specSnippet = spec.trim().slice(0, 1200);
              const tasks = [];

              if (cfg.boosters.osint_competitors) {
                tasks.push((async () => {
                  const radarRes = await evaluateIdeaWithRadar({
                    idea: { title: briefFirstLine.slice(0, 140), targetAudience: cfg.productType },
                    radarSettings: ctx?.store?.getConfig?.()?.radarSettings || {},
                    roots: ctx?.roots || {},
                    quick: true,
                    httpFetch: ctx?.httpFetch || null,
                    cliRunner: ctx?.radarCliRunner || null,
                  });
                  if (radarRes?.ok) {
                    const reasons = Array.isArray(radarRes.radarSummary?.reasons) ? radarRes.radarSummary.reasons : [];
                    const mapped = [
                      sanitizeUntrustedReconItem({
                        booster: 'osint_competitors',
                        title: `Radar Scout Pro (${radarRes.verdict || 'reviewed'}, score ${radarRes.opportunityScore ?? radarRes.score ?? 0})`,
                        quote: reasons.join('; ') || `Режим ${radarRes.radarMode}, карточек: ${radarRes.radarSummary?.cardCount || 0}.`,
                        source: `radar:${radarRes.radarMode || 'live'}`,
                        confidence: 'high',
                      }),
                    ];
                    return { id: 'osint_competitors', mode: 'live_radar', provider: 'radar-scout-pro', items: mapped, error: '' };
                  }
                  const cliRes = await runFleetPrompt({
                    providerId: 'kimi',
                    prompt: `Ты OSINT-аналитик. По брифу "${briefSnippet || briefFirstLine}" верни JSON-массив из 2 анти-требований (частые жалобы 1-2★ у аналогов): [{"title":"","quote":"","source":"osint","confidence":"medium"}].`,
                    ...cliOpts,
                  });
                  if (cliRes.ok) {
                    const items = parseBoosterJsonItems(cliRes.text, 'osint_competitors', `cli:${cliRes.providerId}`);
                    return { id: 'osint_competitors', mode: 'live_cli', provider: cliRes.providerId, items, error: '' };
                  }
                  return { id: 'osint_competitors', mode: 'unavailable', provider: 'radar+kimi', items: [], error: radarRes?.code || cliRes.errorCode || 'UNAVAILABLE' };
                })());
              }

              if (cfg.boosters.github_donors) {
                tasks.push((async () => {
                  const curated = buildCuratedDonorItems(cfg.productType);
                  const cliRes = await runFleetPrompt({
                    providerId: 'workbuddy',
                    prompt: `По продукту (${cfg.productType}) и брифу "${briefSnippet || briefFirstLine}" верни JSON-массив из 2 открытых GitHub-доноров (MIT/Apache-2.0): [{"title":"","quote":"","source":"github","license":"MIT","confidence":"medium"}].`,
                    ...cliOpts,
                  });
                  if (cliRes.ok) {
                    const items = [...curated, ...parseBoosterJsonItems(cliRes.text, 'github_donors', `cli:${cliRes.providerId}`)];
                    return { id: 'github_donors', mode: 'live_cli', provider: cliRes.providerId, items, error: '' };
                  }
                  return { id: 'github_donors', mode: 'curated_fallback', provider: 'curated', items: curated, error: cliRes.errorCode || 'CLI_UNAVAILABLE' };
                })());
              }

              if (cfg.boosters.deep_research) {
                tasks.push((async () => {
                  const triggerHint = riskEval.escalations.length ? riskEval.escalations.join('; ') : 'NFR/security/reliability';
                  const cliRes = await runFleetPrompt({
                    providerId: 'mimo',
                    prompt: `Deep Research по брифу "${briefSnippet || briefFirstLine}" (риски: ${triggerHint}). Верни JSON-массив из 2 стандартов/ограничений/рисков: [{"title":"","quote":"","source":"deep-research","confidence":"high"}].`,
                    ...cliOpts,
                  });
                  if (cliRes.ok) {
                    const items = parseBoosterJsonItems(cliRes.text, 'deep_research', `cli:${cliRes.providerId}`);
                    return { id: 'deep_research', mode: 'live_cli', provider: cliRes.providerId, items, error: '' };
                  }
                  return { id: 'deep_research', mode: 'unavailable', provider: 'mimo', items: [], error: cliRes.errorCode || 'UNAVAILABLE' };
                })());
              }

              if (cfg.boosters.brainstorm_specialists) {
                tasks.push((async () => {
                  const chosen = SPEC_SPECIALISTS
                    .filter((s) => cfg.specialists.includes(s.id) && normalizeFleetProviderId(s.id))
                    .sort((a, b) => {
                      const rank = { free: 0, low: 1, medium: 2, high: 3 };
                      return (rank[a.costTier] ?? 9) - (rank[b.costTier] ?? 9);
                    })
                    .slice(0, 2);
                  const targets = chosen.length ? chosen : [SPEC_SPECIALISTS[1]];
                  const resList = await Promise.all(targets.map(async (sp) => ({
                    sp,
                    res: await runFleetPrompt({
                      providerId: sp.id,
                      prompt: `Роль: ${sp.role}. Бриф: "${briefSnippet || briefFirstLine}". Верни JSON-массив из 1-2 предложений для ТЗ/Out-of-Scope: [{"title":"","quote":"","source":"council:${sp.id}","confidence":"medium"}].`,
                      ...cliOpts,
                    }),
                  })));
                  const okList = resList.filter((x) => x.res.ok);
                  if (okList.length > 0) {
                    const items = okList.flatMap((x) => parseBoosterJsonItems(x.res.text, 'brainstorm_specialists', `council:${x.sp.id}`));
                    return { id: 'brainstorm_specialists', mode: 'live_cli', provider: okList.map((x) => x.res.providerId).join('+'), items, error: '' };
                  }
                  return { id: 'brainstorm_specialists', mode: 'unavailable', provider: targets.map((t) => t.id).join('+'), items: [], error: resList[0]?.res?.errorCode || 'UNAVAILABLE' };
                })());
              }

              if (cfg.boosters.adversarial_critic) {
                tasks.push((async () => {
                  const lint = lintSpecMarkdown(spec, { profile: riskEval.effectiveProfile });
                  const lintItems = spec.trim()
                    ? [sanitizeUntrustedReconItem({ booster: 'adversarial_critic', title: `Замечание Линтера (score ${lint.score}/100)`, quote: lint.findings[0]?.message || 'Проверить негативные AC и Out-of-Scope.', source: 'critic:linter', confidence: 'high' })]
                    : [];
                  const primaryRunner = normalizeFleetProviderId(cfg.specialists[0] || '') || 'workbuddy';
                  const criticRunner = pickCrossVendorPartner(primaryRunner);
                  const cliRes = await runFleetPrompt({
                    providerId: criticRunner,
                    prompt: `Независимый read-only критик ТЗ. Проверь ловушки B01–B12 и негативные AC. Бриф: "${briefSnippet}". SPEC: "${specSnippet}". Верни JSON-массив из 1-2 замечаний: [{"title":"","quote":"","source":"critic:${criticRunner}","confidence":"high"}].`,
                    ...cliOpts,
                  });
                  if (cliRes.ok) {
                    const items = [...lintItems, ...parseBoosterJsonItems(cliRes.text, 'adversarial_critic', `critic:${cliRes.providerId}`)];
                    return { id: 'adversarial_critic', mode: 'live_cli', provider: cliRes.providerId, items, error: '' };
                  }
                  return { id: 'adversarial_critic', mode: lintItems.length ? 'linter_only' : 'unavailable', provider: criticRunner, items: lintItems, error: cliRes.errorCode || 'CLI_UNAVAILABLE' };
                })());
              }

              const settled = await Promise.all(tasks);
              for (const r of settled) {
                newItems.push(...r.items);
                boosterReport.push({ id: r.id, mode: r.mode, provider: r.provider, added: r.items.length, error: r.error });
              }
            }

            const degraded = boosterReport.filter((b) => ['unavailable', 'curated_fallback', 'linter_only'].includes(b.mode));
            const warning = liveMode && degraded.length > 0
              ? `Часть усилений недоступна: ${degraded.map((b) => `${b.id} (${b.mode})`).join(', ')}`
              : '';

            const reconPath = resolveProjectRelFile(projectDir, 'intake/recon.v1.json');
            const prevDoc = await readJsonSafe(reconPath, { items: [] });
            const byId = new Map((Array.isArray(prevDoc?.items) ? prevDoc.items : []).map((it) => [it.id, it]));
            for (const it of newItems) {
              if (!byId.has(it.id)) byId.set(it.id, it);
            }
            await writeJsonAtomic(reconPath, { schema: 'intake.recon.v1', updatedAtUtc: new Date().toISOString(), liveMode, boosterReport, estimate: est, items: [...byId.values()] });
            await ctx?.store?.appendOperatorAudit?.('spec_studio_run_boosters', path.basename(projectDir), `live=${liveMode};active=${est.activeCount};items=${newItems.length}`);
            return {
              ok: true,
              liveMode,
              addedCount: newItems.length,
              boosterReport,
              warning,
              budgetWarning: est.overBudget ? 'Расчёт превышает бюджет профиля — применён hard_stop_and_ship_partial.' : '',
              ...(liveBudgetGate ? { budgetGate: liveBudgetGate } : {}),
              snapshot: await buildSnapshot(projectDir, ctx),
            };
          }

          if (action === 'promote_recon_item') {
            const reconPath = resolveProjectRelFile(projectDir, 'intake/recon.v1.json');
            const doc = await readJsonSafe(reconPath, { items: [] });
            const items = Array.isArray(doc?.items) ? doc.items : [];
            const hit = items.find((i) => i.id === args.reconId);
            if (!hit) return recoverable('RECON_ITEM_NOT_FOUND', `Находка ${args.reconId || ''} не найдена в intake/recon.v1.json.`);
            hit.status = args.targetStatus || 'requirement';
            await writeJsonAtomic(reconPath, { ...doc, updatedAtUtc: new Date().toISOString(), items });
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'generate_spec') {
            const cfg = normalizeSpecConfig(storedCfg);
            const brief = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'));
            const reconDoc = await readJsonSafe(resolveProjectRelFile(projectDir, 'intake/recon.v1.json'), { items: [] });
            const riskEval = evaluateRiskProfile(brief, { manualProfile: cfg.manualProfile, naRecords: storedCfg.naRecords || [] });
            const draft = renderSpecMarkdownDraft({
              projectName: resolveDisplayProjectName(projectDir),
              briefText: brief,
              profile: riskEval.effectiveProfile,
              riskEval,
              answers: storedCfg.answers || {},
              promotedRecon: reconDoc?.items || [],
            });
            await writeTextAtomic(resolveProjectRelFile(projectDir, 'spec/SPEC.md'), draft);
            if (riskEval.effectiveProfile !== 'Lite') {
              const ir = compileSpecToIr(draft, { projectId: path.basename(projectDir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48) || 'project', profile: riskEval.effectiveProfile, acceptanceTexts: await loadAcceptanceTexts(projectDir) });
              await writeJsonAtomic(resolveProjectRelFile(projectDir, 'spec/spec-ir.v1.json'), ir);
            }
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'save_spec') {
            const specText = String(args.specText || '').replace(/\r\n/g, '\n');
            if (!specText.trim()) return recoverable('EMPTY_SPEC', 'Текст SPEC.md не может быть пустым.');
            await writeTextAtomic(resolveProjectRelFile(projectDir, 'spec/SPEC.md'), specText.endsWith('\n') ? specText : `${specText}\n`);
            const cfg = normalizeSpecConfig(storedCfg);
            const brief = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'));
            const riskEval = evaluateRiskProfile(`${brief}\n${specText}`, { manualProfile: cfg.manualProfile });
            if (riskEval.effectiveProfile !== 'Lite') {
              const ir = compileSpecToIr(specText, { projectId: path.basename(projectDir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48) || 'project', profile: riskEval.effectiveProfile, acceptanceTexts: await loadAcceptanceTexts(projectDir) });
              await writeJsonAtomic(resolveProjectRelFile(projectDir, 'spec/spec-ir.v1.json'), ir);
            }
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'approve_g4') {
            const specText = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
            if (!specText.trim()) return recoverable('SPEC_NOT_INITIALIZED', 'Сначала создайте или сгенерируйте spec/SPEC.md.');
            const cfg = normalizeSpecConfig(storedCfg);
            const brief = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/BRIEF.md'));
            const acc = await loadAcceptanceTexts(projectDir);
            const riskEval = evaluateRiskProfile(`${brief}\n${specText}`, { manualProfile: cfg.manualProfile, naRecords: storedCfg.naRecords || [] });
            const lint = lintSpecMarkdown(specText, { profile: riskEval.effectiveProfile, acceptanceTexts: acc });
            if (!lint.gateEligible) {
              return recoverable('G4_BLOCKERS_REMAIN', `Нельзя утвердить Baseline G4: score ${lint.score}/${lint.minScore}, BLOCKER=${lint.counts.BLOCKER}, ERROR=${lint.counts.ERROR}.`, { lint });
            }
            const ir = compileSpecToIr(specText, { projectId: path.basename(projectDir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48) || 'project', profile: riskEval.effectiveProfile, acceptanceTexts: acc });
            let baselineId = '';
            let manifest = null;
            for (let attempt = 0; attempt < 5; attempt += 1) {
              const baselineScan = await scanBaselines(projectDir);
              if (baselineScan.corrupt) {
                return recoverable('BASELINE_CORRUPT', `Последний манифест baseline (${baselineScan.latestDir || 'spec/baselines'}) нечитаем или повреждён. Восстановите его перед утверждением нового G4.`);
              }
              const nextNum = baselineScan.maxNum + 1;
              const candidateId = `BL-${String(nextNum).padStart(4, '0')}`;
              const candDir = resolveProjectRelFile(projectDir, `spec/baselines/${candidateId}`);
              await fs.mkdir(path.dirname(candDir), { recursive: true });
              try {
                await fs.mkdir(candDir, { recursive: false });
                baselineId = candidateId;
                break;
              } catch (err) {
                if (err?.code === 'EEXIST' && attempt < 4) continue;
                throw err;
              }
            }
            if (!baselineId) return recoverable('BASELINE_CONFLICT', 'Не удалось зарезервировать уникальный номер baseline из-за параллельного запуска.');
            manifest = buildBaselineManifest(ir, { baselineId, approver: args.approver || 'owner', riskProfile: riskEval.effectiveProfile });
            // Publish spec-ir first and manifest last so readers never observe a half-written baseline.
            await writeJsonAtomic(resolveProjectRelFile(projectDir, `spec/baselines/${baselineId}/spec-ir.v1.json`), ir);
            await writeJsonAtomic(resolveProjectRelFile(projectDir, `spec/baselines/${baselineId}/manifest.json`), manifest);
            await writeJsonAtomic(resolveProjectRelFile(projectDir, 'spec/spec-ir.v1.json'), ir);
            await ctx?.store?.appendOperatorAudit?.('spec_studio_approve_g4', path.basename(projectDir), `baseline=${baselineId};sha=${ir.specSha256.slice(0, 12)}`);
            return { ok: true, baselineId, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'create_cr') {
            const baseline = await loadLatestBaseline(projectDir);
            if (!baseline) return recoverable('BASELINE_REQUIRED_FOR_CR', 'Сначала утвердите Baseline (G4), чтобы оформлять Change Request.');
            const specText = await readTextSafe(resolveProjectRelFile(projectDir, 'spec/SPEC.md'));
            const ir = compileSpecToIr(specText, { projectId: path.basename(projectDir).toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 48) || 'project', profile: baseline.riskProfile, acceptanceTexts: await loadAcceptanceTexts(projectDir) });
            const crs = await loadCrList(projectDir);
            const maxCrNum = crs.reduce((max, c) => {
              const m = /^CR-(\d+)$/i.exec(String(c?.changeId || ''));
              const n = m ? Number(m[1]) : 0;
              return Number.isSafeInteger(n) && n > max ? n : max;
            }, 0);
            const changeId = `CR-${String(maxCrNum + 1).padStart(3, '0')}`;
            const cr = {
              changeId,
              title: String(args.crTitle || 'Изменение требований').trim().slice(0, 160),
              description: String(args.crDescription || '').trim().slice(0, 2000),
              targetReqIds: Array.isArray(args.targetReqIds) ? args.targetReqIds : [],
              baseBaselineId: baseline.baselineId,
              status: 'open',
              createdAtUtc: new Date().toISOString(),
            };
            cr.impact = computeCrImpact(ir, baseline, cr);
            await writeJsonAtomic(resolveProjectRelFile(projectDir, `spec/changes/${changeId}.json`), cr);
            return { ok: true, cr, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          if (action === 'apply_cr') {
            const changeId = String(args.changeId || '').trim().toUpperCase();
            if (!/^CR-\d{3}$/.test(changeId)) return recoverable('INVALID_CR_ID', 'Укажите корректный ID вида CR-001.');
            const crPath = resolveProjectRelFile(projectDir, `spec/changes/${changeId}.json`);
            const cr = await readJsonSafe(crPath, null);
            if (!cr) return recoverable('CR_NOT_FOUND', `Запрос ${changeId} не найден.`);
            cr.status = 'applied';
            cr.appliedAtUtc = new Date().toISOString();
            await writeJsonAtomic(crPath, cr);
            await ctx?.store?.appendOperatorAudit?.('spec_studio_apply_cr', path.basename(projectDir), `cr=${changeId};stale=${cr.impact?.staleCount || 0}`);
            return { ok: true, snapshot: await buildSnapshot(projectDir, ctx) };
          }

          return recoverable('UNSUPPORTED_ACTION', `Неизвестное действие Spec Studio: ${action}.`);
        },
      },
      {
        name: 'df_import_radarscout_blueprint',
        title: 'Import RadarScout Blueprint to SPEC.md Draft (Read-Only)',
        description: 'Converts a RadarScout df.radarscout-blueprint.v1, opportunity-card, or provenance.blueprint payload into a sanitized SPEC.md draft, tagged Gherkin stubs, oracle hints, Spec Linter v2 report, and honest B01-B12 trap coverage.',
        authPolicy: () => 'public-read',
        inputSchema: {
          type: 'object',
          properties: {
            blueprint: { type: 'object', additionalProperties: true },
            projectName: { type: 'string', maxLength: 120 },
            profile: { type: 'string', enum: ['Lite', 'Standard', 'Full'] },
          },
          required: ['blueprint'],
        },
        visibility: ['model', 'app'],
        async handler(args) {
          return importRadarScoutBlueprintToSpecDraft(args?.blueprint, {
            projectName: args?.projectName,
            profile: args?.profile || 'Standard',
          });
        },
      },
      {
        name: 'df_code_explore',
        title: 'Local DF Code Graph Explore (Single Round-Trip)',
        description: 'Indexes or explores the local SQLite code graph (symbols, callers, callees, BFS blast radius, dynamic boundaries, unresolved refs, WAL valve stats, numbered source).',
        authPolicy: (args) => {
          const a = String(args?.action || 'explore');
          if (a === 'explore' || a === 'stats') return 'public-read';
          return 'authenticated-write';
        },
        inputSchema: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['explore', 'stats', 'index', 'checkpoint_wal'] },
            projectDir: { type: 'string' },
            query: { type: 'string', maxLength: 200 },
            filePath: { type: 'string', maxLength: 300 },
            symbolName: { type: 'string', maxLength: 160 },
            maxDepth: { type: 'integer', minimum: 1, maximum: 4 },
            maxResults: { type: 'integer', minimum: 1, maximum: 20 },
            includeSource: { type: 'boolean' },
          },
        },
        visibility: ['model', 'app'],
        async handler(args, ctx) {
          const action = String(args?.action || 'explore');
          const explicitDir = args?.projectDir ? assertSafeLocalProjectDir(args.projectDir) : '';
          const projectDir = explicitDir || getActiveProjectDir(ctx);
          if (!projectDir) {
            return recoverable('PROJECT_NOT_SELECTED', 'Выберите или создайте папку проекта перед запуском df_code_explore.');
          }
          const store = openCodeGraphStore(projectDir);
          try {
            if (action === 'stats') return { ok: true, stats: store.getStats() };
            if (action === 'index') {
              const res = store.indexProject();
              await ctx?.store?.appendOperatorAudit?.('code_graph_index', path.basename(projectDir), `indexed=${res.indexedFiles};reResolved=${res.reResolved}`);
              return res;
            }
            if (action === 'checkpoint_wal') {
              const wal = store.checkpointWal({ force: true });
              return { ok: true, wal, stats: store.getStats() };
            }
            if (action === 'explore') {
              return store.explore({
                query: args?.query || '',
                filePath: args?.filePath || '',
                symbolName: args?.symbolName || '',
                maxDepth: args?.maxDepth ?? 2,
                maxResults: args?.maxResults ?? 8,
                includeSource: args?.includeSource !== false,
              });
            }
            return recoverable('UNSUPPORTED_ACTION', `Неизвестное действие df_code_explore: ${action}.`);
          } finally {
            store.close();
          }
        },
      },
    ],

    async getSummary(ctx) {
      const snap = await buildSnapshot(getActiveProjectDir(ctx), ctx);
      return {
        descriptor: null,
        alerts: snap?.worktree?.mismatch ? [{ severity: 'warn', code: 'SPEC_STUDIO_WORKTREE_MISMATCH', title: 'Spec Studio: Git worktree mismatch', message: snap.worktree.warning }] : [],
        data: snap,
      };
    },
  };
}
