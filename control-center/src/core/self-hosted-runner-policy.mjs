/**
 * Pure L1a policy & adaptive CI strategy router for private Actions runners.
 * Zero IO, zero wall-clock reads — inject `nowIso` where timestamps are needed.
 */

const REPO_SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const RUNNER_LABEL_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const DRIVE_ROOT_WIN_RE = /^[A-Za-z]:\\?$/;
const PAID_PLANS = new Set(['pro', 'team', 'enterprise', 'business', 'plus']);

export function validateRunnerRepoSlug(slug) {
  const raw = String(slug ?? '').trim();
  if (!raw || raw.length > 120 || raw.includes('..') || !REPO_SLUG_RE.test(raw)) {
    return { ok: false, code: 'INVALID_REPO_SLUG', normalized: '' };
  }
  return { ok: true, code: 'VALID_REPO_SLUG', normalized: raw };
}

export function validateRunnerLabel(label) {
  const raw = String(label ?? '').trim();
  if (!raw || !RUNNER_LABEL_RE.test(raw)) {
    return { ok: false, code: 'INVALID_RUNNER_LABEL', normalized: '' };
  }
  return { ok: true, code: 'VALID_RUNNER_LABEL', normalized: raw };
}

export function validateIsolatedRunnerDir(dirPath) {
  const raw = String(dirPath ?? '').trim();
  if (!raw || raw.length > 260) {
    return { ok: false, code: 'INVALID_RUNNER_DIR', normalized: '' };
  }
  if (/[\0\r\n]/.test(raw) || /(^|[\\/])\.\.([\\/]|$)/.test(raw)) {
    return { ok: false, code: 'RUNNER_DIR_TRAVERSAL_FORBIDDEN', normalized: '' };
  }
  if (/^(\\\\|\/\/)/.test(raw)) {
    return { ok: false, code: 'RUNNER_DIR_UNC_FORBIDDEN', normalized: '' };
  }
  const isAbsWin = /^[A-Za-z]:[\\/]/.test(raw);
  const isAbsPosix = raw.startsWith('/');
  if (!isAbsWin && !isAbsPosix) {
    return { ok: false, code: 'RUNNER_DIR_RELATIVE_FORBIDDEN', normalized: '' };
  }
  if (raw === '/' || raw === '\\' || DRIVE_ROOT_WIN_RE.test(raw)) {
    return { ok: false, code: 'RUNNER_DIR_ROOT_FORBIDDEN', normalized: '' };
  }
  if (/(^|[\\/])\.git([\\/]|$)/i.test(raw)) {
    return { ok: false, code: 'RUNNER_DIR_INSIDE_GIT_FORBIDDEN', normalized: '' };
  }
  return { ok: true, code: 'ISOLATED_RUNNER_DIR_OK', normalized: raw };
}

export function evaluateSelfHostedRunnerSafety({
  repoSlug,
  isPrivate,
  visibility,
  runnerDir,
  action = 'status',
} = {}) {
  const slugCheck = validateRunnerRepoSlug(repoSlug);
  if (!slugCheck.ok) {
    return {
      allowed: false,
      code: 'INVALID_REPO_SLUG',
      severity: 'high',
      action: String(action || 'status'),
      reason: 'Repository slug must be strictly owner/repo (no traversal or spaces).',
    };
  }
  const vis = String(visibility ?? '').trim().toUpperCase();
  if (isPrivate === false || vis === 'PUBLIC' || vis === 'INTERNAL') {
    return {
      allowed: false,
      code: 'PUBLIC_REPO_SELF_HOSTED_FORBIDDEN',
      severity: 'critical',
      action: String(action || 'status'),
      repoSlug: slugCheck.normalized,
      visibility: vis || 'PUBLIC',
      reason: 'Private Actions runners are strictly forbidden on non-private repositories to prevent untrusted PR code execution; use free hosted cloud CI instead.',
    };
  }
  if (isPrivate !== true || vis !== 'PRIVATE') {
    return {
      allowed: false,
      code: 'REPO_VISIBILITY_UNVERIFIED',
      severity: 'high',
      action: String(action || 'status'),
      repoSlug: slugCheck.normalized,
      visibility: vis || 'UNKNOWN',
      reason: 'Repository visibility could not be verified as PRIVATE; failing closed.',
    };
  }
  if (runnerDir !== undefined && runnerDir !== null && String(runnerDir).trim() !== '') {
    const dirCheck = validateIsolatedRunnerDir(runnerDir);
    if (!dirCheck.ok) {
      return {
        allowed: false,
        code: dirCheck.code,
        severity: 'high',
        action: String(action || 'status'),
        repoSlug: slugCheck.normalized,
        visibility: 'PRIVATE',
        reason: `Runner directory rejected by isolation policy: ${dirCheck.code}.`,
      };
    }
  }
  return {
    allowed: true,
    code: 'PRIVATE_REPO_VERIFIED',
    severity: 'info',
    action: String(action || 'status'),
    repoSlug: slugCheck.normalized,
    visibility: 'PRIVATE',
    reason: 'Private repository verified; on-demand private runner is permitted.',
  };
}

