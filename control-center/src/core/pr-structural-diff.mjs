import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { readCodeGraphEdgesReadOnly } from './improvement-journal-store.mjs';
import { computeDelimiterAwareStructuralDiff } from './structural-ast-diff.mjs';

const execFileAsync = promisify(execFile);

const EXT_TO_LANG = Object.freeze({
  '.mjs': 'js',
  '.js': 'js',
  '.cjs': 'js',
  '.jsx': 'js',
  '.ts': 'ts',
  '.tsx': 'ts',
  '.py': 'py',
  '.rs': 'rust',
  '.go': 'go',
  '.json': 'json',
});

export function detectLanguageFromPath(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  return Object.hasOwn(EXT_TO_LANG, ext) ? EXT_TO_LANG[ext] : null;
}

function normalizeRelPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/^\.\/+/, '');
}

/**
 * Computes reverse-dependency blast radius via BFS over code-graph edges (`fromFile` imports `toFile`).
 */
export function computeBlastRadius(changedFiles = [], edges = [], { maxHops = 2, maxFiles = 50 } = {}) {
  const reverse = new Map();
  for (const edge of Array.isArray(edges) ? edges : []) {
    const from = normalizeRelPath(edge?.fromFile);
    const to = normalizeRelPath(edge?.toFile);
    if (!from || !to || from === to) continue;
    let list = reverse.get(to);
    if (!list) {
      list = [];
      reverse.set(to, list);
    }
    list.push(from);
  }

  const seeds = new Set();
  const visited = new Set();
  const queue = [];
  for (const raw of Array.isArray(changedFiles) ? changedFiles : []) {
    const rel = normalizeRelPath(raw);
    if (!rel || seeds.has(rel)) continue;
    seeds.add(rel);
    visited.add(rel);
    queue.push({ file: rel, hop: 0 });
  }

  const impacted = [];
  const capHops = Math.max(1, Math.min(5, Math.floor(Number(maxHops) || 2)));
  const capFiles = Math.max(1, Math.min(200, Math.floor(Number(maxFiles) || 50)));

  while (queue.length > 0 && impacted.length < capFiles) {
    const cur = queue.shift();
    if (cur.hop >= capHops) continue;
    const dependents = reverse.get(cur.file) || [];
    for (const dep of dependents) {
      if (visited.has(dep)) continue;
      visited.add(dep);
      impacted.push(dep);
      if (impacted.length >= capFiles) break;
      queue.push({ file: dep, hop: cur.hop + 1 });
    }
  }

  return impacted.sort();
}

function buildCleanGitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/^GIT_(?:DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|PREFIX|CEILING_DIRECTORIES|CONFIG(?:_COUNT|_KEY_\d+|_VALUE_\d+|_PARAMETERS)?)$/i.test(k)) {
      continue;
    }
    env[k] = v;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

async function runGit(repoRoot, args, { timeoutMs = 4000, maxBuffer = 2 * 1024 * 1024 } = {}) {
  const { stdout } = await execFileAsync('git', args, {
    cwd: repoRoot,
    env: buildCleanGitEnv(),
    shell: false,
    timeout: timeoutMs,
    maxBuffer,
    windowsHide: true,
    encoding: 'utf8',
  });
  return String(stdout || '');
}

function parseNameStatusOutput(text) {
  const files = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    const code = String(parts[0] || '').trim().charAt(0) || 'M';
    if ((code === 'R' || code === 'C') && parts.length >= 3) {
      files.push({
        status: code,
        oldPath: normalizeRelPath(parts[1]),
        relPath: normalizeRelPath(parts[2]),
      });
    } else if (parts[1]) {
      files.push({
        status: code,
        oldPath: normalizeRelPath(parts[1]),
        relPath: normalizeRelPath(parts[1]),
      });
    }
  }
  return files;
}

