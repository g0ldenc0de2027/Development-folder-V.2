import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { ArbiterError } from '../ledger/db.mjs';
import { buildHygieneEnv } from './job-object.mjs';
import { assertNoForbiddenAiConfigPaths, matchesPathRule, normalizeRelPath } from './path-guard.mjs';
import { DEFAULT_DENY_SET } from './malfex-guard.mjs';

const execFileAsync = promisify(execFile);

async function runGit(cwd, args) {
  const env = buildHygieneEnv(process.env, {
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_CONFIG_SYSTEM: process.platform === 'win32' ? 'NUL' : '/dev/null',
  });
  const { stdout, stderr } = await execFileAsync('git', args, {
    cwd,
    env,
    windowsHide: true,
    timeout: 15000,
  });
  return { stdout: String(stdout || ''), stderr: String(stderr || '') };
}

/**
 * Formats required commit trailers that survive git rebase.
 * @param {{ taskId: string, leaseEpoch: number }} params
 */
export function formatCommitTrailers({ taskId, leaseEpoch }) {
  if (!taskId || !Number.isInteger(Number(leaseEpoch)) || Number(leaseEpoch) < 1) {
    throw new ArbiterError('ERR_INVALID_TRAILERS', 400, 'taskId and positive integer leaseEpoch are required.');
  }
  return `Task-Id: ${String(taskId).trim()}\nLease-Epoch: ${Number(leaseEpoch)}`;
}

/**
 * Parses Task-Id and Lease-Epoch exclusively from the trailing trailer paragraph of a commit message.
 * Ignores fake trailer lines embedded inside commit body prose above blank lines.
 * @param {string} message
 */
export function parseCommitTrailers(message = '') {
  const normalized = String(message || '').replace(/\r\n/g, '\n').trimEnd();
  if (!normalized) return { taskId: null, leaseEpoch: null };
  const blocks = normalized.split(/\n{2,}/);
  const trailerBlock = blocks[blocks.length - 1] || '';
  const lines = trailerBlock.split('\n');
  let taskId = null;
  let leaseEpoch = null;
  for (const line of lines) {
    const tMatch = /^Task-Id:\s*(.+)$/.exec(line);
    if (tMatch) taskId = tMatch[1].trim();
    const eMatch = /^Lease-Epoch:\s*(\d+)$/.exec(line);
    if (eMatch) leaseEpoch = Number(eMatch[1]);
  }
  return { taskId, leaseEpoch };
}

/**
 * Creates a standalone pull-only isolated worker clone (separate .git dir, 0 remotes, core.symlinks=false at clone time).
 * Never mutates targetRepo's remotes or .git/config.
 */
export async function createPullOnlyWorktree({
  mainRepo,
  worktreeDir,
  branchName,
  baseRef = 'HEAD',
} = {}) {
  if (!mainRepo || !worktreeDir || !branchName) {
    throw new ArbiterError('ERR_INVALID_WORKTREE_ARGS', 400, 'mainRepo, worktreeDir, and branchName are required.');
  }
  const absTarget = path.resolve(mainRepo);
  const absWorktree = path.resolve(worktreeDir);
  await fs.mkdir(path.dirname(absWorktree), { recursive: true });

  await runGit(absTarget, [
    'clone',
    '--no-hardlinks',
    '--config', 'core.symlinks=false',
    '--config', 'core.longpaths=true',
    absTarget,
    absWorktree,
  ]);

  const baseSha = (await runGit(absTarget, ['rev-parse', baseRef])).stdout.trim();
  await runGit(absWorktree, ['checkout', '-B', branchName, baseSha]);

  const remotesRes = await runGit(absWorktree, ['remote']);
  const remotes = remotesRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  for (const r of remotes) {
    await runGit(absWorktree, ['remote', 'remove', r]);
  }
  const verifyRemotes = (await runGit(absWorktree, ['remote'])).stdout.trim();
  if (verifyRemotes.length > 0) {
    throw new ArbiterError('ERR_WORKER_REMOTE_PRESENT', 403, `Pull-only clone must have 0 remotes, found: ${verifyRemotes}`);
  }
  return { worktreeDir: absWorktree, branchName, baseSha, remotesCount: 0 };
}

