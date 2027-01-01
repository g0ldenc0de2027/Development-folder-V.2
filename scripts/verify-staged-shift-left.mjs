#!/usr/bin/env node
/**
 * Fast Shift-Left Pre-Commit Guard (T-597).
 * Runs deterministic checks on STAGED blobs before commit creation:
 *  1. Conflict markers & LF EOL (+ `git diff --cached --check` when using live Git).
 *  2. JS/MJS syntax (`node --check`).
 *  3. PowerShell AST syntax (`Parser::ParseFile`, batched in one pwsh process).
 *  4. UI Craft hygiene on `control-center/src/ui/**\/*.mjs` (no inline style=, on*=, or emoji).
 *  5. Unlisted `control-center/test/*.test.mjs` registration check vs `control-center/package.json`.
 *
 * CRITICAL: preserves GIT_INDEX_FILE so temporary indexes from `git commit -a`
 * and pathspec commits are inspected accurately.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanDefectImmunity } from './df-defect-immunity.mjs';

const TEXT_EXTS = new Set([
  '.mjs', '.js', '.json', '.ps1', '.psm1', '.md', '.yml', '.yaml', '.css', '.html', '.sh',
]);

const CONFLICT_MARKER_RE = /^(?:<{7}|>{7}) /;
const CODE_CONFLICT_MARKER_RE = /^\s*(?:<{7}|>{7})\s|^\s*={7}(?:\s|$)/;
const INLINE_STYLE_ATTR_RE = /\sstyle\s*=\s*["']/i;
const INLINE_HANDLER_ATTR_RE = /\son[a-z]+\s*=\s*["']/i;
const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;

function cleanGitEnvPreserveIndex(baseEnv = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (v === undefined) continue;
    if (k === 'GIT_INDEX_FILE') {
      env[k] = v;
      continue;
    }
    if (k.startsWith('GIT_')) continue;
    env[k] = v;
  }
  return env;
}

function stripJsComments(src) {
  return String(src || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

function parseArgs(argv) {
  const opts = { repoRoot: process.cwd(), json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo-root') {
      if (!argv[i + 1]) throw new Error('MISSING_VALUE:--repo-root');
      opts.repoRoot = path.resolve(argv[i + 1]);
      i += 1;
    } else if (a.startsWith('--repo-root=')) {
      opts.repoRoot = path.resolve(a.slice('--repo-root='.length));
    } else if (a === '--json') {
      opts.json = true;
    } else {
      throw new Error(`UNKNOWN_ARG:${a}`);
    }
  }
  return opts;
}

function getStagedFilesFromGit(repoRoot, env) {
  const out = execFileSync(
    'git',
    ['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR'],
    { cwd: repoRoot, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  return out.split('\0').filter(Boolean).map((p) => p.replace(/\\/g, '/'));
}

function readStagedBlobFromGit(repoRoot, relPath, env) {
  try {
    return execFileSync('git', ['show', `:${relPath}`], {
      cwd: repoRoot,
      env,
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function readHeadBlobFromGit(repoRoot, relPath, env) {
  try {
    return execFileSync('git', ['show', `HEAD:${relPath}`], {
      cwd: repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

function checkPowerShellAstBatch(psEntries, tmpDir) {
  const manifestPath = path.join(tmpDir, 'ps-files.json');
  fs.writeFileSync(manifestPath, JSON.stringify(psEntries), 'utf8');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$entries = Get-Content -LiteralPath $env:DF_SL_PS_MANIFEST -Raw | ConvertFrom-Json",
    '$errors = @()',
    'foreach ($e in $entries) {',
    '  $tokens = $null; $parseErrs = $null',
    '  $null = [System.Management.Automation.Language.Parser]::ParseFile([string]$e.tmpPath, [ref]$tokens, [ref]$parseErrs)',
    '  if ($parseErrs -and $parseErrs.Count -gt 0) {',
    '    foreach ($pe in $parseErrs) {',
    '      $errors += [ordered]@{ file = [string]$e.relPath; line = $pe.Extent.StartLineNumber; message = [string]$pe.Message }',
    '    }',
    '  }',
    '}',
    "if ($errors.Count -eq 0) { Write-Output '[]' } else { Write-Output (ConvertTo-Json -InputObject @($errors) -Compress) }",
  ].join('\n');
  const res = spawnSync('pwsh', ['-NoLogo', '-NoProfile', '-Command', script], {
    env: { ...process.env, DF_SL_PS_MANIFEST: manifestPath },
    encoding: 'utf8',
    timeout: 60000,
  });
  if (res.error) {
    return [{ check: 'ps_ast', file: '<batch>', message: `pwsh execution failed: ${res.error.message}` }];
  }
  if (res.status !== 0) {
    return [{ check: 'ps_ast', file: '<batch>', message: (res.stderr || res.stdout || `pwsh exit ${res.status}`).trim() }];
  }
  try {
    const parsed = JSON.parse((res.stdout || '[]').trim() || '[]');
    return (Array.isArray(parsed) ? parsed : []).map((err) => ({
      check: 'ps_ast',
      file: err.file,
      line: err.line,
      message: err.message,
    }));
  } catch (err) {
    return [{ check: 'ps_ast', file: '<batch>', message: `Invalid AST check output: ${err.message}` }];
  }
}

export function runStagedShiftLeftChecks(repoRoot, options = {}) {
  const hasOverrides = Array.isArray(options.stagedFiles) && typeof options.readBlob === 'function';
  const env = cleanGitEnvPreserveIndex(options.env || process.env);
  const stagedFiles = hasOverrides
    ? options.stagedFiles.map((p) => String(p).replace(/\\/g, '/'))
    : getStagedFilesFromGit(repoRoot, env);
  const readBlob = hasOverrides
    ? (relPath) => options.readBlob(relPath)
    : (relPath) => readStagedBlobFromGit(repoRoot, relPath, env);
  const readFallbackHead = hasOverrides
    ? (relPath) => (typeof options.readHeadBlob === 'function' ? options.readHeadBlob(relPath) : null)
    : (relPath) => readHeadBlobFromGit(repoRoot, relPath, env);

  const findings = [];
  if (stagedFiles.length === 0) {
    return { schema: 'shift-left-staged/v1', status: 'pass', checkedFiles: 0, findings: [] };
  }

  // Check 1b: git diff --cached --check (live Git only)
  if (!hasOverrides) {
    const diffChk = spawnSync('git', ['diff', '--cached', '--check'], {
      cwd: repoRoot,
      env,
      encoding: 'utf8',
    });
    if (diffChk.status !== 0) {
      const detail = (diffChk.stdout || diffChk.stderr || 'whitespace/conflict error').trim().split(/\r?\n/).slice(0, 10).join(' | ');
      findings.push({ check: 'diff_check', file: '<staged>', message: detail });
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sl-'));
  const psBatch = [];
  const ccTestFiles = [];
  const stagedOverrides = new Map();
  try {
    let idx = 0;
    for (const relPath of stagedFiles) {
      const ext = path.extname(relPath).toLowerCase();
      const rawBuf = readBlob(relPath);
      if (rawBuf === null || rawBuf === undefined) {
        findings.push({
          check: 'staged_blob_unreadable',
          file: relPath,
          message: 'Failed to read staged blob from Git index (fail-closed)',
        });
        continue;
      }
      const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(String(rawBuf), 'utf8');
      const isBinary = buf.includes(0);
      if (isBinary) continue;
      const text = buf.toString('utf8');
      stagedOverrides.set(relPath.replace(/\\/g, '/'), text);

      // Check 1: Conflict markers & LF EOL for text files
      if (TEXT_EXTS.has(ext)) {
        if (text.includes('\r\n')) {
          findings.push({ check: 'eol_crlf', file: relPath, message: 'CRLF line endings detected; repository requires LF' });
        }
        const lines = text.split(/\r?\n/);
        const markerRe = ext === '.md' ? CONFLICT_MARKER_RE : CODE_CONFLICT_MARKER_RE;
        for (let ln = 0; ln < lines.length; ln += 1) {
          if (markerRe.test(lines[ln])) {
            findings.push({ check: 'conflict_marker', file: relPath, line: ln + 1, message: 'Unresolved Git conflict marker detected' });
            break;
          }
        }
      }

      // Check 2: JS/MJS syntax check via node --check
      if (ext === '.mjs' || ext === '.js') {
        idx += 1;
        const tmpFile = path.join(tmpDir, `s-${idx}${ext}`);
        fs.writeFileSync(tmpFile, buf);
        const chk = spawnSync(process.execPath, ['--check', tmpFile], { encoding: 'utf8', timeout: 15000 });
        if (chk.status !== 0) {
          const msg = (chk.stderr || chk.stdout || `node --check exit ${chk.status}`).trim().split(/\r?\n/).slice(0, 4).join(' ');
          findings.push({ check: 'js_syntax', file: relPath, message: msg });
        }
      }

      // Check 3: Collect PowerShell files for single batched AST check
      if (ext === '.ps1' || ext === '.psm1') {
        idx += 1;
        const tmpFile = path.join(tmpDir, `p-${idx}${ext}`);
        fs.writeFileSync(tmpFile, buf);
        psBatch.push({ relPath, tmpPath: tmpFile });
      }

      // Check 4: UI Craft shift-left guard for control-center/src/ui/**/*.{mjs,html} and desktop/src/**/*.mjs
      const isCcUiMjs = relPath.startsWith('control-center/src/ui/') && ext === '.mjs' && !relPath.endsWith('.test.mjs');
      const isCcUiHtml = relPath.startsWith('control-center/src/ui/') && ext === '.html';
      const isDesktopMjs = relPath.startsWith('desktop/src/') && ext === '.mjs';
      if (isCcUiMjs || isCcUiHtml || isDesktopMjs) {
        const clean = isCcUiHtml ? text.replace(/<!--[\s\S]*?-->/g, '') : stripJsComments(text);
        if (INLINE_STYLE_ATTR_RE.test(clean)) {
          findings.push({ check: 'ui_inline_style', file: relPath, message: 'Inline style= attribute is forbidden; use --df-* CSS classes' });
        }
        if (INLINE_HANDLER_ATTR_RE.test(clean)) {
          findings.push({ check: 'ui_inline_handler', file: relPath, message: 'Raw inline DOM event handler (on*=) is forbidden' });
        }
        // Check emoji/dingbats on added lines vs HEAD (so legacy UI icons don't block unrelated edits)
        if (isCcUiMjs || isCcUiHtml) {
          const prevRaw = readFallbackHead(relPath);
          const prevSet = new Set(
            prevRaw !== null && prevRaw !== undefined
              ? (Buffer.isBuffer(prevRaw) ? prevRaw.toString('utf8') : String(prevRaw)).split(/\r?\n/)
              : [],
          );
          const hasNewEmoji = clean.split(/\r?\n/).some((line) => EMOJI_RE.test(line) && !prevSet.has(line));
          if (hasNewEmoji) {
            findings.push({ check: 'ui_emoji', file: relPath, message: 'Newly added emoji/dingbat glyph detected in UI source; use df-stroke-24 SVG icons' });
          }
        }
      }

      // Check 5: Track newly staged control-center tests
      if (/^control-center\/test\/[^/]+\.test\.mjs$/.test(relPath)) {
        ccTestFiles.push(relPath);
      }
    }

    if (psBatch.length > 0) {
      findings.push(...checkPowerShellAstBatch(psBatch, tmpDir));
    }

    if (ccTestFiles.length > 0) {
      const pkgRel = 'control-center/package.json';
      let pkgBuf = stagedFiles.includes(pkgRel) ? readBlob(pkgRel) : null;
      if (pkgBuf === null || pkgBuf === undefined) pkgBuf = readFallbackHead(pkgRel);
      if (pkgBuf === null || pkgBuf === undefined) {
        const diskPkg = path.join(repoRoot, 'control-center', 'package.json');
        if (fs.existsSync(diskPkg)) pkgBuf = fs.readFileSync(diskPkg);
      }
      if (pkgBuf !== null && pkgBuf !== undefined) {
        try {
          const pkg = JSON.parse(Buffer.isBuffer(pkgBuf) ? pkgBuf.toString('utf8') : String(pkgBuf));
          const testScript = String(pkg?.scripts?.test || '');
          for (const tf of ccTestFiles) {
            const base = path.posix.basename(tf);
            const expected = `test/${base}`;
            const tokenRe = new RegExp(`(?:^|\\s)${expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|\\s)`);
            if (!tokenRe.test(testScript)) {
              findings.push({
                check: 'unlisted_cc_test',
                file: tf,
                message: `Test ${expected} is missing from control-center/package.json scripts.test`,
              });
            }
          }
        } catch (err) {
          findings.push({ check: 'unlisted_cc_test', file: pkgRel, message: `Invalid package.json: ${err.message}` });
        }
      }
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Layer 6: Anti-recurrence Defect Immunity check (fast static invariants; skips IMM-06 task card check on live WIP commits).
  // Only run repo-wide immunity checks on full DF V.2 repositories, not minimal synthetic git fixtures in tests.
  const isDfV2Repo = fs.existsSync(path.join(repoRoot, 'scripts', 'df-defect-immunity.mjs'))
    && fs.existsSync(path.join(repoRoot, 'config', 'audit-registry.json'));
  if (isDfV2Repo) {
    try {
      const delRes = spawnSync('git', ['--no-pager', '-c', 'core.quotepath=false', 'diff', '--cached', '--diff-filter=D', '--name-only'], {
        cwd: repoRoot,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
      });
      if (delRes.status === 0 && delRes.stdout) {
        for (const d of delRes.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          stagedOverrides.set(d.replace(/\\/g, '/'), null);
        }
      }
      const imm = scanDefectImmunity({ repoRoot, stagedOverrides });
      for (const f of imm.findings) {
        if (f.ruleId === 'IMM-06') continue;
        findings.push({ check: `immunity_${f.ruleId.toLowerCase()}`, file: f.file, message: f.message });
      }
    } catch (err) {
      findings.push({ check: 'immunity_engine_error', file: 'scripts/df-defect-immunity.mjs', message: String(err?.message || err) });
    }
  }

  return {
    schema: 'shift-left-staged/v1',
    status: findings.length === 0 ? 'pass' : 'fail',
    checkedFiles: stagedFiles.length,
    findings,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`SHIFT-LEFT-STAGED=ERROR (${err?.message || err})`);
    process.exit(2);
  }
  let report;
  try {
    report = runStagedShiftLeftChecks(opts.repoRoot);
  } catch (err) {
    console.error(`SHIFT-LEFT-STAGED=ERROR (${err?.message || err})`);
    process.exit(1);
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.status === 'pass') {
    console.log(`SHIFT-LEFT-STAGED=PASS (checked=${report.checkedFiles})`);
  } else {
    console.error(`SHIFT-LEFT-STAGED=FAIL (checked=${report.checkedFiles}; findings=${report.findings.length})`);
    for (const f of report.findings.slice(0, 20)) {
      const loc = f.line ? `:${f.line}` : '';
      console.error(`  [${f.check}] ${f.file}${loc}: ${f.message}`);
    }
  }
  process.exit(report.status === 'pass' ? 0 : 1);
}