function readCodeGraphFreshness(repoRoot) {
  const graphPath = path.join(repoRoot, '.index', 'code-graph.sqlite');
  try {
    const st = fs.statSync(graphPath);
    if (!st.isFile()) return { available: false, ageHours: null, stale: true, edges: [] };
    const ageHours = Math.round(((Date.now() - st.mtimeMs) / 3_600_000) * 10) / 10;
    const edges = readCodeGraphEdgesReadOnly(repoRoot, '.index/code-graph.sqlite', { limit: 4000 });
    return { available: true, ageHours, stale: ageHours > 24, edges };
  } catch {
    return { available: false, ageHours: null, stale: true, edges: [] };
  }
}

/**
 * Performs real delimiter-aware structural diff over a repository's git diff
 * (explicit refs, working tree vs HEAD, or latest commit HEAD~1..HEAD) plus
 * reverse-dependency blast radius from `.index/code-graph.sqlite`.
 */
export async function analyzeRepoStructuralDiff({
  repoRoot = '',
  baseRef = '',
  headRef = '',
  maxFiles = 12,
  maxFileBytes = 131_072,
  timeoutMs = 4_000,
} = {}) {
  const root = repoRoot ? path.resolve(String(repoRoot)) : '';
  if (!root || !fs.existsSync(root)) {
    return {
      available: false,
      mode: 'git_unavailable',
      reason: 'REPO_ROOT_MISSING',
      filesAnalyzed: 0,
      semanticChangesCount: 0,
      formattingOnlyCount: 0,
      delimiterBoundaryShifts: 0,
      blastRadiusCount: 0,
      blastRadiusFiles: [],
      codeGraphAvailable: false,
      codeGraphAgeHours: null,
      codeGraphStale: true,
      files: [],
    };
  }

  let effectiveBase = String(baseRef || '').trim();
  let effectiveHead = String(headRef || '').trim();
  let mode = 'explicit_ref_diff';
  let changed = [];

  try {
    await runGit(root, ['rev-parse', '--is-inside-work-tree'], { timeoutMs });
  } catch {
    return {
      available: false,
      mode: 'git_unavailable',
      reason: 'NOT_A_GIT_REPOSITORY',
      filesAnalyzed: 0,
      semanticChangesCount: 0,
      formattingOnlyCount: 0,
      delimiterBoundaryShifts: 0,
      blastRadiusCount: 0,
      blastRadiusFiles: [],
      codeGraphAvailable: false,
      codeGraphAgeHours: null,
      codeGraphStale: true,
      files: [],
    };
  }

  try {
    if (effectiveBase && effectiveHead) {
      const mergeBase = (await runGit(root, ['merge-base', effectiveBase, effectiveHead], { timeoutMs })).trim();
      const out = await runGit(root, ['diff', '--name-status', `${effectiveBase}...${effectiveHead}`], { timeoutMs });
      changed = parseNameStatusOutput(out);
      if (mergeBase) effectiveBase = mergeBase;
    } else {
      const wtOut = await runGit(root, ['diff', '--name-status', 'HEAD'], { timeoutMs });
      changed = parseNameStatusOutput(wtOut);
      if (changed.length > 0) {
        mode = 'working_tree_diff';
        effectiveBase = 'HEAD';
        effectiveHead = 'WORKTREE';
      } else {
        mode = 'last_commit_diff';
        effectiveBase = 'HEAD~1';
        effectiveHead = 'HEAD';
        const lastOut = await runGit(root, ['diff', '--name-status', 'HEAD~1', 'HEAD'], { timeoutMs }).catch(() => '');
        changed = parseNameStatusOutput(lastOut);
      }
    }
  } catch (err) {
    return {
      available: false,
      mode: 'git_diff_error',
      reason: String(err?.message || err).slice(0, 160),
      filesAnalyzed: 0,
      semanticChangesCount: 0,
      formattingOnlyCount: 0,
      delimiterBoundaryShifts: 0,
      blastRadiusCount: 0,
      blastRadiusFiles: [],
      codeGraphAvailable: false,
      codeGraphAgeHours: null,
      codeGraphStale: true,
      files: [],
    };
  }

  const supported = changed.filter((f) => detectLanguageFromPath(f.relPath) !== null);
  const sample = supported.slice(0, Math.max(1, Math.min(30, Number(maxFiles) || 12)));
  const results = [];
  let semanticChangesCount = 0;
  let formattingOnlyCount = 0;
  let delimiterBoundaryShifts = 0;

  for (const item of sample) {
    const lang = detectLanguageFromPath(item.relPath);
    let before = '';
    let after = '';
    let readError = '';
    if (item.status !== 'A') {
      try {
        before = await runGit(root, ['show', `${effectiveBase}:${item.oldPath || item.relPath}`], {
          timeoutMs,
          maxBuffer: maxFileBytes * 2,
        });
      } catch (err) {
        readError = String(err?.code || err?.message || 'GIT_SHOW_BEFORE_FAILED').slice(0, 80);
      }
    }
    if (!readError && item.status !== 'D') {
      if (effectiveHead === 'WORKTREE') {
        const abs = path.resolve(root, item.relPath);
        try {
          const st = fs.statSync(abs);
          if (st.isFile() && st.size <= maxFileBytes) {
            after = fs.readFileSync(abs, 'utf8');
          } else if (st.isFile()) {
            readError = 'FILE_EXCEEDS_MAX_BYTES';
          }
        } catch (err) {
          readError = String(err?.code || 'WORKTREE_READ_FAILED').slice(0, 80);
        }
      } else {
        try {
          after = await runGit(root, ['show', `${effectiveHead}:${item.relPath}`], {
            timeoutMs,
            maxBuffer: maxFileBytes * 2,
          });
        } catch (err) {
          readError = String(err?.code || err?.message || 'GIT_SHOW_AFTER_FAILED').slice(0, 80);
        }
      }
    }

    if (readError || Buffer.byteLength(before, 'utf8') > maxFileBytes || Buffer.byteLength(after, 'utf8') > maxFileBytes) {
      results.push({
        file: item.relPath,
        status: item.status,
        lang,
        skipped: true,
        reason: readError || 'FILE_EXCEEDS_MAX_BYTES',
      });
      continue;
    }

    const diff = computeDelimiterAwareStructuralDiff(before, after, { lang });
    if (diff.semanticallyEqual) {
      formattingOnlyCount += 1;
    } else {
      semanticChangesCount += 1;
    }
    delimiterBoundaryShifts += Number(diff.delimiterBoundaryShifts || 0);
    results.push({
      file: item.relPath,
      status: item.status,
      lang,
      mode: diff.mode,
      semanticallyEqual: Boolean(diff.semanticallyEqual),
      delimiterBoundaryShifts: Number(diff.delimiterBoundaryShifts || 0),
      novelLhsCount: Array.isArray(diff.novelLhs) ? diff.novelLhs.length : 0,
      novelRhsCount: Array.isArray(diff.novelRhs) ? diff.novelRhs.length : 0,
    });
  }

  const graph = readCodeGraphFreshness(root);
  const blastRadiusFiles = computeBlastRadius(
    changed.map((f) => f.relPath),
    graph.edges,
    { maxHops: 2, maxFiles: 40 },
  );

  return {
    available: true,
    mode,
    baseRef: effectiveBase,
    headRef: effectiveHead,
    changedFilesTotal: changed.length,
    supportedFilesTotal: supported.length,
    truncated: supported.length > sample.length,
    filesAnalyzed: results.length,
    semanticChangesCount,
    formattingOnlyCount,
    delimiterBoundaryShifts,
    blastRadiusCount: blastRadiusFiles.length,
    blastRadiusFiles,
    codeGraphAvailable: graph.available,
    codeGraphAgeHours: graph.ageHours,
    codeGraphStale: graph.stale,
    files: results,
  };
}