/**
 * In-memory or SQLite-backed settlement uniqueness tracker (`task_id UNIQUE`) with atomic reserve + commit/rollback.
 */
export function createMemorySettlementStore() {
  const settled = new Map();
  return {
    has: (taskId) => settled.has(taskId),
    get: (taskId) => settled.get(taskId) || null,
    reserve: (taskId, pendingInfo = {}) => {
      if (settled.has(taskId)) {
        throw new ArbiterError(
          'ERR_DOUBLE_SETTLEMENT_BLOCKED',
          409,
          `Task "${taskId}" already has a reserved or accepted settlement commit.`,
          { taskId, existing: settled.get(taskId) }
        );
      }
      settled.set(taskId, { status: 'RESERVED', ...pendingInfo });
    },
    commit: (taskId, info) => {
      settled.set(taskId, { status: 'COMMITTED', ...info });
    },
    rollback: (taskId) => {
      const cur = settled.get(taskId);
      if (cur?.status === 'RESERVED') {
        settled.delete(taskId);
      }
    },
    record: (taskId, info) => {
      if (settled.has(taskId)) {
        throw new ArbiterError(
          'ERR_DOUBLE_SETTLEMENT_BLOCKED',
          409,
          `Task "${taskId}" already has an accepted settlement commit.`,
          { taskId, existing: settled.get(taskId) }
        );
      }
      settled.set(taskId, { status: 'COMMITTED', ...info });
    },
  };
}

/**
 * Integrates a pull-only worker branch strictly via orchestrator-side fetch, pinned SHA validation across
 * all introduced commits, NUL-delimited mode/path inspection (blocking symlinks 120000 & submodules 160000),
 * pre-merge settlement reservation, and ff-only merge.
 */
