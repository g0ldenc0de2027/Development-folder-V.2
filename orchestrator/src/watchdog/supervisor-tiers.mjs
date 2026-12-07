import { ArbiterError } from '../ledger/db.mjs';

/**
 * Two-tier scope discriminator (`Town / Portfolio hq-*` vs `Project / Rig <prefix>-*`) +
 * 3-Tier Watchdog (`Witness` 30s, `Deacon` 2m, `Dogs` 10m) + Ephemeral `Boot` triage/restart for `Deacon`.
 */
export function resolveGovernanceRoleScope(roleId = '') {
  const id = String(roleId || '').trim();
  if (id.startsWith('hq-')) return { scope: 'PORTFOLIO_TOWN', roleId: id };
  if (/^[a-z0-9]+-[a-z0-9-]+$/i.test(id)) return { scope: 'PROJECT_RIG', roleId: id };
  throw new ArbiterError('ERR_INVALID_GOVERNANCE_ROLE_ID', 400, `Role ID "${id}" must use hq-* or <prefix>-*.`);
}

export class WatchdogSupervisor {
  constructor({ retryStormThreshold = 5 } = {}) {
    this.stopEpoch = 1;
    this.retryStormThreshold = retryStormThreshold;
    this.deaconHealthy = true;
    this.restartedDeaconCount = 0;
  }

  /**
   * Witness (30s): checks `heartbeat` + `progress_cursor` strictly preserving `failed probe != death`.
   */
  runWitnessCycle({ runs = [], nowMs = Date.now(), probeTimeoutMs = 90000 } = {}) {
    const assessments = [];
    for (const run of runs) {
      if (run.probeFailed === true) {
        // Explicit invariant: failed probe != death!
        assessments.push({
          runId: run.runId,
          status: 'PROBE_FAILED_ALIVE_SUSPECTED',
          presumedDead: false,
          action: 'VERIFY_PROGRESS_CURSOR_AND_PROCESS_TABLE',
        });
        continue;
      }
      const hbAgeMs = Math.max(0, nowMs - Number(run.lastHeartbeatMs ?? nowMs));
      const cursorAdvanced =
        run.previousCursor !== undefined &&
        run.previousCursor !== null &&
        run.progressCursor !== undefined &&
        run.progressCursor !== null &&
        Number(run.progressCursor) > Number(run.previousCursor);
      if (hbAgeMs > probeTimeoutMs && !cursorAdvanced) {
        assessments.push({ runId: run.runId, status: 'STALLED_NEEDS_DEACON', presumedDead: false, action: 'FLAG_FOR_DEACON' });
      } else {
        assessments.push({ runId: run.runId, status: 'HEALTHY', presumedDead: false, action: 'NONE' });
      }
    }
    return assessments;
  }

  /**
   * Deacon (2m): sweeps zombies ONLY with confirmed dead PID and reaps expired leases cleanly.
   */
  runDeaconSweep({ leases = [], processes = [], nowMs = Date.now() } = {}) {
    if (!this.deaconHealthy) {
      throw new ArbiterError('ERR_DEACON_UNHEALTHY', 503, 'Deacon is down; Boot triage required.');
    }
    const expiredLeases = leases.filter((l) => Number(l.expiresAtMs || 0) <= nowMs).map((l) => l.leaseId);
    const zombies = processes.filter((p) => p.alive === false && p.runState === 'RUNNING').map((p) => p.runId);
    return { expiredLeases, zombies, sweptCount: expiredLeases.length + zombies.length };
  }

  /**
   * Dogs (10m): detects retry storms across wave/task and increments `stop_epoch` to fence stale workers.
   */
  runDogsAudit({ recentRetriesCount = 0 } = {}) {
    if (Number(recentRetriesCount) >= this.retryStormThreshold) {
      this.stopEpoch += 1;
      return {
        stormDetected: true,
        newStopEpoch: this.stopEpoch,
        action: 'INCREMENT_STOP_EPOCH_AND_PAUSE_WAVE',
      };
    }
    return { stormDetected: false, newStopEpoch: this.stopEpoch, action: 'NONE' };
  }

  /**
   * Ephemeral `Boot` watcher: detects wedged `Deacon` and restarts it cleanly.
   */
  runBootDeaconTriage({ deaconLastHeartbeatMs = 0, nowMs = Date.now(), maxDeaconSilenceMs = 240000 } = {}) {
    const stale = (nowMs - Number(deaconLastHeartbeatMs)) > maxDeaconSilenceMs || !this.deaconHealthy;
    if (stale) {
      this.deaconHealthy = true;
      this.restartedDeaconCount += 1;
      return { restarted: true, deaconHealthy: true, restartsTotal: this.restartedDeaconCount };
    }
    return { restarted: false, deaconHealthy: this.deaconHealthy, restartsTotal: this.restartedDeaconCount };
  }
}

/**
 * Behavioral eval scenarios for Watchdog tiers (`witness`, `deacon`, `dogs`, `boot`).
 */
export function runWatchdogBehavioralEval() {
  const sup = new WatchdogSupervisor({ retryStormThreshold: 4 });
  const w = sup.runWitnessCycle({ runs: [{ runId: 'r1', probeFailed: true }] });
  const d = sup.runDogsAudit({ recentRetriesCount: 4 });
  sup.deaconHealthy = false;
  const b = sup.runBootDeaconTriage({ deaconLastHeartbeatMs: 0, nowMs: 500000 });
  const dec = sup.runDeaconSweep({ leases: [{ leaseId: 'l1', expiresAtMs: 100 }], processes: [], nowMs: 200 });
  return {
    passed: w[0].presumedDead === false && d.newStopEpoch === 2 && b.restarted === true && dec.expiredLeases.length === 1,
    witness: w[0],
    dogs: d,
    boot: b,
    deacon: dec,
  };
}
