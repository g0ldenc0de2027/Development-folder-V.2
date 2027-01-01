import { getProjectLifecycle, getSelectedAnalyticsProject } from './analytics-views.mjs';

// Extracted from app-click-handler.mjs (T-559): design, analytics, fleet,
// pricing and diagnostics/misc delegated click actions.
export async function handleAppClickMiscAction(action, btn, ev, deps = {}) {
  const {
    state,
    transport,
    applyThemeMode,
    getViewerPort,
    setActiveTab,
    ensureAnalyticsHydrated,
    refreshDashboard,
    render,
    syncCardFreeModelHighlight,
    readProviderForm,
    addToast,
  } = deps;
  const tr = (r, ok, fb = 'Err') => {
    const s = r?.structuredContent ?? r;
    const b = s?.ok === false || r?.isError === true;
    addToast(b ? String(s?.error || s?.stderr || s?.message || s?.guidance || s?.code || fb).slice(0, 120) : ok, b ? 'err' : 'ok');
    return true;
  };

  // Design system actions
  if (action === 'cycle-theme') {
    const next = state.themeMode === 'auto' ? 'light' : (state.themeMode === 'light' ? 'dark' : 'auto');
    state.themeMode = next;
    state.dsPreviewTheme = next;
    applyThemeMode?.(next);
    render();
    return true;
  }
  if (action === 'ds-set-theme') {
    const nextTheme = btn.dataset.theme || 'light';
    state.dsPreviewTheme = nextTheme;
    if (nextTheme === 'auto' || nextTheme === 'light' || nextTheme === 'dark') state.themeMode = nextTheme;
    else if (nextTheme === 'high-contrast') state.themeMode = 'light';
    applyThemeMode?.(nextTheme);
    await transport.callTool('app_design_system_action', { action: 'set_preferences', theme: nextTheme });
    await refreshDashboard(true);
    return true;
  }
  if (action === 'ds-set-density') {
    const nextDensity = btn.dataset.density || 'comfortable';
    state.dsPreviewDensity = nextDensity;
    await transport.callTool('app_design_system_action', { action: 'set_preferences', density: nextDensity });
    await refreshDashboard(true);
    return true;
  }
  if (action === 'ds-toggle-rtl') {
    const dsPrefs = state.dashboard?.summaries?.['design-system']?.preferences || {};
    const nextRtl = !Boolean(state.dsPreviewRtl ?? dsPrefs.previewRtl);
    state.dsPreviewRtl = nextRtl;
    await transport.callTool('app_design_system_action', { action: 'set_preferences', previewRtl: nextRtl });
    await refreshDashboard(true);
    return true;
  }
  if (action === 'ds-toggle-enabled') {
    const enable = btn.dataset.enabled === '1';
    await transport.callTool('app_design_system_action', { action: 'set_preferences', enabled: enable });
    await refreshDashboard(true);
    addToast(enable ? 'Слой дизайн-системы включён' : 'Слой дизайн-системы отключён (AC-13)');
    return true;
  }
  if (action === 'ds-subtab') {
    state.dsSubtab = btn.dataset.subtab || 'tokens';
    render();
    return true;
  }
  if (action === 'ds-reg-cat') {
    state.dsRegistryCat = btn.dataset.cat || 'all';
    render();
    return true;
  }
  if (action === 'ds-set-accent') {
    const nextAccent = btn.dataset.accent || 'blue';
    state.dsPreviewAccent = nextAccent;
    await transport.callTool('app_design_system_action', { action: 'set_preferences', accentId: nextAccent });
    await refreshDashboard(true);
    return true;
  }
  if (action === 'ds-synthesize') {
    const domain = document.getElementById('ds-synth-domain')?.value || state.dsSynthDomain || 'saas analytics workbench';
    const identityMode = document.getElementById('ds-synth-identity')?.value || state.dsSynthIdentity || 'bespoke';
    state.dsSynthDomain = domain;
    state.dsSynthIdentity = identityMode;
    const res = await transport.callTool('app_design_system_action', { action: 'synthesize_concepts', domain, identityMode });
    state.dsSynthResult = res;
    state.dsUiSpecResult = null;
    render();
    return true;
  }
  if (action === 'ds-validate-uispec') {
    const topDna = state.dsSynthResult?.concepts?.[0];
    const uiSpec = {
      schema_id: 'design.uispec.v1',
      project_id: topDna?.project_id || 'studio-product',
      direction_lock_id: topDna?.archetype || 'industrial-precision',
      archetype: topDna?.archetype || 'industrial-precision',
      locales: ['ru', 'en', 'ar'],
      declared_states: ['default', 'loading', 'empty', 'error', 'success'],
      routes: [{
        id: 'overview',
        path: '/',
        nav_depth: topDna?.axes?.grid?.max_nav_depth || 2,
        card_nesting_depth: topDna?.axes?.surfaces?.max_card_nesting_depth || 2,
        zones: [{ zone_id: 'main', primary_cta_count: 1, primary_cta_label: 'Создать проект', components: ['app-shell', 'primary-button', 'virtualized-table'] }],
      }],
    };
    const res = await transport.callTool('app_design_system_action', { action: 'validate_uispec', uiSpec });
    state.dsUiSpecResult = res?.validation || null;
    render();
    return true;
  }
  if (action === 'ds-lint-preset') {
    const preset = btn.dataset.preset === 'slop' ? 'slop' : 'clean';
    const snippet = preset === 'slop'
      ? '<style>.box { color: #151A21; background: #FFFFFF; margin-left: 12px; transition: all .2s; }</style><div class="box">🚀 Synergy $1,234/mo</div>'
      : '<section class="panel" dir="auto"><button class="btn btn-primary" type="button">Сохранить отчёт</button></section>';
    state.dsLintSnippet = snippet;
    state.dsFixResult = null;
    const res = await transport.callTool('app_design_system_action', { action: 'lint_snippet', snippet });
    state.dsLintResult = res?.report || null;
    render();
    return true;
  }
  if (action === 'ds-run-lint') {
    const snippet = document.getElementById('ds-lint-snippet')?.value || state.dsLintSnippet || '';
    state.dsLintSnippet = snippet;
    state.dsFixResult = null;
    const res = await transport.callTool('app_design_system_action', { action: 'lint_snippet', snippet });
    state.dsLintResult = res?.report || null;
    render();
    return true;
  }
  if (action === 'ds-fix-lint') {
    const snippet = document.getElementById('ds-lint-snippet')?.value || state.dsLintSnippet || '';
    const res = await transport.callTool('app_design_system_action', { action: 'fix_snippet', snippet });
    state.dsLintSnippet = res?.fixed?.content ?? snippet;
    state.dsFixResult = res?.fixed || null;
    state.dsLintResult = res?.report || null;
    const editsCount = Number(res?.fixed?.totalEdits || 0);
    addToast(editsCount > 0 ? `Авто-исправлено: ${editsCount} правок (--fix)` : 'Безопасных авто-правок не требуется');
    render();
    return true;
  }
  if (action === 'ds-advisor-open') {
    state.dsAdvisorModalOpen = true;
    render();
    return true;
  }
  if (action === 'ds-advisor-close') {
    if (ev?.target && ev.target.closest?.('.ds-advisor-modal') && btn.classList?.contains?.('ds-advisor-backdrop')) return true;
    state.dsAdvisorModalOpen = false;
    render();
    return true;
  }
  if (action === 'ds-advisor-decide') {
    const findingId = btn.dataset.findingId || '';
    const decision = btn.dataset.decision || 'deferred';
    const res = await transport.callTool('app_design_system_action', { action: 'set_advisor_decision', findingId, decision });
    const s = res?.structuredContent ?? res;
    if (s?.ok === false || res?.isError === true) {
      addToast(String(s?.error || s?.message || 'Ошибка сохранения решения').slice(0, 120), 'err');
      return true;
    }
    await refreshDashboard(true);
    return true;
  }
  if (action === 'ds-v3-deal') {
    const projectId = (document.getElementById('ds-v3-project-id')?.value || state.dsV3ProjectId || 'studio-product').trim();
    const modality = document.getElementById('ds-v3-modality')?.value || state.dsV3Modality || 'website';
    const surfaceMode = document.getElementById('ds-v3-surface-mode')?.value || state.dsV3SurfaceMode || 'persuade';
    const domain = document.getElementById('ds-v3-domain')?.value || state.dsV3Domain || 'editorial product studio';
    state.dsV3ProjectId = projectId;
    state.dsV3Modality = modality;
    state.dsV3SurfaceMode = surfaceMode;
    state.dsV3Domain = domain;
    const res = await transport.callTool('app_design_system_action', { action: 'deal_directions', projectId, modality, surfaceMode, domain });
    const s = res?.structuredContent ?? res;
    if (s?.ok === false || res?.isError === true) {
      addToast(String(s?.error || s?.message || 'Не удалось подобрать направления').slice(0, 120), 'err');
      return true;
    }
    state.dsV3DealResult = s;
    state.dsV3SelectedIdx = 0;
    state.dsV3ActiveDna = s?.concepts?.[0] || null;
    state.dsV3UndoPatch = null;
    state.dsV3SteeringResult = null;
    addToast(`Подобрано ${s?.concepts?.length || 0} контрастных направления из ${s?.candidatesEvaluated || 6}`);
    render();
    return true;
  }
  if (action === 'ds-v3-select-concept') {
    const idx = Math.max(0, Number(btn.dataset.idx ?? 0));
    const chosen = state.dsV3DealResult?.concepts?.[idx];
    if (!chosen) {
      addToast('Направление не найдено', 'err');
      return true;
    }
    state.dsV3SelectedIdx = idx;
    state.dsV3ActiveDna = chosen;
    state.dsV3UndoPatch = null;
    state.dsV3SteeringResult = null;
    addToast(`Выбрано направление: ${chosen.material}`);
    render();
    return true;
  }
  if (action === 'ds-v3-lock-look') {
    const idx = Math.max(0, Number(btn.dataset.idx ?? state.dsV3SelectedIdx ?? 0));
    const isSelectedCard = idx === Number(state.dsV3SelectedIdx ?? 0);
    const dna = (isSelectedCard && state.dsV3ActiveDna) ? state.dsV3ActiveDna : (state.dsV3DealResult?.concepts?.[idx] || state.dsV3ActiveDna);
    if (!dna) {
      addToast('Нет активной концепции для записи в Look Ledger', 'err');
      return true;
    }
    const res = await transport.callTool('app_design_system_action', { action: 'record_look_ledger', dna });
    const s = res?.structuredContent ?? res;
    if (s?.ok === false || res?.isError === true) {
      addToast(String(s?.error || s?.message || 'Не удалось записать Look Ledger').slice(0, 120), 'err');
      return true;
    }
    addToast(`Закреплено в Look Ledger (${s?.entry?.material || dna.material})`);
    await refreshDashboard(true);
    return true;
  }
  if (action === 'ds-v3-steer') {
    const verb = btn.dataset.verb || '';
    const dna = state.dsV3ActiveDna || state.dsV3DealResult?.concepts?.[state.dsV3SelectedIdx || 0];
    if (!dna) {
      addToast('Сначала выберите направление', 'err');
      return true;
    }
    const res = await transport.callTool('app_design_system_action', { action: 'steer_concept', dna, verb });
    const s = res?.structuredContent ?? res;
    if (s?.ok === false || res?.isError === true) {
      addToast(String(s?.error || s?.message || `Команда ${verb} отклонена`).slice(0, 120), 'err');
      return true;
    }
    state.dsV3SteeringResult = s;
    if (s?.mutated && s?.dna) {
      state.dsV3ActiveDna = s.dna;
      state.dsV3UndoPatch = s.inversePatch || null;
      addToast(`Применён глагол: ${verb}`);
    } else {
      addToast('Разбор critique готов (14 пунктов)');
    }
    render();
    return true;
  }
  if (action === 'ds-v3-undo-steer') {
    if (!state.dsV3ActiveDna || !state.dsV3UndoPatch) {
      addToast('Нет правки для отката', 'err');
      return true;
    }
    const res = await transport.callTool('app_design_system_action', {
      action: 'steer_concept',
      verb: 'undo',
      dna: state.dsV3ActiveDna,
      inversePatch: state.dsV3UndoPatch,
    });
    const s = res?.structuredContent ?? res;
    if (s?.ok === false || res?.isError === true) {
      addToast(String(s?.error || s?.message || 'Ошибка отката правки').slice(0, 120), 'err');
      return true;
    }
    state.dsV3ActiveDna = s.dna;
    state.dsV3UndoPatch = null;
    state.dsV3SteeringResult = null;
    addToast('Последняя правка отменена');
    render();
    return true;
  }
  if (action === 'ds-v3-lint-copy') {
    const copyText = document.getElementById('ds-v3-copy-input')?.value ?? state.dsV3CopyText ?? '';
    const locale = document.getElementById('ds-v3-copy-locale')?.value || state.dsV3CopyLocale || 'ru';
    state.dsV3CopyText = copyText;
    state.dsV3CopyLocale = locale;
    const res = await transport.callTool('app_design_system_action', {
      action: 'lint_copy',
      copyText,
      locale,
      surfaceMode: state.dsV3SurfaceMode || 'persuade',
      fontFamily: state.dsV3ActiveDna?.axes?.typography?.display_family || '',
    });
    const s = res?.structuredContent ?? res;
    if (s?.isError === true || (!s?.copyReport && s?.ok === false)) {
      addToast(String(s?.error || s?.message || 'Ошибка проверки текста').slice(0, 120), 'err');
      return true;
    }
    state.dsV3CopyResult = s?.copyReport || null;
    render();
    return true;
  }
  if (action === 'ds-v3-vg-preset') {
    const isSlop = btn.dataset.preset === 'slop';
    state.dsV3VgHtml = isSlop
      ? '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-size:16px}.wide{width:920px}.tiny{width:20px;height:20px}</style></head><body><div class="wide"><p>TODO: replace draft copy</p><button class="btn-primary tiny">A</button><button class="btn-primary tiny">B</button></div></body></html>'
      : '<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;font-family:sans-serif;font-size:16px}main{padding:24px}h1{font-size:44px;margin:0 0 12px}.btn-primary{display:inline-block;padding:12px 20px;min-height:44px;border:1px solid currentColor}.btn-primary:focus{outline:2px solid currentColor}</style></head><body><main><h1>Соберите бренд из одного кода</h1><p>Шесть форматов без шаблонов.</p><button class="btn-primary" type="button">Запустить проверку</button></main></body></html>';
    state.dsV3VgReport = null;
    state.dsV3BlindReview = null;
    render();
    return true;
  }
  if (action === 'ds-v3-run-vg') {
    const getEl = (id) => (typeof document === 'object' && document?.getElementById ? document.getElementById(id) : null);
    const htmlSnippet = getEl('ds-v3-vg-html')?.value ?? state.dsV3VgHtml ?? '';
    const matrixMode = getEl('ds-v3-vg-matrix')?.value || state.dsV3VgMatrix || 'quick';
    state.dsV3VgHtml = htmlSnippet;
    state.dsV3VgMatrix = matrixMode;
    const reqSeq = (Number(state.dsV3VgReqSeq || 0) + 1);
    state.dsV3VgReqSeq = reqSeq;
    state.dsV3BlindReview = null;
    const res = await transport.callTool('app_design_system_action', {
      action: 'run_visual_gate_v2',
      htmlSnippet,
      matrixMode,
      surfaceMode: state.dsV3SurfaceMode || 'persuade',
      modality: state.dsV3Modality || 'website',
    });
    if (state.dsV3VgReqSeq !== reqSeq) return true;
    const s = res?.structuredContent ?? res;
    if (res?.isError === true || s?.error) {
      state.dsV3VgReport = s?.status ? s : null;
      state.dsV3BlindReview = null;
      addToast(String(s?.error || s?.message || 'Ошибка Visual Gate v2').slice(0, 120), 'err');
      render();
      return true;
    }
    state.dsV3VgReport = s;
    state.dsV3BlindReview = null;
    addToast(`CDP Visual Gate v2: ${s?.status || 'DONE'} (${s?.score ?? '—'}/100)`, s?.status === 'PASS' ? 'ok' : 'err');
    render();
    return true;
  }
  if (action === 'ds-v3-blind-review') {
    const visualReport = state.dsV3VgReport;
    const reviewerProvider = document.getElementById('ds-v3-reviewer-provider')?.value || state.dsV3ReviewerProvider || 'workbuddy';
    state.dsV3ReviewerProvider = reviewerProvider;
    if (!visualReport) {
      addToast('Сначала запустите CDP-проверку', 'err');
      return true;
    }
    const res = await transport.callTool('app_design_system_action', {
      action: 'run_blind_finish_review',
      visualReport,
      reviewerProvider,
      reviewerRole: 'finish-reviewer',
      surfaceMode: state.dsV3SurfaceMode || 'persuade',
      modality: state.dsV3Modality || 'website',
    });
    const s = res?.structuredContent ?? res;
    state.dsV3BlindReview = s;
    if (res?.isError === true || s?.ok === false) {
      addToast(String(s?.error || s?.status || 'Слепой ревьюер недоступен').slice(0, 120), 'err');
    } else {
      addToast(`Вердикт ${reviewerProvider}: ${s?.verdict?.verdict || 'DONE'}`);
    }
    render();
    return true;
  }
  if (action === 'ds-v3-photo-compile') {
    const getEl = (id) => (typeof document === 'object' && document?.getElementById ? document.getElementById(id) : null);
    const photoSubject = getEl('ds-v3-photo-subject')?.value ?? state.dsV3PhotoSubject ?? '';
    const photoPreset = getEl('ds-v3-photo-preset')?.value || state.dsV3PhotoPreset || 'editorial-studio-key';
    const photoAspect = getEl('ds-v3-photo-aspect')?.value || state.dsV3PhotoAspect || '4:5';
    state.dsV3PhotoSubject = photoSubject;
    state.dsV3PhotoPreset = photoPreset;
    state.dsV3PhotoAspect = photoAspect;
    const res = await transport.callTool('app_design_system_action', {
      action: 'compile_photo_prompt',
      photoSubject,
      photoPreset,
      photoAspect,
      dna: state.dsV3ActiveDna || undefined,
    });
    const s = res?.structuredContent ?? res;
    if (res?.isError === true || s?.ok === false) {
      addToast(String(s?.error || s?.message || 'Ошибка сборки Prompt-as-Code').slice(0, 120), 'err');
      return true;
    }
    state.dsV3PhotoResult = s;
    addToast(`Prompt-as-Code готов (${photoPreset}, ${photoAspect})`);
    render();
    return true;
  }
  if (action === 'ds-v3-logo-preset') {
    const isBad = btn.dataset.preset === 'bad';
    state.dsV3LogoSvg = isBad
      ? '<svg xmlns="http://www.w3.org/2000/svg"><path d="M2 2L60 60" stroke="#111" stroke-width="0.5"/><rect x="1" y="1" width="10" height="10" fill="#e11"/><rect x="2" y="2" width="10" height="10" fill="#1e1"/><rect x="3" y="3" width="10" height="10" fill="#11e"/><rect x="4" y="4" width="10" height="10" fill="#ee1"/></svg>'
      : '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="8" y="8" width="48" height="48" rx="8" fill="#11161C"/><path d="M22 42V22h12c7 0 11 4 11 10s-4 10-11 10H22z" fill="#F3F5F7"/></svg>';
    state.dsV3LogoResult = null;
    render();
    return true;
  }
  if (action === 'ds-v3-logo-audit') {
    const getEl = (id) => (typeof document === 'object' && document?.getElementById ? document.getElementById(id) : null);
    const svgSource = getEl('ds-v3-logo-svg')?.value ?? state.dsV3LogoSvg ?? '';
    state.dsV3LogoSvg = svgSource;
    const res = await transport.callTool('app_design_system_action', {
      action: 'audit_logo_svg',
      svgSource,
      brandName: state.dsV3ProjectId || 'brand',
    });
    const s = res?.structuredContent ?? res;
    if (res?.isError === true || s?.error === 'LOGO_SVG_REQUIRED') {
      state.dsV3LogoResult = s?.blockers ? s : null;
      addToast(String(s?.error || s?.message || 'Ошибка аудита SVG').slice(0, 120), 'err');
      render();
      return true;
    }
    state.dsV3LogoResult = s;
    addToast(`Аудит логотипа: ${s?.ok ? 'PASS' : 'FAIL'} (${s?.score ?? 0}/100)`, s?.ok ? 'ok' : 'err');
    render();
    return true;
  }
  if (action === 'ds-v3-social-build') {
    const getEl = (id) => (typeof document === 'object' && document?.getElementById ? document.getElementById(id) : null);
    const socialFormat = getEl('ds-v3-social-format')?.value || state.dsV3SocialFormat || 'ig_carousel';
    const carouselParadigm = getEl('ds-v3-social-paradigm')?.value || state.dsV3SocialParadigm || 'specimen-journal';
    const packTitle = getEl('ds-v3-social-title')?.value ?? state.dsV3SocialTitle ?? '';
    state.dsV3SocialFormat = socialFormat;
    state.dsV3SocialParadigm = carouselParadigm;
    state.dsV3SocialTitle = packTitle;
    const res = await transport.callTool('app_design_system_action', {
      action: 'build_social_pack',
      socialFormat,
      carouselParadigm,
      packTitle,
      dna: state.dsV3ActiveDna || undefined,
    });
    const s = res?.structuredContent ?? res;
    if (res?.isError === true || !s?.validation) {
      addToast(String(s?.error || s?.message || 'Ошибка сборки пакета соцсетей').slice(0, 120), 'err');
      return true;
    }
    state.dsV3SocialResult = s;
    addToast(`Пакет ${socialFormat}: ${s?.ok ? 'PASS' : 'FAIL'} (${s?.validation?.score ?? 0}/100)`, s?.ok ? 'ok' : 'err');
    render();
    return true;
  }
  if (action === 'ds-v3-video-compile') {
    const getEl = (id) => (typeof document === 'object' && document?.getElementById ? document.getElementById(id) : null);
    const videoFormat = getEl('ds-v3-video-format')?.value || state.dsV3VideoFormat || 'reels_9x16';
    const soundProfile = getEl('ds-v3-sound-profile')?.value || state.dsV3SoundProfile || 'tactile-minimal';
    const videoBpm = Number(getEl('ds-v3-video-bpm')?.value ?? state.dsV3VideoBpm ?? 120);
    const videoDurationSec = Number(getEl('ds-v3-video-duration')?.value ?? state.dsV3VideoDurationSec ?? 15);
    const videoTitle = getEl('ds-v3-video-title')?.value ?? state.dsV3VideoTitle ?? '';
    state.dsV3VideoFormat = videoFormat;
    state.dsV3SoundProfile = soundProfile;
    state.dsV3VideoBpm = videoBpm;
    state.dsV3VideoDurationSec = videoDurationSec;
    state.dsV3VideoTitle = videoTitle;
    const reqSeq = Number(state.dsV3VideoReqSeq || 0) + 1;
    state.dsV3VideoReqSeq = reqSeq;
    const res = await transport.callTool('app_design_system_action', {
      action: 'compile_video_shot_plan',
      videoFormat,
      soundProfile,
      videoBpm,
      videoDurationSec,
      videoTitle,
      dna: state.dsV3ActiveDna || undefined,
    });
    if (state.dsV3VideoReqSeq !== reqSeq) return true;
    const s = res?.structuredContent ?? res;
    if (res?.isError === true || (!s?.validation && s?.ok === false)) {
      state.dsV3VideoResult = null;
      addToast(String(s?.error || s?.message || 'Ошибка сборки шот-плана').slice(0, 120), 'err');
      render();
      return true;
    }
    state.dsV3VideoResult = s;
    addToast(`Шот-план ${videoFormat}: ${s?.ok ? 'PASS' : 'FAIL'} (${s?.validation?.score ?? 0}/100)`, s?.ok ? 'ok' : 'err');
    render();
    return true;
  }
  if (action === 'ds-v3-dna-guard' || action === 'ds-v3-dna-guard-drift') {
    const isDriftDemo = action === 'ds-v3-dna-guard-drift';
    const active = state.dsV3ActiveDna || (isDriftDemo ? {
      project_id: state.dsV3ProjectId || 'studio-product',
      axes: {
        color: { surface_hex: '#11161C', ink_hex: '#F3F5F7', accent_hex: '#2563EB' },
        typography: { display_family: 'Manrope' },
      },
      motion_dna: { easing: 'cubic-bezier(0.16, 1, 0.3, 1)', reduced_motion_fallback: true },
    } : null);
    if (!active) {
      state.dsV3DnaGuardResult = null;
      addToast('Сначала выберите направление DNA v2 выше (пункт 1)', 'err');
      render();
      return true;
    }
    const masterSurface = active.axes?.color?.surface_hex || '';
    const masterInk = active.axes?.color?.ink_hex || '';
    const masterAccent = active.axes?.color?.accent_hex || '';
    const masterFont = active.axes?.typography?.display_family || '';
    const masterEasing = active.motion_dna?.easing || '';
    const modalArtifacts = isDriftDemo
      ? {
        website: { surfaceHex: masterSurface, inkHex: masterInk, accentHex: masterAccent, displayFont: masterFont, easing: masterEasing },
        software: { surfaceHex: masterSurface, inkHex: masterInk, accentHex: '#E11D48', displayFont: 'Comic Sans MS', scrollStory: true },
        photo: { accentHex: masterAccent, grainPct: 8, warnings: [{ id: 'PHOTO-SLOP-TERM' }] },
        video: { surfaceHex: masterSurface, inkHex: masterInk, accentHex: masterAccent, displayFont: masterFont, reducedMotionFallback: false },
        graphics: { accentHex: masterAccent, logoAuditOk: false, colors: ['#111', '#222', '#333', '#444', '#555'] },
        social: { surfaceHex: '#FFFFFF', inkHex: '#11161C', accentHex: '#EEEEEE', ctaContrast: 1.2, displayFont: masterFont },
      }
      : {
        ...(state.dsV3ActiveDna ? { website: { surfaceHex: masterSurface, inkHex: masterInk, accentHex: masterAccent, displayFont: masterFont, easing: masterEasing } } : {}),
        ...(state.dsV3PhotoResult ? { photo: { accentHex: state.dsV3PhotoResult.film_color?.anchor_hex?.[2], grainPct: state.dsV3PhotoResult.film_color?.grain_pct, warnings: state.dsV3PhotoResult.warnings || [] } } : {}),
        ...(state.dsV3VideoResult?.motionDna ? { video: { surfaceHex: state.dsV3VideoResult.motionDna.palette?.surface_hex, inkHex: state.dsV3VideoResult.motionDna.palette?.ink_hex, accentHex: state.dsV3VideoResult.motionDna.palette?.accent_hex, displayFont: state.dsV3VideoResult.motionDna.typography?.display_family, easing: state.dsV3VideoResult.motionDna.easing, reducedMotionFallback: state.dsV3VideoResult.motionDna.reduced_motion_fallback } } : {}),
        ...(state.dsV3LogoResult ? { graphics: { logoAuditOk: Boolean(state.dsV3LogoResult.ok), colors: state.dsV3LogoResult.metrics?.colorCount !== undefined ? new Array(state.dsV3LogoResult.metrics.colorCount).fill(masterAccent) : undefined } } : {}),
        ...(state.dsV3SocialResult?.validation ? { social: { ctaContrast: state.dsV3SocialResult.validation.ctaContrast } } : {}),
      };
    const reqSeq = Number(state.dsV3GuardReqSeq || 0) + 1;
    state.dsV3GuardReqSeq = reqSeq;
    const res = await transport.callTool('app_design_system_action', {
      action: 'audit_visual_dna_guard',
      dna: active,
      modalArtifacts,
    });
    if (state.dsV3GuardReqSeq !== reqSeq) return true;
    const s = res?.structuredContent ?? res;
    if (res?.isError === true || (!s?.perModality && s?.ok === false)) {
      state.dsV3DnaGuardResult = null;
      addToast(String(s?.error || s?.message || 'Ошибка Visual DNA Guard').slice(0, 120), 'err');
      render();
      return true;
    }
    state.dsV3DnaGuardResult = s;
    addToast(`Visual DNA Guard: ${s?.ok ? 'PASS' : 'FAIL'} (${s?.score ?? 0}/100)`, s?.ok ? 'ok' : 'err');
    render();
    return true;
  }

  // Project analytics & plan actions
  if (action === 'open-project-analytics') {
    state.selectedAnalyticsProjectId = btn.dataset.project || '';
    state.createProjectMode = false; state.specStudioMode = false;
    setActiveTab('project-progress');
    render();
    ensureAnalyticsHydrated();
    return true;
  }
  if (action === 'analytics-sync') {
    await ensureAnalyticsHydrated({ forceRefresh: btn.dataset.refresh === '1' });
    return true;
  }
  if (action === 'analytics-granularity') {
    state.analyticsGranularity = btn.dataset.granularity || 'day';
    render();
    return true;
  }
  if (action === 'open-project-plan') {
    const proj = getSelectedAnalyticsProject(state);
    if (!proj) return true;
    const lc = getProjectLifecycle(state, proj);
    state.projectPlanModal = {
      projectId: proj.id,
      name: proj.name,
      ...(lc?.plan || {}),
      expectedPlanVersion: lc?.planVersion,
      startDate: lc?.plan?.startDate || lc?.startDate || '',
    };
    render();
    return true;
  }
  if (action === 'submit-project-plan') {
    const pp = state.projectPlanModal;
    if (!pp) return true;
    if (!pp.expectedPlanVersion) {
      addToast('Версия плана не подтверждена. Проверьте источник, обновите панель и откройте план заново. (PLAN_VERSION_UNAVAILABLE)', 'err');
      return true;
    }
    const receipt = await transport.callTool('app_save_project_plan', {
      projectId: pp.projectId,
      expectedPlanVersion: pp.expectedPlanVersion,
      startDate: document.getElementById('pp-start')?.value || '',
      targetEndDate: document.getElementById('pp-end')?.value || '',
      plannedTasks: Number(document.getElementById('pp-tasks')?.value || 12),
      plannedHours: Number(document.getElementById('pp-hours')?.value || 48),
      hoursPerDay: Number(document.getElementById('pp-hpd')?.value || 6),
      workDaysPerWeek: Number(document.getElementById('pp-wpw')?.value || 5),
      rateRub: Number(document.getElementById('pp-rate')?.value || 1500),
      plannedAiUsd: Number(document.getElementById('pp-ai')?.value || 200),
      riskBufferPct: Number(document.getElementById('pp-risk')?.value || 20),
    });
    if (receipt?.ok !== true || receipt.projectId !== pp.projectId ||
        !['', 'plan/project-plan.json'].includes(receipt.syncedDiskPath)) {
      addToast('Сохранение плана не подтверждено. Сверьте профиль и файл перед повтором.', 'err');
      return true;
    }
    state.projectPlanModal = null;
    await refreshDashboard(true);
    addToast(receipt.syncedDiskPath
      ? 'План сохранён в файле проекта и профиле.'
      : 'План сохранён только в профиле. Файл проекта не обновлён.');
    return true;
  }
  if (action === 'analytics-period') {
    const days = Number(btn.dataset.days) || 7;
    state.analyticsPeriodDays = days;
    const proj = getSelectedAnalyticsProject(state);
    render();
    await transport.callTool('app_project_analytics_query', { action: 'period', projectId: proj?.id, days, autoStart: true, port: getViewerPort() });
    await refreshDashboard(true);
    return true;
  }
  if (action === 'analytics-velocity') {
    const win = btn.dataset.window || '24h';
    state.analyticsVelocityWindow = win;
    const proj = getSelectedAnalyticsProject(state);
    render();
    await transport.callTool('app_project_analytics_query', { action: 'velocity', projectId: proj?.id, window: win, autoStart: true, port: getViewerPort() });
    await refreshDashboard(true);
    return true;
  }
  if (action === 'analytics-task-filter') {
    state.analyticsTaskFilter = btn.dataset.filter || 'all';
    render();
    return true;
  }
  if (action === 'analytics-open-card') {
    const res = await transport.callTool('app_project_analytics_query', {
      action: 'card',
      projectId: btn.dataset.project,
      taskId: btn.dataset.task,
      version: btn.dataset.hash,
    });
    state.artifactModal = { title: `Карточка ${btn.dataset.task}`, content: res?.card?.text || '' };
    render();
    return true;
  }
  if (action === 'template-cmd') {
    const cmd = btn.dataset.cmd;
    if (cmd === 'upgrade_apply') {
      state.confirmModal = {
        title: 'Применить обновление Эталона (df template upgrade)',
        message: 'Будет выполнена проверка 3-way конфликтов, создан снимок отката и обновлены безопасные файлы управляемого слоя. Продолжить?',
        onConfirm: async () => {
          await transport.callTool('app_template_action', { action: 'upgrade_apply', confirmAction: true });
          await refreshDashboard(true);
          addToast('df template upgrade выполнен');
        },
      };
      render();
      return true;
    }
    const res = await transport.callTool('app_template_action', { action: cmd });
    await refreshDashboard(true);
    return tr(res, `Эталон: ${cmd}`, `Ошибка: ${cmd}`);
  }

  // Signal ribbon & drawer actions
  if (action === 'filter-free-radar') {
    state.freeRadarFilter = btn.dataset.filter || 'all';
    render();
    return true;
  }
  if (action === 'toggle-signal-ribbon') {
    state.signalRibbonCollapsed = !state.signalRibbonCollapsed;
    render();
    return true;
  }
  if (action === 'open-signals-drawer') {
    state.signalsDrawerOpen = true;
    state.signalsDrawerTab = btn.dataset.tab || 'free';
    if (btn.dataset.filter) state.freeRadarFilter = btn.dataset.filter;
    render();
    return true;
  }
  if (action === 'toggle-signals-drawer') {
    state.signalsDrawerOpen = !state.signalsDrawerOpen;
    render();
    return true;
  }
  if (action === 'close-signals-drawer') {
    state.signalsDrawerOpen = false;
    render();
    return true;
  }
  if (action === 'switch-signals-drawer-tab') {
    state.signalsDrawerTab = btn.dataset.tab || 'free';
    render();
    return true;
  }

  // Cache / Token Craft guard diagnostics
  if (action === 'run-cache-diagnostic') {
    const sampleLog = [
      '✔ PASS: suite 1 ok',
      '✔ PASS: suite 2 ok',
      '✔ PASS: suite 3 ok',
      '✘ FAIL: sample assertion error at line 42',
    ].join('\n');
    const [lintRes, compRes] = await Promise.all([
      transport.callTool('app_cache_engine_action', {
        action: 'lint_prefix',
        providerId: 'codex',
        modelId: 'gpt-6.3-astra',
        systemPrompt: 'Static system rules block',
        tools: [{ name: 'b_tool' }, { name: 'a_tool' }],
        repoContext: 'Stable repo context',
      }),
      transport.callTool('app_cache_engine_action', {
        action: 'compress_output',
        providerId: 'codex',
        rawText: sampleLog,
        mode: 'test',
      }),
    ]);
    await refreshDashboard(true);
    const lSc = lintRes?.structuredContent || lintRes;
    const cSc = compRes?.structuredContent || compRes;
    if (lSc?.ok === false || lSc?.compiled?.lint?.score == null) {
      addToast(lSc?.guidance || 'Ошибка теста кэша', 'err');
      return true;
    }
    addToast(`Cache: ${lSc.compiled.lint.score}/100 · -${cSc?.compressed?.savingsPercent ?? 0}%`);
    return true;
  }
  if (action === 'clear-local-cas') {
    state.confirmModal = {
      title: 'Очистить локальный CAS и счётчики кэша?',
      message: 'Все сохранённые записи CAS и локальная статистика экономии токенов будут удалены.',
      onConfirm: async () => {
        await transport.callTool('app_cache_engine_action', { action: 'clear_local_cache', confirmAction: true });
        await refreshDashboard(true);
        addToast('Локальный CAS и счётчики очищены');
      },
    };
    render();
    return true;
  }
  if (action === 'set-tc-guard-mode') {
    const allowedModes = ['off', 'banner', 'hard_stop', 'auto_handoff'];
    const nextMode = allowedModes.includes(btn.dataset.mode) ? btn.dataset.mode : 'banner';
    await transport.callTool('app_token_craft_guard_config', { action: 'update', mode: nextMode });
    await refreshDashboard(true);
    addToast(`Режим авто-защиты Token Craft: ${nextMode}`);
    return true;
  }
  if (action === 'save-tc-guard') {
    const clampK = (id, fb) => {
      const n = Number(document.getElementById(id)?.value);
      return Math.max(50, Math.min(900, Number.isFinite(n) ? Math.round(n) : fb)) * 1000;
    };
    const w1 = clampK('tcg-warn1', 120);
    const w2 = clampK('tcg-warn2', 150);
    const stopTok = clampK('tcg-stop', 200);
    const handoffTok = clampK('tcg-handoff', 150);
    await transport.callTool('app_token_craft_guard_config', {
      action: 'update',
      warnThresholds: [w1, w2],
      hardStopThreshold: stopTok,
      autoHandoffThreshold: handoffTok,
      blockLongWaits: Boolean(document.getElementById('tcg-block-waits')?.checked),
      warnIdleTtl: Boolean(document.getElementById('tcg-idle-ttl')?.checked),
      warnModelSwitch: Boolean(document.getElementById('tcg-model-switch')?.checked),
      autoWrapNoisyCommands: Boolean(document.getElementById('tcg-auto-wrap')?.checked),
    });
    await refreshDashboard(true);
    addToast('Настройки защиты контекста и KV-кэша сохранены');
    return true;
  }

  // Fleet actions
  if (action === 'scan-free-models') {
    const res = await transport.callTool('app_scan_free_models', { force: true });
    await refreshDashboard(true);
    const r = res?.freeModelsRadar || {};
    addToast(`FREE Radar: ${r.freeCount ?? 0} бесплатных мод. (проверено ${r.providersChecked ?? 0} ИИ/IDE)`);
    return true;
  }
  if (action === 'activate-free-model') {
    await transport.callTool('app_update_agent_config', {
      agentId: btn.dataset.provider,
      model: btn.dataset.model,
    });
    await refreshDashboard(true);
    addToast(`${btn.dataset.provider}: выбрана бесплатная модель ${btn.dataset.model}`);
    return true;
  }
  if (action === 'toggle-provider-enabled') {
    const nextEnabled = btn.dataset.nextEnabled === 'true';
    await transport.callTool('app_update_agent_config', {
      agentId: btn.dataset.provider,
      enabled: nextEnabled,
    });
    await refreshDashboard(true);
    addToast(`${btn.dataset.provider}: ${nextEnabled ? '🟢 Включён' : '🔴 Выключен'}`);
    return true;
  }
  if (action === 'set-channel') {
    const ch = btn.dataset.channel;
    await transport.callTool('app_update_agent_config', {
      agentId: btn.dataset.provider,
      channel: ch,
    });
    await refreshDashboard(true);
    addToast(`${btn.dataset.provider}: канал переключён на ${ch}`);
    return true;
  }
  if (action === 'set-effort') {
    const card = btn.closest('[data-provider-card]');
    const input = card?.querySelector('[data-field="reasoningEffort"]');
    if (input) input.value = btn.dataset.effort;
    card?.querySelectorAll('[data-action="set-effort"]').forEach((b) => b.classList.toggle('active', b === btn));
    return true;
  }
  if (action === 'pick-free-model') {
    const card = btn.closest('[data-provider-card]');
    const sel = card?.querySelector('[data-field="model"]');
    if (sel) {
      sel.value = btn.dataset.model || '';
      syncCardFreeModelHighlight?.(card);
    }
    return true;
  }
  if (action === 'add-custom-model') {
    const card = btn.closest('[data-provider-card]');
    const slug = card?.querySelector('[data-field="newCustomModel"]')?.value?.trim();
    if (!slug) {
      addToast('Введите slug модели', 'err');
      return true;
    }
    await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, addCustomModel: slug });
    await refreshDashboard(true);
    addToast(`Модель ${slug} добавлена`);
    return true;
  }
  if (action === 'save-provider') {
    const card = btn.closest('[data-provider-card]');
    await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, ...readProviderForm?.(card) });
    await refreshDashboard(true);
    addToast(`Настройки ${btn.dataset.provider} сохранены`);
    return true;
  }
  if (action === 'clear-cooldown') {
    await transport.callTool('app_update_agent_config', { agentId: btn.dataset.provider, clearCooldown: true });
    await refreshDashboard(true);
    addToast(`Cooldown сброшен для ${btn.dataset.provider}`);
    return true;
  }
  if (action === 'remove-provider') {
    const providerId = btn.dataset.provider;
    state.confirmModal = {
      title: `Удалить провайдер «${providerId}»?`,
      message: 'Провайдер и его локальные настройки будут удалены из DF Control Center.',
      onConfirm: async () => {
        const res = await transport.callTool('app_remove_provider', { providerId });
        await refreshDashboard(true);
        tr(res, `Провайдер ${providerId} удалён`, 'Ошибка удаления провайдера');
      },
    };
    render();
    return true;
  }
  if (action === 'filter-extended') {
    state.extendedFilter = btn.dataset.filter;
    render();
    return true;
  }
  if (action === 'open-add-provider') {
    state.addProviderModal = true;
    render();
    return true;
  }
  if (action === 'submit-add-provider') {
    const modelsRaw = document.getElementById('np-models')?.value || '';
    const payload = {
      id: document.getElementById('np-id')?.value?.trim(),
      displayName: document.getElementById('np-name')?.value?.trim(),
      vendor: document.getElementById('np-vendor')?.value?.trim() || 'custom',
      executionMode: document.getElementById('np-mode')?.value || 'relay_workbench',
      command: document.getElementById('np-cmd')?.value?.trim() || '',
      modelFlag: document.getElementById('np-mflag')?.value?.trim() || '--model',
      models: modelsRaw.split(',').map((s) => s.trim()).filter(Boolean),
      enabled: true,
    };
    await transport.callTool('app_register_provider', payload);
    state.addProviderModal = false;
    await refreshDashboard(true);
    addToast(`Зарегистрирован: ${payload.displayName}`);
    return true;
  }
  if (action === 'save-policies') {
    const order = (document.getElementById('pol-failover-order')?.value || '').split(',').map((s) => s.trim()).filter(Boolean);
    await transport.callTool('app_update_policies', {
      crossVendorRequired: Boolean(document.getElementById('pol-cross-vendor')?.checked),
      enableFailover: Boolean(document.getElementById('pol-failover')?.checked),
      maxParallelWave: Number(document.getElementById('pol-max-parallel')?.value || 3),
      defaultTimeoutMinutes: Number(document.getElementById('pol-timeout')?.value || 25),
      defaultMaxAttempts: Number(document.getElementById('pol-attempts')?.value || 2),
      failoverOrder: order.length ? order : ['codex', 'claude'],
    });
    await refreshDashboard(true);
    addToast('Политики сохранены');
    return true;
  }

  // Pricing actions
  if (action === 'edit-price') {
    state.pricingModal = {
      modelKey: btn.dataset.ratekey,
      inputPer1M: Number(btn.dataset.in || 0),
      cachedInputPer1M: Number(btn.dataset.cached || 0),
      outputPer1M: Number(btn.dataset.out || 0),
      billingMode: btn.dataset.mode || 'subscription_included',
    };
    render();
    return true;
  }
  if (action === 'save-price') {
    await transport.callTool('app_update_model_pricing', {
      modelKey: state.pricingModal?.modelKey,
      inputPer1M: Number(document.getElementById('pm-in')?.value || 0),
      cachedInputPer1M: Number(document.getElementById('pm-cached')?.value || 0),
      outputPer1M: Number(document.getElementById('pm-out')?.value || 0),
      billingMode: document.getElementById('pm-mode')?.value || 'subscription_included',
    });
    state.pricingModal = null;
    await refreshDashboard(true);
    addToast('Тариф обновлён');
    return true;
  }

  return false;
}
