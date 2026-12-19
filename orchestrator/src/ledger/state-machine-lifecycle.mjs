import crypto from 'node:crypto';
import { ALLOWED_TRANSITIONS, TASK_STATES } from './schema.mjs';
import {
  ArbiterError,
  appendEvent,
  withImmediateTx,
} from './db.mjs';
import { recordRunTelemetry } from './telemetry-store.mjs';
import {
  recordIncrementalSpend,
  releaseReservationNoEffectInTx,
  settleReservationInTx,
  validateOptionalCostUsd,
} from './budget-tx.mjs';
import { defaultCheckWorktreeEffect, defaultIsProcessAlive } from './state-machine-helpers.mjs';

// Extracted from state-machine.mjs (Wave 12 / T-438): completion, transition, review, reconcile, and derived status.
export function attachArbiterLifecycleMethods(proto) {
  Object.assign(proto, {
    completeRun({
      runId,
      fencingToken,
      eventId,
      outcome,
      headSha = null,
      tokensIn = 0,
      tokensCached = 0,
      tokensOut = 0,
      quotaUnits = 0,
      costUsdActual = null,
      costUsdEstimated = 0,
      cacheSavingsUsd = 0,
      durationSec = 0,
      locAdded = 0,
      locDeleted = 0,
      wasteRatio = 0,
      wasteSignals = [],
      errorCode = null,
      resultPayload = null,
      scopeViolation = false,
      oracleFailure = false,
      domain = null,
      domainScore = null,
      effortLevel = null,
      acceptedOutcome = false,
      nowUtc = new Date().toISOString()
    }) {
      if (!['SUCCEEDED', 'FAILED', 'TIMED_OUT', 'KILLED', 'UNKNOWN_PROCESS'].includes(outcome)) {
        throw new ArbiterError('ERR_INVALID_RUN_OUTCOME', 400, `Unsupported run outcome "${outcome}".`);
      }
      if (!eventId) {
        throw new ArbiterError('ERR_INVALID_EVENT_ID', 400, 'eventId is required for idempotent completeRun.');
      }

      return withImmediateTx(this.db, () => {
        const existingEvent = this.db
          .prepare('SELECT seq, task_id, run_id, event_type FROM events WHERE event_id = ?')
          .get(eventId);
        if (existingEvent) {
          const currentRun = this.getRun(runId);
          if (
            existingEvent.event_type !== 'RUN_COMPLETED'
            || existingEvent.run_id !== runId
            || (currentRun && existingEvent.task_id !== currentRun.task_id)
          ) {
            throw new ArbiterError('ERR_IDEMPOTENCY_CONFLICT', 409, `Event "${eventId}" conflicts with existing record.`);
          }
          const currentTask = currentRun ? this.getTask(currentRun.task_id) : null;
          return {
            duplicate: true,
            applied: false,
            run: currentRun,
            task: currentTask,
            eventSeq: existingEvent.seq
          };
        }

        const validatedActualUsd = validateOptionalCostUsd(costUsdActual, 'costUsdActual');

        const run = this.getRun(runId);
        if (!run) {
          throw new ArbiterError('ERR_RUN_NOT_FOUND', 404, `Run "${runId}" not found.`);
        }
        const assignment = this.getAssignment(run.assignment_id);
        if (!assignment || assignment.status !== 'ACTIVE' || assignment.fencing_token !== fencingToken) {
          throw new ArbiterError(
            'ERR_STALE_FENCING_TOKEN',
            409,
            'Stale or inactive fencing token on completeRun.',
            { runId, assignmentStatus: assignment?.status ?? null }
          );
        }
        const task = this.getTask(run.task_id);
        if (!task) {
          throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${run.task_id}" not found.`);
        }

        const succeeded = outcome === 'SUCCEEDED';
        const timeoutOrCrash = outcome === 'TIMED_OUT' || outcome === 'UNKNOWN_PROCESS';
        const nextAssignmentStatus = succeeded
          ? 'COMPLETED'
          : (timeoutOrCrash ? 'RECONCILING' : 'FAILED');

        let nextTaskState;
        let nextEffectState = task.effect_state;
        if (succeeded) {
          nextTaskState = 'VERIFYING';
          nextEffectState = 'DIFF_CAPTURED';
        } else if (timeoutOrCrash) {
          nextTaskState = 'RECONCILING_UNKNOWN';
          nextEffectState = 'UNKNOWN_PENDING';
        } else {
          nextTaskState = Number(task.revision_count) + 1 >= Number(task.max_revisions)
            ? 'NEEDS_OWNER'
            : 'REWORK';
        }

        this.db.prepare(`
          UPDATE runs
          SET state = ?,
              tokens_in = ?,
              tokens_cached = ?,
              tokens_out = ?,
              quota_units = ?,
              cost_usd_actual = ?,
              cost_usd_estimated = ?,
              cache_savings_usd = ?,
              duration_sec = ?,
              loc_added = ?,
              loc_deleted = ?,
              waste_ratio = ?,
              waste_signals_json = ?,
              error_code = ?,
              result_json = ?,
              finished_at_utc = ?
          WHERE run_id = ?
        `).run(
          outcome,
          Math.max(0, Number(tokensIn) || 0),
          Math.max(0, Number(tokensCached) || 0),
          Math.max(0, Number(tokensOut) || 0),
          Math.max(0, Number(quotaUnits) || 0),
          validatedActualUsd,
          Math.max(0, Number(costUsdEstimated) || 0),
          Math.max(0, Number(cacheSavingsUsd) || 0),
          Math.max(0, Number(durationSec) || 0),
          Math.max(0, Number(locAdded) || 0),
          Math.max(0, Number(locDeleted) || 0),
          Math.max(0, Number(wasteRatio) || 0),
          JSON.stringify(Array.isArray(wasteSignals) ? wasteSignals : []),
          errorCode,
          resultPayload ? JSON.stringify(resultPayload) : null,
          nowUtc,
          runId
        );

        this.db.prepare(`
          UPDATE assignments SET status = ?, finished_at_utc = ? WHERE assignment_id = ?
        `).run(nextAssignmentStatus, nowUtc, assignment.assignment_id);

        this.db.prepare(`
          UPDATE tasks
          SET lifecycle_state = ?,
              effect_state = ?,
              head_sha = COALESCE(?, head_sha),
              expected_version = expected_version + 1,
              updated_at_utc = ?
          WHERE task_id = ? AND expected_version = ?
        `).run(nextTaskState, nextEffectState, headSha, nowUtc, task.task_id, task.expected_version);

        if (headSha) {
          this.db.prepare(`
            UPDATE reviews
            SET verdict = 'SUPERSEDED'
            WHERE task_id = ? AND verdict = 'APPROVE' AND head_sha != ?
          `).run(task.task_id, headSha);
        }

        const effectiveCost = validatedActualUsd !== null
          ? validatedActualUsd
          : (Number(costUsdEstimated) || 0);

        const outbox = this.getOutboxByRun(runId);
        if (outbox?.reservation_id) {
          const hasActual = validatedActualUsd !== null;
          settleReservationInTx(this.db, {
            reservationId: outbox.reservation_id,
            actualUsd: validatedActualUsd,
            usageUnknown: !hasActual,
            acceptedOutcome: Boolean(acceptedOutcome),
            nowUtc
          });
          this.db.prepare(`
            UPDATE dispatch_outbox
            SET effect_axis = ?, status = ?, updated_at_utc = ?
            WHERE outbox_id = ?
          `).run(
            succeeded ? 'APPLIED' : (nextEffectState === 'UNKNOWN_PENDING' ? 'INDETERMINATE' : 'NONE'),
            `RUN_${outcome}`,
            nowUtc,
            outbox.outbox_id
          );
        }

        if (task.wave_id && effectiveCost > 0) {
          this.db.prepare(`
            UPDATE waves SET spent_usd = ROUND(spent_usd + ?, 6), updated_at_utc = ? WHERE wave_id = ?
          `).run(effectiveCost, nowUtc, task.wave_id);
        }

        const effectiveEffort = effortLevel || run.effort_level || 'default';
        if (effortLevel) {
          this.db.prepare('UPDATE runs SET effort_level = ? WHERE run_id = ?').run(effectiveEffort, runId);
        }

        const statsRow = recordRunTelemetry(this.db, {
          providerId: run.provider_id,
          modelId: run.model_id,
          channel: run.channel,
          effortLevel: effectiveEffort,
          succeeded,
          firstPass: succeeded && Number(task.revision_count) === 0,
          rework: nextTaskState === 'REWORK',
          scopeViolation: Boolean(scopeViolation),
          oracleFailure: Boolean(oracleFailure),
          timeoutOrCrash,
          tokensIn,
          tokensCached,
          tokensOut,
          costUsd: effectiveCost,
          cacheSavingsUsd,
          durationSec,
          wasteRatio,
          domain,
          domainScore,
          nowUtc
        });

        const evt = appendEvent(this.db, {
          eventId,
          correlationId: task.wave_id || task.task_id,
          taskId: task.task_id,
          runId,
          eventType: 'RUN_COMPLETED',
          payload: {
            outcome,
            nextTaskState,
            providerId: run.provider_id,
            modelId: run.model_id,
            channel: run.channel,
            effectiveCost
          }
        });

        return {
          duplicate: false,
          applied: true,
          run: this.getRun(runId),
          task: this.getTask(task.task_id),
          stats: statsRow,
          eventSeq: evt.seq
        };
      });
    },

    /**
     * Transitions a task strictly according to ALLOWED_TRANSITIONS + CAS expected_version + idempotent eventId.
     */
    transitionTask({
      taskId,
      toState,
      expectedVersion,
      eventId,
      reason = '',
      effectState = null,
      cancelIntent = null,
      headSha = null,
      nowUtc = new Date().toISOString()
    }) {
      if (!TASK_STATES.includes(toState)) {
        throw new ArbiterError('ERR_INVALID_STATE', 400, `Unknown target state "${toState}".`);
      }
      if (!eventId) {
        throw new ArbiterError('ERR_INVALID_EVENT_ID', 400, 'eventId is required.');
      }

      return withImmediateTx(this.db, () => {
        const existingEvent = this.db
          .prepare('SELECT seq FROM events WHERE event_id = ?')
          .get(eventId);
        if (existingEvent) {
          return { duplicate: true, applied: false, task: this.getTask(taskId), eventSeq: existingEvent.seq };
        }

        const task = this.getTask(taskId);
        if (!task) {
          throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
        }
        if (expectedVersion !== undefined && Number(task.expected_version) !== Number(expectedVersion)) {
          throw new ArbiterError(
            'ERR_CAS_CONFLICT',
            409,
            `CAS conflict on task "${taskId}": expected ${expectedVersion}, actual ${task.expected_version}.`,
            { taskId, expectedVersion, actualVersion: task.expected_version }
          );
        }

        const allowed = ALLOWED_TRANSITIONS[task.lifecycle_state] || [];
        if (!allowed.includes(toState)) {
          throw new ArbiterError(
            'ERR_INVALID_TRANSITION',
            400,
            `Illegal transition ${task.lifecycle_state} -> ${toState} for task "${taskId}".`,
            { from: task.lifecycle_state, to: toState, allowed }
          );
        }

        const nextCancelEpoch = cancelIntent && cancelIntent !== 'NONE' && cancelIntent !== task.cancel_intent
          ? Number(task.cancel_epoch) + 1
          : Number(task.cancel_epoch);

        this.db.prepare(`
          UPDATE tasks
          SET lifecycle_state = ?,
              effect_state = COALESCE(?, effect_state),
              cancel_intent = COALESCE(?, cancel_intent),
              cancel_epoch = ?,
              head_sha = COALESCE(?, head_sha),
              expected_version = expected_version + 1,
              updated_at_utc = ?
          WHERE task_id = ? AND expected_version = ?
        `).run(
          toState,
          effectState,
          cancelIntent,
          nextCancelEpoch,
          headSha,
          nowUtc,
          taskId,
          task.expected_version
        );

        const evt = appendEvent(this.db, {
          eventId,
          correlationId: task.wave_id || taskId,
          taskId,
          eventType: 'TASK_TRANSITIONED',
          payload: { from: task.lifecycle_state, to: toState, reason }
        });

        return {
          duplicate: false,
          applied: true,
          task: this.getTask(taskId),
          eventSeq: evt.seq
        };
      });
    },

    /**
     * Canonical validator for whether an APPROVE review certifies the current task revision and assignment.
     */
    evaluateReviewValidity(task, latestAssignment, review, { contextIsolated = true } = {}) {
      const threshold = (task?.tier === 'C3' || task?.owner_role === 'LEAD_HYBRID' || task?.data_class === 'RESTRICTED') ? 0.85 : 0.65;
      if (!review || review.verdict !== 'APPROVE') {
        return { valid: false, reason: 'NOT_APPROVED', threshold };
      }
      if (!latestAssignment || review.assignment_id !== latestAssignment.assignment_id || ['EXPIRED', 'SUPERSEDED'].includes(latestAssignment.status)) {
        return { valid: false, reason: 'STALE_OR_EXPIRED_ASSIGNMENT', threshold };
      }
      if (!task?.head_sha || !review.head_sha || review.head_sha !== task.head_sha) {
        return { valid: false, reason: 'HEAD_SHA_MISMATCH', threshold };
      }
      if (review.base_sha && task.base_sha && review.base_sha !== task.base_sha) {
        return { valid: false, reason: 'BASE_SHA_MISMATCH', threshold };
      }
      if (!String(review.diff_digest || '').trim()) {
        return { valid: false, reason: 'DIFF_DIGEST_MISSING', threshold };
      }
      const reviewerVendor = String(review.reviewer_vendor_family || '').trim().toLowerCase();
      const authorVendor = String(review.author_vendor_family || '').trim().toLowerCase();
      if (!reviewerVendor || !authorVendor || reviewerVendor === authorVendor) {
        return { valid: false, reason: 'SELF_REVIEW_OR_SAME_VENDOR', threshold };
      }
      if (latestAssignment.provider_id && review.reviewer_provider_id === latestAssignment.provider_id) {
        return { valid: false, reason: 'SAME_PROVIDER_REVIEW', threshold };
      }
      if (contextIsolated === false) {
        return { valid: false, reason: 'CONTEXT_NOT_ISOLATED', threshold };
      }
      const score = Number(review.independence_score);
      if (!Number.isFinite(score) || score < threshold) {
        return { valid: false, reason: 'INDEPENDENCE_SCORE_TOO_LOW', threshold };
      }
      return { valid: true, reason: null, threshold };
    },

    /**
     * Records an independent cross-vendor review (self_review: false enforced even for LEAD_HYBRID).
     */
    recordReview({
      reviewId = `rev-${crypto.randomUUID().slice(0, 10)}`,
      taskId,
      assignmentId,
      reviewerProviderId,
      reviewerModelId,
      reviewerVendorFamily,
      authorVendorFamily,
      independenceScore,
      headSha,
      baseSha = null,
      diffDigest,
      verdict,
      findings = [],
      disagreementNotes = null,
      contextIsolated = true,
      eventId = `review-${reviewId}`,
      nowUtc = new Date().toISOString()
    }) {
      if (!['APPROVE', 'CHANGES_REQUESTED', 'REJECT'].includes(verdict)) {
        throw new ArbiterError('ERR_INVALID_REVIEW_VERDICT', 400, `Unsupported review verdict "${verdict}".`);
      }
      const reviewerVendor = String(reviewerVendorFamily || '').trim().toLowerCase();
      const authorVendor = String(authorVendorFamily || '').trim().toLowerCase();
      if (!reviewerVendor || !authorVendor || reviewerVendor === authorVendor) {
        throw new ArbiterError(
          'ERR_SELF_REVIEW_FORBIDDEN',
          409,
          `Independent cross-vendor review required (author="${authorVendorFamily}", reviewer="${reviewerVendorFamily}").`,
          { authorVendorFamily, reviewerVendorFamily, selfReviewAllowed: false }
        );
      }
      if (!String(diffDigest || '').trim()) {
        throw new ArbiterError('ERR_REVIEW_DIFF_DIGEST_REQUIRED', 400, `Review for task "${taskId}" requires a non-empty diffDigest.`);
      }
      const effectiveBaseSha = baseSha === null || baseSha === undefined || String(baseSha).trim() === ''
        ? null
        : String(baseSha);

      return withImmediateTx(this.db, () => {
        const existingEvent = this.db
          .prepare('SELECT seq, task_id, event_type, payload_json FROM events WHERE event_id = ?')
          .get(eventId);
        if (existingEvent) {
          let prevPayload = {};
          try {
            prevPayload = JSON.parse(existingEvent.payload_json || '{}') || {};
          } catch {
            prevPayload = {};
          }
          const conflict =
            existingEvent.task_id !== taskId ||
            existingEvent.event_type !== 'REVIEW_RECORDED' ||
            prevPayload.verdict !== verdict ||
            prevPayload.reviewerProviderId !== reviewerProviderId ||
            ('assignmentId' in prevPayload && prevPayload.assignmentId !== assignmentId) ||
            ('headSha' in prevPayload && prevPayload.headSha !== headSha) ||
            ('diffDigest' in prevPayload && prevPayload.diffDigest !== diffDigest) ||
            (effectiveBaseSha !== null && 'baseSha' in prevPayload && prevPayload.baseSha !== effectiveBaseSha);
          if (conflict) {
            throw new ArbiterError(
              'ERR_IDEMPOTENCY_CONFLICT',
              409,
              `Event "${eventId}" already exists with conflicting review payload.`,
              { eventId, taskId }
            );
          }
          return {
            duplicate: true,
            applied: false,
            review: this.db.prepare('SELECT * FROM reviews WHERE review_id = ?').get(reviewId),
            task: this.getTask(taskId)
          };
        }

        const task = this.getTask(taskId);
        if (!task) {
          throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
        }
        if (task.lifecycle_state !== 'IN_REVIEW') {
          throw new ArbiterError(
            'ERR_INVALID_TRANSITION',
            409,
            `Task "${taskId}" must be IN_REVIEW before recording review (current: "${task.lifecycle_state}").`
          );
        }
        const assignment = this.getAssignment(assignmentId);
        if (!assignment || assignment.task_id !== taskId) {
          throw new ArbiterError('ERR_ASSIGNMENT_NOT_FOUND', 404, `Assignment "${assignmentId}" not found.`);
        }
        const latestAssignment = this.db
          .prepare('SELECT * FROM assignments WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1')
          .get(taskId);
        if (!latestAssignment || latestAssignment.assignment_id !== assignmentId || assignment.status === 'EXPIRED' || assignment.status === 'SUPERSEDED') {
          throw new ArbiterError(
            'ERR_STALE_ASSIGNMENT',
            409,
            `Assignment "${assignmentId}" is not the active/latest assignment for task "${taskId}".`,
            { taskId, assignmentId, latestAssignmentId: latestAssignment?.assignment_id ?? null }
          );
        }
        if (assignment.provider_id === reviewerProviderId) {
          throw new ArbiterError(
            'ERR_SELF_REVIEW_FORBIDDEN',
            409,
            `Provider "${reviewerProviderId}" cannot review its own assignment.`
          );
        }
        if (!task.head_sha || headSha !== task.head_sha) {
          throw new ArbiterError(
            'ERR_REVIEW_HEAD_SHA_MISMATCH',
            409,
            `Review headSha "${headSha}" does not match current task head_sha "${task.head_sha}".`,
            { taskId, expectedHeadSha: task.head_sha, receivedHeadSha: headSha }
          );
        }
        if (effectiveBaseSha !== null && effectiveBaseSha !== task.base_sha) {
          throw new ArbiterError(
            'ERR_REVIEW_BASE_SHA_MISMATCH',
            409,
            `Review baseSha "${effectiveBaseSha}" does not match current task base_sha "${task.base_sha}".`,
            { taskId, expectedBaseSha: task.base_sha, receivedBaseSha: effectiveBaseSha }
          );
        }
        const storedBaseSha = effectiveBaseSha || task.base_sha;

        const numericScore = Number(independenceScore);
        if (verdict === 'APPROVE') {
          if (contextIsolated !== true) {
            throw new ArbiterError(
              'ERR_REVIEW_CONTEXT_NOT_ISOLATED',
              403,
              `APPROVE review for "${taskId}" requires isolated reviewer context.`
            );
          }
          const validity = this.evaluateReviewValidity(task, latestAssignment, {
            verdict,
            assignment_id: assignmentId,
            head_sha: headSha,
            base_sha: storedBaseSha,
            diff_digest: diffDigest,
            reviewer_vendor_family: reviewerVendorFamily,
            author_vendor_family: authorVendorFamily,
            reviewer_provider_id: reviewerProviderId,
            independence_score: Number.isFinite(numericScore) ? numericScore : -1
          }, { contextIsolated });
          if (!validity.valid) {
            throw new ArbiterError(
              validity.reason === 'INDEPENDENCE_SCORE_TOO_LOW' ? 'ERR_INDEPENDENCE_SCORE_TOO_LOW' : 'ERR_REVIEW_INVALID',
              403,
              `Review cannot qualify for TRAIN_QUEUED (${validity.reason}; score=${numericScore}, threshold=${validity.threshold}).`,
              { taskId, reason: validity.reason, independenceScore: numericScore, threshold: validity.threshold }
            );
          }
        }

        this.db.prepare(`
          INSERT INTO reviews (
            review_id, task_id, assignment_id, reviewer_provider_id, reviewer_model_id,
            reviewer_vendor_family, author_vendor_family, independence_score, head_sha,
            base_sha, diff_digest, verdict, findings_json, disagreement_notes, created_at_utc
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          reviewId, taskId, assignmentId, reviewerProviderId, reviewerModelId,
          reviewerVendorFamily, authorVendorFamily, Number.isFinite(numericScore) ? numericScore : 0, headSha,
          storedBaseSha, diffDigest, verdict, JSON.stringify(findings), disagreementNotes, nowUtc
        );

        let nextState;
        if (verdict === 'APPROVE') {
          nextState = 'TRAIN_QUEUED';
        } else if (verdict === 'CHANGES_REQUESTED') {
          nextState = Number(task.revision_count) + 1 >= Number(task.max_revisions)
            ? 'NEEDS_OWNER'
            : 'REWORK';
        } else {
          nextState = 'NEEDS_OWNER';
        }

        this.db.prepare(`
          UPDATE tasks
          SET lifecycle_state = ?, expected_version = expected_version + 1, updated_at_utc = ?
          WHERE task_id = ?
        `).run(nextState, nowUtc, taskId);

        appendEvent(this.db, {
          eventId,
          correlationId: task.wave_id || taskId,
          taskId,
          eventType: 'REVIEW_RECORDED',
          payload: {
            reviewId,
            assignmentId,
            verdict,
            reviewerProviderId,
            reviewerModelId,
            headSha,
            baseSha: storedBaseSha,
            diffDigest,
            nextState
          }
        });

        return {
          duplicate: false,
          applied: true,
          review: this.db.prepare('SELECT * FROM reviews WHERE review_id = ?').get(reviewId),
          task: this.getTask(taskId)
        };
      });
    },

    /**
     * Reconciles orphaned STARTING/RUNNING runs on startup or after reboot/SIGKILL crash.
     * Respects LastBootUpTimeUtc, Windows PID+StartTime reuse checks, and preserves PAUSED runs cleanly.
     */
    reconcileOnBoot({
      currentBootId,
      lastBootUpTimeUtc = null,
      isProcessAliveFn = defaultIsProcessAlive,
      verifyPidStartTimeFn = null,
      checkWorktreeEffectFn = defaultCheckWorktreeEffect,
      nowUtc = new Date().toISOString()
    } = {}) {
      return withImmediateTx(this.db, () => {
        const orphanedRuns = this.db
          .prepare("SELECT * FROM runs WHERE state IN ('STARTING', 'RUNNING') ORDER BY created_at_utc ASC")
          .all();

        const lastBootMs = lastBootUpTimeUtc ? Date.parse(lastBootUpTimeUtc) : NaN;
        const reconciled = [];
        for (const run of orphanedRuns) {
          const preSpawnCrash = run.state === 'STARTING';
          const bootIdChanged = Boolean(currentBootId && run.boot_id && run.boot_id !== 'boot-local' && run.boot_id !== currentBootId);
          const pidStartMs = run.os_pid_start_utc ? Date.parse(run.os_pid_start_utc) : NaN;
          const restartedAfterPid = Number.isFinite(lastBootMs) && Number.isFinite(pidStartMs) && lastBootMs > pidStartMs;
          const rebooted = bootIdChanged || restartedAfterPid;

          let alive = false;
          let pidReused = false;
          if (!preSpawnCrash && !rebooted) {
            alive = Boolean(isProcessAliveFn(run));
            if (alive && typeof verifyPidStartTimeFn === 'function' && !verifyPidStartTimeFn(run)) {
              alive = false;
              pidReused = true;
            }
          }
          if (alive) {
            continue;
          }

          const errCode = preSpawnCrash
            ? 'PRE_SPAWN_CRASH'
            : (rebooted ? 'HOST_REBOOT' : (pidReused ? 'PID_REUSED_DEAD' : 'PROCESS_LOST'));

          const task = this.getTask(run.task_id);
          this.db.prepare(`
            UPDATE runs
            SET state = 'UNKNOWN_PROCESS', error_code = ?, finished_at_utc = ?
            WHERE run_id = ?
          `).run(errCode, nowUtc, run.run_id);

          this.db.prepare(`
            UPDATE assignments
            SET status = 'RECONCILING', finished_at_utc = COALESCE(finished_at_utc, ?)
            WHERE assignment_id = ? AND status = 'ACTIVE'
          `).run(nowUtc, run.assignment_id);

          if (task && ['LEASED', 'RUNNING'].includes(task.lifecycle_state)) {
            this.db.prepare(`
              UPDATE tasks
              SET lifecycle_state = 'RECONCILING_UNKNOWN',
                  effect_state = 'UNKNOWN_PENDING',
                  expected_version = expected_version + 1,
                  updated_at_utc = ?
              WHERE task_id = ?
            `).run(nowUtc, task.task_id);
          }

          appendEvent(this.db, {
            eventId: `reconcile-detect-${run.run_id}`,
            correlationId: task?.wave_id || run.task_id,
            taskId: run.task_id,
            runId: run.run_id,
            eventType: 'RUN_CRASH_DETECTED',
            payload: { previousRunState: run.state, preSpawnCrash, rebooted, pidReused, errCode }
          });

          const classification = { kind: 'internal', retryable: false };
          if (!preSpawnCrash) {
            appendEvent(this.db, {
              eventId: `reconcile-agent-err-${run.run_id}`,
              correlationId: task?.wave_id || run.task_id,
              taskId: run.task_id,
              runId: run.run_id,
              eventType: 'AGENT_ERROR_EVENT',
              payload: {
                recovery_reason: 'server_restart',
                classification,
                errCode
              }
            });
          }

          const effect = checkWorktreeEffectFn(task, run) || { noEffectProven: false };
          const finalState = effect.noEffectProven ? 'QUEUED' : 'NEEDS_OWNER';
          const finalEffectState = effect.noEffectProven ? 'NO_EFFECT_PROVEN' : 'UNCONFIRMED_EFFECT';

          if (task && ['LEASED', 'RUNNING', 'RECONCILING_UNKNOWN'].includes(task.lifecycle_state)) {
            this.db.prepare(`
              UPDATE tasks
              SET lifecycle_state = ?,
                  effect_state = ?,
                  expected_version = expected_version + 1,
                  updated_at_utc = ?
              WHERE task_id = ?
            `).run(finalState, finalEffectState, nowUtc, run.task_id);
          }

          const outbox = this.getOutboxByRun(run.run_id);
          if (outbox) {
            this.db.prepare(`
              UPDATE dispatch_outbox
              SET effect_axis = ?,
                  status = ?,
                  recovery_reason = ?,
                  classification_json = ?,
                  updated_at_utc = ?
              WHERE outbox_id = ?
            `).run(
              effect.noEffectProven ? 'NONE' : 'INDETERMINATE',
              effect.noEffectProven ? 'RECONCILED_NO_EFFECT' : 'RECONCILED_NEEDS_OWNER',
              'server_restart',
              JSON.stringify(classification),
              nowUtc,
              outbox.outbox_id
            );

            if (outbox.reservation_id) {
              if (effect.noEffectProven) {
                releaseReservationNoEffectInTx(this.db, { reservationId: outbox.reservation_id, nowUtc });
              } else {
                recordIncrementalSpend(this.db, { reservationId: outbox.reservation_id, usageUnknown: true, nowUtc });
              }
            }
          }

          appendEvent(this.db, {
            eventId: `reconcile-resolve-${run.run_id}`,
            correlationId: task?.wave_id || run.task_id,
            taskId: run.task_id,
            runId: run.run_id,
            eventType: effect.noEffectProven ? 'RECONCILE_REQUEUED' : 'RECONCILE_NEEDS_OWNER',
            payload: { finalState, finalEffectState, reason: effect.reason || null, pidReused, rebooted }
          });

          reconciled.push({
            runId: run.run_id,
            taskId: run.task_id,
            previousRunState: run.state,
            finalState,
            finalEffectState,
            recoveryReason: preSpawnCrash ? null : 'server_restart'
          });
        }

        return {
          inspectedCount: orphanedRuns.length,
          reconciledCount: reconciled.length,
          reconciled
        };
      });
    },

    /**
     * Computes truth-derived task state from underlying runs/reviews/train rows and detects state drift.
     */
    computeDerivedTaskStatus(taskId) {
      const task = this.getTask(taskId);
      if (!task) {
        throw new ArbiterError('ERR_TASK_NOT_FOUND', 404, `Task "${taskId}" not found.`);
      }

      const latestAssignment = this.db
        .prepare('SELECT * FROM assignments WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1')
        .get(taskId) ?? null;
      const latestRun = this.db
        .prepare('SELECT * FROM runs WHERE task_id = ? ORDER BY created_at_utc DESC LIMIT 1')
        .get(taskId) ?? null;
      const latestReview = this.db
        .prepare('SELECT * FROM reviews WHERE task_id = ? ORDER BY created_at_utc DESC, rowid DESC LIMIT 1')
        .get(taskId) ?? null;
      const latestTrain = this.db
        .prepare("SELECT * FROM merge_train WHERE task_id = ? AND status != 'SUPERSEDED' ORDER BY position DESC LIMIT 1")
        .get(taskId) ?? null;

      const reviewEval = latestReview ? this.evaluateReviewValidity(task, latestAssignment, latestReview) : null;
      let derivedState = task.lifecycle_state;
      if (latestTrain) {
        if (latestTrain.status === 'MERGED') derivedState = 'MERGED';
        else if (latestTrain.status === 'READY_FOR_OWNER') derivedState = 'READY_FOR_OWNER';
        else if (latestTrain.status === 'FAILED_BISECTED') derivedState = 'REWORK';
        else if (['WAITING', 'TESTING', 'PASSED'].includes(latestTrain.status)) derivedState = 'TRAIN_QUEUED';
      } else if (latestReview && latestReview.verdict !== 'SUPERSEDED' && (!latestAssignment || latestReview.assignment_id === latestAssignment.assignment_id)) {
        if (latestReview.verdict === 'APPROVE') {
          if (reviewEval?.valid) derivedState = 'TRAIN_QUEUED';
        } else if (latestReview.verdict === 'CHANGES_REQUESTED') derivedState = 'REWORK';
        else if (latestReview.verdict === 'REJECT') derivedState = 'NEEDS_OWNER';
      } else if (latestRun && (!latestAssignment || latestRun.assignment_id === latestAssignment.assignment_id)) {
        if (latestRun.state === 'STARTING' || latestRun.state === 'RUNNING') {
          derivedState = 'RUNNING';
        } else if (latestRun.state === 'PAUSED') {
          derivedState = 'PAUSED';
        } else if (latestRun.state === 'SUCCEEDED' && ['LEASED', 'RUNNING', 'VERIFYING'].includes(task.lifecycle_state)) {
          derivedState = 'VERIFYING';
        } else if (['TIMED_OUT', 'UNKNOWN_PROCESS'].includes(latestRun.state)) {
          derivedState = task.effect_state === 'NO_EFFECT_PROVEN'
            ? 'QUEUED'
            : (task.effect_state === 'UNCONFIRMED_EFFECT' ? 'NEEDS_OWNER' : 'RECONCILING_UNKNOWN');
        } else if (['FAILED', 'KILLED', 'INTERRUPTED'].includes(latestRun.state)) {
          derivedState = Number(task.revision_count) + 1 >= Number(task.max_revisions) ? 'NEEDS_OWNER' : 'REWORK';
        }
      }

      return {
        taskId,
        persistedState: task.lifecycle_state,
        derivedState,
        driftDetected: derivedState !== task.lifecycle_state,
        latestAssignmentStatus: latestAssignment?.status ?? null,
        latestRunState: latestRun?.state ?? null,
        latestReviewVerdict: latestReview?.verdict ?? null,
        latestReviewValid: reviewEval ? reviewEval.valid : null,
        latestReviewInvalidReason: reviewEval && !reviewEval.valid ? reviewEval.reason : null,
        latestTrainStatus: latestTrain?.status ?? null
      };
    }
  });
}
