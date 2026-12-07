import { ArbiterError } from '../ledger/db.mjs';
import { writeSetsOverlap } from './dag-scheduler.mjs';

export const CR_CLASSIFICATIONS = Object.freeze([
  'UNAFFECTED',
  'SOFT_STALE',
  'INVALIDATED',
  'COMPENSATION_NEEDED',
  'SCOPE_BREACH',
]);

/**
 * In-flight Change Request Engine (`spec_epoch` Blast-Radius + OpenSpec CR-NNNN delta + lossless archive).
 */
export class CrEngine {
  constructor({ currentSpecEpoch = 1, nextCrNumber = 1 } = {}) {
    this.specEpoch = Math.max(1, Number(currentSpecEpoch) || 1);
    this.nextCrNumber = Math.max(1, Number(nextCrNumber) || 1);
    this.archives = [];
    this.changeRequests = [];
  }

  formatCrId(num = this.nextCrNumber) {
    return `CR-${String(num).padStart(4, '0')}`;
  }

  /**
   * Increments `spec_epoch`, emits `openspec/changes/CR-NNNN/`, and classifies every active task.
   */
  applyChangeRequest({
    title,
    changedPaths = [],
    breakingContract = false,
    externalEffectApplied = false,
    scopeViolation = false,
    activeTasks = [],
    nowUtc = new Date().toISOString(),
  } = {}) {
    if (!title || typeof title !== 'string') {
      throw new ArbiterError('ERR_CR_TITLE_REQUIRED', 400, 'Change request title is required.');
    }
    if (!Array.isArray(activeTasks)) {
      throw new ArbiterError('ERR_CR_INVALID_TASKS', 400, 'activeTasks must be an array.');
    }
    const previousEpoch = this.specEpoch;
    const newEpoch = previousEpoch + 1;
    const crNumber = this.nextCrNumber;
    const crId = this.formatCrId(crNumber);
    const deltaDir = `openspec/changes/${crId}`;

    const classifications = [];
    const stagedArchives = [];
    for (const task of activeTasks) {
      if (!task || !task.taskId) {
        throw new ArbiterError('ERR_CR_INVALID_TASK_ITEM', 400, 'Each active task must have a valid taskId.');
      }
      const touchesScope = writeSetsOverlap(task.readSet || task.writeSet || [], changedPaths) ||
        writeSetsOverlap(task.writeSet || [], changedPaths);

      let status = 'UNAFFECTED';
      let action = 'CONTINUE';
      let archiveRef = null;

      if (scopeViolation || task.scopeBreach) {
        status = 'SCOPE_BREACH';
        action = 'HALT_AND_QUARANTINE';
      } else if (externalEffectApplied && touchesScope) {
        status = 'COMPENSATION_NEEDED';
        action = 'STOP_AND_COMPENSATE_EFFECT';
      } else if (breakingContract && touchesScope) {
        status = 'INVALIDATED';
        action = 'ARCHIVE_AND_REISSUE';
        archiveRef = `archive/${task.taskId}-epoch-${previousEpoch}`;
        stagedArchives.push({
          archiveRef,
          taskId: task.taskId,
          previousEpoch,
          newEpoch,
          worktreeBranch: task.branch || `task/${task.taskId}`,
          preservedSha: task.headSha || null,
          archivedAtUtc: nowUtc,
        });
      } else if (touchesScope) {
        status = 'SOFT_STALE';
        action = 'DELTA_REBASE_IN_DRAFT';
      }

      classifications.push({
        taskId: task.taskId,
        previousEpoch,
        newEpoch,
        classification: status,
        action,
        archiveRef,
      });
    }

    const record = {
      crId,
      title,
      previousEpoch,
      newEpoch,
      deltaFiles: {
        proposal: `${deltaDir}/proposal.md`,
        deltaSpec: `${deltaDir}/delta.md`,
        tasksPatch: `${deltaDir}/tasks.md`,
      },
      changedPaths: Array.isArray(changedPaths) ? [...changedPaths] : [],
      classifications,
      createdAtUtc: nowUtc,
    };
    // Atomic commit after staging
    this.specEpoch = newEpoch;
    this.nextCrNumber = crNumber + 1;
    this.archives.push(...stagedArchives);
    this.changeRequests.push(record);
    return record;
  }
}
