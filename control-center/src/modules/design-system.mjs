import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchDesignCatalog, synthesizeConcepts } from '../../design-system/synthesizer.mjs';
import { loadPortfolioFingerprints } from '../../design-system/portfolio-registry.mjs';
import { validateUiSpec } from '../../design-system/uispec-validator.mjs';
import { lintSource } from '../../design-system/validate.mjs';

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
                'set_preferences',
              ],
            },
            query: { type: 'string', maxLength: 160 },
            domain: { type: 'string', maxLength: 160 },
            projectId: { type: 'string', maxLength: 80 },
            identityMode: { type: 'string', enum: ['bespoke', 'family', 'utility-lite'] },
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
            }, loadPortfolioFingerprints());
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
            const fileName = String(args?.fileName || 'snippet.html').trim() || 'snippet.html';
            const report = lintSource(snippet, fileName);
            return { action, doesNotDo: DOES_NOT_DO, report };
          }

          if (action === 'set_preferences') {
            if (!ctx?.store) throw new Error('CONFIG_STORE_UNAVAILABLE');
            const updated = await ctx.store.mutateControlConfig((cfg) => {
              const prev = cfg.designSystem || { enabled: true, theme: 'auto', density: 'comfortable', accentId: 'blue', previewRtl: false };
              cfg.designSystem = {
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

          throw new Error(`UNSUPPORTED_DESIGN_SYSTEM_ACTION:${action}`);
        },
      },
    ],

    async getSummary(ctx) {
      const cfg = ctx?.controlConfig || (ctx?.store ? await ctx.store.readControlConfig() : null);
      const prefs = cfg?.designSystem || { enabled: true, theme: 'auto', density: 'comfortable', previewRtl: false };
      const [manifest, contrast, listing, themes18, registry] = await Promise.all([
        readJsonFile(path.join(DS_DIST_DIR, 'tokens.manifest.json')),
        readJsonFile(path.join(DS_DIST_DIR, 'contrast-report.json')),
        readJsonFile(path.join(DS_DIST_DIR, 'tokens.listing.json')),
        readJsonFile(path.join(DS_DIST_DIR, 'themes-18.json')),
        readJsonFile(path.join(DS_ROOT, 'registry.json')),
      ]);

      const stats = manifest?.stats || { staticTokens: 0, semanticTokens: 0, componentTokens: 0, contrastPairs: 0, cssBytes: 0 };
      const totalTokens = (stats.staticTokens || 0) + (stats.semanticTokens || 0) + (stats.componentTokens || 0);
      const allPassed = contrast?.summary
        ? Object.values(contrast.summary).every((s) => s.failed === 0 && s.total > 0)
        : false;

      const cssOut = manifest?.outputs?.['df-tokens.css'];
      return {
        descriptor: {
          id: 'design-system',
          group: 'system',
          title: 'Дизайн-система (DF Design OS v2.0)',
          shortTitle: 'Дизайн',
          icon: '◈',
          order: 95,
          status: prefs.enabled ? 'active' : 'paused',
          badge: prefs.enabled ? `${totalTokens} ток.` : 'ROLLBACK',
        },
        alerts: [],
        data: {
          schemaVersion: 2,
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
          tokenListingCount: listing?.count || 0,
          tokensSample: (listing?.tokens || []).filter((t) => t.layer !== 'primitive'),
          doesNotDo: DOES_NOT_DO,
        },
      };
    },
  };
}
