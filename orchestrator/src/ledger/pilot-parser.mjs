import crypto from 'node:crypto';
import { TERMINAL_STATES } from './schema.mjs';
import { ArbiterError, appendEvent, sha256Hex, withImmediateTx } from './db.mjs';

const ACK_REGEX = /^Назначение подтверждаю\s*[—–-]+\s*(T-\d+)\s*\/\s*r(\d+)\s*\/\s*attempt\s+(\d+)\s*\/\s*([A-Za-z0-9._:-]+)\s*$/i;
const CLAIM_REGEX = /^[-*]?\s*(C\d+)\s*[:.)]\s*(.+)$/i;
const SOURCE_CITATION_REGEX = /\b(S\d+)\b|sha:[0-9a-f]{7,40}/gi;
const UNMEASURED_PERF_REGEX = /(\b\d+(?:\.\d+)?x\s+faster\b|в\s+\d+(?:[.,]\d+)?\s+раз[а]?\s+быстрее|ускор[а-яё]*\s+на\s+\d+%|reduces?\s+latency\s+by\s+\d+%|значительно\s+быстрее|substantially\s+faster|instantaneous|моментально)/i;
const MEASUREMENT_EVIDENCE_REGEX = /\b\d+(?:\.\d+)?\s*(?:ms|s|sec|мс|с|req\/s|ops\/s)\b|(?:wall|p50|p95|p99)=\d+(?:\.\d+)?/i;

/**
 * Parses the mandatory first-line Assignment-Echo ACK from a Codex/worker pilot submission.
 * @param {string} rawText
 */
export function parseAssignmentEchoAck(rawText) {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    return null;
  }
  const lines = rawText.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return null;
  const firstLine = lines[0];
  const match = firstLine.match(ACK_REGEX);
  if (!match) return null;

  return {
    rawLine: firstLine,
    taskId: match[1].toUpperCase(),
    revisionNo: Number(match[2]),
    attemptNo: Number(match[3]),
    providerId: match[4]
  };
}

/**
 * Validates Codex Manual Pilot Protocol rules:
 * 1) First-line Assignment-Echo ACK matching task/revision/attempt/provider.
 * 2) Explicit claims C1..Cn each bound to at least one input artifact S0..Sn or sha:... commit.
 * 3) Rejects unmeasured performance/speedup claims before review handoff.
 */
export function validatePilotSubmission({
  rawText,
  expectedTaskId,
  expectedRevisionNo,
  expectedAttemptNo,
  expectedProviderId,
  allowedSources = []
}) {
  const ack = parseAssignmentEchoAck(rawText);
  if (!ack) {
    throw new ArbiterError(
      'ERR_MISSING_ASSIGNMENT_ECHO_ACK',
      422,
      'First non-empty line must be Assignment-Echo ACK: "Назначение подтверждаю — T-NNN / rN / attempt K / provider".'
    );
  }

  if (
    ack.taskId !== String(expectedTaskId).toUpperCase() ||
    ack.revisionNo !== Number(expectedRevisionNo) ||
    ack.attemptNo !== Number(expectedAttemptNo) ||
    ack.providerId.toLowerCase() !== String(expectedProviderId).toLowerCase()
  ) {
    throw new ArbiterError(
      'ERR_ASSIGNMENT_ECHO_MISMATCH',
      409,
      'Assignment-Echo ACK fields do not match active task/revision/attempt/provider.',
      {
        expected: { expectedTaskId, expectedRevisionNo, expectedAttemptNo, expectedProviderId },
        actual: ack
      }
    );
  }

  const lines = rawText.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  const bodyLines = lines.slice(1);
  const claims = [];
  const allowedSet = new Set((Array.isArray(allowedSources) ? allowedSources : []).map((s) => String(s).toUpperCase()));

  for (const line of bodyLines) {
    const cm = line.match(CLAIM_REGEX);
    if (!cm) continue;
    const claimId = cm[1].toUpperCase();
    const claimText = cm[2].trim();

    if (UNMEASURED_PERF_REGEX.test(claimText) && !MEASUREMENT_EVIDENCE_REGEX.test(claimText)) {
      throw new ArbiterError(
        'ERR_UNMEASURED_PERFORMANCE_CLAIM',
        422,
        `Rejected unmeasured performance claim in ${claimId}: "${claimText}".`,
        { claimId, claimText }
      );
    }

    const citationMatches = [...claimText.matchAll(SOURCE_CITATION_REGEX)].map((m) => m[0]);
    if (citationMatches.length === 0) {
      throw new ArbiterError(
        'ERR_UNCITED_CLAIM',
        422,
        `Claim ${claimId} must cite at least one input artifact (S0..Sn or sha:...).`,
        { claimId, claimText }
      );
    }

    if (allowedSet.size > 0) {
      for (const cit of citationMatches) {
        if (!allowedSet.has(cit.toUpperCase()) && !allowedSet.has(cit.toLowerCase())) {
          throw new ArbiterError(
            'ERR_UNKNOWN_SOURCE_CITATION',
            422,
            `Claim ${claimId} references unknown artifact "${cit}".`,
            { claimId, citation: cit, allowedSources: [...allowedSet] }
          );
        }
      }
    }

    claims.push({ claimId, text: claimText, citations: citationMatches });
  }

  if (claims.length === 0) {
    throw new ArbiterError(
      'ERR_NO_CLAIMS_FOUND',
      422,
      'Pilot submission must contain at least one structured claim C1..Cn bound to S0..Sn.'
    );
  }

  // Also guard free-form lines outside structured C1..Cn bullets against unmeasured speed claims.
  for (const line of bodyLines) {
    if (CLAIM_REGEX.test(line)) continue;
    if (UNMEASURED_PERF_REGEX.test(line) && !MEASUREMENT_EVIDENCE_REGEX.test(line)) {
      throw new ArbiterError(
        'ERR_UNMEASURED_PERFORMANCE_CLAIM',
        422,
        `Rejected unmeasured performance claim in submission body: "${line}".`,
        { line }
      );
    }
  }

  return {
    valid: true,
    ack,
    claims,
    bodySha256: sha256Hex(rawText.replace(/\r\n/g, '\n').trim())
  };
}

