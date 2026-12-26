import crypto from 'node:crypto';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Shared Git worktree guard (adopted from MIT spannercg `src/sync/worktree.ts`).
 * Prevents silent cross-worktree index/spec/KB staleness by comparing
 * `--show-toplevel` vs `--git-common-dir` using an isolated GIT_* environment.
 */
export function cleanGitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase().startsWith('GIT_')) delete env[key];
  }
  env.GCM_INTERACTIVE = 'never';
  env.LC_ALL = 'C';
  return env;
}

function sha256FileSafe(filePath) {
  try {
    const data = fsSync.readFileSync(filePath);
    return crypto.createHash('sha256').update(data).digest('hex');
  } catch {
    return '';
  }
}

function detectGitDirKind(toplevel) {
  const dotGit = path.join(toplevel, '.git');
  try {
    const st = fsSync.lstatSync(dotGit);
    if (st.isDirectory()) return { isSubmodule: false, isWorktreePointer: false };
    if (st.isFile()) {
      const raw = fsSync.readFileSync(dotGit, 'utf8');
      const m = /^gitdir:\s*(.+)$/mi.exec(raw);
      const gitDir = m ? m[1].trim().replace(/\\/g, '/').toLowerCase() : '';
      if (gitDir.includes('/modules/')) return { isSubmodule: true, isWorktreePointer: false };
      if (gitDir.includes('/worktrees/')) return { isSubmodule: false, isWorktreePointer: true };
    }
  } catch {
    // ignore missing or unreadable .git marker
  }
  return { isSubmodule: false, isWorktreePointer: false };
}

export function inspectGitWorktreeState(projectDir, { checkRelPaths = ['spec/SPEC.md'] } = {}) {
  const base = {
    checked: false,
    inGitRepo: false,
    isLinkedWorktree: false,
    isSubmodule: false,
    toplevel: '',
    commonDir: '',
    branch: '',
    headSha: '',
    mismatch: false,
    diverged: false,
    missingPaths: [],
    divergedPaths: [],
    warning: '',
  };
  if (!projectDir || !fsSync.existsSync(projectDir)) return base;

  const runGit = (args) => execFileSync('git', ['-C', projectDir, ...args], {
    env: cleanGitEnv(),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    windowsHide: true,
    timeout: 5000,
  }).trim();

  try {
    const toplevel = runGit(['rev-parse', '--show-toplevel']);
    const commonRaw = runGit(['rev-parse', '--git-common-dir']);
    const commonDir = path.isAbsolute(commonRaw) ? path.resolve(commonRaw) : path.resolve(projectDir, commonRaw);
    let branch;
    try { branch = runGit(['symbolic-ref', '--quiet', '--short', 'HEAD']) || 'DETACHED'; } catch { branch = 'DETACHED'; }
    const headSha = runGit(['rev-parse', '--short', 'HEAD']);
    const norm = (p) => path.resolve(p).replace(/\\/g, '/').toLowerCase();
    const expectedCommon = norm(path.join(toplevel, '.git'));
    const kind = detectGitDirKind(toplevel);
    const isLinkedWorktree = !kind.isSubmodule && (norm(commonDir) !== expectedCommon || kind.isWorktreePointer);

    const missingPaths = [];
    const divergedPaths = [];
    if (isLinkedWorktree) {
      const wtParent = path.dirname(toplevel);
      const mainCandidate = path.join(wtParent, 'main');
      const siblingMain = fsSync.existsSync(mainCandidate) ? mainCandidate : '';
      const rootMain = siblingMain || (norm(commonDir).endsWith('/.git') ? path.dirname(commonDir) : '');
      if (rootMain && norm(rootMain) !== norm(toplevel)) {
        for (const rel of (Array.isArray(checkRelPaths) ? checkRelPaths : [])) {
          const cleanRel = String(rel || '').replace(/^[/\\]+/, '');
          if (!cleanRel || cleanRel.includes('..')) continue;
          const localFile = path.join(toplevel, cleanRel);
          const mainFile = path.join(rootMain, cleanRel);
          const localExists = fsSync.existsSync(localFile);
          const mainExists = fsSync.existsSync(mainFile);
          if (!localExists && mainExists) {
            missingPaths.push(cleanRel.replace(/\\/g, '/'));
          } else if (localExists && mainExists) {
            const localHash = sha256FileSafe(localFile);
            const mainHash = sha256FileSafe(mainFile);
            if (localHash && mainHash && localHash !== mainHash) {
              divergedPaths.push(cleanRel.replace(/\\/g, '/'));
            }
          }
        }
      }
    }

    const mismatch = missingPaths.length > 0;
    const diverged = divergedPaths.length > 0;
    let warning = '';
    if (mismatch) {
      warning = `Linked worktree (${branch}): отсутствует локально [${missingPaths.join(', ')}], но найдено в main — индекс main НЕ подмешивается автоматически.`;
    } else if (diverged) {
      warning = `Linked worktree (${branch}): файлы [${divergedPaths.join(', ')}] отличаются от main.`;
    }

    return {
      checked: true,
      inGitRepo: true,
      isLinkedWorktree,
      isSubmodule: kind.isSubmodule,
      toplevel,
      commonDir,
      branch,
      headSha,
      mismatch,
      diverged,
      missingPaths,
      divergedPaths,
      warning,
    };
  } catch {
    return { ...base, checked: true };
  }
}
