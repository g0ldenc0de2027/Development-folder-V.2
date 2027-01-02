import crypto from 'node:crypto';
import {
  ArbiterError,
  appendEvent,
  computeCardHash,
  withImmediateTx
} from './db.mjs';
import { parseJsonArrayStrict } from './state-machine-helpers.mjs';

function addSecondsIso(isoUtc, seconds) {
  const ms = Date.parse(isoUtc);
  const base = Number.isFinite(ms) ? ms : Date.now();
  return new Date(base + seconds * 1000).toISOString();
}

/**
 * Fetches a permit row by ID.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} permitId
 */
export function getPermit(db, permitId) {
  return db.prepare('SELECT * FROM permits WHERE permit_id = ?').get(permitId) ?? null;
}

/**
 * Issues a signed/hashed single-use dispatch permit (idempotent on same operationKey + cardHash).
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   permitId?: string,
 *   operationKey: string,
 *   projectId: string,
 *   taskId?: string | null,
 *   specEpoch?: string,
 *   target?: string,
 *   dataClass?: string,
 *   card?: unknown,
 *   cardHash?: string | null,
 *   issuedBy?: string,
 *   ttlSec?: number,
 *   nowUtc?: string
 * }} params
 */
export function issuePermit(db, {
  permitId = `prm-${crypto.randomUUID().slice(0, 12)}`,
  operationKey,
  projectId,
  taskId = null,
  specEpoch = 'v1',
  target = 'DISPATCH',
  dataClass = 'INTERNAL',
  writeScopeDigest = null,
  card = null,
  cardHash = null,
  issuedBy = 'owner',
  ttlSec = 900,
  nowUtc = new Date().toISOString()
}) {
  if (!operationKey || !projectId) {
    throw new ArbiterError('ERR_INVALID_PERMIT_ARGS', 400, 'operationKey and projectId are required.');
  }
  const resolvedHash = cardHash || computeCardHash(card ?? {
    operationKey,
    projectId,
    taskId,
    specEpoch,
    target
  });
  const expiresUtc = addSecondsIso(nowUtc, Math.max(1, Number(ttlSec) || 900));

  return withImmediateTx(db, () => {
    const existingByOp = db
      .prepare('SELECT * FROM permits WHERE operation_key = ?')
      .get(operationKey);
    if (existingByOp) {
      if (existingByOp.card_hash !== resolvedHash) {
        throw new ArbiterError(
          'ERR_PERMIT_OPERATION_CONFLICT',
          409,
          `Permit operationKey "${operationKey}" already exists with a different card_hash.`,
          { operationKey, expectedCardHash: existingByOp.card_hash, suppliedCardHash: resolvedHash }
        );
      }
      return { duplicate: true, issued: false, permit: existingByOp };
    }

    const nonce = crypto.randomUUID();
    db.prepare(`
      INSERT INTO permits (
        permit_id, operation_key, project_id, task_id, spec_epoch, target,
        data_class, write_scope_digest, card_hash, nonce, state, issued_by, expires_utc, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?, ?)
    `).run(
      permitId,
      operationKey,
      projectId,
      taskId,
      specEpoch,
      target,
      dataClass,
      writeScopeDigest,
      resolvedHash,
      nonce,
      issuedBy,
      expiresUtc,
      nowUtc
    );

    appendEvent(db, {
      eventId: `permit-issued-${permitId}`,
      correlationId: taskId || projectId,
      taskId,
      eventType: 'PERMIT_ISSUED',
      payload: { permitId, operationKey, target, specEpoch, cardHash: resolvedHash, expiresUtc }
    });

    return { duplicate: false, issued: true, permit: getPermit(db, permitId) };
  });
}

/**
 * Atomically consumes an ISSUED permit inside the caller's transaction.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{
 *   permitId: string,
 *   operationKey?: string | null,
 *   target?: string,
 *   cardHash?: string | null,
 *   reservationId: string,
 *   nowUtc?: string
 * }} params
 */
