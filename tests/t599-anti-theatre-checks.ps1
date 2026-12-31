#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepoRoot = (Split-Path -Parent $PSScriptRoot)
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$script:passed = 0
$script:failed = 0

function Assert-T599 {
    param([bool]$Condition, [string]$Message)
    if ($Condition) {
        $script:passed++
        Write-Output "PASS: $Message"
    } else {
        $script:failed++
        Write-Output "FAIL: $Message"
    }
}

$nodeExe = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source

# 1. verify-no-shelfware defaults to block mode (not shadow!) and exposes unusedExportsCount
$nsJsonRaw = (& $nodeExe (Join-Path $RepoRoot 'scripts/verify-no-shelfware.mjs') --repo-root $RepoRoot --baseline (Join-Path $RepoRoot 'config/shelfware-baseline.json') --json 2>&1) -join "`n"
$nsExit = $LASTEXITCODE
$nsObj = $nsJsonRaw | ConvertFrom-Json
Assert-T599 ($nsExit -eq 0 -and $nsObj.status -ceq 'pass') 'verify-no-shelfware passes in default block mode'
Assert-T599 ($nsObj.totals.PSObject.Properties['unusedExportsCount'] -and $nsObj.totals.PSObject.Properties['coreExportCoveragePct']) 'verify-no-shelfware reports unusedExportsCount and coreExportCoveragePct'

$nsDefaultSrc = [IO.File]::ReadAllText((Join-Path $RepoRoot 'scripts/verify-no-shelfware.mjs'), [Text.UTF8Encoding]::new($false))
Assert-T599 ($nsDefaultSrc.Contains("mode: 'block'")) 'verify-no-shelfware defaults to mode=block'
Assert-T599 ($nsDefaultSrc.Contains('stripCommentsAndStrings')) 'verify-no-shelfware strips comments, strings, and regex literals in Wire 8'

# 1b. Regex literal containing a backtick must not swallow subsequent imports in Wire 8
$regexProbe = @'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanNoShelfware } from './scripts/verify-no-shelfware.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't599-regex-'));
try {
  fs.mkdirSync(path.join(tmp, 'orchestrator', 'src', 'runtime'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'orchestrator', 'src', 'runtime', 'helper.mjs'), 'export function realCall(x) { return x + 1; }\n');
  fs.writeFileSync(
    path.join(tmp, 'orchestrator', 'src', 'runtime', 'index.mjs'),
    'import { realCall } from "./helper.mjs";\nconst bad = /[&|;><`$()]/;\nexport function main(v) { return bad.test(v) ? 0 : realCall(1); }\n',
  );
  const res = scanNoShelfware(tmp);
  const falseDead = res.regressions.filter((r) => r.id.startsWith('dead-import:') && r.id.includes('realCall'));
  assert.equal(falseDead.length, 0);
  // T-602: verify ../ dead import in orchestrator/src is caught by Wire 8
  fs.mkdirSync(path.join(tmp, 'orchestrator', 'src', 'sub'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'orchestrator', 'src', 'sub', 'leaf.mjs'), 'export function unusedFn() { return 42; }\n');
  fs.writeFileSync(
    path.join(tmp, 'orchestrator', 'src', 'runtime', 'parent-dead.mjs'),
    'import { unusedFn } from "../sub/leaf.mjs";\nexport function run() { return typeof unusedFn === "function"; }\n',
  );
  fs.writeFileSync(
    path.join(tmp, 'orchestrator', 'src', 'cli.mjs'),
    'import { run } from "./runtime/parent-dead.mjs";\nconsole.log(run());\n',
  );
  fs.writeFileSync(
    path.join(tmp, 'orchestrator', 'src', 'runtime', 'index.mjs'),
    'import { realCall } from "./helper.mjs";\nimport { run } from "./parent-dead.mjs";\nconst bad = /[&|;><`$()]/;\nexport function main(v) { return bad.test(v) ? run() : realCall(1); }\n',
  );
  const resParent = scanNoShelfware(tmp);
  assert.ok(resParent.regressions.some((r) => r.id === 'dead-import:orchestrator/src/runtime/parent-dead.mjs:unusedFn'), 'Wire 8 must catch ../ typeof-only dead import');
  console.log('REGEX_LEXER_PROBE=OK');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
'@
Push-Location -LiteralPath $RepoRoot
try {
    $regexOut = ($regexProbe | & $nodeExe --input-type=module 2>&1) -join "`n"
    Assert-T599 ($LASTEXITCODE -eq 0 -and $regexOut.Contains('REGEX_LEXER_PROBE=OK')) 'verify-no-shelfware handles backticks inside regex literals'
} finally {
    Pop-Location
}

# 2. verify-staged-shift-left fails closed on unreadable blob, catches ======= in code, and catches new U+2600-27BF dingbats
$probeScript = @'
import assert from 'node:assert/strict';
import { runStagedShiftLeftChecks } from './scripts/verify-staged-shift-left.mjs';

const rUnreadable = runStagedShiftLeftChecks(process.cwd(), {
  stagedFiles: ['scripts/missing.mjs'],
  readBlob: () => null,
});
assert.equal(rUnreadable.status, 'fail');
assert.ok(rUnreadable.findings.some((f) => f.check === 'staged_blob_unreadable'));

const eqLine = '='.repeat(7);
const rEq = runStagedShiftLeftChecks(process.cwd(), {
  stagedFiles: ['scripts/demo.mjs'],
  readBlob: () => `const a = 1;\n${eqLine}\nconst b = 2;\n`,
});
assert.equal(rEq.status, 'fail');
assert.ok(rEq.findings.some((f) => f.check === 'conflict_marker'));

const rDingbat = runStagedShiftLeftChecks(process.cwd(), {
  stagedFiles: ['control-center/src/ui/new-panel.mjs'],
  readBlob: () => 'export const x = "\u2605";\n',
  readHeadBlob: () => 'export const x = "ok";\n',
});
assert.equal(rDingbat.status, 'fail');
assert.ok(rDingbat.findings.some((f) => f.check === 'ui_emoji'));

const rLegacySame = runStagedShiftLeftChecks(process.cwd(), {
  stagedFiles: ['control-center/src/ui/old-panel.mjs'],
  readBlob: () => 'export const x = "\u2605";\nexport const y = 2;\n',
  readHeadBlob: () => 'export const x = "\u2605";\nexport const y = 1;\n',
});
assert.equal(rLegacySame.status, 'pass');
console.log('SHIFT_LEFT_PROBES=OK');
'@
Push-Location -LiteralPath $RepoRoot
try {
    $probeOut = ($probeScript | & $nodeExe --input-type=module 2>&1) -join "`n"
    Assert-T599 ($LASTEXITCODE -eq 0 -and $probeOut.Contains('SHIFT_LEFT_PROBES=OK')) 'verify-staged-shift-left fail-closed, ======= marker, and added-only dingbat guard verified'
} finally {
    Pop-Location
}

$verdict = if ($script:failed -eq 0) { 'PASS' } else { 'FAIL' }
Write-Output "T599-REGRESSIONS=$verdict ($script:passed passed, $script:failed failed)"
if ($script:failed -gt 0) { exit 1 }
