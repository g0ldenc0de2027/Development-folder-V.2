import { ArbiterError } from './db.mjs';

function parseEventPayload(raw, eventId) {
  try {
    const parsed = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" has invalid payload.`);
    }
    return parsed;
  } catch (err) {
    if (err instanceof ArbiterError) throw err;
    throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" has malformed payload JSON.`);
  }
}

function stableJson(value) {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(value[k])}`).join(',')}}`;
}

/**
 * Verifies an existing ledger event_id matches the expected operation, entity IDs, and payload fields.
 * Throws ERR_IDEMPOTENCY_CONFLICT (409) when the same eventId is reused with conflicting semantics.
 */
export function assertIdempotentEvent(db, {
  eventId,
  expectedEventType,
  expectedTaskId = null,
  expectedRunId = null,
  matchFields = null,
}) {
  if (!eventId) return null;
  const existing = db
    .prepare('SELECT seq, task_id, run_id, event_type, payload_json FROM events WHERE event_id = ?')
    .get(eventId);
  if (!existing) return null;

  const prevPayload = parseEventPayload(existing.payload_json, eventId);
  const conflict =
    (expectedEventType && existing.event_type !== expectedEventType)
    || (expectedTaskId !== null && existing.task_id !== expectedTaskId)
    || (expectedRunId !== null && existing.run_id !== expectedRunId)
    || (matchFields && Object.entries(matchFields).some(([k, v]) => (
      Object.prototype.hasOwnProperty.call(prevPayload, k)
      && stableJson(prevPayload[k]) !== stableJson(v)
    )));

  if (conflict) {
    throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" conflicts with existing record.`);
  }
  return { seq: existing.seq, prevPayload, row: existing };
}

/**
 * Loads a run, enforces optional allowedStates, and verifies ACTIVE assignment + fencing token.
 */
export function assertActiveRunFencing(ledger, runId, fencingToken, opName, allowedStates = null) {
  const run = ledger.getRun(runId);
  if (!run) {
    throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
  }
  if (Array.isArray(allowedStates) && !allowedStates.includes(run.state)) {
    throw new ArbiterError('ERR_INVALID_TRANSITION', 409, `Cannot run ${opName} on run "${runId}" in state "${run.state}".`);
  }
  const assignment = ledger.getAssignment(run.assignment_id);
  if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
    throw new ArbiterError('ERR_STALE_FENCING_TOKEN', 409, `Stale fencing token on ${opName}.`);
  }
  return { run, assignment };
}
