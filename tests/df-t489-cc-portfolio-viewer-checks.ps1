#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$pwshExe = (Get-Command pwsh -ErrorAction Stop | Select-Object -First 1).Source
$nodeExe = (Get-Command node -ErrorAction Stop | Select-Object -First 1).Source

$passed = 0
$failed = 0

function Assert-Check([bool]$Condition, [string]$Name) {
    if ($Condition) {
        $script:passed++
        Write-Host "PASS: $Name"
    } else {
        $script:failed++
        Write-Host "FAIL: $Name"
    }
}

function Get-I18nLocaleEntries([string]$Body, [string]$Locale) {
    $entries = @()
    $esc = [regex]::Escape($Locale)
    $block = [regex]::Match($Body, "(?sm)^\s*(?:$esc|'$esc')\s*:\s*\{(.*?)\n\s*\}")
    if ($block.Success) {
        $pairs = [regex]::Matches($block.Groups[1].Value, "'([A-Za-z0-9._-]+)'\s*:\s*'([^']*)'")
        $entries = @($pairs | ForEach-Object {
            [pscustomobject]@{ Key = $_.Groups[1].Value; Value = $_.Groups[2].Value }
        })
    }
    return ,$entries
}

$tempBase = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath([IO.Path]::GetTempPath()))
$baseInfo = Get-Item -LiteralPath $tempBase -Force
if (-not $baseInfo.PSIsContainer -or ($baseInfo.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Unsafe temporary base directory'
}
$tempRoot = [IO.Path]::Combine($tempBase, "df-t489-$([guid]::NewGuid().ToString('N'))")
$fullTempRoot = [IO.Path]::GetFullPath($tempRoot)
if (-not $fullTempRoot.StartsWith($tempBase + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Temporary workspace escaped the approved root'
}
[void][IO.Directory]::CreateDirectory($fullTempRoot)

try {
    # CC-01 / P01 / P02 / VIEW-01 - Node test runner (audit-t489 suite).
    $auditTest = Join-Path $repoRoot 'control-center/test/audit-t489.test.mjs'
    $nodeInfo = [Diagnostics.ProcessStartInfo]::new($nodeExe)
    $nodeInfo.UseShellExecute = $false
    $nodeInfo.CreateNoWindow = $true
    $nodeInfo.RedirectStandardOutput = $true
    $nodeInfo.RedirectStandardError = $true
    $nodeInfo.WorkingDirectory = Join-Path $repoRoot 'control-center'
    $nodeInfo.ArgumentList.Add('--test')
    $nodeInfo.ArgumentList.Add($auditTest)
    $nodeProc = [Diagnostics.Process]::Start($nodeInfo)
    try {
        $nodeOutTask = $nodeProc.StandardOutput.ReadToEndAsync()
        $nodeErrTask = $nodeProc.StandardError.ReadToEndAsync()
        $null = $nodeProc.WaitForExit(60000)
        $null = $nodeOutTask.Wait(5000)
        $null = $nodeErrTask.Wait(5000)
        $nodeOut = if ($nodeOutTask.IsCompleted) { $nodeOutTask.Result } else { '' }
        $nodeErr = if ($nodeErrTask.IsCompleted) { $nodeErrTask.Result } else { '' }
        $nodeCombined = "$nodeOut`n$nodeErr"
        $nodeFailCount = 0
        foreach ($match in [regex]::Matches($nodeCombined, '(?im)^\s*#\s+fail\s+(\d+)')) {
            $nodeFailCount = [Math]::Max($nodeFailCount, [int]$match.Groups[1].Value)
        }
        $nodeFailReported = $nodeCombined -match '(?i)\bfail\s+[1-9][0-9]*'
        $nodeExit = if ($nodeProc.HasExited) { $nodeProc.ExitCode } else { -1 }
        Assert-Check ($nodeProc.HasExited -and $nodeExit -eq 0 -and $nodeFailCount -eq 0 -and -not $nodeFailReported) "CC-01/P01/P02/VIEW-01: audit-t489 Node suite passes (exit=$nodeExit, fail=$nodeFailCount)"
    } finally {
        $nodeProc.Dispose()
    }

    # VIEW-P2-2 - runtime fail-closed check for a ../ traversal registry entry.
    $traversalRegistry = Join-Path $fullTempRoot 'registry.json'
    $traversalConfig = @{
        projects = @(
            @{ id = 'escape'; name = 'Traversal'; roots = @('../outside-dir') }
        )
    }
    [IO.File]::WriteAllText($traversalRegistry, ($traversalConfig | ConvertTo-Json -Depth 8), $utf8)

    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try {
        $probe.Start()
        $freePort = [int]$probe.LocalEndpoint.Port
    } finally {
        $probe.Stop()
    }

    $viewerScript = Join-Path $repoRoot 'scripts/project-viewer.ps1'
    $viewerInfo = [Diagnostics.ProcessStartInfo]::new($pwshExe)
    $viewerInfo.UseShellExecute = $false
    $viewerInfo.CreateNoWindow = $true
    $viewerInfo.RedirectStandardOutput = $true
    $viewerInfo.RedirectStandardError = $true
    foreach ($arg in @('-NoLogo', '-NoProfile', '-File', $viewerScript, '-RegistryPath', $traversalRegistry, '-Port', "$freePort")) {
        $viewerInfo.ArgumentList.Add($arg)
    }
    $viewerProc = [Diagnostics.Process]::Start($viewerInfo)
    try {
        $errTask = $viewerProc.StandardError.ReadToEndAsync()
        $outTask = $viewerProc.StandardOutput.ReadToEndAsync()
        $exitedInTime = $viewerProc.WaitForExit(10000)
        if (-not $exitedInTime) {
            $viewerProc.Kill($true)
            $null = $viewerProc.WaitForExit(5000)
        }
        $null = $errTask.Wait(2000)
        $null = $outTask.Wait(2000)
        $errText = if ($errTask.IsCompleted) { $errTask.Result } else { '' }
        $outText = if ($outTask.IsCompleted) { $outTask.Result } else { '' }
        $combined = "$errText`n$outText"
        $viewerExit = if ($viewerProc.HasExited) { $viewerProc.ExitCode } else { -1 }
        $rejectHint = $combined -match '(?i)traversal|plain|invalid|escape|path|\.\.'
        Assert-Check ($exitedInTime -and $viewerExit -ne 0 -and $rejectHint) "VIEW-P2-2: project-viewer.ps1 fails closed on ../ traversal (exit=$viewerExit)"
    } finally {
        $viewerProc.Dispose()
    }

    # VIEW-P2-2 - static path-guard checks on project-viewer.ps1.
    $viewerSource = [IO.File]::ReadAllText($viewerScript, $utf8)
    $tokens = $null
    $parseErrors = $null
    $viewerAst = [Management.Automation.Language.Parser]::ParseFile($viewerScript, [ref]$tokens, [ref]$parseErrors)
    Assert-Check ($parseErrors.Count -eq 0) 'VIEW-P2-2: project-viewer.ps1 parses without syntax errors'
    $plainPathCalls = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.CommandAst] -and $node.GetCommandName() -ieq 'Assert-PlainPath'
    }, $true))
    Assert-Check ($plainPathCalls.Count -ge 6) 'VIEW-P2-2: Assert-PlainPath guards multiple path sources'
    $callTexts = @($plainPathCalls | ForEach-Object { $_.Extent.Text })
    Assert-Check (@($callTexts | Where-Object { $_ -match 'RegistryPath' }).Count -ge 1) 'VIEW-P2-2: Assert-PlainPath guards the registry path'
    Assert-Check (@($callTexts | Where-Object { $_ -match '\$folder|\$root|\$source|\$File|\$path\b' }).Count -ge 1) 'VIEW-P2-2: Assert-PlainPath guards project paths'
    Assert-Check (@($callTexts | Where-Object { $_ -match 'decisionsPath' }).Count -ge 1) 'VIEW-P2-2: Assert-PlainPath guards decisions path'
    Assert-Check (@($callTexts | Where-Object { $_ -match 'historyPath' }).Count -ge 1) 'VIEW-P2-2: Assert-PlainPath guards history path'

    $viewerLines = @($viewerSource -split '\r?\n')
    $htmlGuarded = $false
    for ($i = 0; $i -lt $viewerLines.Count; $i++) {
        if ($viewerLines[$i] -match 'project-viewer\.html') {
            $start = [Math]::Max(0, $i - 6)
            $end = [Math]::Min($viewerLines.Count - 1, $i + 6)
            $window = $viewerLines[$start..$end]
            if (@($window | Where-Object { $_ -match 'Assert-PlainPath' }).Count -ge 1) {
                $htmlGuarded = $true
                break
            }
        }
    }
    Assert-Check $htmlGuarded 'VIEW-P2-2: Assert-PlainPath guards project-viewer.html before it is read'
    $traversalLines = @($viewerLines | Where-Object {
        [regex]::IsMatch($_, '(\\?\.){2}') -and $_ -match '(?i)throw|-match|-notmatch|-like|INVALID|TRAVERSAL|reject|path'
    })
    Assert-Check ($traversalLines.Count -ge 1) 'VIEW-P2-2: project-viewer.ps1 contains explicit .. traversal rejection'

    # VIEW-P2-1 - HTML checks on project-viewer.html.
    $htmlPath = Join-Path $repoRoot 'scripts/project-viewer.html'
    $html = [IO.File]::ReadAllText($htmlPath, $utf8)
    $dlOpens = [regex]::Matches($html, '<dl\b').Count
    $dlCloses = [regex]::Matches($html, '</dl>').Count
    Assert-Check ($dlOpens -gt 0 -and $dlOpens -eq $dlCloses) "VIEW-P2-1: every <dl> is closed (open=$dlOpens, close=$dlCloses)"

    $cssRules = [regex]::Matches($html, '(?s)([^{}]{1,240})\{([^{}]*)\}')
    $dlGridRules = @($cssRules | Where-Object {
        $selector = $_.Groups[1].Value
        $body = $_.Groups[2].Value
        ($selector -match '(?i)(?:^|[\s,>.+#])(?:dl|[a-z0-9_-]*dl[a-z0-9_-]*|metrics)(?=$|[\s,>.+#:])') -and
            ($body -match '(?i)display\s*:\s*grid|grid-template-columns')
    })
    Assert-Check ($dlGridRules.Count -ge 1) 'VIEW-P2-1: CSS applies grid layout to dl metric lists'

    $loadFn = [regex]::Match($html, '(?s)async function load\(refresh\)\s*\{(.*?)\n\}')
    $loadBody = if ($loadFn.Success) { $loadFn.Groups[1].Value } else { '' }
    $intervalFn = [regex]::Match($html, '(?s)autoRefreshTimer\s*=\s*setInterval\(\(\)\s*=>\s*\{(.*?)\n\s*\},')
    $intervalBody = if ($intervalFn.Success) { $intervalFn.Groups[1].Value } else { '' }
    $sddRefreshed = ($loadBody -match 'loadProjectSdd\s*\(') -or ($intervalBody -match 'loadProjectSdd\s*\(|project-sdd')
    Assert-Check ($intervalFn.Success -and $sddRefreshed) 'VIEW-P2-1: auto-refresh reloads project-sdd so SDD metrics do not go stale'

    $i18n = [regex]::Match($html, '(?s)const I18N = \{(.*?)\n\};')
    Assert-Check $i18n.Success 'VIEW-P2-1: I18N dictionary extracted'
    $i18nBody = if ($i18n.Success) { $i18n.Groups[1].Value } else { '' }
    $ruEntries = Get-I18nLocaleEntries $i18nBody 'ru'
    $enEntries = Get-I18nLocaleEntries $i18nBody 'en'
    Assert-Check ($ruEntries.Count -gt 0 -and $enEntries.Count -gt 0) 'VIEW-P2-1: i18n defines English and Russian dictionaries'
    $ruKeys = @($ruEntries | ForEach-Object { $_.Key } | Sort-Object)
    $enKeys = @($enEntries | ForEach-Object { $_.Key } | Sort-Object)
    Assert-Check (($ruKeys -join ',') -ceq ($enKeys -join ',')) 'VIEW-P2-1: ru/en i18n keys are balanced'
    $emptyTranslations = @(($ruEntries + $enEntries) | Where-Object { [string]::IsNullOrWhiteSpace($_.Value) })
    Assert-Check ($emptyTranslations.Count -eq 0) 'VIEW-P2-1: ru/en i18n has no empty translations'
    Assert-Check ($ruKeys -contains 'vel.heatmapTitle' -and $enKeys -contains 'vel.heatmapTitle') 'VIEW-P2-1: heatmap label is localized in ru and en'
} catch {
    Assert-Check $false "Unexpected error: $($_.Exception.Message)"
} finally {
    if (Test-Path -LiteralPath $fullTempRoot) {
        [IO.Directory]::Delete($fullTempRoot, $true)
    }
}

Write-Host "SUMMARY: total=$($passed + $failed) pass=$passed fail=$failed"
if ($failed -gt 0) { exit 1 }
