#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Assert-That([bool]$Cond, [string]$Msg) {
    if (-not $Cond) { throw "ASSERTION_FAILED: $Msg" }
}

$repoRoot = Split-Path -Parent $PSScriptRoot
$dfScript = Join-Path $repoRoot 'scripts\df.ps1'

function Invoke-DfJson([string[]]$Arguments) {
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = (Get-Process -Id $PID).Path
    $psi.WorkingDirectory = $repoRoot
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    foreach ($a in @('-NoLogo', '-NoProfile', '-NonInteractive', '-File', $dfScript) + $Arguments) {
        $psi.ArgumentList.Add($a)
    }
    $p = [Diagnostics.Process]::Start($psi)
    try {
        $out = $p.StandardOutput.ReadToEndAsync()
        $err = $p.StandardError.ReadToEndAsync()
        Assert-That ($p.WaitForExit(90000)) 'df.ps1 timeout'
        [Threading.Tasks.Task]::WaitAll(@($out, $err))
        return [pscustomobject]@{
            ExitCode = $p.ExitCode
            StdOut   = $out.Result
            StdErr   = $err.Result
        }
    } finally {
        $p.Dispose()
    }
}

$tmpRoot = Join-Path ([IO.Path]::GetTempPath()) ("df-design-reg-" + [Guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Path $tmpRoot -Force | Out-Null
try {
    # 1. df help includes design and documents >= 19 commands (22 with Studio Desk desk/ask/approve)
    $helpRes = Invoke-DfJson @('help', '-Json')
    Assert-That ($helpRes.ExitCode -eq 0) 'df help -Json failed'
    $helpObj = $helpRes.StdOut | ConvertFrom-Json
    Assert-That ($helpObj.commands.Count -ge 19) 'df help lists >= 19 commands'
    Assert-That (@($helpObj.commands | ForEach-Object name) -contains 'design') 'design command registered'

    # 2. df design tokens -Mode build + check -Json (clean-checkout safe: dist/ is gitignored)
    $tokBuild = Invoke-DfJson @('design', 'tokens', '-Mode', 'build', '-Json')
    Assert-That ($tokBuild.ExitCode -eq 0) ("df design tokens build failed: " + $tokBuild.StdErr + " " + $tokBuild.StdOut)
    $tokBuildObj = $tokBuild.StdOut | ConvertFrom-Json
    Assert-That ($tokBuildObj.status -ceq 'pass' -and $tokBuildObj.stats.multiAccentSchemes -eq 18) 'tokens build returns 18 schemes'

    $tokChk = Invoke-DfJson @('design', 'tokens', '-Mode', 'check', '-Json')
    Assert-That ($tokChk.ExitCode -eq 0) ("df design tokens check failed: " + $tokChk.StdErr)
    $tokObj = $tokChk.StdOut | ConvertFrom-Json
    Assert-That ($tokObj.status -ceq 'pass' -and $tokObj.stats.multiAccentSchemes -eq 18) 'tokens check returns 18 schemes'

    # 3. df design tokens -Target all -OutDir <tmp>
    $targetsOut = Join-Path $tmpRoot 'targets'
    $tokAll = Invoke-DfJson @('design', 'tokens', '-Target', 'all', '-OutDir', $targetsOut, '-Json')
    Assert-That ($tokAll.ExitCode -eq 0) 'df design tokens -Target all failed'
    foreach ($f in @('df-theme.tailwind.css', 'df-tokens.ts', 'df_tokens.g.dart', 'DfTokens.g.xaml', 'DfTokens.swift', 'DfTokens.kt', 'df-cli-theme.json', 'df-variables.dtcg.json')) {
        Assert-That (Test-Path -LiteralPath (Join-Path $targetsOut $f) -PathType Leaf) "missing compiled target $f"
    }

    # 4. df design synthesize & themes & catalog
    $syn = Invoke-DfJson @('design', 'synthesize', '-ProjectId', 'reg-app', '-Domain', 'fintech analytics', '-IdentityMode', 'bespoke', '-Json')
    Assert-That ($syn.ExitCode -eq 0) 'df design synthesize failed'
    $synObj = $syn.StdOut | ConvertFrom-Json
    Assert-That ($synObj.conceptCount -eq 3 -and $synObj.allBelowPortfolioThreshold) 'synthesizer yields 3 bespoke concepts < 0.35'

    $th = Invoke-DfJson @('design', 'themes', '-Json')
    Assert-That ($th.ExitCode -eq 0 -and ($th.StdOut | ConvertFrom-Json).totalCombinations -eq 18) 'df design themes returns 18 combinations'

    $cat = Invoke-DfJson @('design', 'catalog', '-Query', 'devtools ide', '-Json')
    Assert-That ($cat.ExitCode -eq 0 -and ($cat.StdOut | ConvertFrom-Json).results[0].id -ceq 'industrial-precision') 'BM25 catalog finds industrial-precision'

    # 5. df design audit & df gate -Design -SarifOutPath
    $sarifPath = Join-Path $tmpRoot 'design.sarif.json'
    $gateRes = Invoke-DfJson @('gate', '-Design', '-Strict', '-SarifOutPath', $sarifPath, '-Json')
    Assert-That ($gateRes.ExitCode -eq 0) ("df gate -Design failed: " + $gateRes.StdErr + " " + $gateRes.StdOut)
    $gateObj = $gateRes.StdOut | ConvertFrom-Json
    Assert-That ($gateObj.status -ceq 'pass' -and $gateObj.blockerCount -eq 0) 'df gate -Design -Strict passed with 0 blockers'
    Assert-That (Test-Path -LiteralPath $sarifPath -PathType Leaf) 'SARIF file written'
    $sarifJson = Get-Content -LiteralPath $sarifPath -Raw -Encoding utf8 | ConvertFrom-Json
    Assert-That ($sarifJson.version -ceq '2.1.0') 'SARIF 2.1.0 generated'

    # 6. df new -Profiles ts-web generates design/*.json (real hash + archetype axes) + 10 localized locales
    $projOut = Join-Path $tmpRoot 'projects'
    New-Item -ItemType Directory -Path $projOut -Force | Out-Null
    $newRes = Invoke-DfJson @('new', '-Name', 'ds-smoke-web', '-Destination', $projOut, '-Profiles', 'ts-web', '-Tier', 'C2', '-RiskProfile', 'Lite', '-IdentityMode', 'bespoke', '-PaletteMode', 'multi-accent', '-DesignArchetype', 'telemetry-finops', '-Json')
    Assert-That ($newRes.ExitCode -eq 0) ("df new failed: " + $newRes.StdErr)
    $projDir = Join-Path $projOut 'ds-smoke-web'
    foreach ($rel in @('design/design-brief.json', 'design/design-dna.json', 'design/ux-states.json', 'locales/ru.json', 'locales/ar.json', 'locales/hi.json', 'locales/bn.json', 'locales/zh-Hans.json')) {
        Assert-That (Test-Path -LiteralPath (Join-Path $projDir $rel) -PathType Leaf) "missing scaffold file $rel"
    }
    $dnaJson = Get-Content -LiteralPath (Join-Path $projDir 'design/design-dna.json') -Raw -Encoding utf8 | ConvertFrom-Json
    Assert-That ($dnaJson.archetype -ceq 'telemetry-finops' -and $dnaJson.axes.grid.columns_desktop -eq 16) 'design-dna matches selected telemetry-finops archetype'
    Assert-That ($dnaJson.portfolio_fingerprint.vector_hash -cmatch '^[0-9a-f]{64}$' -and $dnaJson.portfolio_fingerprint.vector_hash -cne ('0' * 64)) 'design-dna carries non-zero SHA-256 vector_hash'
    $arJson = Get-Content -LiteralPath (Join-Path $projDir 'locales/ar.json') -Raw -Encoding utf8 | ConvertFrom-Json
    Assert-That ($arJson.dir -ceq 'rtl' -and $arJson.scriptPolicy.lineHeightMin -eq 1.5 -and $arJson.status.loading -cne 'loading') 'ar locale declares RTL, lineHeightMin=1.5, and localized copy'
    $ruJson = Get-Content -LiteralPath (Join-Path $projDir 'locales/ru.json') -Raw -Encoding utf8 | ConvertFrom-Json
    Assert-That ($ruJson.status.loading -cne 'loading') 'ru locale carries localized copy'

    # 7. Wave 1 (T-446): compile-dna, registry, compiled tokens in df new (ts-web & flutter-app)
    $cmpOut = Join-Path $tmpRoot 'compiled-dna'
    $cmpRes = Invoke-DfJson @('design', 'compile-dna', '-Archetype', 'editorial-swiss', '-ProjectId', 'reg-ed', '-Targets', 'tailwind-v4,ts,variables', '-OutDir', $cmpOut, '-Json')
    Assert-That ($cmpRes.ExitCode -eq 0) ("df design compile-dna failed: " + $cmpRes.StdErr)
    $cmpObj = $cmpRes.StdOut | ConvertFrom-Json
    Assert-That ($cmpObj.ok -eq $true -and $cmpObj.contrastAllPassed -eq $true -and (Test-Path -LiteralPath (Join-Path $cmpOut 'df-theme.tailwind.css') -PathType Leaf)) 'df design compile-dna emits contrast-verified bespoke tokens'

    $regRes = Invoke-DfJson @('design', 'registry', '-Category', 'ai-native', '-Json')
    Assert-That ($regRes.ExitCode -eq 0 -and ($regRes.StdOut | ConvertFrom-Json).filtered -eq 4) 'df design registry filters component entries'

    foreach ($webRel in @('design/tokens/df-theme.tailwind.css', 'design/tokens/df-tokens.ts', 'design/tokens/df-variables.dtcg.json', 'components.json', 'src/design-shell.ts')) {
        Assert-That (Test-Path -LiteralPath (Join-Path $projDir $webRel) -PathType Leaf) "missing Wave 1 ts-web scaffold file $webRel"
    }

    $flRes = Invoke-DfJson @('new', '-Name', 'ds-smoke-fl', '-Destination', $projOut, '-Profiles', 'flutter-app', '-Tier', 'C2', '-RiskProfile', 'Lite', '-DesignArchetype', 'tactile-warmth', '-Json')
    Assert-That ($flRes.ExitCode -eq 0) ("df new flutter failed: " + $flRes.StdErr)
    Assert-That (Test-Path -LiteralPath (Join-Path $projOut 'ds-smoke-fl\lib\theme\df_tokens.g.dart') -PathType Leaf) 'df new flutter-app emits lib/theme/df_tokens.g.dart'

    # 8. Wave 2 (T-447): df design component, df design add (DryRun/install/skip), core icon sprite in df new
    Assert-That (Test-Path -LiteralPath (Join-Path $projDir 'assets/icons/df-core-icons.svg') -PathType Leaf) 'df new ts-web emits assets/icons/df-core-icons.svg'

    $compGet = Invoke-DfJson @('design', 'component', '-Component', 'command-palette', '-Json')
    Assert-That ($compGet.ExitCode -eq 0 -and ($compGet.StdOut | ConvertFrom-Json).files.Count -ge 3) 'df design component returns command-palette package with FSM and icons'

    $addDry = Invoke-DfJson @('design', 'add', '-Component', 'native-dialog', '-ProjectRoot', $projDir, '-DryRun', '-Json')
    Assert-That ($addDry.ExitCode -eq 0 -and ($addDry.StdOut | ConvertFrom-Json).status -ceq 'dry_run' -and -not (Test-Path -LiteralPath (Join-Path $projDir 'components/ui/native-dialog.css'))) 'df design add -DryRun writes zero files'

    $addReal = Invoke-DfJson @('design', 'add', '-Component', 'native-dialog', '-ProjectRoot', $projDir, '-Json')
    Assert-That ($addReal.ExitCode -eq 0 -and ($addReal.StdOut | ConvertFrom-Json).created.Count -ge 3 -and (Test-Path -LiteralPath (Join-Path $projDir 'components/ui/native-dialog.css'))) 'df design add installs component, FSM, and icon sprite'

    $addSkip = Invoke-DfJson @('design', 'add', '-Component', 'native-dialog', '-ProjectRoot', $projDir, '-Json')
    Assert-That ($addSkip.ExitCode -eq 0 -and ($addSkip.StdOut | ConvertFrom-Json).skippedExisting.Count -ge 3) 'df design add protects existing files without -Force'

    # 9. Wave 3 (T-448): df design fix (-DryRun/apply/idempotent) & df design visual-gate (honest NOT_COVERED + fixture PASS)
    $fixFile = Join-Path $projDir 'legacy.css'
    [IO.File]::WriteAllText($fixFile, ".box { margin-left: 8px; text-align: left; color: #151A21; transition: all 0.2s ease; }`n", [Text.UTF8Encoding]::new($false))
    $fixDry = Invoke-DfJson @('design', 'fix', '-ProjectRoot', $projDir, '-TargetPath', $fixFile, '-DryRun', '-Json')
    Assert-That ($fixDry.ExitCode -eq 0 -and ($fixDry.StdOut | ConvertFrom-Json).filesChanged -eq 1) 'df design fix -DryRun reports 1 changed file'
    Assert-That (([IO.File]::ReadAllText($fixFile)) -match 'margin-left:') 'df design fix -DryRun leaves file untouched'

    $fixRun = Invoke-DfJson @('design', 'fix', '-ProjectRoot', $projDir, '-TargetPath', $fixFile, '-Json')
    Assert-That ($fixRun.ExitCode -eq 0 -and ($fixRun.StdOut | ConvertFrom-Json).filesChanged -eq 1) 'df design fix applies safe codemods'
    Assert-That (([IO.File]::ReadAllText($fixFile)) -match 'margin-inline-start:' -and ([IO.File]::ReadAllText($fixFile)) -match 'var\(--df-text-primary\)') 'df design fix rewrites physical CSS and semantic hex'

    $fixIdem = Invoke-DfJson @('design', 'fix', '-ProjectRoot', $projDir, '-TargetPath', $fixFile, '-Json')
    Assert-That ($fixIdem.ExitCode -eq 0 -and ($fixIdem.StdOut | ConvertFrom-Json).filesChanged -eq 0) 'df design fix is idempotent'

    $vgUncov = Invoke-DfJson @('design', 'visual-gate', '-ProjectRoot', $projDir, '-Json')
    Assert-That ($vgUncov.ExitCode -eq 0 -and ($vgUncov.StdOut | ConvertFrom-Json).overallStatus -ceq 'NOT_COVERED') 'df design visual-gate emits honest NOT_COVERED without Playwright'

    $vgFixturePath = Join-Path $tmpRoot 'vg-fixture.html'
    [IO.File]::WriteAllText($vgFixturePath, '<main dir="auto"><button type="button">Export CSV</button></main>' + "`n", [Text.UTF8Encoding]::new($false))
    $vgFix = Invoke-DfJson @('design', 'visual-gate', '-ProjectRoot', $projDir, '-FixturePath', $vgFixturePath, '-Json')
    $vgFixObj = $vgFix.StdOut | ConvertFrom-Json
    Assert-That ($vgFix.ExitCode -eq 0 -and $vgFixObj.overallStatus -ceq 'STATIC_LINT_ONLY' -and $vgFixObj.visualMatrixCovered -eq $false -and $vgFixObj.receipts.Count -eq 1 -and $vgFixObj.receipts[0].capture_status -ceq 'NOT_COVERED') 'df design visual-gate -FixturePath emits honest STATIC_LINT_ONLY with 1 fixture receipt'

    # 10. Wave 4 (T-449): import-variables (-DryRun round-trip + fail-closed) & study mode
    $varsPath = Join-Path $targetsOut 'df-variables.dtcg.json'
    $impOk = Invoke-DfJson @('design', 'import-variables', '-InPath', $varsPath, '-DryRun', '-Json')
    Assert-That ($impOk.ExitCode -eq 0 -and ($impOk.StdOut | ConvertFrom-Json).ok -eq $true) 'df design import-variables round-trips df-variables.dtcg.json'

    $invalidVars = Join-Path $tmpRoot 'ошибка-токена.json'
    $keptOutput = Join-Path $tmpRoot 'preserved.json'
    [IO.File]::WriteAllText($invalidVars, '{"semantic":{"sample..gap":{"$type":"number","$value":2}}}')
    [IO.File]::WriteAllText($keptOutput, '{"original":true}')
    $preview = Invoke-DfJson @('design', 'import-variables', '-InPath', $varsPath, '-OutPath', $keptOutput, '-PreviewChanges', '-Json')
    $previewDoc = $preview.StdOut | ConvertFrom-Json
    Assert-That ($preview.ExitCode -eq 0 -and $previewDoc.dryRun -eq $true -and
        $null -eq $previewDoc.writtenPath -and $previewDoc.preview.themes.Count -gt 0 -and
        $previewDoc.preview.semantic.Count -gt 0 -and
        $previewDoc.preview.skipped.Count -eq $previewDoc.skippedCount -and
        [IO.File]::ReadAllText($keptOutput) -ceq '{"original":true}') 'T-469 preview implies dry run even with OutPath'
    Assert-That (($impOk.StdOut | ConvertFrom-Json).PSObject.Properties.Name -cnotcontains 'preview') 'T-469 original JSON stays compact'
    $invalidImport = Invoke-DfJson @('design', 'import-variables', '-InPath', $invalidVars, '-OutPath', $keptOutput, '-Json')
    Assert-That ($invalidImport.ExitCode -eq 1) 'T-469 invalid path fails the CLI'
    $invalidResult = $invalidImport.StdOut | ConvertFrom-Json
    Assert-That ($invalidResult.ok -eq $false -and $null -eq $invalidResult.writtenPath -and
        $invalidResult.errors[0] -ceq 'VARIABLES_IMPORT_INVALID_PATH' -and
        $invalidImport.StdErr.Contains('DF_DESIGN_IMPORT_VARIABLES_INVALID_INPUT')) 'T-469 invalid input has a distinct diagnostic'
    Assert-That ([IO.File]::ReadAllText($keptOutput) -ceq '{"original":true}') 'T-469 invalid input preserves existing output'

    [IO.File]::WriteAllText($invalidVars, '{"semantic": "fixture-private-value"')
    $malformed = Invoke-DfJson @('design', 'import-variables', '-InPath', $invalidVars, '-OutPath', $keptOutput, '-Json')
    Assert-That ($malformed.ExitCode -eq 1 -and $malformed.StdOut.Length -gt 0 -and
        ($malformed.StdOut | ConvertFrom-Json).errors[0] -ceq 'VARIABLES_IMPORT_INVALID_JSON' -and
        $malformed.StdErr.Contains('DF_DESIGN_IMPORT_VARIABLES_INVALID_INPUT') -and
        -not ($malformed.StdOut + $malformed.StdErr).Contains('fixture-private-value') -and
        [IO.File]::ReadAllText($keptOutput) -ceq '{"original":true}') 'T-469 malformed document returns a safe JSON error without writes'

    $studyCss = Join-Path $tmpRoot 'study-sample.css'
    [IO.File]::WriteAllText($studyCss, ":root { font-family: `"Inter Variable`", sans-serif; } .box { padding: 8px; gap: 4px; color: #1B52BE; }`n", [Text.UTF8Encoding]::new($false))
    $studyRes = Invoke-DfJson @('design', 'study', '-TargetPath', $studyCss, '-ProjectId', 'reg-study', '-Json')
    $studyObj = $studyRes.StdOut | ConvertFrom-Json
    Assert-That ($studyRes.ExitCode -eq 0 -and $studyObj.cleanRoom -eq $true -and $studyObj.signals.estimatedDensity -ceq 'compact') 'df design study extracts clean-room DNA signals'

    # 11. Wave 5B (T-490): DS-02..05 & DS-P2-1..6 hardening checks
    & (Get-Process -Id $PID).Path -NoLogo -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'df-t490-design-system-checks.ps1')
    Assert-That ($LASTEXITCODE -eq 0) 'df-t490-design-system-checks.ps1 failed'

    Write-Output 'DF-DESIGN-REGRESSIONS=PASS'
} finally {
    if (Test-Path -LiteralPath $tmpRoot) {
        Remove-Item -LiteralPath $tmpRoot -Recurse -Force
    }
}
