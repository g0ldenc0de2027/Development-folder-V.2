import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArbiterError, openStrictSqliteDb, withImmediateTx } from '../ledger/db.mjs';
import { hardenNtfsDaclSync } from '../runtime/ntfs-acl.mjs';
import { scanWeakTestsAst, verifyRedFirstCheck } from './red-first-and-mutation.mjs';

export const FIVE_ORACLE_STATES = Object.freeze(['PASS', 'FAIL', 'SKIP', 'NOT_COVERED', 'NOT_APPLICABLE']);

const testFile = /(?:^|\/)(?:__tests__|tests?|specs?)\/|(?:^|\/)(?:test_[^/]+|[^/]+[._-](?:test|spec)|[^/]+Test)\.[^/]+$/i;
const runnerConfig = /(?:^|\/)(?:\.?mocharc|vitest|jest|playwright|pytest|phpunit|cypress)(?:\.[^/]+)?$/i;
const qualityConfig = /(?:^|\/)(?:tsconfig[^/]*\.json|eslint\.config\.[^/]+|\.eslintrc[^/]*|\.prettierrc[^/]*)$/i;
export const ProtectedConfigPattern = new RegExp(
  [testFile, runnerConfig, qualityConfig].map((pattern) => pattern.source).join('|'),
  'i'
);

function resolveInside(root, candidate) {
  const absolute = path.resolve(root, candidate);
  const relative = path.relative(root, absolute);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new ArbiterError('ERR_PROTECTED_PATH_OUTSIDE_ROOT', 403, 'Protected path must name a file inside the root.', { candidate });
  }
  return absolute;
}

function readProtectedBytes(root, relPath) {
  const candidate = resolveInside(root, relPath);
  const resolved = fs.realpathSync(candidate);
  resolveInside(root, resolved);
  const fd = fs.openSync(resolved, fs.constants.O_RDONLY);
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new ArbiterError('ERR_PROTECTED_PATH_NOT_FILE', 422, 'Protected path must name a regular file.', { relPath });
    }
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function hashPreRunProtectedFiles(rootDir, candidateRelPaths = [], gitignorePaths = []) {
  const root = fs.realpathSync(path.resolve(rootDir));
  const hashes = [];
  const blindSpots = [];
  const normalize = (candidate) => path.relative(root, resolveInside(root, candidate.replaceAll('\\', '/'))).split(path.sep).join('/');
  const ignored = new Set(gitignorePaths.map(normalize));
  const candidates = new Set([...candidateRelPaths.map(normalize), ...ignored]);
  const markBlindSpot = (relPath, reason) => blindSpots.push({ relPath, status: 'NOT_COVERED', reason });

  for (const relPath of candidates) {
    const basename = path.posix.basename(relPath);
    if (ignored.has(relPath)) {
      markBlindSpot(relPath, 'GITIGNORED_PATH');
      continue;
    }
    if (basename === 'pyproject.toml') {
      markBlindSpot(relPath, 'SHARED_PYPROJECT_CONFIG');
      continue;
    }
    const protectedFile = ProtectedConfigPattern.test(relPath);
    const rustFile = basename.endsWith('.rs');
    if (!protectedFile && !rustFile) continue;

    const bytes = readProtectedBytes(root, relPath);
    if (rustFile && /#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/.test(bytes.toString('utf8'))) {
      markBlindSpot(relPath, 'INLINE_RUST_TEST');
      continue;
    }
    if (protectedFile) {
      const category = runnerConfig.test(basename) ? 'runner-config'
        : qualityConfig.test(basename) ? 'quality-config'
          : 'test';
      hashes.push({ relPath, sha256: sha256(bytes), bytes: bytes.length, category });
    }
  }
  return { hashes, blindSpots };
}

export function verifyProtectedHashesUnchanged(rootDir, baselineHashes = []) {
  for (const { relPath, sha256: expected } of baselineHashes) {
    let actual;
    try {
      const root = fs.realpathSync(path.resolve(rootDir));
      actual = sha256(readProtectedBytes(root, relPath));
    } catch {
      // A missing or unreadable protected file cannot satisfy the baseline.
    }
    if (actual !== expected || actual === undefined) {
      throw new ArbiterError('ERR_PROTECTED_TEST_OR_CONFIG_TAMPERED', 403, 'Protected test or config changed or is unavailable.', { relPath });
    }
  }
}

