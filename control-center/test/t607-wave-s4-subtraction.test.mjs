import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = process.env.DF_CONTROL_V2_ROOT
  ? path.resolve(process.env.DF_CONTROL_V2_ROOT)
  : path.resolve(HERE, '..', '..');
const HISTORICAL_TASK_BASE_SHA = 'e9c5e5881a3e95777c6a608d17e5ff3ad826cf8f';
const gateUtils = await import(pathToFileURL(path.join(REPO_ROOT, 'scripts', 'lib', 'gate-utils.mjs')).href);
const { cleanGitEnv, parseFlagValue, readJsonSafe, readUtf8StripBom, relPosix, walkRepoFiles } = gateUtils;

function withTempDir(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'df-t607-'));
  try {
    return run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('T-607 archived task rollup preserves all 498 cards as LF text and removes loose cards', () => {
  const archivePath = path.join(REPO_ROOT, 'tasks', 'archive', 'rollup-T-001-T-589.md');
  const archive = fs.readFileSync(archivePath, 'utf8');
  const archivedIds = [...archive.matchAll(/^\| T-(\d{3,}) \|/gm)].map((match) => Number(match[1]));
  const looseIds = fs.readdirSync(path.join(REPO_ROOT, 'tasks'))
    .map((name) => /^T-(\d{3,})-.+\.md$/.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]))
    .filter((id) => id >= 1 && id <= 589);

  assert.equal(archivedIds.length, 498);
  assert.ok(archivedIds.every((id) => id >= 1 && id <= 589));
  assert.equal(new Set(archivedIds).size, 498);
  assert.equal(archive.includes('\r'), false, 'archive must use LF line endings');
  assert.equal(archive.endsWith('\n'), true, 'archive must end with a newline');
  assert.deepEqual(looseIds, []);
});

test('T-607 G04 bool-parameter baseline is empty', () => {
  const policyPath = path.join(REPO_ROOT, 'config', 'gate-policy.json');
  const policy = JSON.parse(fs.readFileSync(policyPath, 'utf8'));
  assert.deepEqual(policy.g04BoolParamBaseline, {});
  assert.equal(Object.keys(policy.g04BoolParamBaseline).length, 0);
});

