import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';

const casPaths = Object.freeze({
  UV_CACHE_DIR: 'uv',
  PNPM_STORE_DIR: 'pnpm',
  CARGO_HOME: 'cargo',
  SCCACHE_DIR: 'sccache',
  GOMODCACHE: 'go',
  NUGET_PACKAGES: 'nuget',
  GRADLE_USER_HOME: 'gradle',
  PUB_CACHE: 'pub',
});

export const SHARED_CAS_ENV_KEYS = Object.freeze(Object.keys(casPaths));

const python = {
  cas: ['UV_CACHE_DIR'],
  targets: { UV_PROJECT_ENVIRONMENT: '.venv' },
  lockfile: 'uv.lock',
};
const rust = {
  cas: ['CARGO_HOME', 'SCCACHE_DIR'],
  targets: { CARGO_TARGET_DIR: '.wt-target/cargo' },
  lockfile: 'Cargo.lock',
};
const compose = { targets: { DOCKER_CONFIG: '.wt-target/docker' } };
const stacks = {
  'ts-web': {
    cas: ['PNPM_STORE_DIR'],
    targets: { npm_config_cache: '.wt-target/npm' },
    lockfile: 'pnpm-lock.yaml',
  },
  'py-api': python,
  'go-service': {
    cas: ['GOMODCACHE'],
    targets: { GOCACHE: '.wt-target/go' },
  },
  'flutter-app': {
    cas: ['GRADLE_USER_HOME', 'PUB_CACHE'],
    targets: { ANDROID_USER_HOME: '.wt-target/android' },
    lockfile: 'pubspec.lock',
    daemonKillArgs: ['--no-daemon'],
    cleanup: ['gradle --stop'],
  },
  'docker-infra': compose,
  'rust-service': rust,
  'dotnet-api': {
    cas: ['NUGET_PACKAGES'],
    targets: {
      DOTNET_CLI_HOME: '.wt-target/dotnet',
      ArtifactsPath: '.wt-target/dotnet/artifacts',
    },
    env: { UseArtifactsOutput: 'true' },
    lockfile: 'packages.lock.json',
    daemonKillArgs: ['/nr:false', '-p:UseSharedCompilation=false'],
    cleanup: ['dotnet build-server shutdown'],
  },
  'py-data': python,
  'db-stack': compose,
  'rust-tauri': rust,
};
let cachedProfiles = null;
let cachedToolsByStack = null;

function loadProfilesData() {
  if (cachedProfiles && cachedToolsByStack) {
    return { profiles: cachedProfiles, toolsByStack: cachedToolsByStack };
  }
  const loaded = JSON.parse(readFileSync(new URL(
    '../../../config/project-profiles.json', import.meta.url,
  ), 'utf8'));
  const map = new Map(loaded.profiles.map(({ id, miseTools }) => [id, miseTools]));
  map.set('rust-tauri', map.get('rust-service'));
  cachedProfiles = loaded;
  cachedToolsByStack = map;
  return { profiles: loaded, toolsByStack: map };
}

export const SUPPORTED_STACKS = new Set(Object.keys(stacks));

const windowsDaemonEnv = {
  PYTHONDONTWRITEBYTECODE: '1',
  CARGO_INCREMENTAL: '0',
  GOWORK: 'off',
  MSBUILD_ARGS: '/nr:false -p:UseSharedCompilation=false',
  GRADLE_OPTS: '-Dorg.gradle.daemon=false',
  ANDROID_GRADLE_NO_DAEMON: '1',
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  CI: 'true',
  VCVARS64_ISOLATED: '1',
};

