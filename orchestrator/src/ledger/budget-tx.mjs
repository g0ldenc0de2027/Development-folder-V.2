import crypto from 'node:crypto';
import { ArbiterError, appendEvent, withImmediateTx } from './db.mjs';

const EPSILON = 1e-9;

function roundUsd(value) {
  return Number((Number(value) || 0).toFixed(6));
}

/**
 * Strictly validates an optional non-negative finite USD amount (rejects NaN, strings, booleans, negatives).
 */
export function validateOptionalCostUsd(value, fieldName = 'costUsdActual') {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new ArbiterError(
      'ERR_INVALID_COST_USD',
      400,
      `${fieldName} must be a non-negative finite number, got ${typeof value === 'number' ? String(value) : typeof value}.`,
      { field: fieldName, valueType: typeof value }
    );
  }
  return roundUsd(value);
}

function assertScopedBudgetCapInTx(db, {
  scopeType,
  table,
  idColumn,
  idValue,
  specEpoch,
  projectId,
  cap,
  errorCode
}) {
  if (!idValue) return;
  const scopeRow = db.prepare(`SELECT budget_cap_usd FROM ${table} WHERE ${idColumn} = ?`).get(idValue);
  if (!scopeRow || scopeRow.budget_cap_usd === null || scopeRow.budget_cap_usd === undefined) return;
  const rawCap = Number(scopeRow.budget_cap_usd);
  if (!Number.isFinite(rawCap) || rawCap <= 0) {
    throw new ArbiterError(
      'ERR_INVALID_SCOPED_BUDGET_CAP',
      400,
      `${scopeType} "${idValue}" has invalid budget_cap_usd (${String(scopeRow.budget_cap_usd)}); failing closed.`,
      { projectId, [idColumn]: idValue, specEpoch, budgetCapUsd: scopeRow.budget_cap_usd }
    );
  }
  const scopeCap = roundUsd(rawCap);
  const committedRow = db.prepare(`
    SELECT COALESCE(SUM(
      CASE
        WHEN state = 'ACTIVE' THEN MAX(cap_usd, settled_usd)
        WHEN state = 'UNRESOLVED' THEN settled_usd + unresolved_usd
        ELSE settled_usd
      END
    ), 0) AS committed_usd
    FROM reservations
    WHERE ${idColumn} = ?
  `).get(idValue);
  const committedScopeUsd = roundUsd(committedRow?.committed_usd ?? 0);
  const projectedScopeUsd = roundUsd(committedScopeUsd + cap);
  if (projectedScopeUsd > scopeCap + EPSILON) {
    throw new ArbiterError(
      errorCode,
      402,
      `${scopeType} "${idValue}" budget invariant violated: committed (${committedScopeUsd}) + request (${cap}) = ${projectedScopeUsd} > ${scopeType.toLowerCase()}_cap (${scopeCap}).`,
      {
        projectId,
        [idColumn]: idValue,
        specEpoch,
        capUsd: scopeCap,
        committedScopeUsd,
        requestedCapUsd: cap,
        projectedUsd: projectedScopeUsd
      }
    );
  }
}

/**
 * Configures or updates approved budget cap and concurrency limit for a project & spec_epoch.
 */
