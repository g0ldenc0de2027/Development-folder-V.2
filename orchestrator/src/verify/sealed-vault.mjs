import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ArbiterError } from '../ledger/db.mjs';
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

const VALID_SEVERITIES = new Set(['P0', 'P1', 'P2', 'P3']);
const nextBugStatus = new Map([
  ['NEW', 'TRIAGED'],
  ['TRIAGED', 'ASSIGNED'],
  ['ASSIGNED', 'FIXED'],
  ['FIXED', 'VERIFIED_CLOSED']
]);

export class BugOutbox {
  #bugs = new Map();
  #persistFile = null;

  constructor({ persistFile = null } = {}) {
    this.#persistFile = persistFile ? path.resolve(persistFile) : null;
    if (this.#persistFile && fs.existsSync(this.#persistFile)) {
      const saved = JSON.parse(fs.readFileSync(this.#persistFile, 'utf8'));
      for (const b of Array.isArray(saved) ? saved : []) {
        if (b?.id) this.#bugs.set(b.id, b);
      }
    }
  }

  #save() {
    if (!this.#persistFile) return;
    fs.mkdirSync(path.dirname(this.#persistFile), { recursive: true });
    fs.writeFileSync(this.#persistFile, JSON.stringify([...this.#bugs.values()], null, 2), 'utf8');
  }

  createBug({ id = randomUUID(), severity = 'P2', ...fields } = {}) {
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      throw new ArbiterError('ERR_INVALID_BUG_ID', 422, 'Bug ID must be a UUID.');
    }
    const normSeverity = String(severity || '').toUpperCase();
    if (!VALID_SEVERITIES.has(normSeverity)) {
      throw new ArbiterError('ERR_INVALID_BUG_SEVERITY', 422, `Invalid bug severity "${severity}".`);
    }
    id = id.toLowerCase();
    if (this.#bugs.has(id)) {
      throw new ArbiterError('ERR_BUG_ALREADY_EXISTS', 409, 'Bug ID already exists.', { id });
    }
    const bug = { ...fields, id, severity: normSeverity, status: 'NEW', ref: `refs/arbiter/state/ledger/bugs/${id}.json` };
    this.#bugs.set(id, bug);
    this.#save();
    return { ...bug };
  }

  getBug(id) {
    const bug = this.#bugs.get(id);
    return bug ? { ...bug } : undefined;
  }

  transitionBug(id, status, { callerRole, mergeResultSha } = {}) {
    if (status === 'VERIFIED_CLOSED' && (callerRole !== 'verifier'
      || typeof mergeResultSha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(mergeResultSha)
      || /^0+$/.test(mergeResultSha))) {
      throw new ArbiterError('ERR_BUG_CLOSE_REQUIRES_VERIFIER_AND_MERGE_SHA', 403, 'Closing a bug requires a verifier and a valid merge-result SHA.');
    }
    const bug = this.#bugs.get(id);
    if (!bug || nextBugStatus.get(bug.status) !== status || status === undefined) {
      throw new ArbiterError('ERR_INVALID_BUG_TRANSITION', 409, 'Bug status must advance by one step.', { id, status });
    }
    bug.status = status;
    if (status === 'VERIFIED_CLOSED') bug.mergeResultSha = mergeResultSha;
    this.#save();
    return { ...bug };
  }

  isReleaseBlocked() {
    for (const bug of this.#bugs.values()) {
      if (bug.severity === 'P0' && bug.status !== 'VERIFIED_CLOSED') return true;
    }
    return false;
  }
}

export function evaluateL2SecurityAndL3Ui({
  syftSbom = null, trivyFindings = [], playwrightWcagViolations = [], themesChecked = 18, localesChecked = 10
} = {}) {
  const hasSevereFinding = trivyFindings.some((finding) => {
    const severity = finding?.Severity ?? finding?.severity;
    return typeof severity === 'string' && /^(?:critical|high)$/i.test(severity);
  });
  const l2Status = syftSbom && !hasSevereFinding ? 'PASS' : 'FAIL';
  const l3Status = playwrightWcagViolations.length === 0 && themesChecked >= 18 && localesChecked >= 10 ? 'PASS' : 'FAIL';
  return { l2Status, l3Status, releaseAllowed: l2Status === 'PASS' && l3Status === 'PASS' };
}
