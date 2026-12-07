import crypto from 'node:crypto';
import { ArbiterError } from '../ledger/db.mjs';

export const PINNED_OPENING_CHARS = 8000;
export const MAX_HANDOFF_CAPSULE_TOKENS = 800;

function approxTokens(str) {
  return Math.ceil(String(str || '').length / 3.5);
}

const VALID_DATA_CLASSES = Object.freeze([
  'PUBLIC',
  'INTERNAL',
  'CONFIDENTIAL',
  'RESTRICTED',
  'NDA',
  'SECRET_LOCAL_ONLY',
]);

/**
 * Validates channel compatibility for Seamless Relay (`dataClass` firewall preserved fail-closed).
 */
export function isChannelCompatibleForDataClass(channel, dataClass = 'INTERNAL', zdrCompliant = false) {
  const ch = String(channel || '').toUpperCase();
  const normClass = VALID_DATA_CLASSES.includes(dataClass) ? dataClass : 'SECRET_LOCAL_ONLY';
  if (normClass === 'SECRET_LOCAL_ONLY') return ch === 'LOCAL';
  if (normClass === 'NDA' || normClass === 'CONFIDENTIAL' || normClass === 'RESTRICTED') {
    return ch === 'LOCAL' || (ch === 'API' && zdrCompliant === true);
  }
  return ch === 'CLI' || ch === 'API' || ch === 'IDE' || ch === 'IDE_RELAY' || ch === 'LOCAL';
}

/**
 * 6-Step Seamless Relay Controller:
 * 45s soft drain -> checkpoint diff into hidden git ref `refs/relay/<taskId>` -> Handoff Capsule <= 800 tokens
 * preserving `PINNED_OPENING_CHARS = 8000` + `omittedBefore` -> atomic lock handoff to GREEN target channel.
 */
export function executeSeamlessRelay({
  taskId,
  fromChannel,
  targetCandidates = [],
  dataClass = 'INTERNAL',
  openingPrompt = '',
  recentHistory = '',
  checkpointSha,
  softDrainMs = 45000,
  locks = [],
  drainFn = null,
  writeCheckpointFn = null,
  transferLocksFn = null,
} = {}) {
  if (!taskId || !checkpointSha) {
    throw new ArbiterError('ERR_RELAY_ARGS_REQUIRED', 400, 'taskId and checkpointSha are required for Seamless Relay.');
  }
  if (Number(softDrainMs) > 45000 || Number(softDrainMs) < 0) {
    throw new ArbiterError('ERR_RELAY_INVALID_DRAIN_WINDOW', 400, 'softDrainMs must be between 0 and 45000ms.');
  }
  const normClass = VALID_DATA_CLASSES.includes(dataClass) ? dataClass : 'SECRET_LOCAL_ONLY';

  const eligible = (Array.isArray(targetCandidates) ? targetCandidates : []).find(
    (c) => c && c.enabled === true && c.healthLight === 'GREEN' && isChannelCompatibleForDataClass(c.channel, normClass, c.zdrCompliant)
  );
  if (!eligible) {
    throw new ArbiterError(
      'ERR_NO_RELAY_TARGET_FOR_DATA_CLASS',
      403,
      `No compatible GREEN relay channel exists for task "${taskId}" (${normClass}).`
    );
  }

  if (typeof drainFn === 'function') drainFn({ taskId, softDrainMs: Number(softDrainMs) });
  const relayRef = `refs/relay/${taskId}`;
  if (typeof writeCheckpointFn === 'function') writeCheckpointFn({ taskId, relayRef, checkpointSha });

  const rawOpen = String(openingPrompt || '');
  const pinnedOpening = rawOpen.slice(0, PINNED_OPENING_CHARS);
  const omittedOpeningChars = Math.max(0, rawOpen.length - pinnedOpening.length);

  const headerObj = { taskId, relayRef, checkpointSha, fromChannel, toChannel: eligible.channel, toProvider: eligible.providerId };
  const fullHistory = String(recentHistory || '');
  let tailLen = Math.min(fullHistory.length, 2400);

  let capsuleSummary = null;
  while (tailLen >= 0) {
    const tailSlice = tailLen === 0 ? '' : fullHistory.slice(-tailLen);
    const omittedBefore = fullHistory.length - tailSlice.length;
    capsuleSummary = {
      ...headerObj,
      pinnedOpeningChars: pinnedOpening.length,
      omittedOpeningChars,
      omittedBefore,
      tailSummary: tailSlice,
      locksTransferred: Array.isArray(locks) ? [...locks] : [],
      handoffId: 'relay-pending',
    };
    const tokens = approxTokens(JSON.stringify(capsuleSummary));
    if (tokens <= MAX_HANDOFF_CAPSULE_TOKENS || tailLen === 0) {
      capsuleSummary.handoffId = `relay-${crypto.randomBytes(6).toString('hex')}`;
      capsuleSummary.capsuleTokens = approxTokens(JSON.stringify(capsuleSummary));
      break;
    }
    tailLen = Math.max(0, tailLen - 256);
  }

  if (capsuleSummary.capsuleTokens > MAX_HANDOFF_CAPSULE_TOKENS) {
    capsuleSummary.tailSummary = '';
    capsuleSummary.omittedBefore = fullHistory.length;
    capsuleSummary.capsuleTokens = approxTokens(JSON.stringify(capsuleSummary));
  }
  if (typeof transferLocksFn === 'function') transferLocksFn({ taskId, locks: capsuleSummary.locksTransferred, toProvider: eligible.providerId });

  return {
    relayed: true,
    softDrainMs: Number(softDrainMs) || 45000,
    relayRef,
    checkpointSha,
    target: eligible,
    pinnedOpening,
    capsule: capsuleSummary,
    stepsCompleted: ['soft_drain', 'checkpoint_ref', 'handoff_capsule', 'lock_transfer'],
  };
}
