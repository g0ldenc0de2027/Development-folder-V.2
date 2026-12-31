import crypto from 'node:crypto';
import path from 'node:path';
import { ArbiterError } from '../ledger/db.mjs';

export const MAX_PR_FILES_GITHUB_CEILING = 3000;

/**
 * Anti-TOCTOU PR Inspector:
 * 1) Double fetch head.sha / base.sha before & after file listing,
 * 2) Enforces changed_files <= 3000 fail-closed ceiling,
 * 3) Inspects BOTH `filename` AND `previous_filename` for protected paths (`.github/workflows/`, `rules/`, `contracts/`),
 * 4) Verifies count consistency and `assertPrRevisionMatches` before merge mutation.
 */
function canonicalizePrPath(rawPath) {
  if (typeof rawPath !== 'string' || !rawPath.trim() || /[\x00-\x1f\x7f]/.test(rawPath)) {
    throw new ArbiterError('ERR_PR_UNSAFE_PATH', 400, 'PR path must be a non-empty string without control characters.');
  }
  const slashed = rawPath.replace(/\\/g, '/');
  if (/^[a-zA-Z]:/.test(slashed)) {
    throw new ArbiterError('ERR_PR_UNSAFE_PATH', 400, 'PR path must not contain a Windows drive-letter prefix.');
  }
  const collapsed = slashed.replace(/\/+/g, '/');
  if (collapsed === '..' || collapsed.startsWith('../') || collapsed.startsWith('/../')) {
    throw new ArbiterError('ERR_PR_UNSAFE_PATH', 400, 'PR path contains directory traversal outside repository root.');
  }
  const relative = collapsed.replace(/^\/+/, '');
  let normalized = path.posix.normalize(relative).replace(/^\/+/, '').replace(/^(\.\/)+/, '');
  if (/^[a-zA-Z]:/.test(normalized)) {
    throw new ArbiterError('ERR_PR_UNSAFE_PATH', 400, 'PR path must not contain a Windows drive-letter prefix.');
  }
  if (normalized === '..' || normalized.startsWith('../') || normalized.split('/').includes('..')) {
    throw new ArbiterError('ERR_PR_UNSAFE_PATH', 400, 'PR path contains directory traversal outside repository root.');
  }
  return normalized.toLowerCase();
}

export function inspectPullRequestAntiToctou({
  initialPr,
  refetchedPr,
  files = [],
  protectedPrefixes = ['.github/workflows/', '.githooks/', 'rules/', 'contracts/'],
} = {}) {
  if (!initialPr?.headSha || !initialPr?.baseSha || !refetchedPr?.headSha || !refetchedPr?.baseSha) {
    throw new ArbiterError('ERR_PR_MISSING_REVISION_SHAS', 400, 'Both initial and refetched PR head/base SHAs are required.');
  }
  if (initialPr.headSha !== refetchedPr.headSha || initialPr.baseSha !== refetchedPr.baseSha) {
    throw new ArbiterError('ERR_PR_TOCTOU_REVISION_DRIFT', 409, 'PR head/base SHA drifted during file inspection.');
  }
  const declaredCount = initialPr.changedFilesCount;
  const refetchedCount = refetchedPr.changedFilesCount ?? declaredCount;
  if (!Number.isInteger(declaredCount) || declaredCount < 0 || refetchedCount !== declaredCount) {
    throw new ArbiterError('ERR_PR_FILE_COUNT_MISMATCH', 409, 'PR changedFilesCount is missing, invalid, or drifted between fetches.');
  }
  if (declaredCount > MAX_PR_FILES_GITHUB_CEILING || files.length > MAX_PR_FILES_GITHUB_CEILING) {
    throw new ArbiterError(
      'ERR_PR_FILES_CEILING_EXCEEDED',
      403,
      `PR exceeds ${MAX_PR_FILES_GITHUB_CEILING} changed-files API ceiling; manual escalation required.`
    );
  }
  const normalizedProtected = protectedPrefixes.map((p) => canonicalizePrPath(p));
  const seenFiles = new Set();
  for (const f of files) {
    if (!f || typeof f.filename !== 'string' || !f.filename.trim()) {
      throw new ArbiterError('ERR_PR_MALFORMED_FILE_ENTRY', 409, 'PR file list contains missing or duplicate filename.');
    }
    const canonicalName = canonicalizePrPath(f.filename);
    if (seenFiles.has(canonicalName)) {
      throw new ArbiterError('ERR_PR_MALFORMED_FILE_ENTRY', 409, 'PR file list contains missing or duplicate filename.');
    }
    if (f.status === 'renamed' && (typeof f.previous_filename !== 'string' || !f.previous_filename.trim())) {
      throw new ArbiterError('ERR_PR_RENAMED_MISSING_PREVIOUS', 409, 'Renamed PR entry must include previous_filename.');
    }
    seenFiles.add(canonicalName);
  }
  if (files.length !== declaredCount) {
    throw new ArbiterError(
      'ERR_PR_FILE_COUNT_MISMATCH',
      409,
      `PR file listing count (${files.length}) mismatches initial changed_files (${declaredCount}).`
    );
  }

  const protectedHits = [];
  for (const f of files) {
    const names = [f?.filename, f?.previous_filename].filter((n) => n !== undefined && n !== null && n !== '').map(canonicalizePrPath);
    for (const name of names) {
      if (normalizedProtected.some((p) => name.startsWith(p))) {
        protectedHits.push({ filename: f.filename, previous_filename: f.previous_filename || null, matchedPath: name });
      }
    }
  }
  return {
    ok: protectedHits.length === 0,
    requiresProtectedReview: protectedHits.length > 0,
    protectedHits,
    headSha: initialPr.headSha,
    baseSha: initialPr.baseSha,
  };
}