export function evaluateFiveStateOracleResult({
  passedCount = 0, failedCount = 0, skippedCount = 0, notCoveredCount = 0, notApplicable = false
} = {}) {
  const counts = [passedCount, failedCount, skippedCount, notCoveredCount];
  if (counts.some((n) => !Number.isInteger(n) || n < 0)) {
    return { status: 'NOT_COVERED', reason: 'INVALID_ORACLE_COUNTS' };
  }
  if (failedCount > 0) return { status: 'FAIL' };
  if (skippedCount > 0) return { status: 'FAIL', reason: 'SKIP_IS_NOT_PASS' };
  if (notCoveredCount > 0) return { status: 'NOT_COVERED' };
  if (notApplicable) return { status: 'NOT_APPLICABLE' };
  return { status: passedCount > 0 ? 'PASS' : 'NOT_COVERED' };
}

export function intakeProposedTest({
  testPath,
  sourceCode,
  baseRunPassed,
  headRunPassed,
  baseFailedAssertion = true,
  reviewerApproved = false,
} = {}) {
  if (typeof testPath !== 'string' || !/^tests\/proposed\/T-\d+\/.+/.test(testPath)
    || /[\\:\u0000]/.test(testPath) || testPath.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new ArbiterError('ERR_INVALID_PROPOSED_TEST_PATH', 422, 'Test must be inside tests/proposed/T-NNN/.');
  }
  if (typeof sourceCode !== 'string' || !sourceCode.trim()) {
    throw new ArbiterError('ERR_WEAK_TEST_DETECTED', 422, 'Proposed test must contain source code.');
  }
  scanWeakTestsAst(sourceCode, { throwOnViolation: true });
  verifyRedFirstCheck({ testId: testPath, baseRunPassed, headRunPassed, baseFailedAssertion });
  if (reviewerApproved !== true) {
    throw new ArbiterError('ERR_PROPOSED_TEST_REVIEW_REQUIRED', 403, 'Proposed test requires reviewer approval.');
  }
  const sourceSha256 = sha256(Buffer.from(sourceCode, 'utf8'));
  return { accepted: true, status: 'ADMITTED_TO_VAULT', sourceSha256 };
}

const BUG_OUTBOX_LOCK_TIMEOUT_MS = 30_000;
const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const bugIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const nextBugStatus = new Map([
  ['NEW', 'TRIAGED'],
  ['TRIAGED', 'ASSIGNED'],
  ['ASSIGNED', 'FIXED'],
  ['FIXED', 'VERIFIED_CLOSED']
]);

function normalizeBugId(id) {
  if (typeof id !== 'string' || !bugIdPattern.test(id)) {
    throw new ArbiterError('ERR_INVALID_BUG_ID', 422, 'Bug ID must be a UUID.');
  }
  return id.toLowerCase();
}

function readBugSnapshot(file) {
  let json;
  try {
    json = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }

  const invalid = () => new ArbiterError('ERR_BUG_OUTBOX_INVALID', 500, 'The persisted bug registry is invalid.');
  let records;
  try {
    records = JSON.parse(json);
  } catch {
    throw invalid();
  }
  if (!Array.isArray(records)) throw invalid();
  const bugs = new Map();
  for (const bug of records) {
    const normId = (typeof bug?.id === 'string' && bugIdPattern.test(bug.id)) ? bug.id.toLowerCase() : '';
    if (!normId || bugs.has(normId)
      || !VALID_SEVERITIES.has(bug.severity)
      || (!nextBugStatus.has(bug.status) && bug.status !== 'VERIFIED_CLOSED')) {
      throw invalid();
    }
    bugs.set(normId, bug.id === normId ? bug : { ...bug, id: normId });
  }
  return bugs;
}

const BUG_RENAME_DELAYS_MS = [20, 40, 80];