export function setProjectBudget(db, {
  projectId,
  specEpoch = 'v1',
  approvedCapUsd = undefined,
  maxConcurrentRuns = undefined,
  replacePolicy = false,
  nowUtc = new Date().toISOString()
}) {
  if (!projectId) {
    throw new ArbiterError('ERR_INVALID_BUDGET_ARGS', 400, 'projectId is required.');
  }

  return withImmediateTx(db, () => {
    const existing = db
      .prepare('SELECT approved_cap_usd, max_concurrent_runs FROM project_budgets WHERE project_id = ? AND spec_epoch = ?')
      .get(projectId, specEpoch);

    if (approvedCapUsd !== undefined) {
      if (approvedCapUsd === null || typeof approvedCapUsd !== 'number' || !Number.isFinite(approvedCapUsd) || approvedCapUsd < 0) {
        throw new ArbiterError('ERR_INVALID_BUDGET_CAP', 400, 'approvedCapUsd must be a non-negative finite number.');
      }
    } else if (!existing || replacePolicy) {
      throw new ArbiterError('ERR_INVALID_BUDGET_CAP', 400, 'approvedCapUsd must be a non-negative finite number.');
    }
    const rawCap = approvedCapUsd !== undefined ? approvedCapUsd : Number(existing.approved_cap_usd);

    let maxConc;
    if (maxConcurrentRuns !== undefined) {
      if (maxConcurrentRuns === null || typeof maxConcurrentRuns !== 'number' || !Number.isInteger(maxConcurrentRuns) || maxConcurrentRuns < 1 || maxConcurrentRuns > 64) {
        throw new ArbiterError('ERR_INVALID_MAX_CONCURRENT_RUNS', 400, 'maxConcurrentRuns must be an integer between 1 and 64.');
      }
      maxConc = maxConcurrentRuns;
    } else if (existing && !replacePolicy) {
      maxConc = existing.max_concurrent_runs;
    } else {
      maxConc = 32;
    }

    db.prepare(`
      INSERT INTO project_budgets (
        project_id, spec_epoch, approved_cap_usd, max_concurrent_runs, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, spec_epoch) DO UPDATE SET
        approved_cap_usd = excluded.approved_cap_usd,
        max_concurrent_runs = excluded.max_concurrent_runs,
        updated_at_utc = excluded.updated_at_utc
    `).run(projectId, specEpoch, roundUsd(rawCap), maxConc, nowUtc);

    return getBudgetSnapshot(db, { projectId, specEpoch });
  });
}

/**
 * Returns live budget commitment & CPAO snapshot for a project & spec_epoch.
 */
export function getBudgetSnapshot(db, { projectId, specEpoch = 'v1' }) {
  const budget = db
    .prepare('SELECT * FROM project_budgets WHERE project_id = ? AND spec_epoch = ?')
    .get(projectId, specEpoch);
  if (!budget) {
    return null;
  }

  const activeRow = db.prepare(`
    SELECT COALESCE(SUM(MAX(0, cap_usd - settled_usd - unresolved_usd)), 0) AS active_reserved
    FROM reservations
    WHERE project_id = ? AND spec_epoch = ? AND state = 'ACTIVE'
  `).get(projectId, specEpoch);

  const settledUsd = roundUsd(budget.settled_usd);
  const unresolvedLiabilityUsd = roundUsd(budget.unresolved_liability_usd);
  const activeReservationsUsd = roundUsd(activeRow?.active_reserved ?? 0);
  const approvedCapUsd = roundUsd(budget.approved_cap_usd);
  const committedTotalUsd = roundUsd(settledUsd + unresolvedLiabilityUsd + activeReservationsUsd);
  const remainingUsd = roundUsd(approvedCapUsd - committedTotalUsd);
  const acceptedOutcomes = Number(budget.accepted_outcomes) || 0;
  const totalSpendWithReworkUsd = roundUsd(budget.total_spend_with_rework_usd);
  const cpaoUsd = acceptedOutcomes > 0 ? roundUsd(totalSpendWithReworkUsd / acceptedOutcomes) : null;

  const overBudget = remainingUsd < -EPSILON;
  return {
    projectId,
    specEpoch,
    approvedCapUsd,
    settledUsd,
    unresolvedLiabilityUsd,
    activeReservationsUsd,
    committedTotalUsd,
    remainingUsd,
    overBudget,
    overBudgetUsd: overBudget ? roundUsd(-remainingUsd) : 0,
    acceptedOutcomes,
    totalSpendWithReworkUsd,
    cpaoUsd,
    maxConcurrentRuns: Number(budget.max_concurrent_runs) || 32,
    updatedAtUtc: budget.updated_at_utc
  };
}

