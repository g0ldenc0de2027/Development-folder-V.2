/**
 * Hardware-style strict health evaluation: GREEN ONLY when enabled AND active channel + quota are ready.
 * Disabled or unhealthy AIs ALWAYS evaluate RED and are excluded from parallel dispatch.
 */
export function computeProviderHealth({
  adapter,
  agentConfig,
  scoreboardEntry = null,
  usageProvider = null,
  nowMs = Date.now(),
} = {}) {
  if (!agentConfig?.enabled) {
    return {
      light: 'RED',
      code: 'DISABLED_BY_USER',
      label: 'Выключен',
      reason: 'Тумблер переведён в Выкл — не участвует в запуске',
      dispatchEligible: false,
      channel: agentConfig?.channel || adapter?.defaultChannel || 'IDE',
    };
  }

  const channel = ['IDE', 'API', 'CLI'].includes(agentConfig?.channel)
    ? agentConfig.channel
    : (adapter?.defaultChannel || 'IDE');

  const cooldownIso = scoreboardEntry?.cooldownUntilUtc;
  if (cooldownIso) {
    const cdMs = Date.parse(cooldownIso);
    if (Number.isFinite(cdMs) && cdMs > nowMs) {
      return {
        light: 'RED',
        code: 'COOLDOWN_ACTIVE',
        label: 'Cooldown',
        reason: `Временная пауза (Cooldown) до ${cooldownIso}`,
        dispatchEligible: false,
        channel,
      };
    }
  }

  const agLow = usageProvider?.quota?.lowestQuotaPercent;
  const codexUsed = usageProvider?.quota?.primary?.usedPercent;
  if ((typeof agLow === 'number' && agLow <= 5) || (typeof codexUsed === 'number' && codexUsed >= 98)) {
    return {
      light: 'RED',
      code: 'QUOTA_EXHAUSTED',
      label: 'Квота исчерпана',
      reason: typeof agLow === 'number' ? `Остаток квоты ${agLow}%` : `Лимит использован на ${codexUsed}%`,
      dispatchEligible: false,
      channel,
    };
  }

  if (channel === 'CLI') {
    if (!adapter?.installed) {
      return {
        light: 'RED',
        code: 'NOT_INSTALLED',
        label: 'CLI не найден',
        reason: 'Исполняемый файл CLI не обнаружен на PATH — выберите IDE/API или установите CLI',
        dispatchEligible: false,
        channel,
      };
    }
    if (!adapter?.authReady && adapter?.authStatus === 'RPC_UNAVAILABLE') {
      return {
        light: 'RED',
        code: 'RPC_UNAVAILABLE',
        label: 'RPC недоступен',
        reason: 'Для найденной точки входа Copilot недоступна проверка CLI через RPC',
        dispatchEligible: false,
        channel,
      };
    }
    if (!adapter?.authReady) {
      return {
        light: 'RED',
        code: 'AUTH_REQUIRED',
        label: 'Нужен вход',
        reason: `Авторизация CLI не подтверждена (${adapter?.authStatus || 'AUTH_REQUIRED'})`,
        dispatchEligible: false,
        channel,
      };
    }
  } else if (channel === 'API') {
    const hasKey = Boolean(agentConfig?.apiConfigured) || Boolean(adapter?.apiKeyDetected);
    if (!hasKey) {
      const hint = Array.isArray(adapter?.apiEnvHints) && adapter.apiEnvHints.length > 0
        ? adapter.apiEnvHints.join(' / ')
        : 'API_KEY';
      return {
        light: 'RED',
        code: 'API_KEY_REQUIRED',
        label: 'Нет API-ключа',
        reason: `Задайте ${hint} или включите флаг API-ключа в карточке`,
        dispatchEligible: false,
        channel,
      };
    }
  } else if (adapter?.providerId === 'antigravity' && adapter?.liveOnline === false && adapter?.source === 'fallback_aliases_unsafe_ls_address') {
    return {
      light: 'RED',
      code: 'UNSAFE_LS_ADDRESS',
      label: 'Ошибка IDE',
      reason: 'Некорректный loopback-адрес Language Server IDE',
      dispatchEligible: false,
      channel,
    };
  }

  return {
    light: 'GREEN',
    code: 'READY',
    label: 'Готов к работе',
    reason: channel === 'CLI'
      ? `CLI активен (${adapter?.cliVersion || 'ready'})`
      : channel === 'API'
        ? 'API-канал подтверждён (ZDR / spend-cap)'
        : (adapter?.liveOnline ? 'IDE Live подключена' : 'IDE / Relay готов к работе'),
    dispatchEligible: true,
    channel,
  };
}