export async function integratePullOnlyBranch({
  targetRepo,
  workerWorktree,
  workerBranch,
  expectedTaskId,
  expectedLeaseEpoch,
  writeSet,
  denySet = DEFAULT_DENY_SET,
  settlementStore,
} = {}) {
  if (!targetRepo || !workerWorktree || !workerBranch || !expectedTaskId) {
    throw new ArbiterError('ERR_INVALID_INTEGRATE_ARGS', 400, 'targetRepo, workerWorktree, workerBranch, expectedTaskId are required.');
  }
  if (!Array.isArray(writeSet)) {
    throw new ArbiterError('ERR_INVALID_WRITE_SET', 400, 'writeSet must be an explicit array of allowed path rules.');
  }
  if (settlementStore?.has?.(expectedTaskId)) {
    throw new ArbiterError(
      'ERR_DOUBLE_SETTLEMENT_BLOCKED',
      409,
      `Double settlement rejected for task "${expectedTaskId}".`,
      { taskId: expectedTaskId, previous: settlementStore.get(expectedTaskId) }
    );
  }

  const baseSha = (await runGit(targetRepo, ['rev-parse', 'HEAD'])).stdout.trim();
  const localRef = `refs/arbiter/pulls/${expectedTaskId}`;
  await runGit(targetRepo, ['fetch', workerWorktree, `${workerBranch}:${localRef}`]);

  // Pin exact fetched SHA so mutable refs cannot shift mid-validation
  const pinnedSha = (await runGit(targetRepo, ['rev-parse', `${localRef}^{commit}`])).stdout.trim();

  // Verify every commit in base..pinnedSha carries matching Task-Id and Lease-Epoch trailers
  const revListRes = await runGit(targetRepo, ['rev-list', `${baseSha}..${pinnedSha}`]);
  const commitShas = revListRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (commitShas.length === 0) {
    throw new ArbiterError('ERR_EMPTY_WORKER_DIFF', 400, 'Worker branch has no commits ahead of target HEAD.');
  }
  for (const sha of commitShas) {
    const msgRes = await runGit(targetRepo, ['log', '-1', '--format=%B', sha]);
    const trailers = parseCommitTrailers(msgRes.stdout);
    if (trailers.taskId !== expectedTaskId || trailers.leaseEpoch !== Number(expectedLeaseEpoch)) {
      throw new ArbiterError(
        'ERR_FENCING_TRAILER_MISMATCH',
        409,
        `Rejected commit ${sha.slice(0, 8)} with stale/mismatched trailers (expected ${expectedTaskId}@${expectedLeaseEpoch}, got ${trailers.taskId}@${trailers.leaseEpoch}).`,
        { expectedTaskId, expectedLeaseEpoch, actual: trailers, commitSha: sha }
      );
    }
  }

  // NUL-delimited raw diff inspection (modes + exact unquoted paths, catching renames and symlinks/submodules)
  const rawDiff = await runGit(targetRepo, ['diff', '--raw', '-z', `${baseSha}..${pinnedSha}`]);
  const tokens = rawDiff.stdout.split('\0').filter((x) => x.length > 0);
  const changedFiles = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const hdr = tokens[i];
    if (!hdr.startsWith(':')) continue;
    const parts = hdr.slice(1).trim().split(/\s+/);
    const oldMode = parts[0] || '';
    const newMode = parts[1] || '';
    const status = parts[4] || '';
    const isRenameOrCopy = status.startsWith('R') || status.startsWith('C');
    const pathA = tokens[i + 1] ? normalizeRelPath(tokens[i + 1]) : '';
    const pathB = isRenameOrCopy && tokens[i + 2] ? normalizeRelPath(tokens[i + 2]) : '';
    i += isRenameOrCopy ? 2 : 1;

    if (oldMode === '120000' || newMode === '120000') {
      throw new ArbiterError('ERR_GIT_SYMLINK_MODE_BLOCKED', 403, `Git symlink entry (120000) blocked: "${pathB || pathA}".`, { path: pathB || pathA });
    }
    if (oldMode === '160000' || newMode === '160000') {
      throw new ArbiterError('ERR_GIT_SUBMODULE_BLOCKED', 403, `Git submodule entry (160000) blocked: "${pathB || pathA}".`, { path: pathB || pathA });
    }
    if (pathA) changedFiles.push(pathA);
    if (pathB) changedFiles.push(pathB);
  }

  assertNoForbiddenAiConfigPaths(changedFiles);

  for (const rel of changedFiles) {
    if (Array.isArray(denySet) && denySet.some((rule) => matchesPathRule(rel, rule))) {
      throw new ArbiterError('ERR_DENY_SET_VIOLATION', 403, `Worker modified protected deny_set path "${rel}".`, { path: rel });
    }
    if (!writeSet.some((rule) => matchesPathRule(rel, rule))) {
      throw new ArbiterError('ERR_WRITE_SET_VIOLATION', 403, `Worker escaped write_set by modifying "${rel}".`, { path: rel, writeSet });
    }
  }

  if (settlementStore?.reserve) {
    settlementStore.reserve(expectedTaskId, { commitSha: pinnedSha, leaseEpoch: Number(expectedLeaseEpoch) });
  } else if (settlementStore?.has?.(expectedTaskId)) {
    throw new ArbiterError(
      'ERR_DOUBLE_SETTLEMENT_BLOCKED',
      409,
      `Double settlement rejected for task "${expectedTaskId}".`,
      { taskId: expectedTaskId, previous: settlementStore.get(expectedTaskId) }
    );
  }

  try {
    await runGit(targetRepo, ['merge', '--ff-only', pinnedSha]);
    const newHead = (await runGit(targetRepo, ['rev-parse', 'HEAD'])).stdout.trim();
    const record = {
      taskId: expectedTaskId,
      leaseEpoch: Number(expectedLeaseEpoch),
      commitSha: newHead,
      changedFiles,
      settledAtUtc: new Date().toISOString(),
    };
    if (settlementStore?.commit) settlementStore.commit(expectedTaskId, record);
    else settlementStore?.record?.(expectedTaskId, record);
    return record;
  } catch (mergeErr) {
    settlementStore?.rollback?.(expectedTaskId);
    throw mergeErr;
  }
}