/**
 * Atomically enforces settled + unresolved_liability + active_reservations + capUsd <= approved_cap and creates a reservation.
 */
export function reserveBudgetInTx(db, {
  reservationId = `res-${crypto.randomUUID().slice(0, 12)}`,
  projectId,
  waveId = null,
  taskId = null,
  specEpoch = 'v1',
  capUsd,
  nowUtc = new Date().toISOString()
}) {
  const cap = Number(capUsd);
  if (!Number.isFinite(cap) || cap <= 0) {
    throw new ArbiterError('ERR_INVALID_RESERVATION_CAP', 400, 'capUsd must be > 0.');
  }

  return withImmediateTx(db, () => {
    const snap = getBudgetSnapshot(db, { projectId, specEpoch });
    if (!snap) {
      throw new ArbiterError(
        'ERR_BUDGET_NOT_CONFIGURED',
        404,
        `Project budget not configured for project="${projectId}", specEpoch="${specEpoch}".`
      );
    }

    const projected = roundUsd(snap.committedTotalUsd + cap);
    if (projected > snap.approvedCapUsd + EPSILON) {
      throw new ArbiterError(
        'ERR_BUDGET_CAP_EXCEEDED',
        402,
        `Budget invariant violated: committed (${snap.committedTotalUsd}) + request (${cap}) = ${projected} > approved_cap (${snap.approvedCapUsd}).`,
        {
          projectId,
          specEpoch,
          approvedCapUsd: snap.approvedCapUsd,
          committedTotalUsd: snap.committedTotalUsd,
          requestedCapUsd: cap,
          projectedUsd: projected
        }
      );
    }

    assertScopedBudgetCapInTx(db, {
      scopeType: 'Wave',
      table: 'waves',
      idColumn: 'wave_id',
      idValue: waveId,
      specEpoch,
      projectId,
      cap,
      errorCode: 'ERR_WAVE_BUDGET_CAP_EXCEEDED'
    });
    assertScopedBudgetCapInTx(db, {
      scopeType: 'Task',
      table: 'tasks',
      idColumn: 'task_id',
      idValue: taskId,
      specEpoch,
      projectId,
      cap,
      errorCode: 'ERR_TASK_BUDGET_CAP_EXCEEDED'
    });

    db.prepare(`
      INSERT INTO reservations (
        reservation_id, project_id, wave_id, task_id, spec_epoch,
        cap_usd, settled_usd, unresolved_usd, usage_unknown, state, created_at_utc, updated_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 'ACTIVE', ?, ?)
    `).run(reservationId, projectId, waveId, taskId, specEpoch, roundUsd(cap), nowUtc, nowUtc);

    return {
      reservation: db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId),
      snapshot: getBudgetSnapshot(db, { projectId, specEpoch })
    };
  });
}

/**
 * Incrementally records live spend or books conservative worst-case liability when billing usage is unknown (UNKNOWN != 0).
 */