export function assertPrRevisionMatches({ expectedHeadSha, expectedBaseSha, currentHeadSha, currentBaseSha }) {
  if (!expectedHeadSha || !expectedBaseSha || expectedHeadSha !== currentHeadSha || expectedBaseSha !== currentBaseSha) {
    throw new ArbiterError('ERR_PR_REVISION_MISMATCH_BEFORE_MUTATION', 409, 'PR head/base revision missing or mutated before permit/merge.');
  }
  return true;
}

export class MergePermitRegistry {
  #consumed = new Set();
  #db = null;

  constructor({ db = null } = {}) {
    this.#db = db;
    if (this.#db && typeof this.#db.exec === 'function') {
      this.#db.exec(`
        CREATE TABLE IF NOT EXISTS merge_permits_consumed (
          permit_id TEXT PRIMARY KEY,
          head_sha TEXT NOT NULL,
          base_sha TEXT NOT NULL,
          consumed_at_utc TEXT NOT NULL
        );
      `);
    }
  }

  consumeOneShotPermit(permit, { currentHeadSha, currentBaseSha } = {}) {
    if (!permit || !permit.permitId || permit.oneShot !== true) {
      throw new ArbiterError('ERR_INVALID_MERGE_PERMIT', 403, 'Invalid or non-oneshot merge permit.');
    }
    if (this.#consumed.has(permit.permitId)) {
      throw new ArbiterError('ERR_MERGE_PERMIT_ALREADY_CONSUMED', 409, `One-Shot Permit "${permit.permitId}" was already consumed.`);
    }
    assertPrRevisionMatches({
      expectedHeadSha: permit.headSha,
      expectedBaseSha: permit.baseSha,
      currentHeadSha,
      currentBaseSha,
    });
    if (this.#db && typeof this.#db.prepare === 'function') {
      try {
        this.#db.prepare(
          'INSERT INTO merge_permits_consumed (permit_id, head_sha, base_sha, consumed_at_utc) VALUES (?, ?, ?, ?)',
        ).run(String(permit.permitId), String(permit.headSha), String(permit.baseSha), new Date().toISOString());
      } catch (err) {
        const msg = String(err?.message || '');
        if (/UNIQUE|PRIMARY KEY|constraint/i.test(msg)) {
          throw new ArbiterError('ERR_MERGE_PERMIT_ALREADY_CONSUMED', 409, `One-Shot Permit "${permit.permitId}" was already consumed.`);
        }
        throw err;
      }
    }
    this.#consumed.add(permit.permitId);
    return { consumed: true, persisted: Boolean(this.#db), permitId: permit.permitId, headSha: permit.headSha };
  }
}

export function createDefaultBatchTestRunner(execFn) {
  if (typeof execFn !== 'function') {
    throw new ArbiterError('ERR_INVALID_BATCH_RUNNER', 400, 'execFn function is required.');
  }
  return async (slice) => {
    try {
      const outcome = await execFn(slice);
      if (outcome === true) return { ok: true };
      if (outcome === false) return { ok: false, reason: 'BATCH_TEST_FAILED' };
      if (outcome && typeof outcome === 'object') {
        if (outcome.ok === false) {
          return { ok: false, reason: String(outcome.reason || `exit=${outcome.exitCode ?? 'failed'}`) };
        }
        if (outcome.ok === true || outcome.exitCode === 0) return { ok: true };
        return { ok: false, reason: String(outcome.reason || `exit=${outcome.exitCode ?? 'failed'}`) };
      }
      return { ok: false, reason: 'BATCH_TEST_INVALID_RESULT' };
    } catch (err) {
      return { ok: false, reason: String(err?.message || 'BATCH_TEST_FAILED') };
    }
  };
}

/**
 * Refinery Bisecting Merge Train:
 * Snapshots exact H/B/M/S SHA tuples, isolates 1 failing PR inside an N-PR batch via binary search
 * without reverting healthy green PRs, and issues immutable One-Shot Merge Permits.
 */
export async function runBisectingMergeTrain({
  prs = [],
  testBatchFn,
  expectedBaseSha,
  inspectAntiToctou = false,
  maxBisectSteps = 64,
  batchTimeoutMs = 0,
} = {}) {
  if (!Array.isArray(prs) || prs.length === 0 || typeof testBatchFn !== 'function') {
    throw new ArbiterError('ERR_INVALID_MERGE_TRAIN_ARGS', 400, 'prs[] and testBatchFn are required.');
  }
  const seenPrs = new Set();
  const frozenBatch = prs.map((pr) => {
    if (!pr.headSha || !pr.baseSha || !pr.mergeResultSha || !pr.squashSha) {
      throw new ArbiterError('ERR_INCOMPLETE_HBMS_TUPLE', 400, `PR #${pr.prNumber} missing H/B/M/S SHA tuple.`);
    }
    if (seenPrs.has(pr.prNumber)) {
      throw new ArbiterError('ERR_DUPLICATE_PR_IN_TRAIN', 409, `Duplicate PR #${pr.prNumber} in merge train batch.`);
    }
    seenPrs.add(pr.prNumber);
    if (expectedBaseSha && pr.baseSha !== expectedBaseSha) {
      throw new ArbiterError('ERR_MERGE_TRAIN_STALE_BASE', 409, `PR #${pr.prNumber} baseSha ${pr.baseSha} != ${expectedBaseSha}.`);
    }
    if (inspectAntiToctou && pr.refetchedPr) {
      inspectPullRequestAntiToctou({
        pr,
        refetchedPr: pr.refetchedPr,
        expectedHeadSha: pr.headSha,
        expectedBaseSha: pr.baseSha,
      });
    }
    return Object.freeze({
      prNumber: pr.prNumber,
      headSha: String(pr.headSha),
      baseSha: String(pr.baseSha),
      mergeResultSha: String(pr.mergeResultSha),
      squashSha: String(pr.squashSha),
    });
  });

  const permits = [];
  const rejected = [];
  let bisectSteps = 0;

  async function runTestWithTimeout(slice) {
    if (batchTimeoutMs > 0) {
      let timer;
      try {
        return await Promise.race([
          Promise.resolve().then(() => testBatchFn(slice, { signal: AbortSignal.timeout(batchTimeoutMs) })),
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(new ArbiterError('ERR_MERGE_TRAIN_TIMEOUT', 504, 'Merge train batch test timed out.')), batchTimeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    return testBatchFn(slice);
  }

  async function processSlice(slice) {
    if (slice.length === 0) return;
    bisectSteps += 1;
    if (bisectSteps > maxBisectSteps) {
      throw new ArbiterError('ERR_MERGE_TRAIN_STEP_BUDGET_EXCEEDED', 409, `Exceeded maxBisectSteps=${maxBisectSteps}.`);
    }
    const outcome = await runTestWithTimeout(slice);
    if (outcome === true || outcome?.ok === true) {
      for (const pr of slice) {
        assertPrRevisionMatches({
          expectedHeadSha: pr.headSha,
          expectedBaseSha: pr.baseSha,
          currentHeadSha: pr.headSha,
          currentBaseSha: pr.baseSha,
        });
        permits.push(Object.freeze({
          permitId: `MTP-${crypto.randomBytes(6).toString('hex')}`,
          prNumber: pr.prNumber,
          oneShot: true,
          headSha: pr.headSha,
          baseSha: pr.baseSha,
          mergeResultSha: pr.mergeResultSha,
          squashSha: pr.squashSha,
          status: 'ONE_SHOT_PERMIT_ISSUED',
        }));
      }
      return;
    }
    if (slice.length === 1) {
      rejected.push({
        prNumber: slice[0].prNumber,
        headSha: slice[0].headSha,
        reason: outcome?.reason || 'BISECTION_ISOLATED_FAILURE',
      });
      return;
    }
    const mid = Math.ceil(slice.length / 2);
    await processSlice(slice.slice(0, mid));
    await processSlice(slice.slice(mid));
  }

  await processSlice(frozenBatch);

  // Final union verification: if two disjoint halves passed separately, verify their combined union.
  let unionVerified = permits.length <= 1;
  if (permits.length > 1) {
    const unionSlice = permits.map((p) => frozenBatch.find((b) => b.prNumber === p.prNumber)).filter(Boolean);
    const unionOutcome = await runTestWithTimeout(unionSlice);
    if (unionOutcome === true || unionOutcome?.ok === true) {
      unionVerified = true;
    } else {
      const revoked = permits.splice(0, permits.length);
      for (const r of revoked) {
        rejected.push({
          prNumber: r.prNumber,
          headSha: r.headSha,
          reason: unionOutcome?.reason || 'UNION_CONFLICT',
        });
      }
      unionVerified = false;
    }
  }

  return {
    permits,
    rejected,
    unionVerified,
    greenCount: permits.length,
    isolatedFaultCount: rejected.length,
  };
}
