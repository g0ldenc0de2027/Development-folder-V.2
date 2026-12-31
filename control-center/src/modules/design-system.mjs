import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listIcons } from '../../design-system/icons.mjs';
import { loadDesignCatalog, searchDesignCatalog, synthesizeConcepts } from '../../design-system/synthesizer.mjs';
import { loadPortfolioFingerprints } from '../../design-system/portfolio-registry.mjs';
import { validateUiSpec } from '../../design-system/uispec-validator.mjs';
import { applySafeCodemods, computeIndependentRubric, lintSource } from '../../design-system/validate.mjs';
import {
  MACROSTRUCTURES,
  MATERIAL_SYSTEMS,
  STEERING_VERBS,
  STUDIO_MODALITIES,
  SURFACE_MODES,
  applySteeringVerb,
  buildStudioContextSlice,
  dealDirections,
  lintCopyAndTypography,
  undoSteeringPatch,
} from '../../design-system/studio-v3-core.mjs';
import {
  listLookEntries,
  probeLocalMediaRuntime,
  recordLookEntry,
  resolveDefaultLookLedgerPath,
} from '../../design-system/look-ledger.mjs';
import {
  discoverLocalCdpBrowser,
  runBlindFinishReview,
  runCdpVisualGate,
} from '../../design-system/cdp-visual-gate.mjs';
import {
  CAROUSEL_PARADIGMS_8,
  LOGO_PARADIGMS,
  PHOTO_STYLE_PRESETS,
  SOCIAL_FORMATS,
  auditLogoSvgCraft,
  buildSocialSlidePack,
  compilePhotoPromptSpec,
} from '../../design-system/creative-studio-logic.mjs';
import {
  buildMediaDispatchPlan,
  exportSocialPackArtifacts,
} from '../../design-system/creative-studio-runner.mjs';
import {
  SHOT_RECIPES,
  SOUND_DESIGN_PROFILES,
  VIDEO_ASPECT_FORMATS,
  auditCrossModalVisualDna,
  compileVideoShotPlan,
} from '../../design-system/video-shotcraft-logic.mjs';
import {
  DTCG_COLOR_SPACES,
  createImmutableVisualDiffSnapshot,
  lintDtcgCompositeColorTokens,
  validateVisualDiffStructuredReport,
} from '../core/design-studio-craft.mjs';
import {
  buildVideoDispatchPlan,
} from '../../design-system/video-shotcraft-runner.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DS_ROOT = path.resolve(THIS_DIR, '..', '..', 'design-system');
const DS_DIST_DIR = path.join(DS_ROOT, 'dist');

const DOES_NOT_DO = Object.freeze([
  'Не изменяет исходники токенов (tokens/df.tokens.json) и не пишет за пределы control-config.json',
  'Не устанавливает npm/внешние пакеты и не выполняет shell-команды',
  'Не обращается к внешним CDN, облачным API, Figma или внешним VLM-моделям (CTRL-02)',
]);

