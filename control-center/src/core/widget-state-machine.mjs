/**
 * Pure L1a discriminated widget connection/refresh state machine with single-flight
 * stale-response rejection and deterministic jittered exponential backoff.
 * Zero node:* imports — safe for both browser UI bundle and Node runtime.
 * Wave 4 (T-589: IMP-0226).
 */

export const WIDGET_STATES = Object.freeze([
  'idle', 'loading', 'ready', 'empty', 'stale', 'offline', 'error',
]);

/**
 * Compute jittered exponential backoff delay (`2s -> 4s -> 8s -> 16s -> cap`).
 * Accepts injected `seedUnit` in `[0, 1]` to remain deterministic and pure.
 */
export function computeJitteredBackoffMs(attempt, {
  baseMs = 2000,
  capMs = 30000,
  jitterRatio = 0.2,
  seedUnit = 0.5,
} = {}) {
  const safeAttempt = Math.max(0, Math.trunc(Number(attempt) || 0));
  const raw = Math.min(capMs, baseMs * (2 ** safeAttempt));
  const centered = (Math.max(0, Math.min(1, Number(seedUnit))) * 2) - 1;
  const jittered = raw * (1 + centered * Math.max(0, Math.min(0.5, Number(jitterRatio) || 0)));
  return Math.max(100, Math.round(Math.min(capMs, jittered)));
}

/**
 * Create a single-flight discriminated state machine for UI widgets and transports.
 */
export function createWidgetStateMachine(initial = {}) {
  let state = {
    state: WIDGET_STATES.includes(initial.state) ? initial.state : 'idle',
    isLoading: false,
    activeRequestId: 0,
    lastGoodAt: initial.lastGoodAt || null,
    offlineSince: initial.offlineSince || null,
    errorCode: String(initial.errorCode || ''),
    retryable: Boolean(initial.retryable),
    lastEventId: String(initial.lastEventId || ''),
    reconnectAttempt: Math.max(0, Math.trunc(Number(initial.reconnectAttempt) || 0)),
    data: initial.data ?? null,
  };

  const getSnapshot = () => ({ ...state });

  const beginRefresh = () => {
    const requestId = state.activeRequestId + 1;
    state = {
      ...state,
      activeRequestId: requestId,
      isLoading: true,
      state: state.lastGoodAt ? state.state : 'loading',
    };
    return { requestId, snapshot: getSnapshot() };
  };

  const resolveSuccess = (requestId, { data = null, isEmpty = false, nowIso = '', eventId = '' } = {}) => {
    if (requestId !== state.activeRequestId) {
      return { applied: false, reason: 'STALE_REQUEST_IGNORED', snapshot: getSnapshot() };
    }
    state = {
      ...state,
      state: isEmpty ? 'empty' : 'ready',
      isLoading: false,
      lastGoodAt: nowIso || state.lastGoodAt,
      offlineSince: null,
      errorCode: '',
      retryable: false,
      lastEventId: eventId ? String(eventId) : state.lastEventId,
      reconnectAttempt: 0,
      data,
    };
    return { applied: true, reason: '', snapshot: getSnapshot() };
  };

  const resolveFailure = (requestId, {
    code = 'REQUEST_FAILED',
    retryable = true,
    offline = false,
    nowIso = '',
  } = {}) => {
    if (requestId !== state.activeRequestId) {
      return { applied: false, reason: 'STALE_REQUEST_IGNORED', snapshot: getSnapshot() };
    }
    const nextState = offline
      ? 'offline'
      : (state.lastGoodAt ? 'stale' : 'error');
    state = {
      ...state,
      state: nextState,
      isLoading: false,
      offlineSince: offline ? (state.offlineSince || nowIso || 'offline') : null,
      errorCode: String(code || 'REQUEST_FAILED'),
      retryable: Boolean(retryable),
      reconnectAttempt: state.reconnectAttempt + 1,
    };
    return { applied: true, reason: '', snapshot: getSnapshot() };
  };

  return {
    beginRefresh,
    resolveSuccess,
    resolveFailure,
    getSnapshot,
  };
}