export function recordIncrementalSpend(db, {
  reservationId,
  spendEventId = null,
  deltaUsd = 0,
  usageUnknown = false,
  worstCaseEstimateUsd = null,
  nowUtc = new Date().toISOString()
}) {
  if (typeof spendEventId !== 'string' || !spendEventId.trim()) {
    throw new ArbiterError(
      'ERR_SPEND_EVENT_ID_REQUIRED',
      400,
      'spendEventId is required for idempotent recordIncrementalSpend.',
      { reservationId }
    );
  }
  const validatedDelta = validateOptionalCostUsd(deltaUsd, 'deltaUsd') ?? 0;
  const validatedWorstCase = validateOptionalCostUsd(worstCaseEstimateUsd, 'worstCaseEstimateUsd');

  return withImmediateTx(db, () => {
    if (spendEventId) {
      const seen = db.prepare('SELECT seq, payload_json FROM events WHERE event_id = ?').get(spendEventId);
      if (seen) {
        let seenPayload = null;
        try {
          seenPayload = seen.payload_json ? JSON.parse(seen.payload_json) : null;
        } catch {
          seenPayload = null;
        }
        const seenWorstCase = (seenPayload?.worstCaseEstimateUsd ?? null) === null
          ? null
          : roundUsd(seenPayload.worstCaseEstimateUsd);
        const samePayload = seenPayload &&
          seenPayload.reservationId === reservationId &&
          roundUsd(seenPayload.deltaUsd ?? 0) === validatedDelta &&
          Boolean(seenPayload.usageUnknown) === Boolean(usageUnknown) &&
          seenWorstCase === validatedWorstCase;
        if (!samePayload) {
          throw new ArbiterError(
            'ERR_SPEND_EVENT_CONFLICT',
            409,
            `spendEventId "${spendEventId}" already recorded with different payload.`,
            { spendEventId, reservationId }
          );
        }
        const res = db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId);
        return {
          duplicate: true,
          reservation: res,
          snapshot: res ? getBudgetSnapshot(db, { projectId: res.project_id, specEpoch: res.spec_epoch }) : null
        };
      }
    }

    const res = db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId);
    if (!res) {
      throw new ArbiterError('ERR_RESERVATION_NOT_FOUND', 404, `Reservation "${reservationId}" not found.`);
    }
    if (['SETTLED', 'RELEASED'].includes(res.state)) {
      throw new ArbiterError('ERR_RESERVATION_CLOSED', 409, `Reservation "${reservationId}" is already ${res.state}.`);
    }

    if (usageUnknown) {
      const minRemainingCap = Math.max(0.01, roundUsd(Number(res.cap_usd) - Number(res.settled_usd)));
      const worstCase = validatedWorstCase !== null
        ? Math.max(minRemainingCap, validatedWorstCase)
        : minRemainingCap;

      const addedUnresolved = Math.max(0, roundUsd(worstCase - Number(res.unresolved_usd)));
      const nextUnresolved = roundUsd(Number(res.unresolved_usd) + addedUnresolved);

      db.prepare(`
        UPDATE reservations
        SET unresolved_usd = ?, usage_unknown = 1, state = 'UNRESOLVED', updated_at_utc = ?
        WHERE reservation_id = ?
      `).run(nextUnresolved, nowUtc, reservationId);

      if (addedUnresolved > 0) {
        db.prepare(`
          UPDATE project_budgets
          SET unresolved_liability_usd = ROUND(unresolved_liability_usd + ?, 6),
              updated_at_utc = ?
          WHERE project_id = ? AND spec_epoch = ?
        `).run(addedUnresolved, nowUtc, res.project_id, res.spec_epoch);
      }
    } else {
      const delta = validatedDelta;
      if (delta > 0) {
        db.prepare(`
          UPDATE reservations
          SET settled_usd = ROUND(settled_usd + ?, 6), updated_at_utc = ?
          WHERE reservation_id = ?
        `).run(delta, nowUtc, reservationId);

        db.prepare(`
          UPDATE project_budgets
          SET settled_usd = ROUND(settled_usd + ?, 6),
              total_spend_with_rework_usd = ROUND(total_spend_with_rework_usd + ?, 6),
              updated_at_utc = ?
          WHERE project_id = ? AND spec_epoch = ?
        `).run(delta, delta, nowUtc, res.project_id, res.spec_epoch);
      }
    }

    if (spendEventId) {
      appendEvent(db, {
        eventId: spendEventId,
        correlationId: res.task_id || res.project_id,
        taskId: res.task_id,
        runId: res.run_id,
        eventType: 'RESERVATION_SPEND_RECORDED',
        payload: {
          reservationId,
          deltaUsd: validatedDelta,
          usageUnknown: Boolean(usageUnknown),
          worstCaseEstimateUsd: validatedWorstCase
        }
      });
    }

    return {
      duplicate: false,
      reservation: db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId),
      snapshot: getBudgetSnapshot(db, { projectId: res.project_id, specEpoch: res.spec_epoch })
    };
  });
}