export function consumePermitInTx(db, {
  permitId,
  operationKey = null,
  projectId = null,
  target = 'DISPATCH',
  cardHash = null,
  taskId = null,
  specEpoch = null,
  writeScopeDigest = null,
  reservationId,
  nowUtc = new Date().toISOString()
}) {
  if (!permitId || !reservationId) {
    throw new ArbiterError('ERR_INVALID_PERMIT_CONSUME', 400, 'permitId and reservationId are required.');
  }

  const txResult = withImmediateTx(db, () => {
    const permit = getPermit(db, permitId);
    if (!permit) {
      throw new ArbiterError('ERR_PERMIT_NOT_FOUND', 404, `Permit "${permitId}" not found.`);
    }
    if (permit.state === 'CONSUMED') {
      throw new ArbiterError('ERR_PERMIT_ALREADY_CONSUMED', 409, `Permit "${permitId}" was already consumed.`, {
        permitId,
        consumedUtc: permit.consumed_utc
      });
    }
    if (permit.state === 'REVOKED') {
      throw new ArbiterError('ERR_PERMIT_REVOKED', 409, `Permit "${permitId}" was revoked.`, { permitId });
    }
    if (permit.state === 'EXPIRED') {
      throw new ArbiterError('ERR_PERMIT_EXPIRED', 410, `Permit "${permitId}" has expired.`, {
        permitId,
        expiresUtc: permit.expires_utc
      });
    }

    const nowMs = Date.parse(nowUtc);
    const expMs = Date.parse(permit.expires_utc);
    if (Number.isFinite(nowMs) && Number.isFinite(expMs) && nowMs > expMs) {
      db.prepare("UPDATE permits SET state = 'EXPIRED' WHERE permit_id = ? AND state = 'ISSUED'").run(permitId);
      return {
        __expiredError: new ArbiterError('ERR_PERMIT_EXPIRED', 410, `Permit "${permitId}" expired at ${permit.expires_utc}.`, {
          permitId,
          expiresUtc: permit.expires_utc
        })
      };
    }

    if (target && permit.target !== target) {
      throw new ArbiterError(
        'ERR_PERMIT_TARGET_MISMATCH',
        409,
        `Permit target mismatch: expected "${permit.target}", got "${target}".`,
        { permitId, expectedTarget: permit.target, suppliedTarget: target }
      );
    }
    if (operationKey && permit.operation_key !== operationKey) {
      throw new ArbiterError(
        'ERR_PERMIT_OPERATION_MISMATCH',
        409,
        `Permit operationKey mismatch for "${permitId}".`,
        { permitId, expectedOperationKey: permit.operation_key, suppliedOperationKey: operationKey }
      );
    }
    if (cardHash && permit.card_hash !== cardHash) {
      throw new ArbiterError(
        'ERR_PERMIT_CARD_HASH_MISMATCH',
        409,
        `Permit card_hash mismatch for "${permitId}".`,
        { permitId, expectedCardHash: permit.card_hash, suppliedCardHash: cardHash }
      );
    }
    if (projectId && permit.project_id !== projectId) {
      throw new ArbiterError(
        'ERR_PERMIT_PROJECT_MISMATCH',
        409,
        `Permit projectId mismatch: expected "${permit.project_id}", got "${projectId}".`,
        { permitId, expectedProjectId: permit.project_id, suppliedProjectId: projectId }
      );
    }
    if (taskId && permit.task_id && permit.task_id !== taskId) {
      throw new ArbiterError(
        'ERR_PERMIT_TASK_MISMATCH',
        409,
        `Permit taskId mismatch: expected "${permit.task_id}", got "${taskId}".`,
        { permitId, expectedTaskId: permit.task_id, suppliedTaskId: taskId }
      );
    }
    if (specEpoch && permit.spec_epoch && permit.spec_epoch !== specEpoch) {
      throw new ArbiterError(
        'ERR_PERMIT_EPOCH_MISMATCH',
        409,
        `Permit specEpoch mismatch: expected "${permit.spec_epoch}", got "${specEpoch}".`,
        { permitId, expectedSpecEpoch: permit.spec_epoch, suppliedSpecEpoch: specEpoch }
      );
    }
    if (permit.write_scope_digest && writeScopeDigest !== permit.write_scope_digest) {
      throw new ArbiterError(
        'ERR_PERMIT_SCOPE_MISMATCH',
        409,
        `Permit writeScopeDigest mismatch for "${permitId}".`,
        { permitId, expectedWriteScopeDigest: permit.write_scope_digest, suppliedWriteScopeDigest: writeScopeDigest }
      );
    }
    if (writeScopeDigest && permit.task_id) {
      const taskRow = db.prepare('SELECT write_set_json FROM tasks WHERE task_id = ?').get(permit.task_id);
      if (taskRow) {
        const parsedSet = parseJsonArrayStrict(taskRow.write_set_json, `tasks(${permit.task_id}).write_set_json`);
        const expectedDigest = computeCardHash(parsedSet);
        if (expectedDigest !== writeScopeDigest) {
          throw new ArbiterError(
            'ERR_PERMIT_SCOPE_MISMATCH',
            409,
            `Permit writeScopeDigest does not match current task write_set for "${permit.task_id}".`,
            { permitId, taskId: permit.task_id, expectedWriteScopeDigest: expectedDigest, suppliedWriteScopeDigest: writeScopeDigest }
          );
        }
      }
    }
    const resRow = db.prepare('SELECT project_id, task_id, spec_epoch FROM reservations WHERE reservation_id = ?').get(reservationId);
    if (!resRow) {
      throw new ArbiterError(
        'ERR_PERMIT_RESERVATION_NOT_FOUND',
        404,
        `Reservation "${reservationId}" does not exist; refusing to consume permit "${permitId}".`,
        { permitId, reservationId }
      );
    }
    if (resRow.project_id !== permit.project_id) {
      throw new ArbiterError(
        'ERR_PERMIT_PROJECT_MISMATCH',
        409,
        `Reservation projectId "${resRow.project_id}" does not match permit projectId "${permit.project_id}".`,
        { permitId, reservationId, permitProjectId: permit.project_id, reservationProjectId: resRow.project_id }
      );
    }
    if (permit.task_id && resRow.task_id && resRow.task_id !== permit.task_id) {
      throw new ArbiterError(
        'ERR_PERMIT_TASK_MISMATCH',
        409,
        `Reservation taskId "${resRow.task_id}" does not match permit taskId "${permit.task_id}".`,
        { permitId, reservationId, permitTaskId: permit.task_id, reservationTaskId: resRow.task_id }
      );
    }
    if (permit.spec_epoch && resRow.spec_epoch && resRow.spec_epoch !== permit.spec_epoch) {
      throw new ArbiterError(
        'ERR_PERMIT_EPOCH_MISMATCH',
        409,
        `Reservation specEpoch "${resRow.spec_epoch}" does not match permit specEpoch "${permit.spec_epoch}".`,
        { permitId, reservationId, permitSpecEpoch: permit.spec_epoch, reservationSpecEpoch: resRow.spec_epoch }
      );
    }

    const res = db.prepare(`
      UPDATE permits
      SET state = 'CONSUMED',
          consumed_utc = ?,
          budget_reservation_id = ?
      WHERE permit_id = ? AND state = 'ISSUED'
    `).run(nowUtc, reservationId, permitId);

    if (res.changes !== 1) {
      throw new ArbiterError('ERR_PERMIT_CONSUME_RACE', 409, `Failed to consume permit "${permitId}" atomically.`);
    }

    appendEvent(db, {
      eventId: `permit-consumed-${permitId}`,
      correlationId: permit.task_id || permit.project_id,
      taskId: permit.task_id,
      eventType: 'PERMIT_CONSUMED',
      payload: { permitId, operationKey: permit.operation_key, reservationId, consumedUtc: nowUtc }
    });

    return getPermit(db, permitId);
  });

  if (txResult?.__expiredError) {
    throw txResult.__expiredError;
  }
  return txResult;
}

/**
 * Revokes an unconsumed ISSUED permit.
 */
export function revokePermit(db, {
  permitId,
  reason = 'REVOKED_BY_OWNER',
  nowUtc = new Date().toISOString()
}) {
  return withImmediateTx(db, () => {
    const permit = getPermit(db, permitId);
    if (!permit) {
      throw new ArbiterError('ERR_PERMIT_NOT_FOUND', 404, `Permit "${permitId}" not found.`);
    }
    if (permit.state !== 'ISSUED') {
      throw new ArbiterError(
        'ERR_PERMIT_NOT_REVOCABLE',
        409,
        `Cannot revoke permit "${permitId}" in state "${permit.state}".`
      );
    }
    db.prepare("UPDATE permits SET state = 'REVOKED' WHERE permit_id = ? AND state = 'ISSUED'").run(permitId);
    appendEvent(db, {
      eventId: `permit-revoked-${permitId}`,
      correlationId: permit.task_id || permit.project_id,
      taskId: permit.task_id,
      eventType: 'PERMIT_REVOKED',
      payload: { permitId, reason, revokedAtUtc: nowUtc }
    });
    return getPermit(db, permitId);
  });
}