export function resolveCiStrategy({
  repoSlug = '',
  isPrivate,
  visibility,
  githubPlan = 'unknown',
  billingBlocked = false,
  storageBlocked = false,
} = {}) {
  const plan = String(githubPlan ?? 'unknown').trim().toLowerCase() || 'unknown';
  const vis = String(visibility ?? '').trim().toUpperCase();

  if (isPrivate === false || vis === 'PUBLIC' || vis === 'INTERNAL') {
    return {
      repoSlug: String(repoSlug || '').trim(),
      mode: 'cloud-public',
      factoryRunnerMode: 'cloud',
      selfHostedAllowed: false,
      githubPlan: plan,
      visibility: vis || 'PUBLIC',
      reasonCode: 'PUBLIC_FREE_UNLIMITED_CLOUD',
      summary: 'Public repo: unlimited free hosted GitHub Actions; private local runner is strictly forbidden.',
      steps: [
        'Use hosted ubuntu-latest GitHub Actions (free and unlimited for public repos).',
        'Keep local pre-push checks enabled for fast feedback.',
        'Never attach a local runner to a public repository.',
      ],
    };
  }

  if (isPrivate !== true || vis !== 'PRIVATE') {
    return {
      repoSlug: String(repoSlug || '').trim(),
      mode: 'cloud-lean',
      factoryRunnerMode: 'cloud-lean',
      selfHostedAllowed: false,
      githubPlan: plan,
      visibility: vis || 'UNKNOWN',
      reasonCode: 'VISIBILITY_UNVERIFIED_FAIL_CLOSED',
      summary: 'Visibility unverified: failing closed — local runner blocked; use lean cloud CI + local pre-push.',
      steps: [
        'Verify repository visibility via gh repo view --json isPrivate,visibility.',
        'Keep local runners blocked until PRIVATE is explicitly verified.',
        'Use lean cloud CI (ubuntu-latest, skip Draft PRs) and local pre-push.',
      ],
    };
  }

  if (billingBlocked === true || storageBlocked === true || !PAID_PLANS.has(plan)) {
    const reasonCode = billingBlocked === true
      ? 'PRIVATE_BILLING_LIMIT'
      : storageBlocked === true
        ? 'PRIVATE_STORAGE_LIMIT'
        : 'PRIVATE_FREE_QUOTA';
    return {
      repoSlug: String(repoSlug || '').trim(),
      mode: 'hybrid-private',
      factoryRunnerMode: 'hybrid-private',
      selfHostedAllowed: true,
      githubPlan: plan,
      visibility: 'PRIVATE',
      reasonCode,
      summary: 'Private repo on Free/limited quota: use 3-tier hybrid (local pre-push + on-demand local runner + 0 MB GITHUB_STEP_SUMMARY + cloud fallback).',
      steps: [
        'Enable .githooks/pre-push with GIT_* env scrubbing to block broken pushes locally.',
        'Use on-demand local runner (drain mode, 0% idle usage, 0 cloud minutes).',
        'Write receipts to GITHUB_STEP_SUMMARY (0 MB storage) and keep cloud fallback via vars.CI_RUNNER_MODE=cloud.',
      ],
    };
  }

  return {
    repoSlug: String(repoSlug || '').trim(),
    mode: 'cloud-lean',
    factoryRunnerMode: 'cloud-lean',
    selfHostedAllowed: true,
    githubPlan: plan,
    visibility: 'PRIVATE',
    reasonCode: 'PRIVATE_PAID_LEAN_CLOUD',
    summary: 'Private repo with active paid plan & healthy quota: use lean cloud CI (ubuntu-latest 1x, skip draft, npm cache, 0 MB summary) with optional on-demand local runner override.',
    steps: [
      'Run ubuntu-latest (1x multiplier) on non-Draft PRs and push to main.',
      'Use dependency caching and GITHUB_STEP_SUMMARY (0 MB storage).',
      'Optionally switch to on-demand local runner if quotas tighten.',
    ],
  };
}

export function formatRunnerInventory(rawRunners = [], { nowIso = '' } = {}) {
  const list = Array.isArray(rawRunners) ? rawRunners : [];
  const items = list.map((runner) => ({
    id: Number(runner?.id) || 0,
    name: String(runner?.name || ''),
    status: String(runner?.status || 'unknown').toLowerCase(),
    busy: Boolean(runner?.busy),
    os: String(runner?.os || ''),
    labels: Array.isArray(runner?.labels)
      ? runner.labels.map((l) => (typeof l === 'string' ? l : String(l?.name || ''))).filter(Boolean)
      : [],
  }));
  const online = items.filter((r) => r.status === 'online').length;
  const offline = items.filter((r) => r.status === 'offline').length;
  const busy = items.filter((r) => r.busy).length;
  return {
    total: items.length,
    online,
    offline,
    busy,
    checkedAtUtc: String(nowIso || ''),
    items,
  };
}
