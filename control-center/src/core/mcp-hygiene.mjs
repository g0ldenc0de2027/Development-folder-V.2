/**
 * MCP daemon hygiene utilities (adopted from MIT spannercg):
 *  - PPID watchdog: detects crashed/closed parent IDE process on Windows so no orphaned node.exe lingers.
 *  - Liveness watchdog: tracks recent request activity and triggers optional stale-idle callback.
 *  - Idempotent process teardown: coalesces SIGINT, SIGTERM, stdin close/end/error into one clean shutdown.
 */

export function isProcessAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    if (err && err.code === 'EPERM') return true;
    return false;
  }
}

export function startPpidWatchdog({
  parentPid = process.ppid,
  intervalMs = 5000,
  onParentDead,
  isAliveFn = isProcessAlive,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  const pid = Number(parentPid);
  let stopped = false;
  let fired = false;
  let timer = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  };

  const tick = () => {
    if (stopped || fired) return false;
    if (!Number.isInteger(pid) || pid <= 1) return false;
    let alive = true;
    try {
      alive = Boolean(isAliveFn(pid));
    } catch {
      alive = false;
    }
    if (!alive) {
      fired = true;
      stop();
      if (typeof onParentDead === 'function') onParentDead(pid);
      return true;
    }
    return false;
  };

  if (Number.isInteger(pid) && pid > 1 && Number(intervalMs) > 0) {
    timer = setIntervalFn(tick, Math.max(50, Number(intervalMs)));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  return { stop, tick };
}

export function startLivenessWatchdog({
  idleTimeoutMs = 0,
  checkIntervalMs = 15000,
  onStale,
  nowFn = Date.now,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
} = {}) {
  let lastTouchMs = nowFn();
  let stopped = false;
  let fired = false;
  let timer = null;

  const touch = () => {
    lastTouchMs = nowFn();
    fired = false;
  };

  const getIdleMs = () => Math.max(0, nowFn() - lastTouchMs);

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearIntervalFn(timer);
      timer = null;
    }
  };

  const check = () => {
    if (stopped || fired || idleTimeoutMs <= 0) return false;
    const idle = getIdleMs();
    if (idle >= idleTimeoutMs) {
      fired = true;
      if (typeof onStale === 'function') onStale(idle);
      return true;
    }
    return false;
  };

  if (idleTimeoutMs > 0 && checkIntervalMs > 0) {
    timer = setIntervalFn(check, Math.max(50, Number(checkIntervalMs)));
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  return { touch, check, stop, getIdleMs };
}

export function attachProcessTeardown({
  stdin = process.stdin,
  proc = process,
  onShutdown,
} = {}) {
  let triggered = false;
  const trigger = (reason = 'shutdown') => {
    if (triggered) return false;
    triggered = true;
    if (typeof onShutdown === 'function') {
      void onShutdown(reason);
    }
    return true;
  };

  const onSigInt = () => trigger('SIGINT');
  const onSigTerm = () => trigger('SIGTERM');
  const onStdinClose = () => trigger('stdin_close');
  const onStdinEnd = () => trigger('stdin_end');
  const onStdinError = () => trigger('stdin_error');

  proc?.on?.('SIGINT', onSigInt);
  proc?.on?.('SIGTERM', onSigTerm);
  stdin?.on?.('close', onStdinClose);
  stdin?.on?.('end', onStdinEnd);
  stdin?.on?.('error', onStdinError);

  const detach = () => {
    proc?.off?.('SIGINT', onSigInt);
    proc?.off?.('SIGTERM', onSigTerm);
    stdin?.off?.('close', onStdinClose);
    stdin?.off?.('end', onStdinEnd);
    stdin?.off?.('error', onStdinError);
  };

  return { trigger, detach };
}