/**
 * Idempotently settles a reservation at run completion, releasing prior unresolved liability when actual cost is known
 * and avoiding double-counting already recorded incremental spend.
 */
export function settleReservationInTx(db, {
  reservationId,
  actualUsd = null,
  usageUnknown = false,
  worstCaseUsd = null,
  acceptedOutcome = false,
  syncDerivedTotals = true,
  nowUtc = new Date().toISOString()
}) {
  const validatedActual = validateOptionalCostUsd(actualUsd, 'actualUsd');
  const validatedWorstCase = validateOptionalCostUsd(worstCaseUsd, 'worstCaseUsd');

  return withImmediateTx(db, () => {
    const res = db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId);
    if (!res) {
      throw new ArbiterError('ERR_RESERVATION_NOT_FOUND', 404, `Reservation "${reservationId}" not found.`);
    }
    if (res.state === 'SETTLED' || res.state === 'RELEASED') {
      if (res.state === 'SETTLED' && validatedActual !== null && Math.abs(validatedActual - Number(res.settled_usd)) > EPSILON) {
        throw new ArbiterError(
          'ERR_RESERVATION_ALREADY_SETTLED',
          409,
          `Reservation "${reservationId}" is already SETTLED with actual ${res.settled_usd}; cannot re-settle with ${validatedActual}.`
        );
      }
      return {
        duplicate: true,
        applied: false,
        additionalSettledUsd: 0,
        reservation: res,
        snapshot: getBudgetSnapshot(db, { projectId: res.project_id, specEpoch: res.spec_epoch })
      };
    }

    const outcomeEventId = `res-accepted-outcome-${reservationId}`;
    const canRecordOutcome = acceptedOutcome
      ? !db.prepare('SELECT seq FROM events WHERE event_id = ?').get(outcomeEventId)
      : false;
    const recordOutcomeOnce = () => {
      if (!canRecordOutcome) return 0;
      appendEvent(db, {
        eventId: outcomeEventId,
        correlationId: res.task_id || res.project_id,
        taskId: res.task_id,
        runId: res.run_id,
        eventType: 'RESERVATION_ACCEPTED_OUTCOME_RECORDED',
        payload: { reservationId, projectId: res.project_id, specEpoch: res.spec_epoch }
      });
      return 1;
    };

    if (usageUnknown || validatedActual === null) {
      const remainingCap = Math.max(0.01, roundUsd(Number(res.cap_usd) - Number(res.settled_usd)));
      const worstCase = validatedWorstCase !== null
        ? Math.max(remainingCap, validatedWorstCase)
        : remainingCap;
      const addedUnresolved = Math.max(0, roundUsd(worstCase - Number(res.unresolved_usd)));
      const nextUnresolved = roundUsd(Number(res.unresolved_usd) + addedUnresolved);

      db.prepare(`
        UPDATE reservations
        SET unresolved_usd = ?, usage_unknown = 1, state = 'UNRESOLVED', updated_at_utc = ?
        WHERE reservation_id = ?
      `).run(nextUnresolved, nowUtc, reservationId);

      const acceptedDelta = recordOutcomeOnce();
      if (addedUnresolved > 0 || acceptedDelta > 0) {
        db.prepare(`
          UPDATE project_budgets
          SET unresolved_liability_usd = ROUND(unresolved_liability_usd + ?, 6),
              accepted_outcomes = accepted_outcomes + ?,
              updated_at_utc = ?
          WHERE project_id = ? AND spec_epoch = ?
        `).run(addedUnresolved, acceptedDelta, nowUtc, res.project_id, res.spec_epoch);
      }

      return {
        duplicate: false,
        applied: true,
        reservation: db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId),
        snapshot: getBudgetSnapshot(db, { projectId: res.project_id, specEpoch: res.spec_epoch })
      };
    }

    const totalActual = validatedActual;
    const alreadySettled = roundUsd(res.settled_usd);
    const deltaSettled = roundUsd(totalActual - alreadySettled);
    const priorUnresolved = roundUsd(res.unresolved_usd);
    const acceptedDelta = recordOutcomeOnce();

    db.prepare(`
      UPDATE reservations
      SET settled_usd = ?, unresolved_usd = 0, usage_unknown = 0, state = 'SETTLED', updated_at_utc = ?
      WHERE reservation_id = ?
    `).run(totalActual, nowUtc, reservationId);

    db.prepare(`
      UPDATE project_budgets
      SET settled_usd = ROUND(MAX(0, settled_usd + ?), 6),
          total_spend_with_rework_usd = ROUND(MAX(0, total_spend_with_rework_usd + ?), 6),
          unresolved_liability_usd = ROUND(MAX(0, unresolved_liability_usd - ?), 6),
          accepted_outcomes = accepted_outcomes + ?,
          updated_at_utc = ?
      WHERE project_id = ? AND spec_epoch = ?
    `).run(
      deltaSettled,
      deltaSettled,
      priorUnresolved,
      acceptedDelta,
      nowUtc,
      res.project_id,
      res.spec_epoch
    );

    if (syncDerivedTotals) {
      let derivedDelta = deltaSettled;
      if (res.run_id) {
        const runRow = db.prepare(
          'SELECT run_id, provider_id, model_id, channel, effort_level, cost_usd_actual, cost_usd_estimated FROM runs WHERE run_id = ?'
        ).get(res.run_id);
        if (runRow) {
          const priorRunCost = runRow.cost_usd_actual !== null
            ? roundUsd(runRow.cost_usd_actual)
            : roundUsd(runRow.cost_usd_estimated || 0);
          derivedDelta = roundUsd(totalActual - priorRunCost);
          db.prepare('UPDATE runs SET cost_usd_actual = ? WHERE run_id = ?').run(totalActual, res.run_id);
          if (derivedDelta !== 0) {
            const eff = typeof runRow.effort_level === 'string' && runRow.effort_level.trim()
              ? runRow.effort_level.trim().toLowerCase()
              : 'default';
            db.prepare(`
              UPDATE model_telemetry_stats
              SET cost_usd_total = ROUND(MAX(0, cost_usd_total + ?), 6),
                  updated_at_utc = ?
              WHERE provider_id = ? AND model_id = ? AND channel = ? AND effort_level = ?
            `).run(derivedDelta, nowUtc, runRow.provider_id, runRow.model_id, runRow.channel, eff);
          }
        }
      }
      if (res.wave_id && derivedDelta !== 0) {
        db.prepare(`
          UPDATE waves
          SET spent_usd = ROUND(MAX(0, spent_usd + ?), 6),
              updated_at_utc = ?
          WHERE wave_id = ?
        `).run(derivedDelta, nowUtc, res.wave_id);
      }
    }

    return {
      duplicate: false,
      applied: true,
      additionalSettledUsd: deltaSettled,
      reservation: db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId),
      snapshot: getBudgetSnapshot(db, { projectId: res.project_id, specEpoch: res.spec_epoch })
    };
  });
}