function blocksIos(platform, target) {
  if (!/^(win32|windows)$/i.test(String(platform || ''))) return false;
  const text = String(target || '');
  if (/\b(ios|iphone|ipad|ipados|watchos|tvos|visionos|darwin)\b/i.test(text)) return true;
  const { profiles } = loadProfilesData();
  return (profiles.unsupportedTargets?.windows || []).some(
    (entry) => entry?.target && new RegExp(`\\b${String(entry.target).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text),
  );
}

function iosBlocked() {
  return { status: 'BLOCKED_ON_WINDOWS', reason: 'APPLE_IOS_REQUIRES_MACOS' };
}

function resolveRoot(value, name) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    throw new Error(name + ' must be a non-empty path without NUL bytes.');
  }
  const segments = value.split(/[\\/]/);
  if (segments.includes('..')) {
    throw new Error(name + ' must not contain path traversal (..).');
  }
  if (process.platform === 'win32') {
    const windowsSegments = value.replace(/^[A-Za-z]:/, '').split(/[\\/]/);
    if (windowsSegments.some((segment) => segment !== '.' && /[:?]|[. ]$/.test(segment))) {
      throw new Error(name + ' contains an ambiguous Windows path segment.');
    }
  }
  return path.resolve(value);
}

function canonicalPath(location) {
  // Resolve existing ancestors so junctions and symlinks cannot hide overlap.
  try {
    lstatSync(location);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return path.join(canonicalPath(path.dirname(location)), path.basename(location));
  }
  return realpathSync.native(location);
}

function isWithin(root, location) {
  const relative = path.relative(root, location);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

function overlaps(first, second) {
  return isWithin(first, second) || isWithin(second, first);
}

export function buildWorktreeStackEnv({ stackId, casRootDir, worktreeDir, platform = process.platform }) {
  const casRoot = resolveRoot(casRootDir, 'casRootDir');
  const worktree = resolveRoot(worktreeDir, 'worktreeDir');
  if (blocksIos(platform, stackId)) return iosBlocked();
  if (!Object.hasOwn(stacks, stackId)) {
    return { status: 'NOT_COVERED', reason: 'UNDECLARED_STACK' };
  }

  const stack = stacks[stackId];
  const realWorktree = canonicalPath(worktree);
  const realCasRoot = canonicalPath(casRoot);
  const casDirs = {};
  for (const key of stack.cas ?? []) {
    const directory = path.resolve(casRoot, casPaths[key]);
    const realDirectory = canonicalPath(directory);
    if (!isStrictlyWithin(realCasRoot, realDirectory)
        || overlaps(worktree, directory) || overlaps(realWorktree, realDirectory)) {
      throw new Error(key + ' must be strictly under casRootDir and separate from worktreeDir.');
    }
    casDirs[key] = directory;
  }

  const targetDirs = {};
  for (const [key, relative] of Object.entries(stack.targets ?? {})) {
    const directory = path.join(worktree, relative);
    if (!isStrictlyWithin(realWorktree, canonicalPath(directory))) {
      throw new Error(key + ' must resolve strictly inside worktreeDir.');
    }
    targetDirs[key] = directory;
  }

  const windows = /^(win32|windows)$/i.test(platform);
  return {
    status: 'READY',
    stackId,
    casDirs,
    targetDirs,
    env: { ...casDirs, ...targetDirs, ...stack.env, ...(windows ? windowsDaemonEnv : {}) },
    daemonKillArgs: windows ? [...(stack.daemonKillArgs ?? [])] : [],
    miseTools: { ...loadProfilesData().toolsByStack.get(stackId) },
  };
}

function isStrictlyWithin(root, location) {
  return path.relative(root, location) !== '' && isWithin(root, location);
}

function versionMatchesExpected(expected, actual) {
  if (typeof actual !== 'string') return false;
  const exp = String(expected || '').trim();
  const act = actual.trim();
  if (!act || !/^\d+(?:\.\d+)*$/.test(act)) return false;
  if (!exp) return true;
  return act === exp || act.startsWith(`${exp}.`) || exp.startsWith(`${act}.`);
}

export function validateStackCompatibility({
  declaredStacks = [],
  detectedStack,
  miseTomlTools = {},
  lockfiles = [],
  projectRoot = null,
  targetPlatform = 'windows',
  targetDevice = '',
} = {}) {
  if (blocksIos(targetPlatform, targetDevice) || blocksIos(targetPlatform, detectedStack)) {
    return iosBlocked();
  }
  const declared = Array.isArray(declaredStacks) ? declaredStacks : [];
  if (typeof detectedStack !== 'string' || !Object.hasOwn(stacks, detectedStack) || !declared.includes(detectedStack)) {
    return { status: 'NOT_COVERED', reason: 'UNDECLARED_OR_UNKNOWN_STACK' };
  }

  const toolsObj = miseTomlTools && typeof miseTomlTools === 'object' ? miseTomlTools : {};
  const expectedMap = loadProfilesData().toolsByStack.get(detectedStack) || {};
  const verifiedTools = Object.keys(expectedMap);
  if (verifiedTools.some((tool) => !Object.hasOwn(toolsObj, tool)
    || !versionMatchesExpected(expectedMap[tool], toolsObj[tool]))) {
    return { status: 'NOT_COVERED', reason: 'MISMATCH_MISE_TOOL' };
  }

  const { lockfile } = stacks[detectedStack];
  const windows = /^(win32|windows)$/i.test(String(targetPlatform || ''));
  const cleanLocks = Array.isArray(lockfiles) ? lockfiles.filter((f) => typeof f === 'string' && f.trim()) : [];
  if (lockfile) {
    const expectedBase = windows ? lockfile.toLowerCase() : lockfile;
    const matched = cleanLocks.some((file) => {
      if (file.split(/[\\/]/).includes('..')) return false;
      if (projectRoot && !isWithin(path.resolve(projectRoot), path.resolve(projectRoot, file))) return false;
      const base = path.win32.basename(file);
      return (windows ? base.toLowerCase() : base) === expectedBase;
    });
    if (!matched) {
      return { status: 'NOT_COVERED', reason: 'MISMATCH_LOCKFILE' };
    }
  }
  return { status: 'PASS', stackId: detectedStack, verifiedTools };
}

export function listDaemonCleanupHints(stackId) {
  return Object.hasOwn(stacks, stackId) ? [...(stacks[stackId].cleanup ?? [])] : [];
}