test('T-607 documentation links resolve through the archived task rollup', () => {
  const docs = walkRepoFiles(
    REPO_ROOT,
    (_fullPath, name) => name.toLowerCase().endsWith('.md'),
    { skipDirs: new Set(['node_modules', '.git', 'dist', '.index', '.worktrees', '.work', '.manus']) },
  );
  const staleLinks = [];
  const unresolvedRollupLinks = [];
  const unverifiedHistoricalTaskLinks = [];

  for (const docPath of docs) {
    const markdown = fs.readFileSync(docPath, 'utf8');
    for (const match of markdown.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const href = match[1].trim().replace(/^<|>$/g, '').split(/\s+['"]/)[0].replace(/\\/g, '/');
      const localTarget = href.split(/[?#]/, 1)[0];
      if (/rollup-T-001-T-589\.md$/i.test(localTarget)) {
        const resolved = path.resolve(path.dirname(docPath), localTarget);
        if (!fs.existsSync(resolved)) unresolvedRollupLinks.push({ doc: relPosix(REPO_ROOT, docPath), href });
      }
      const taskLink = /(?:^|\/)tasks\/T-(\d{3,})-[^/?#\s)]+\.md(?:[?#].*)?$/i.exec(href);
      if (taskLink && Number(taskLink[1]) <= 589) {
        const historicalSource = new RegExp(
          `^https://github\\.com/g0ldenc0de2027/Development-folder-V\\.2/blob/${HISTORICAL_TASK_BASE_SHA}/(tasks/T-${taskLink[1]}-[^/?#\\s)]+\\.md)$`,
          'i',
        ).exec(href);
        if (!historicalSource) {
          staleLinks.push({ doc: relPosix(REPO_ROOT, docPath), href });
        } else {
          try {
            execFileSync('git', ['-C', REPO_ROOT, 'cat-file', '-e', `${HISTORICAL_TASK_BASE_SHA}:${historicalSource[1]}`], { stdio: 'ignore' });
          } catch {
            unverifiedHistoricalTaskLinks.push({ doc: relPosix(REPO_ROOT, docPath), href });
          }
        }
      }
    }
  }

  assert.deepEqual(staleLinks, []);
  assert.deepEqual(unresolvedRollupLinks, []);
  assert.deepEqual(unverifiedHistoricalTaskLinks, []);
});

test('cleanGitEnv removes all case-insensitive Git environment controls without changing the input', () => {
  const input = {
    PATH: 'fixture-path',
    GIT_DIR: 'fixture-dir',
    GIT_WORK_TREE: 'fixture-work-tree',
    GIT_INDEX_FILE: 'fixture-index',
    GIT_OBJECT_DIRECTORY: 'fixture-objects',
    GIT_ALTERNATE_OBJECT_DIRECTORIES: 'fixture-alternates',
    GIT_COMMON_DIR: 'fixture-common',
    GIT_PREFIX: 'fixture-prefix',
    GIT_CONFIG_COUNT: '1',
    git_config_key_0: 'core.fsmonitor=true',
    GIT_SHALLOW_FILE: 'fixture-shallow-file',
    GIT_TERMINAL_PROMPT: '0',
  };
  const original = { ...input };
  const clean = cleanGitEnv(input);

  assert.deepEqual(clean, { PATH: 'fixture-path' });
  assert.deepEqual(input, original);
});

test('readUtf8StripBom removes an optional BOM and returns null for missing files', () => {
  withTempDir((root) => {
    const filePath = path.join(root, 'bom.txt');
    fs.writeFileSync(filePath, '\uFEFFcontent', 'utf8');
    assert.equal(readUtf8StripBom(filePath), 'content');
    assert.equal(readUtf8StripBom(path.join(root, 'missing.txt')), null);
  });
});

test('readJsonSafe parses BOM-prefixed JSON and returns the fallback for invalid or missing files', () => {
  withTempDir((root) => {
    const validPath = path.join(root, 'valid.json');
    const invalidPath = path.join(root, 'invalid.json');
    const fallback = { fallback: true };
    fs.writeFileSync(validPath, '\uFEFF{"answer":42}', 'utf8');
    fs.writeFileSync(invalidPath, '{invalid', 'utf8');

    assert.deepEqual(readJsonSafe(validPath, fallback), { answer: 42 });
    assert.equal(readJsonSafe(invalidPath, fallback), fallback);
    assert.equal(readJsonSafe(path.join(root, 'missing.json'), fallback), fallback);
  });
});

test('walkRepoFiles applies its predicate and skips default generated directories', () => {
  withTempDir((root) => {
    fs.mkdirSync(path.join(root, 'nested'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(root, 'root.txt'), 'root', 'utf8');
    fs.writeFileSync(path.join(root, 'nested', 'keep.txt'), 'nested', 'utf8');
    fs.writeFileSync(path.join(root, 'nested', 'ignore.js'), 'ignored extension', 'utf8');
    fs.writeFileSync(path.join(root, 'node_modules', 'skip.txt'), 'skipped directory', 'utf8');

    const files = walkRepoFiles(root, (_fullPath, name) => name.endsWith('.txt'))
      .map((filePath) => path.relative(root, filePath).replace(/\\/g, '/'))
      .sort();
    assert.deepEqual(files, ['nested/keep.txt', 'root.txt']);
    assert.deepEqual(walkRepoFiles(path.join(root, 'missing')), []);
  });
});

test('relPosix returns a POSIX relative path', () => {
  withTempDir((root) => {
    assert.equal(relPosix(root, path.join(root, 'nested', 'file.txt')), 'nested/file.txt');
    assert.equal(relPosix(path.join(root, 'nested'), path.join(root, 'nested', 'file.txt')), 'file.txt');
  });
});

test('parseFlagValue returns an argument value or its fallback', () => {
  assert.equal(parseFlagValue(['--repo-root', 'fixture-root', '--mode', 'block'], '--mode'), 'block');
  assert.equal(parseFlagValue(['--repo-root', 'fixture-root'], '--mode', 'audit'), 'audit');
  assert.equal(parseFlagValue(['--mode'], '--mode', 'audit'), 'audit');
});