/**
 * Releases a reservation after read-back proves no external effect occurred, clearing any temporary unresolved liability.
 */
export function releaseReservationNoEffectInTx(db, {
  reservationId,
  nowUtc = new Date().toISOString()
}) {
  return withImmediateTx(db, () => {
    const res = db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId);
    if (!res) {
      throw new ArbiterError('ERR_RESERVATION_NOT_FOUND', 404, `Reservation "${reservationId}" not found.`);
    }
    if (res.state === 'SETTLED') {
      throw new ArbiterError(
        'ERR_RESERVATION_ALREADY_SETTLED',
        409,
        `Reservation "${reservationId}" is already SETTLED and cannot be released as no-effect.`,
        { reservationId, settledUsd: res.settled_usd }
      );
    }
    if (res.state === 'RELEASED') {
      return { duplicate: true, released: false, reservation: res };
    }

    const priorUnresolved = roundUsd(res.unresolved_usd);
    db.prepare(`
      UPDATE reservations
      SET unresolved_usd = 0, usage_unknown = 0, state = 'RELEASED', updated_at_utc = ?
      WHERE reservation_id = ?
    `).run(nowUtc, reservationId);

    if (priorUnresolved > 0) {
      db.prepare(`
        UPDATE project_budgets
        SET unresolved_liability_usd = ROUND(MAX(0, unresolved_liability_usd - ?), 6),
            updated_at_utc = ?
        WHERE project_id = ? AND spec_epoch = ?
      `).run(priorUnresolved, nowUtc, res.project_id, res.spec_epoch);
    }

    return {
      duplicate: false,
      released: true,
      releasedUnresolvedUsd: priorUnresolved,
      reservation: db.prepare('SELECT * FROM reservations WHERE reservation_id = ?').get(reservationId)
    };
  });
}

