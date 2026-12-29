import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { readJsonSafe } from './config-store.mjs';
import { resolvePwshExecutable } from './process-supervisor.mjs';
import { redactSecrets } from './redaction.mjs';

const execFileAsync = promisify(execFile);
const ANSI_REGEX = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g');

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_REGEX, '');
}

/**
 * Safely executes scripts/df.ps1 with NO_COLOR=1, shell:false, ANSI stripping, and secret redaction.
 */
export async function runDfCli(roots, args = [], { cwd = '', timeoutMs = 20000, parseJson = true, requireJson = parseJson, backupsDir = '' } = {}) {
  if (!roots?.v2Root) {
    throw new Error('V2_ROOT_NOT_CONFIGURED');
  }
  const dfScript = path.join(roots.v2Root, 'scripts', 'df.ps1');
  const pwsh = resolvePwshExecutable();
  const safeArgs = ['-NoLogo', '-NoProfile', '-File', dfScript, ...args.map((a) => String(a))];
  const effectiveBackupsEnv = String(backupsDir || roots?.backupsDir || '').trim();

  let stdout = '';
  let stderr = '';
  let exitCode = 0;
  let timedOut = false;

  try {
    const res = await execFileAsync(pwsh, safeArgs, {
      cwd: cwd || roots.v2Root,
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        NO_COLOR: '1',
        TERM: 'dumb',
        PYTHONDONTWRITEBYTECODE: '1',
        ...(roots?.dataDir ? { DF_WORKSPACE_ROOTS_PATH: path.join(roots.dataDir, 'workspace-roots.json') } : {}),
        ...(effectiveBackupsEnv ? { DF_BACKUPS_DIR: effectiveBackupsEnv } : {}),
      },
    });
    stdout = res.stdout || '';
    stderr = res.stderr || '';
  } catch (err) {
    stdout = err?.stdout || '';
    stderr = err?.stderr || err?.message || '';
    exitCode = typeof err?.code === 'number' ? err.code : 1;
    timedOut = Boolean(err?.killed && err?.signal === 'SIGTERM') || /timed out/i.test(String(err?.message || ''));
  }

  const cleanOut = redactSecrets(stripAnsi(stdout).trim());
  const cleanErr = redactSecrets(stripAnsi(stderr).trim());

  let data = null;
  if (parseJson && cleanOut) {
    try {
      data = JSON.parse(cleanOut);
    } catch {
      // Sometimes warnings precede JSON; try locating first '{' or '['
      const firstBrace = cleanOut.search(/[{[]/);
      if (firstBrace > 0) {
        try {
          data = JSON.parse(cleanOut.slice(firstBrace));
        } catch {}
      }
    }
  }

  const processOk = exitCode === 0;
  const payloadValid = !parseJson || data !== null;
  const invalidPayload = requireJson && !payloadValid;
  let gateStatus = processOk ? 'invalid_payload' : 'fail';
  if (!invalidPayload) {
    gateStatus = typeof data?.status === 'string'
      ? data.status
      : (typeof data?.overall === 'string' ? data.overall : (processOk ? 'pass' : 'fail'));
  }

  return {
    ok: processOk && !invalidPayload,
    processOk,
    payloadValid,
    gateStatus,
    timedOut,
    exitCode,
    data,
    stdout: cleanOut,
    stderr: cleanErr,
  };
}

async function dirExists(p) {
  if (!p) return false;
  try {
    const st = await fs.stat(p);
    return st.isDirectory();
  } catch {
    return false;
  }
}

async function fileExists(p) {
  if (!p) return false;
  try {
    const st = await fs.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

/**
 * Discovers workspace targets dynamically: V2 main, linked worktrees, Projects/*, Backups/*, and Shared KB.
 */
export async function discoverWorkspaceTargets(roots) {
  const targets = [];

  if (roots?.v2Root && (await dirExists(roots.v2Root))) {
    targets.push({
      id: 'v2:main',
      kind: 'v2_main',
      label: 'Development folder V.2 (main)',
      path: roots.v2Root,
    });

    const wtParent = path.dirname(roots.v2Root);
    if (path.basename(wtParent) === '.worktrees') {
      try {
        const entries = await fs.readdir(wtParent, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name === 'main') continue;
          targets.push({
            id: `v2:wt:${ent.name}`,
            kind: 'v2_worktree',
            label: `V2 Worktree · ${ent.name}`,
            path: path.join(wtParent, ent.name),
          });
        }
      } catch {}
    }
  }

  if (roots?.devFolderRoot) {
    const projectsRoot = path.join(roots.devFolderRoot, 'Projects');
    if (await dirExists(projectsRoot)) {
      try {
        const entries = await fs.readdir(projectsRoot, { withFileTypes: true });
        for (const ent of entries) {
          if (!ent.isDirectory() || ent.name.startsWith('.') || /^_(archive|trash|tmp|temp|backup|backups|old)$/i.test(ent.name)) continue;
          const full = path.join(projectsRoot, ent.name);
          const isHandover = ent.name.startsWith('_handover-');
          const etalon = await readJsonSafe(path.join(full, '.etalon.json'), null);
          targets.push({
            id: `proj:${ent.name}`,
            kind: isHandover ? 'handover_extract' : 'project',
            label: isHandover ? `Handover Copy · ${ent.name}` : `Project · ${ent.name}`,
            name: ent.name,
            path: full,
            tier: etalon?.tier || '',
            riskProfile: etalon?.riskProfile || '',
            profiles: Array.isArray(etalon?.profiles) ? etalon.profiles : [],
          });
        }
      } catch {}
    }
  }

  return targets;
}

export function resolveTargetPathById(targets, targetId, defaultPath = '') {
  if (!targetId) return defaultPath;
  const hit = targets.find((t) => t.id === targetId);
  if (!hit) {
    throw new Error(`UNKNOWN_WORKSPACE_TARGET:${targetId}`);
  }
  return hit.path;
}

export async function inspectBackupsFolder(devFolderRoot, customBackupsDir = '') {
  const backupsDir = customBackupsDir
    ? path.resolve(customBackupsDir)
    : (devFolderRoot ? path.join(devFolderRoot, 'Backups') : '');
  if (!backupsDir) return { backupsDir: '', archives: [], autopilotLastRun: null, hasSigningKeysDir: false };
  if (!(await dirExists(backupsDir))) {
    return { backupsDir, archives: [], autopilotLastRun: null, hasSigningKeysDir: false };
  }

  const autopilotLastRun = await readJsonSafe(path.join(backupsDir, 'autopilot-last-run.json'), null);
  const hasSigningKeysDir = await dirExists(path.join(backupsDir, 'keys'));
  const entries = await fs.readdir(backupsDir, { withFileTypes: true }).catch(() => []);
  const zips = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.zip'));

  const archives = await Promise.all(
    zips.map(async (z) => {
      const full = path.join(backupsDir, z.name);
      const st = await fs.stat(full).catch(() => null);
      const hasSha256 = await fileExists(`${full}.sha256.json`);
      const hasSignature = await fileExists(`${full}.sig.json`);
      return {
        name: z.name,
        sizeBytes: st?.size || 0,
        modifiedUtc: st ? st.mtime.toISOString() : '',
        hasSha256Sidecar: hasSha256,
        hasSignatureSidecar: hasSignature,
      };
    }),
  );
  archives.sort((a, b) => (b.modifiedUtc > a.modifiedUtc ? 1 : -1));

  return {
    backupsDir,
    archives,
    autopilotLastRun,
    hasSigningKeysDir,
  };
}