async function readJsonFile(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const FINDING_ID = /^[a-zA-Z0-9._-]{2,64}$/u;

export function createDesignSystemModule() {
  return {
    id: 'design-system',
    tools: [
      {
        name: 'app_design_system_action',
        title: 'Design System Studio: Tokens, 18 Themes, DNA Synthesizer, Registry, UI Spec & Linter',
        description:
          'Read-only catalog/contrast/token-listing/18-themes/registry/BM25/synthesizer/UI-Spec/anti-slop inspection and local designSystem UI preferences (including AC-13 rollback toggle).',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: {
              type: 'string',
              enum: [
                'get_catalog',
                'get_contrast_report',
                'get_token_listing',
                'get_themes_18',
                'get_registry',
                'search_catalog',
                'synthesize_concepts',
                'validate_uispec',
                'lint_snippet',
                'fix_snippet',
                'set_preferences',
                'set_advisor_decision',
                'deal_directions',
                'steer_concept',
                'lint_copy',
                'get_context_slice',
                'get_studio_v3_status',
                'record_look_ledger',
                'get_visual_gate_v2_status',
                'run_visual_gate_v2',
                'run_blind_finish_review',
                'compile_photo_prompt',
                'audit_logo_svg',
                'build_social_pack',
                'compile_video_shot_plan',
                'audit_visual_dna_guard',
              ],
            },
            findingId: { type: 'string', pattern: FINDING_ID.source, maxLength: 64 },
            decision: { type: 'string', enum: ['accepted', 'deferred', 'dismissed'] },
            query: { type: 'string', maxLength: 160 },
            domain: { type: 'string', maxLength: 160 },
            projectId: { type: 'string', maxLength: 80 },
            identityMode: { type: 'string', enum: ['bespoke', 'family', 'utility-lite'] },
            modality: { type: 'string', enum: ['website', 'software', 'photo', 'video', 'graphics', 'social'] },
            surfaceMode: { type: 'string', enum: ['persuade', 'operate', 'read', 'experience'] },
            seed: { type: 'string', maxLength: 80 },
            dna: { type: 'object', additionalProperties: true },
            verb: { type: 'string', enum: [...STEERING_VERBS, 'undo'] },
            reason: { type: 'string', maxLength: 160 },
            inversePatch: { type: 'object', additionalProperties: true },
            copyText: { type: 'string', maxLength: 8192 },
            locale: { type: 'string', enum: ['ru', 'en'] },
            copyRole: { type: 'string', enum: ['hero', 'headline', 'cta', 'body'] },
            fontFamily: { type: 'string', maxLength: 80 },
            maxTokens: { type: 'integer', minimum: 80, maximum: 2000 },
            htmlSnippet: { type: 'string', maxLength: 65536 },
            targetUrl: { type: 'string', maxLength: 512 },
            matrixMode: { type: 'string', enum: ['quick', 'full8'] },
            visualReport: { type: 'object', additionalProperties: true },
            reviewerProvider: { type: 'string', enum: ['workbuddy', 'codex', 'kimi', 'deepseek', 'zcode', 'qoder', 'mimo'] },
            reviewerRole: { type: 'string', enum: ['finish-reviewer', 'motion-reviewer'] },
            photoSubject: { type: 'string', maxLength: 600 },
            photoPreset: { type: 'string', maxLength: 64 },
            photoAspect: { type: 'string', enum: ['1:1', '4:5', '3:2', '16:9', '9:16'] },
            mediaProvider: { type: 'string', enum: ['nano-banana', 'minimax-mmx', 'openai-image', 'flux-fal', 'comfyui-local'] },
            svgSource: { type: 'string', maxLength: 32768 },
            brandName: { type: 'string', maxLength: 80 },
            socialFormat: { type: 'string', enum: ['ig_carousel', 'reels_cover', 'youtube_thumb', 'tg_vk_post', 'appstore_panorama', 'deck_16x9'] },
            carouselParadigm: { type: 'string', maxLength: 64 },
            packTitle: { type: 'string', maxLength: 140 },
            slides: { type: 'array', maxItems: 12, items: { type: 'object', additionalProperties: true } },
            videoTitle: { type: 'string', maxLength: 160 },
            videoFormat: { type: 'string', enum: ['reels_9x16', 'youtube_16x9', 'square_1x1', 'cinema_21x9'] },
            videoBpm: { type: 'number', minimum: 60, maximum: 180 },
            videoDurationSec: { type: 'number', minimum: 3, maximum: 180 },
            videoShots: { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: true } },
            soundProfile: { type: 'string', enum: ['tactile-minimal', 'editorial-pulse', 'cinematic-sub', 'voice-first-ducked'] },
            modalArtifacts: { type: 'object', additionalProperties: true },
            layer: { type: 'string', enum: ['primitive', 'semantic', 'component'] },
            category: { type: 'string', enum: ['foundation', 'input', 'feedback', 'navigation', 'data', 'ai-native'] },
            maturity: { type: 'string', enum: ['draft', 'experimental', 'candidate', 'stable', 'deprecated'] },
            uiSpec: { type: 'object', additionalProperties: true },
            snippet: { type: 'string', maxLength: 32768 },
            fileName: { type: 'string', maxLength: 120 },
            enabled: { type: 'boolean' },
            theme: { type: 'string', enum: ['auto', 'light', 'dark', 'high-contrast'] },
            density: { type: 'string', enum: ['compact', 'comfortable', 'spacious'] },
            accentId: { type: 'string', enum: ['blue', 'indigo', 'purple', 'pink', 'red', 'orange', 'amber', 'green', 'teal'] },
            previewRtl: { type: 'boolean' },
          },
          required: ['action'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const action = String(args?.action || '');

          if (action === 'get_catalog') {
            const catalog = await readJsonFile(path.join(DS_DIST_DIR, 'tokens.catalog.json'));
            if (!catalog) throw new Error('DESIGN_SYSTEM_CATALOG_MISSING');
            return { action, doesNotDo: DOES_NOT_DO, catalog };
          }

          if (action === 'get_contrast_report') {
            const contrastReport = await readJsonFile(path.join(DS_DIST_DIR, 'contrast-report.json'));
            if (!contrastReport) throw new Error('DESIGN_SYSTEM_CONTRAST_REPORT_MISSING');
            return { action, doesNotDo: DOES_NOT_DO, contrastReport };
          }

          if (action === 'get_themes_18') {
            const themes18 = await readJsonFile(path.join(DS_DIST_DIR, 'themes-18.json'));
            if (!themes18) throw new Error('DESIGN_SYSTEM_THEMES18_MISSING');
            return { action, doesNotDo: DOES_NOT_DO, themes18 };
          }

          if (action === 'get_registry') {
            const registry = await readJsonFile(path.join(DS_ROOT, 'registry.json'));
            if (!registry) throw new Error('DESIGN_SYSTEM_REGISTRY_MISSING');
            const catFilter = args?.category ? String(args.category) : '';
            const matFilter = args?.maturity ? String(args.maturity) : '';
            const components = (registry.components || []).filter((c) => {
              if (catFilter && c.category !== catFilter) return false;
              if (matFilter && c.maturity !== matFilter) return false;
              return true;
            });
            return { action, doesNotDo: DOES_NOT_DO, total: registry.components.length, components };
          }

          if (action === 'search_catalog') {
            const q = String(args?.query || '').trim();
            return { action, doesNotDo: DOES_NOT_DO, query: q, results: searchDesignCatalog(q, 6) };
          }

          if (action === 'synthesize_concepts') {
            const res = synthesizeConcepts({
              project_id: String(args?.projectId || 'studio-product'),
              domain: String(args?.domain || args?.query || 'saas workbench'),
              identity_mode: args?.identityMode || 'bespoke',
            }, null);
            return { action, doesNotDo: DOES_NOT_DO, ...res };
          }

          if (action === 'validate_uispec') {
            if (!args?.uiSpec || typeof args.uiSpec !== 'object') throw new Error('DESIGN_SYSTEM_UISPEC_REQUIRED');
            return { action, doesNotDo: DOES_NOT_DO, validation: validateUiSpec(args.uiSpec) };
          }

          if (action === 'get_token_listing') {
            const listing = await readJsonFile(path.join(DS_DIST_DIR, 'tokens.listing.json'));
            if (!listing) throw new Error('DESIGN_SYSTEM_LISTING_MISSING');
            const q = String(args?.query || '').trim().toLowerCase();
            const layerFilter = args?.layer ? String(args.layer) : '';
            const tokens = (listing.tokens || []).filter((t) => {
              if (layerFilter && t.layer !== layerFilter) return false;
              if (q && !t.id.toLowerCase().includes(q) && !t.cssVar.toLowerCase().includes(q)) return false;
              return true;
            });
            return { action, doesNotDo: DOES_NOT_DO, total: listing.count, filtered: tokens.length, tokens };
          }

          if (action === 'lint_snippet') {
            const snippet = typeof args?.snippet === 'string' ? args.snippet : '';
            if (!snippet.trim()) throw new Error('DESIGN_SYSTEM_EMPTY_SNIPPET');
            const explicitName = String(args?.fileName || '').trim();
            const fileName = explicitName || (/<\s*[a-z]/i.test(snippet) ? 'snippet.html' : 'snippet.css');
            const rawReport = lintSource(snippet, fileName);
            const rubric = computeIndependentRubric(rawReport.findings || [], { contrastChecked: false });
            const report = { ...rawReport, contrastChecked: false, rubric };
            return { action, doesNotDo: DOES_NOT_DO, report, rubric };
          }

          if (action === 'fix_snippet') {
            const snippet = typeof args?.snippet === 'string' ? args.snippet : '';
            if (!snippet.trim()) throw new Error('DESIGN_SYSTEM_EMPTY_SNIPPET');
            const explicitName = String(args?.fileName || '').trim();
            const fileName = explicitName || (/<\s*[a-z]/i.test(snippet) ? 'snippet.html' : 'snippet.css');
            const fixed = applySafeCodemods(snippet, fileName);
            const rawReport = lintSource(fixed.content, fileName);
            const rubric = computeIndependentRubric(rawReport.findings || [], { contrastChecked: false });
            const report = { ...rawReport, contrastChecked: false, rubric };
            return { action, doesNotDo: DOES_NOT_DO, fixed, report, rubric };
          }

          if (action === 'set_preferences') {
            if (!ctx?.store) throw new Error('CONFIG_STORE_UNAVAILABLE');
            const updated = await ctx.store.mutateControlConfig((cfg) => {
              const prev = cfg.designSystem || { enabled: true, theme: 'auto', density: 'comfortable', accentId: 'blue', previewRtl: false };
              cfg.designSystem = {
                ...prev,
                advisorDecisions: prev.advisorDecisions && typeof prev.advisorDecisions === 'object' && !Array.isArray(prev.advisorDecisions)
                  ? { ...prev.advisorDecisions } : {},
                enabled: args.enabled === undefined ? prev.enabled : Boolean(args.enabled),
                theme: args.theme !== undefined ? args.theme : prev.theme,
                density: args.density !== undefined ? args.density : prev.density,
                accentId: args.accentId !== undefined ? args.accentId : (prev.accentId || 'blue'),
                previewRtl: args.previewRtl === undefined ? prev.previewRtl : Boolean(args.previewRtl),
              };
              return cfg;
            });
            await ctx.store.appendOperatorAudit(
              'design_system_prefs',
              'designSystem',
              `enabled=${updated.designSystem.enabled}, theme=${updated.designSystem.theme}, density=${updated.designSystem.density}, accent=${updated.designSystem.accentId}`,
            );
            return { action, doesNotDo: DOES_NOT_DO, preferences: updated.designSystem };
          }

          if (action === 'set_advisor_decision') {
            if (!ctx?.store) throw new Error('CONFIG_STORE_UNAVAILABLE');
            const fid = args?.findingId;
            const dec = String(args?.decision || '').trim();
            if (typeof fid !== 'string' || !FINDING_ID.test(fid)) throw new Error('INVALID_ADVISOR_FINDING_ID');
            if (!['accepted', 'deferred', 'dismissed'].includes(dec)) throw new Error('INVALID_ADVISOR_DECISION');
            const updated = await ctx.store.mutateControlConfig((cfg) => {
              const prev = cfg.designSystem || { enabled: true, theme: 'auto', density: 'comfortable', accentId: 'blue', previewRtl: false, advisorDecisions: {} };
              const nextDecisions = { ...(prev.advisorDecisions || {}), [fid]: dec };
              cfg.designSystem = { ...prev, advisorDecisions: nextDecisions };
              return cfg;
            });
            await ctx.store.appendOperatorAudit('design_advisor_decision', fid, `decision=${dec}`);
            return { action, doesNotDo: DOES_NOT_DO, findingId: fid, decision: dec, advisorDecisions: updated.designSystem.advisorDecisions };
          }

          if (action === 'deal_directions') {
            const cat = loadDesignCatalog();
            const ledgerPath = resolveDefaultLookLedgerPath(ctx?.roots?.dataDir || '');
            const ledgerRes = ledgerPath ? listLookEntries(ledgerPath, { limit: 30, modality: args?.modality || '' }) : { entries: [] };
            const res = dealDirections({
              brief: {
                project_id: String(args?.projectId || 'studio-product'),
                domain: String(args?.domain || args?.query || 'digital product'),
                modality: args?.modality || 'website',
                surface_mode: args?.surfaceMode || undefined,
              },
              archetypes: cat?.archetypes || [],
              existingLedger: ledgerRes.entries || [],
              seed: String(args?.seed || ''),
            });
            return { action, doesNotDo: DOES_NOT_DO, ok: true, ...res };
          }

          if (action === 'steer_concept') {
            if (!args?.dna || typeof args.dna !== 'object') throw new Error('DESIGN_STUDIO_DNA_REQUIRED');
            const verb = String(args?.verb || '').trim().toLowerCase();
            if (verb === 'undo') {
              const undone = undoSteeringPatch(args.dna, args?.inversePatch);
              return { action, doesNotDo: DOES_NOT_DO, ...undone };
            }
            const steered = applySteeringVerb(args.dna, verb, { reason: args?.reason || '' });
            return { action, doesNotDo: DOES_NOT_DO, ...steered };
          }

          if (action === 'lint_copy') {
            const report = lintCopyAndTypography(args?.copyText ?? '', {
              locale: args?.locale || 'ru',
              surfaceMode: args?.surfaceMode || 'persuade',
              role: args?.copyRole || 'hero',
              fontFamily: args?.fontFamily || '',
            });
            return { action, doesNotDo: DOES_NOT_DO, ok: report.ok, copyReport: report };
          }

          if (action === 'get_context_slice') {
            const slice = buildStudioContextSlice({
              modality: args?.modality || 'website',
              surfaceMode: args?.surfaceMode || '',
              dna: args?.dna || null,
              maxTokens: args?.maxTokens || 450,
            });
            return { action, doesNotDo: DOES_NOT_DO, ok: true, slice };
          }

          if (action === 'get_studio_v3_status') {
            const ledgerPath = resolveDefaultLookLedgerPath(ctx?.roots?.dataDir || '');
            const ledger = ledgerPath ? listLookEntries(ledgerPath, { limit: 12 }) : { ok: true, total: 0, entries: [], exists: false };
            const runtime = probeLocalMediaRuntime();
            return {
              action,
              doesNotDo: DOES_NOT_DO,
              ok: true,
              modalities: STUDIO_MODALITIES,
              surfaceModes: SURFACE_MODES,
              materialsCount: MATERIAL_SYSTEMS.length,
              macrostructuresCount: MACROSTRUCTURES.length,
              steeringVerbs: STEERING_VERBS,
              lookLedger: ledger,
              mediaProviders: runtime.providers,
            };
          }

          if (action === 'record_look_ledger') {
            if (!args?.dna || typeof args.dna !== 'object') throw new Error('DESIGN_STUDIO_DNA_REQUIRED');
            const ledgerPath = resolveDefaultLookLedgerPath(ctx?.roots?.dataDir || '');
            if (!ledgerPath) throw new Error('LOOK_LEDGER_DATA_DIR_UNAVAILABLE');
            const saved = recordLookEntry(ledgerPath, args.dna);
            if (ctx?.store?.appendOperatorAudit) {
              await ctx.store.appendOperatorAudit('design_look_ledger_record', saved.id, `modality=${saved.entry.modality}, material=${saved.entry.material}`);
            }
            return { action, doesNotDo: DOES_NOT_DO, ...saved };
          }

          if (action === 'get_visual_gate_v2_status') {
            const browser = discoverLocalCdpBrowser();
            return {
              action,
              doesNotDo: DOES_NOT_DO,
              ok: true,
              cdpVisualGate: {
                browserFound: browser.found,
                browserName: browser.name,
                widthsQuick: 3,
                widthsFull: 8,
              },
            };
          }

          if (action === 'run_visual_gate_v2') {
            const report = await runCdpVisualGate({
              html: args?.htmlSnippet || '',
              url: args?.targetUrl || '',
              matrixMode: args?.matrixMode || 'quick',
              surfaceMode: args?.surfaceMode || 'persuade',
              modality: args?.modality || 'website',
            });
            return { action, doesNotDo: DOES_NOT_DO, ...report };
          }

          if (action === 'run_blind_finish_review') {
            const review = await runBlindFinishReview({
              visualReport: args?.visualReport,
              providerId: args?.reviewerProvider || 'workbuddy',
              role: args?.reviewerRole || 'finish-reviewer',
              surfaceMode: args?.surfaceMode || 'persuade',
              modality: args?.modality || 'website',
              cwd: ctx?.roots?.v2Root || '',
              pluginRoot: ctx?.roots?.pluginRoot || '',
            });
            return { action, doesNotDo: DOES_NOT_DO, ...review };
          }

          if (action === 'compile_photo_prompt') {
            const photoSpec = compilePhotoPromptSpec({
              dna: args?.dna || null,
              subject: args?.photoSubject || args?.query || '',
              presetId: args?.photoPreset || 'editorial-studio-key',
              aspect: args?.photoAspect || '4:5',
              providerId: args?.mediaProvider || 'nano-banana',
              locale: args?.locale || 'ru',
              seed: args?.seed || '',
            });
            if (!photoSpec.ok) {
              return { action, doesNotDo: DOES_NOT_DO, ...photoSpec };
            }
            const dispatchPlan = buildMediaDispatchPlan({ photoSpec });
            return { action, doesNotDo: DOES_NOT_DO, ...photoSpec, dispatchPlan };
          }

          if (action === 'audit_logo_svg') {
            const audit = auditLogoSvgCraft(args?.svgSource || '', { brandName: args?.brandName || '' });
            return { action, doesNotDo: DOES_NOT_DO, ...audit };
          }

          if (action === 'build_social_pack') {
            const pack = buildSocialSlidePack({
              dna: args?.dna || null,
              formatId: args?.socialFormat || 'ig_carousel',
              paradigmId: args?.carouselParadigm || 'specimen-journal',
              title: args?.packTitle || args?.query || '',
              slides: args?.slides || [],
              locale: args?.locale || 'ru',
            });
            return { action, doesNotDo: DOES_NOT_DO, ...pack, exportAvailable: typeof exportSocialPackArtifacts === 'function' };
          }

          if (action === 'compile_video_shot_plan') {
            const plan = compileVideoShotPlan({
              dna: args?.dna || null,
              title: args?.videoTitle || args?.query || '',
              formatId: args?.videoFormat || 'reels_9x16',
              bpm: args?.videoBpm ?? 120,
              targetDurationSec: args?.videoDurationSec ?? 15,
              shots: args?.videoShots || [],
              soundProfileId: args?.soundProfile || 'tactile-minimal',
              locale: args?.locale || 'ru',
              seed: args?.seed || '',
            });
            if (!plan.ok && plan.error) {
              return { action, doesNotDo: DOES_NOT_DO, ...plan };
            }
            const dispatchPlan = buildVideoDispatchPlan({ videoPlan: plan });
            return {
              action,
              doesNotDo: DOES_NOT_DO,
              ...plan,
              dispatchPlan,
              exportMode: 'local_atomic_fs',
              ffprobeReady: Boolean(dispatchPlan.ffprobeReady),
            };
          }

          if (action === 'audit_visual_dna_guard') {
            const guard = auditCrossModalVisualDna({
              masterDna: args?.dna || null,
              artifacts: args?.modalArtifacts || null,
            });
            return { action, doesNotDo: DOES_NOT_DO, ...guard };
          }

          throw new Error(`UNSUPPORTED_DESIGN_SYSTEM_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const cfg = ctx?.controlConfig || (ctx?.store ? await ctx.store.readControlConfig() : null);
      const prefs = cfg?.designSystem || { enabled: true, theme: 'auto', density: 'comfortable', previewRtl: false, advisorDecisions: {} };
      const decisions = prefs.advisorDecisions || {};
      const [manifest, contrast, listing, themes18, registry, archCat, fontCat, dvCat, motionCat] = await Promise.all([
        readJsonFile(path.join(DS_DIST_DIR, 'tokens.manifest.json')),
        readJsonFile(path.join(DS_DIST_DIR, 'contrast-report.json')),
        readJsonFile(path.join(DS_DIST_DIR, 'tokens.listing.json')),
        readJsonFile(path.join(DS_DIST_DIR, 'themes-18.json')),
        readJsonFile(path.join(DS_ROOT, 'registry.json')),
        readJsonFile(path.join(DS_ROOT, 'archetypes.json')),
        readJsonFile(path.join(DS_ROOT, 'font-pairings.json')),
        readJsonFile(path.join(DS_ROOT, 'dataviz-palettes.json')),
        readJsonFile(path.join(DS_ROOT, 'motion-presets.json')),
      ]);

      const stats = manifest?.stats || { staticTokens: 0, semanticTokens: 0, componentTokens: 0, contrastPairs: 0, cssBytes: 0 };
      const totalTokens = (stats.staticTokens || 0) + (stats.semanticTokens || 0) + (stats.componentTokens || 0);
      const allPassed = contrast?.summary
        ? Object.values(contrast.summary).every((s) => s.failed === 0 && s.total > 0)
        : false;
      const allIcons = listIcons();
      const catalogV3 = {
        archetypesCount: archCat?.archetypes?.length || 0,
        fontPairings: (fontCat?.pairings || []).map((p) => ({
          id: p.id, title: p.title, display: p.display, mono: p.mono, variable: Boolean(p.variable), license: p.license,
        })),
        datavizPalettes: (dvCat?.palettes || []).map((p) => ({
          id: p.id, title: p.title, kind: p.kind, stops: p.stops?.length || 0, cvdSafe: Boolean(p.cvdSafe),
        })),
        motionEasings: (motionCat?.easings || []).map((e) => e.id),
        motionRecipes: (motionCat?.recipes || []).map((r) => ({ id: r.id, title: r.title, feature: r.feature })),
        iconsCount: allIcons.length,
        iconsSample: allIcons.slice(0, 16).map((i) => i.id),
      };
      const rawFindings = [
        {
          id: 'ds-playwright-visual-gate',
          axis: 'Надёжность и A11y',
          title: 'Подключить Playwright для живых скриншотов и axe-core',
          found: 'Visual Gate сейчас работает в режиме фикстур / честного NOT_COVERED.',
          effect: 'Автоматический контроль overflow, touch-target и WCAG 2.2 AA на реальном рендере 320/768/1440.',
          costRisk: 'Dev-зависимость в целевом проекте; ноль влияния на рантайм бандл.',
        },
        {
          id: 'ds-icon-sprite-adoption',
          axis: 'UI/UX Craft',
          title: 'Перевести UI-иконки на спрайт df-stroke-24',
          found: `В движке доступно ${allIcons.length} безопасных SVG-иконок с RTL-флагами.`,
          effect: 'Единый штрих 1.5–1.75px без системных emoji и разнобоя SVG.',
          costRisk: 'Минимальная; замена по мере касания экранов.',
        },
        {
          id: 'ds-css-light-dark-verified',
          axis: 'Производительность',
          title: 'Применить light-dark() + Display-P3 в дочерних продуктах',
          found: `df-tokens.css сжат до ${stats.cssBytes || 0} B (порог 22 KiB).`,
          effect: 'Меньше дублирования тем, плавный Display-P3 и 1px specular highlight в dark-режиме.',
          costRisk: 'Нулевая в современных Chromium/WebView2/Safari.',
        },
        {
          id: 'ds-cross-platform-full-sync',
          axis: 'Архитектура и DX',
          title: 'Пересобрать мобильные таргеты (Flutter/XAML/SwiftUI/Compose)',
          found: 'Все 8 таргетов теперь компилируют полный набор токенов без обрезки .slice(0,24).',
          effect: '100% паритет цветов, радиусов, отступов и 18 схем между вебом и нативными клиентами.',
          costRisk: 'Низкая; выполняется командой df design tokens -Target all.',
        },
      ];
      const upgradeFindings = rawFindings.map((f) => ({ ...f, decision: decisions[f.id] || 'pending' }));

      const cssOut = manifest?.outputs?.['df-tokens.css'];
      const ledgerPath = resolveDefaultLookLedgerPath(ctx?.roots?.dataDir || '');
      let lookLedger = { total: 0, entries: [] };
      let lookLedgerError = '';
      try {
        if (ledgerPath) lookLedger = listLookEntries(ledgerPath, { limit: 8 });
      } catch (err) {
        lookLedgerError = String(err?.message || err);
        lookLedger = { total: 0, entries: [], ok: false };
      }
      const mediaRuntime = probeLocalMediaRuntime();
      const cdpBrowser = discoverLocalCdpBrowser();
      const studioV3 = {
        modalities: STUDIO_MODALITIES,
        surfaceModes: SURFACE_MODES,
        materialsCount: MATERIAL_SYSTEMS.length,
        macrostructuresCount: MACROSTRUCTURES.length,
        steeringVerbs: STEERING_VERBS,
        lookLedgerCount: lookLedger.total || 0,
        lookLedgerError,
        recentLooks: lookLedger.entries || [],
        mediaProviders: mediaRuntime.providers,
        cdpVisualGate: {
          browserFound: cdpBrowser.found,
          browserName: cdpBrowser.name,
          widthsQuick: 3,
          widthsFull: 8,
        },
        creativeWave3: {
          photoPresets: PHOTO_STYLE_PRESETS,
          logoParadigms: LOGO_PARADIGMS,
          socialFormats: SOCIAL_FORMATS,
          carouselParadigms: CAROUSEL_PARADIGMS_8,
        },
        videoWave4: {
          videoFormats: VIDEO_ASPECT_FORMATS,
          shotRecipes: SHOT_RECIPES,
          soundProfiles: SOUND_DESIGN_PROFILES,
        },
      };
      return {
        descriptor: {
          id: 'design-system',
          group: 'system',
          title: 'Дизайн-система (DF Design Engine v3.0)',
          shortTitle: 'Дизайн',
          icon: '◈',
          order: 95,
          status: prefs.enabled ? 'active' : 'paused',
          badge: prefs.enabled ? `${totalTokens} ток.` : 'ROLLBACK',
        },
        alerts: [],
        data: {
          schemaVersion: 3,
          enabled: prefs.enabled,
          preferences: prefs,
          stats,
          manifestSha256: (typeof cssOut === 'string' ? cssOut : cssOut?.sha256) || null,
          contrastStandard: contrast?.standard || 'WCAG 2.2 AA (0.04045 unrounded) + APCA Lc',
          contrastSummary: contrast?.summary || {},
          contrastAllPassed: allPassed,
          contrastRows: contrast?.themes || {},
          themes18: themes18?.schemes || [],
          registryComponents: registry?.components || [],
          catalogV3,
          studioV3,
          upgradeFindings,
          tokenListingCount: listing?.count || 0,
          tokensSample: (listing?.tokens || []).filter((t) => t.layer !== 'primitive'),
          doesNotDo: DOES_NOT_DO,
          waveDVisual: buildWaveDDesignVisualDiagnostics({
            tokens: (listing?.tokens || []).filter((t) => t.layer !== 'primitive'),
            diff: { entries: (upgradeFindings || []).slice(0, 20).map((f) => ({ id: f.id || f.code || 'finding', kind: f.severity || 'info', message: f.message || f.title || '' })) },
            artifactDigest: (typeof cssOut === 'string' ? cssOut : cssOut?.sha256) || '',
          }),
        },
      };
    },
  };
}

export function buildWaveDDesignVisualDiagnostics(input = {}) {
  return {
    colorSpaceCount: DTCG_COLOR_SPACES.length,
    dtcgLint: lintDtcgCompositeColorTokens(input.tokens || [], input.lintOptions || {}),
    diffReport: validateVisualDiffStructuredReport(input.diff || { entries: [] }),
    diffSnapshot: createImmutableVisualDiffSnapshot({
      diff: input.diff || { entries: [] },
      ignoreConfig: input.ignoreConfig || {},
      artifactDigest: input.artifactDigest || '',
      artifactContent: input.artifactContent ?? null,
      digestVerifiedByCaller: input.digestVerifiedByCaller === true,
    }),
  };
}