/**
 * Invalidates unused ACTIVE reservations on spec_epoch bump while preserving UNRESOLVED liabilities.
 */
export function invalidateReservationsOnSpecEpochChange(db, {
  projectId,
  taskId = null,
  oldSpecEpoch,
  newSpecEpoch,
  nowUtc = new Date().toISOString()
}) {
  return withImmediateTx(db, () => {
    const whereSql = taskId
      ? "project_id = ? AND task_id = ? AND spec_epoch = ? AND state = 'ACTIVE'"
      : "project_id = ? AND spec_epoch = ? AND state = 'ACTIVE'";
    const args = taskId ? [projectId, taskId, oldSpecEpoch] : [projectId, oldSpecEpoch];
    const targets = db.prepare(`SELECT reservation_id FROM reservations WHERE ${whereSql}`).all(...args);

    const invalidatedIds = targets.map((r) => r.reservation_id);
    if (invalidatedIds.length > 0) {
      const updateArgs = taskId
        ? [nowUtc, projectId, taskId, oldSpecEpoch]
        : [nowUtc, projectId, oldSpecEpoch];
      db.prepare(`UPDATE reservations SET state = 'INVALIDATED_SPEC_EPOCH', updated_at_utc = ? WHERE ${whereSql}`).run(
        ...updateArgs
      );
    }

    appendEvent(db, {
      eventId: `spec-epoch-invalidate-${projectId}-${oldSpecEpoch}-${newSpecEpoch}-${crypto.randomUUID().slice(0, 8)}`,
      correlationId: projectId,
      eventType: 'SPEC_EPOCH_RESERVATIONS_INVALIDATED',
      payload: { projectId, oldSpecEpoch, newSpecEpoch, invalidatedCount: invalidatedIds.length, invalidatedIds }
    });

    return {
      invalidatedCount: invalidatedIds.length,
      invalidatedIds
    };
  });
}

/**
 * Records an accepted task outcome for CPAO calculation.
 */
export function recordAcceptedOutcome(db, {
  projectId,
  specEpoch = 'v1',
  nowUtc = new Date().toISOString()
}) {
  return withImmediateTx(db, () => {
    const budget = db
      .prepare('SELECT * FROM project_budgets WHERE project_id = ? AND spec_epoch = ?')
      .get(projectId, specEpoch);
    if (!budget) {
      throw new ArbiterError(
        'ERR_BUDGET_NOT_CONFIGURED',
        404,
        `Project budget not configured for project="${projectId}", specEpoch="${specEpoch}".`
      );
    }
    db.prepare(`
      UPDATE project_budgets
      SET accepted_outcomes = accepted_outcomes + 1, updated_at_utc = ?
      WHERE project_id = ? AND spec_epoch = ?
    `).run(nowUtc, projectId, specEpoch);

    return getBudgetSnapshot(db, { projectId, specEpoch });
  });
}
