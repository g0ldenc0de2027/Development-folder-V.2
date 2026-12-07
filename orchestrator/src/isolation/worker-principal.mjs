import { createHash, timingSafeEqual } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

export const SANDBOX_PROFILES = Object.freeze(['T0', 'T1', 'T2', 'T3']);

const ownerResources = Object.freeze([
  'control-plane', 'DPAPI', '.env', 'owner SQLite DB', 'bare repo', '.git/hooks'
]);

function sameNonEmptyString(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !left.trim() || !right.trim()) {
    return false;
  }

  // Hash fixed-width UTF-16 representations to preserve exact JS string equality.
  const digest = (value) => createHash('sha256').update(value, 'utf16le').digest();
  return timingSafeEqual(digest(left), digest(right));
}

export function evaluateNamedPipeAccess({ ownerSid, callerSid, allowedPids = [], callerPid }) {
  if (!sameNonEmptyString(ownerSid, callerSid)) {
    return { allowed: false, reason: 'PIPE_OWNER_SID_MISMATCH' };
  }
  if (!Number.isSafeInteger(callerPid) || callerPid <= 0
      || !Array.isArray(allowedPids) || !allowedPids.includes(callerPid)) {
    return { allowed: false, reason: 'PIPE_CALLER_PID_NOT_ALLOWED' };
  }
  return { allowed: true, reason: null };
}

export function resolveIsolationProfile({
  profile = 'T2', tier = 'C2', sandboxAvailable = false, backend = 'df_worker',
  pipeOwnerSid = '', callerSid = '', allowedPids = [], callerPid = 0
} = {}) {
  if (!SANDBOX_PROFILES.includes(profile)) {
    throw new Error('UNKNOWN_SANDBOX_PROFILE');
  }
  if (profile === 'T0' && (tier === 'C2' || tier === 'C3')) {
    throw new Error('NDA_REQUIRES_SANDBOX_T1_PLUS');
  }
  if (sandboxAvailable !== true && profile !== 'T0') {
    throw new Error('SANDBOX_UNAVAILABLE_FAIL_CLOSED');
  }
  if (!['df_worker', 'docker_sbx', 'wsl2_locked'].includes(backend)) {
    throw new Error('UNKNOWN_SANDBOX_BACKEND');
  }
  if (profile === 'T0') {
    return { profile, tier, backend: null, sandboxed: false, boundary: null };
  }

  const spec = { profile, tier, backend, sandboxed: true };
  switch (backend) {
    case 'df_worker':
      return {
        ...spec,
        boundary: {
          platform: 'win32',
          principal: { name: 'df_worker', administrator: false },
          ntfs: { deny: ownerResources },
          firewall: { scope: 'per-user', policy: 'allowlist', defaultOutbound: 'deny' },
          namedPipe: {
            ownerSid: pipeOwnerSid,
            requireOwnerSid: true,
            requirePositiveCallerPid: true,
            access: evaluateNamedPipeAccess({
              ownerSid: pipeOwnerSid,
              callerSid,
              allowedPids: Array.isArray(allowedPids) ? allowedPids : [],
              callerPid,
            })
          }
        }
      };
    case 'docker_sbx':
      return {
        ...spec,
        boundary: { runtime: 'docker sbx', isolation: 'WHP microVM', network: 'none', readonlyMounts: true }
      };
    case 'wsl2_locked':
      return {
        ...spec,
        boundary: {
          configPath: '/etc/wsl.conf',
          interop: false,
          automount: false,
          worktreeBind: { mountRestricted: true, source: 'worktree' }
        }
      };
  }
}

function canonicalizeExistingPath(targetPath) {
  const abs = path.resolve(targetPath);
  try {
    lstatSync(abs);
    return realpathSync.native(abs);
  } catch (err) {
    if (err.code !== 'ENOENT') return abs;
    const parent = path.dirname(abs);
    if (parent === abs) return abs;
    return path.join(canonicalizeExistingPath(parent), path.basename(abs));
  }
}

// This policy check combines canonical realpath resolution on existing targets/ancestors with lexical component normalization.
export function checkB2ResourceDeny({ principalProfile, targetPath }) {
  const profile = typeof principalProfile === 'string' ? principalProfile : principalProfile?.profile;
  if (profile === 'T0') {
    return { allowed: true, reason: null };
  }
  if (!['T1', 'T2', 'T3'].includes(profile)) {
    return { allowed: false, reason: 'UNKNOWN_SANDBOX_PROFILE' };
  }
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    return { allowed: false, reason: 'INVALID_TARGET_PATH' };
  }

  const pathsToCheck = [targetPath];
  if (path.isAbsolute(targetPath) || /^[A-Za-z]:/.test(targetPath)) {
    pathsToCheck.push(canonicalizeExistingPath(targetPath));
  }
  for (const candidate of pathsToCheck) {
    const parts = [];
    for (const rawPart of candidate.toLowerCase().split(/[\\/]+/)) {
      const part = rawPart.split(':', 1)[0].trimEnd();
      if (part === '..') {
        parts.pop();
        continue;
      }
      const name = part.replace(/\.+$/, '');
      if (!name) continue;

      if (
        /^(?:dpapi|protect|control[-_ ]?plane|bare[-_ ]?(?:repo(?:sitory)?s?)?)$/.test(name)
        || /^\.env(?:\.|$)/.test(name)
        || /\.sqlite(?:3)?(?:[.-]|$)/.test(name)
        || (name !== '.git' && name.endsWith('.git'))
        || (parts.at(-1) === '.git' && ['hooks', 'objects', 'refs'].includes(name))
      ) {
        return { allowed: false, reason: 'B2_DENY_OWNER_RESOURCE' };
      }
      parts.push(name);
    }
  }
  return { allowed: true, reason: null };
}