/**
 * Records a worker pilot submission inside an immediate transaction:
 * - Late responses for terminal or superseded revisions are audited as LATE_AUDIT without mutating task state.
 * - Divergent body content for the same (task, revision, attempt) quarantines the task to NEEDS_OWNER.
 * - Validation failures are logged as REJECTED before throwing ArbiterError.
 */
export function recordPilotSubmission(db, {
  submissionId = `sub-${crypto.randomUUID().slice(0, 12)}`,
  rawText,
  expectedTaskId,
  expectedRevisionNo,
  expectedAttemptNo,
  expectedProviderId,
  allowedSources = [],
  nowUtc = new Date().toISOString()
}) {
  const normalizedBody = String(rawText ?? '').replace(/\r\n/g, '\n').trim();
  const bodySha256 = sha256Hex(normalizedBody);
  const firstLine = normalizedBody.split('\n').map((l) => l.trim()).find(Boolean) || '';

  const txResult = withImmediateTx(db, () => {
    const task = db.prepare('SELECT * FROM tasks WHERE task_id = ?').get(expectedTaskId);
    if (!task) {
      throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${expectedTaskId}" not found.`);
    }

    const existingAssignments = db.prepare(`
      SELECT * FROM assignments WHERE task_id = ? ORDER BY attempt_no DESC
    `).all(expectedTaskId);
    if (existingAssignments.length > 0) {
      const matched = existingAssignments.find(
        (a) =>
          Number(a.revision_no) === Number(expectedRevisionNo) &&
          Number(a.attempt_no) === Number(expectedAttemptNo) &&
          String(a.provider_id).toLowerCase() === String(expectedProviderId).toLowerCase()
      );
      if (!matched) {
        throw new ArbiterError(
          'ERR_PILOT_ASSIGNMENT_MISMATCH',
          409,
          `No matching assignment for ${expectedTaskId} r${expectedRevisionNo}/attempt ${expectedAttemptNo}/${expectedProviderId}.`
        );
      }
    }

    if (TERMINAL_STATES.includes(task.lifecycle_state) || Number(expectedRevisionNo) < Number(task.revision_count)) {
      db.prepare(`
        INSERT INTO pilot_submissions (
          submission_id, task_id, revision_no, attempt_no, provider_id,
          ack_line, body_sha256, claims_json, status, reason, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'LATE_AUDIT', ?, ?)
      `).run(
        submissionId,
        expectedTaskId,
        Number(expectedRevisionNo),
        Number(expectedAttemptNo),
        expectedProviderId,
        firstLine,
        bodySha256,
        `Late arrival for state=${task.lifecycle_state}, taskRevision=${task.revision_count}`,
        nowUtc
      );

      appendEvent(db, {
        eventId: `pilot-late-${submissionId}`,
        correlationId: task.wave_id || expectedTaskId,
        taskId: expectedTaskId,
        eventType: 'PILOT_LATE_RESPONSE_AUDITED',
        payload: {
          submissionId,
          revisionNo: expectedRevisionNo,
          attemptNo: expectedAttemptNo,
          taskState: task.lifecycle_state,
          taskRevision: task.revision_count,
          bodySha256
        }
      });

      return {
        accepted: false,
        lateAudit: true,
        status: 'LATE_AUDIT',
        bodySha256,
        task: db.prepare('SELECT * FROM tasks WHERE task_id = ?').get(expectedTaskId)
      };
    }

    const existingSameAttempt = db.prepare(`
      SELECT * FROM pilot_submissions
      WHERE task_id = ? AND revision_no = ? AND attempt_no = ? AND status IN ('ACCEPTED', 'QUARANTINED_DIVERGENCE')
      ORDER BY created_at_utc ASC LIMIT 1
    `).get(expectedTaskId, Number(expectedRevisionNo), Number(expectedAttemptNo));

    if (existingSameAttempt) {
      if (existingSameAttempt.body_sha256 === bodySha256) {
        return {
          accepted: existingSameAttempt.status === 'ACCEPTED',
          duplicate: true,
          quarantined: existingSameAttempt.status === 'QUARANTINED_DIVERGENCE',
          status: existingSameAttempt.status,
          bodySha256,
          task
        };
      }

      db.prepare(`
        INSERT INTO pilot_submissions (
          submission_id, task_id, revision_no, attempt_no, provider_id,
          ack_line, body_sha256, claims_json, status, reason, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'QUARANTINED_DIVERGENCE', ?, ?)
      `).run(
        submissionId,
        expectedTaskId,
        Number(expectedRevisionNo),
        Number(expectedAttemptNo),
        expectedProviderId,
        firstLine,
        bodySha256,
        `Divergent body_sha256 vs prior submission ${existingSameAttempt.submission_id}`,
        nowUtc
      );

      if (!TERMINAL_STATES.includes(task.lifecycle_state)) {
        db.prepare(`
          UPDATE tasks
          SET lifecycle_state = 'NEEDS_OWNER',
              expected_version = expected_version + 1,
              updated_at_utc = ?
          WHERE task_id = ?
        `).run(nowUtc, expectedTaskId);
      }

      appendEvent(db, {
        eventId: `pilot-divergence-${submissionId}`,
        correlationId: task.wave_id || expectedTaskId,
        taskId: expectedTaskId,
        eventType: 'PILOT_SUBMISSION_DIVERGENCE_QUARANTINED',
        payload: {
          submissionId,
          priorSubmissionId: existingSameAttempt.submission_id,
          priorSha256: existingSameAttempt.body_sha256,
          newSha256: bodySha256
        }
      });

      return {
        accepted: false,
        quarantined: true,
        status: 'QUARANTINED_DIVERGENCE',
        bodySha256,
        task: db.prepare('SELECT * FROM tasks WHERE task_id = ?').get(expectedTaskId)
      };
    }

    let validated;
    try {
      validated = validatePilotSubmission({
        rawText: normalizedBody,
        expectedTaskId,
        expectedRevisionNo,
        expectedAttemptNo,
        expectedProviderId,
        allowedSources
      });
    } catch (err) {
      db.prepare(`
        INSERT INTO pilot_submissions (
          submission_id, task_id, revision_no, attempt_no, provider_id,
          ack_line, body_sha256, claims_json, status, reason, created_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, '[]', 'REJECTED', ?, ?)
      `).run(
        submissionId,
        expectedTaskId,
        Number(expectedRevisionNo),
        Number(expectedAttemptNo),
        expectedProviderId,
        firstLine,
        bodySha256,
        `${err.code || 'ERR_REJECTED'}: ${err.message}`,
        nowUtc
      );

      appendEvent(db, {
        eventId: `pilot-rejected-${submissionId}`,
        correlationId: task.wave_id || expectedTaskId,
        taskId: expectedTaskId,
        eventType: 'PILOT_SUBMISSION_REJECTED',
        payload: { submissionId, code: err.code || 'ERR_REJECTED', message: err.message }
      });

      return { __rejectedError: err };
    }

    db.prepare(`
      INSERT INTO pilot_submissions (
        submission_id, task_id, revision_no, attempt_no, provider_id,
        ack_line, body_sha256, claims_json, status, reason, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACCEPTED', NULL, ?)
    `).run(
      submissionId,
      expectedTaskId,
      validated.ack.revisionNo,
      validated.ack.attemptNo,
      validated.ack.providerId,
      validated.ack.rawLine,
      validated.bodySha256,
      JSON.stringify(validated.claims),
      nowUtc
    );

    appendEvent(db, {
      eventId: `pilot-accepted-${submissionId}`,
      correlationId: task.wave_id || expectedTaskId,
      taskId: expectedTaskId,
      eventType: 'PILOT_SUBMISSION_ACCEPTED',
      payload: {
        submissionId,
        revisionNo: validated.ack.revisionNo,
        attemptNo: validated.ack.attemptNo,
        providerId: validated.ack.providerId,
        claimsCount: validated.claims.length,
        bodySha256: validated.bodySha256
      }
    });

    return {
      accepted: true,
      duplicate: false,
      quarantined: false,
      status: 'ACCEPTED',
      ack: validated.ack,
      claims: validated.claims,
      bodySha256: validated.bodySha256
    };
  });

  if (txResult?.__rejectedError) {
    throw txResult.__rejectedError;
  }
  return txResult;
}