function publishBugSnapshot(staging, file) {
  // Only retry the same rename, still under the writer lock. Never reapply the mutation.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(staging, file);
      return;
    } catch (error) {
      if (process.platform !== 'win32' || error?.syscall !== 'rename'
        || (error.code !== 'EPERM' && error.code !== 'EBUSY')
        || attempt >= BUG_RENAME_DELAYS_MS.length || !fs.existsSync(staging)) {
        throw error;
      }
      // BugOutbox is synchronous; wait without spinning or yielding the transaction.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, BUG_RENAME_DELAYS_MS[attempt]);
    }
  }
}

function writeBugSnapshot(file, bugs, staging = null) {
  const json = JSON.stringify([...bugs.values()], null, 2);
  let targetStaging = staging;
  if (!targetStaging) {
    targetStaging = `${file}.${randomUUID()}.tmp`;
    const initFd = fs.openSync(targetStaging, 'wx', 0o600);
    fs.closeSync(initFd);
    hardenNtfsDaclSync(targetStaging, { fresh: true });
  }
  try {
    const descriptor = fs.openSync(targetStaging, 'r+');
    try {
      fs.writeFileSync(descriptor, json, 'utf8');
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    publishBugSnapshot(targetStaging, file);
  } catch (error) {
    try {
      fs.rmSync(targetStaging, { force: true });
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Bug registry publication and staged file cleanup failed.');
    }
    throw error;
  }
}

export class BugOutbox {
  #bugs = new Map();
  #persistFile = null;
  #lockTimeoutMs = BUG_OUTBOX_LOCK_TIMEOUT_MS;
  #lockTableInitialized = false;

  constructor({ persistFile = null, lockTimeoutMs = BUG_OUTBOX_LOCK_TIMEOUT_MS } = {}) {
    this.#persistFile = persistFile ? path.resolve(persistFile) : null;
    const rawTimeout = Number(lockTimeoutMs);
    this.#lockTimeoutMs = Number.isFinite(rawTimeout)
      ? Math.max(100, Math.min(60_000, Math.trunc(rawTimeout)))
      : BUG_OUTBOX_LOCK_TIMEOUT_MS;
    if (this.#persistFile) readBugSnapshot(this.#persistFile);
  }

  #mutate(change) {
    if (!this.#persistFile) return change(this.#bugs);
    fs.mkdirSync(path.dirname(this.#persistFile), { recursive: true });
    // Pre-create and NTFS-DACL-harden the empty staging file outside the SQLite writer lock
    // so concurrent writers pipeline icacls calls while sensitive JSON is never written unprotected.
    const staging = `${this.#persistFile}.${randomUUID()}.tmp`;
    const initFd = fs.openSync(staging, 'wx', 0o600);
    fs.closeSync(initFd);
    let published = false;
    try {
      hardenNtfsDaclSync(staging, { fresh: true });
      // The adjacent SQLite file carries only the writer lock. The JSON remains the backup and read format.
      const lockFile = `${this.#persistFile}.lock.sqlite`;
      const lockExisted = fs.existsSync(lockFile);
      const lock = openStrictSqliteDb(lockFile, { requireForeignKeys: false });
      try {
        // Persistent snapshots are flushed before publication, so sustained writers can wait several seconds.
        lock.exec(`PRAGMA busy_timeout = ${this.#lockTimeoutMs};`);
        if (!lockExisted || !this.#lockTableInitialized) {
          // Initialize even a legacy zero-byte sidecar before the first snapshot read.
          // SQLite owns the file lock; the table never stores application data.
          lock.exec('CREATE TABLE IF NOT EXISTS publication_lock (id INTEGER PRIMARY KEY)');
          this.#lockTableInitialized = true;
        }
        return withImmediateTx(lock, () => {
          const bugs = readBugSnapshot(this.#persistFile);
          const result = change(bugs);
          writeBugSnapshot(this.#persistFile, bugs, staging);
          published = true;
          return result;
        });
      } finally {
        lock.close();
      }
    } finally {
      if (!published) {
        try { fs.rmSync(staging, { force: true }); } catch {}
      }
    }
  }

  createBug({ id = randomUUID(), severity = 'P2', ...fields } = {}) {
    id = normalizeBugId(id);
    const normSeverity = String(severity || '').toUpperCase();
    if (!VALID_SEVERITIES.has(normSeverity)) {
      throw new ArbiterError('ERR_INVALID_BUG_SEVERITY', 422, `Invalid bug severity "${severity}".`);
    }
    return this.#mutate((bugs) => {
      if (bugs.has(id)) {
        throw new ArbiterError('ERR_BUG_ALREADY_EXISTS', 409, 'Bug ID already exists.', { id });
      }
      const bug = { ...fields, id, severity: normSeverity, status: 'NEW', ref: `refs/arbiter/state/ledger/bugs/${id}.json` };
      bugs.set(id, bug);
      return { ...bug };
    });
  }

  getBug(id) {
    if (typeof id !== 'string' || !bugIdPattern.test(id)) return undefined;
    const bugs = this.#persistFile ? readBugSnapshot(this.#persistFile) : this.#bugs;
    const bug = bugs.get(id.toLowerCase());
    return bug ? { ...bug } : undefined;
  }

  transitionBug(id, status, { callerRole, mergeResultSha } = {}) {
    const normId = (typeof id === 'string' && bugIdPattern.test(id)) ? id.toLowerCase() : id;
    if (status === 'VERIFIED_CLOSED' && (callerRole !== 'verifier'
      || typeof mergeResultSha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(mergeResultSha)
      || /^0+$/.test(mergeResultSha))) {
      throw new ArbiterError('ERR_BUG_CLOSE_REQUIRES_VERIFIER_AND_MERGE_SHA', 403, 'Closing a bug requires a verifier and a valid merge-result SHA.');
    }
    return this.#mutate((bugs) => {
      const bug = bugs.get(normId);
      if (!bug || nextBugStatus.get(bug.status) !== status || status === undefined) {
        throw new ArbiterError('ERR_INVALID_BUG_TRANSITION', 409, 'Bug status must advance by one step.', { id: normId, status });
      }
      bug.status = status;
      if (status === 'VERIFIED_CLOSED') bug.mergeResultSha = mergeResultSha;
      return { ...bug };
    });
  }

  isReleaseBlocked() {
    const bugs = this.#persistFile ? readBugSnapshot(this.#persistFile) : this.#bugs;
    for (const bug of bugs.values()) {
      if (bug.severity !== 'P0') continue;
      const validSha = typeof bug.mergeResultSha === 'string'
        && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(bug.mergeResultSha)
        && !/^0+$/.test(bug.mergeResultSha);
      if (bug.status !== 'VERIFIED_CLOSED' || !validSha) return true;
    }
    return false;
  }
}

export function evaluateL2SecurityAndL3Ui({
  syftSbom = null,
  trivyFindings = null,
  playwrightWcagViolations = null,
  themesChecked = null,
  localesChecked = null
} = {}) {
  const hasValidSbom = Boolean(
    syftSbom &&
    typeof syftSbom === 'object' &&
    (
      (Array.isArray(syftSbom.components) && syftSbom.components.length > 0) ||
      (Array.isArray(syftSbom.artifacts) && syftSbom.artifacts.length > 0) ||
      (Array.isArray(syftSbom.packages) && syftSbom.packages.length > 0)
    )
  );
  const hasTrivyList = Array.isArray(trivyFindings);
  const hasSevereFinding = hasTrivyList && trivyFindings.some((finding) => {
    const severity = finding?.Severity ?? finding?.severity;
    return typeof severity === 'string' && /^(?:critical|high)$/i.test(severity);
  });
  let l2Status;
  if (hasSevereFinding) {
    l2Status = 'FAIL';
  } else if (!hasValidSbom || !hasTrivyList) {
    l2Status = 'NOT_RUN';
  } else {
    l2Status = 'PASS';
  }

  let l3Status;
  if (!Array.isArray(playwrightWcagViolations) || !Number.isInteger(themesChecked) || !Number.isInteger(localesChecked)) {
    l3Status = 'NOT_RUN';
  } else if (playwrightWcagViolations.length === 0 && themesChecked >= 18 && localesChecked >= 10) {
    l3Status = 'PASS';
  } else {
    l3Status = 'FAIL';
  }

  return { l2Status, l3Status, releaseAllowed: l2Status === 'PASS' && l3Status === 'PASS' };
}
