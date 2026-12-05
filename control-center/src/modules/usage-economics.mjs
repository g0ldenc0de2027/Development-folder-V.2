import { discoverAllAdapters } from '../core/adapters.mjs';
import { collectAllTelemetry } from '../core/telemetry-collector.mjs';

export function createUsageEconomicsModule() {
  let cachedSnapshot = null;

  async function buildSnapshot(ctx, force = false) {
    if (cachedSnapshot && !force) return cachedSnapshot;
    const controlConfig = ctx.controlConfig || (await ctx.store.readControlConfig());
    const adapters = await discoverAllAdapters({ store: ctx.store, controlConfig });
    cachedSnapshot = await collectAllTelemetry({
      store: ctx.store,
      adapters,
      controlConfig,
    });
    return cachedSnapshot;
  }

  return {
    id: 'usage-economics',
    tools: [
      {
        name: 'app_refresh_usage',
        title: 'Refresh Token, Quota & Cost Telemetry',
        description: 'Re-scans local session telemetry (today, 7d week, 30d month, allTime), Antigravity quotas, Codex rate limits, and Claude usage.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
        visibility: ['app'],
        async handler(_args, ctx) {
          const snap = await buildSnapshot(ctx, true);
          await ctx.store.appendOperatorAudit(
            'refresh_usage',
            'telemetry',
            `today=${snap.totals.today.totalTokens}, month=${snap.totals.month.totalTokens}`,
          );
          return { ok: true, usage: snap };
        },
      },
      {
        name: 'app_update_model_pricing',
        title: 'Update Model Token Pricing Rate',
        description: 'Updates per-1M USD input/cached/output rates and billingMode (subscription_included vs api_payg) for a model.',
        inputSchema: {
          type: 'object',
          properties: {
            modelKey: { type: 'string' },
            inputPer1M: { type: 'number', minimum: 0 },
            cachedInputPer1M: { type: 'number', minimum: 0 },
            outputPer1M: { type: 'number', minimum: 0 },
            billingMode: { type: 'string', enum: ['subscription_included', 'api_payg'] },
          },
          required: ['modelKey', 'inputPer1M', 'cachedInputPer1M', 'outputPer1M'],
        },
        visibility: ['app'],
        async handler(args, ctx) {
          const modelKey = String(args?.modelKey || '').trim();
          if (!modelKey) throw new Error('INVALID_MODEL_KEY');
          const inp = Number(args.inputPer1M);
          const cached = Number(args.cachedInputPer1M);
          const out = Number(args.outputPer1M);
          if (![inp, cached, out].every((n) => Number.isFinite(n) && n >= 0)) {
            throw new Error('INVALID_PRICING_VALUES');
          }
          const billingMode = args.billingMode === 'api_payg' ? 'api_payg' : 'subscription_included';

          const cfg = await ctx.store.readControlConfig();
          cfg.customPricing[modelKey] = {
            inputPer1M: Math.round(inp * 10000) / 10000,
            cachedInputPer1M: Math.round(cached * 10000) / 10000,
            outputPer1M: Math.round(out * 10000) / 10000,
            billingMode,
          };
          await ctx.store.writeControlConfig(cfg);
          cachedSnapshot = null;
          await ctx.store.appendOperatorAudit(
            'update_model_pricing',
            modelKey,
            `in=${inp}, cached=${cached}, out=${out}, mode=${billingMode}`,
          );
          return { ok: true, modelKey, rate: cfg.customPricing[modelKey] };
        },
      },
    ],

    async getSummary(ctx) {
      const snap = await buildSnapshot(ctx, true);
      const alerts = [];

      const agLowest = snap.byProvider?.antigravity?.quota?.lowestQuotaPercent;
      if (typeof agLowest === 'number' && agLowest < 20) {
        alerts.push({
          severity: 'warn',
          code: 'ANTIGRAVITY_LOW_QUOTA',
          title: `Низкая квота модели Antigravity (${agLowest}%)`,
          message: 'Одна или несколько моделей Antigravity приближаются к лимиту окна сброса.',
        });
      }

      const codexUsed = snap.byProvider?.codex?.quota?.primary?.usedPercent;
      if (typeof codexUsed === 'number' && codexUsed >= 85) {
        alerts.push({
          severity: 'warn',
          code: 'CODEX_HIGH_USAGE',
          title: `Codex rate-limit заполнен на ${codexUsed}%`,
          message: 'При приближении к 100% подготовьте резервного агента или подождите сброс окна.',
        });
      }

      return {
        descriptor: {
          id: 'usage-economics',
          title: 'Usage, Quotas & Cost',
          shortTitle: 'Quotas & Cost',
          order: 25,
          sprint: 1,
          status: 'active',
          badge: snap.totals.today.totalTokens > 0
            ? `${Math.round(snap.totals.today.totalTokens / 1000)}k today`
            : 'Live',
        },
        alerts,
        data: snap,
      };
    },
  };
}
