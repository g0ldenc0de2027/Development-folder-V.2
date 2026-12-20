#Requires -Version 7.6
Set-StrictMode -Version Latest

function Resolve-DfDesignEngineDir {
    param([Parameter(Mandatory)][string]$ControlPlaneRoot)
    $dir = Join-Path $ControlPlaneRoot 'control-center\design-system'
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) {
        throw "DESIGN_ENGINE_MISSING:$dir"
    }
    return $dir
}

function Invoke-DfDesignNodeScript {
    param(
        [Parameter(Mandatory)][string]$ScriptPath,
        [AllowEmptyCollection()][string[]]$Arguments = @(),
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [string]$StdInText = ''
    )
    if (-not (Test-Path -LiteralPath $ScriptPath -PathType Leaf)) {
        throw "DESIGN_ENGINE_SCRIPT_MISSING:$ScriptPath"
    }
    $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCmd) {
        throw 'DESIGN_ENGINE_NODE_MISSING'
    }
    $psi = [Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $nodeCmd.Source
    $psi.WorkingDirectory = $WorkingDirectory
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    if (-not [string]::IsNullOrEmpty($StdInText)) {
        $psi.RedirectStandardInput = $true
    }
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $psi.ArgumentList.Add($ScriptPath)
    foreach ($arg in $Arguments) {
        $psi.ArgumentList.Add([string]$arg)
    }

    $proc = [Diagnostics.Process]::Start($psi)
    if (-not [string]::IsNullOrEmpty($StdInText)) {
        $inBytes = [Text.UTF8Encoding]::new($false).GetBytes($StdInText)
        $proc.StandardInput.BaseStream.Write($inBytes, 0, $inBytes.Length)
        $proc.StandardInput.Close()
    }
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit(60000)) {
        try { $proc.Kill($true) } catch {}
        throw 'DESIGN_ENGINE_TIMEOUT'
    }
    [Threading.Tasks.Task]::WaitAll(@($outTask, $errTask))
    return [pscustomobject]@{
        ExitCode = $proc.ExitCode
        StdOut   = $outTask.Result
        StdErr   = $errTask.Result
    }
}

function Invoke-DfDesignTokens {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [ValidateSet('build', 'check')][string]$Mode = 'check',
        [string]$TokensPath = '',
        [ValidateSet('', 'tailwind-v4', 'ts', 'flutter', 'xaml', 'cli', 'variables', 'all')][string]$Target = '',
        [string]$OutDir = ''
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'generate.mjs'
    $argsList = [Collections.Generic.List[string]]::new()
    if ($Mode -ceq 'check' -and [string]::IsNullOrWhiteSpace($Target)) {
        $argsList.Add('--check')
    }
    if (-not [string]::IsNullOrWhiteSpace($TokensPath)) {
        $argsList.Add('--tokens')
        $argsList.Add($TokensPath)
    }
    if (-not [string]::IsNullOrWhiteSpace($Target)) {
        $argsList.Add('--target')
        $argsList.Add($Target)
    }
    if (-not [string]::IsNullOrWhiteSpace($OutDir)) {
        $argsList.Add('--out')
        $argsList.Add($OutDir)
    }

    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @($argsList) -WorkingDirectory $ControlPlaneRoot
    $manifestPath = Join-Path $engineDir 'dist\tokens.manifest.json'
    $manifest = if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
        Get-Content -LiteralPath $manifestPath -Raw -Encoding utf8 | ConvertFrom-Json
    } else { $null }

    return [ordered]@{
        status    = if ($res.ExitCode -eq 0) { 'pass' } else { 'fail' }
        mode      = $Mode
        target    = if ($Target) { $Target } else { 'core' }
        exitCode  = $res.ExitCode
        message   = $res.StdOut.Trim()
        error     = $res.StdErr.Trim()
        stats     = if ($manifest) { $manifest.stats } else { $null }
    }
}

function Invoke-DfDesignSynthesize {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [string]$ProjectId = 'df-product',
        [string]$Domain = 'saas analytics workbench',
        [ValidateSet('bespoke', 'family', 'utility-lite')][string]$IdentityMode = 'bespoke'
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'synthesizer.mjs'
    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @('--project', $ProjectId, '--domain', $Domain, '--identity', $IdentityMode) -WorkingDirectory $ControlPlaneRoot
    if ($res.ExitCode -ne 0) {
        throw "DESIGN_SYNTHESIZE_FAILED:$($res.StdErr.Trim())"
    }
    $parsed = $res.StdOut | ConvertFrom-Json
    return [ordered]@{
        status                    = 'pass'
        projectId                 = $ProjectId
        identityMode              = $parsed.identityMode
        conceptCount              = @($parsed.concepts).Count
        allBelowPortfolioThreshold = [bool]$parsed.allBelowPortfolioThreshold
        concepts                  = @($parsed.concepts)
    }
}

function Search-DfDesignCatalog {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$Query
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'synthesizer.mjs'
    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @('--query', $Query) -WorkingDirectory $ControlPlaneRoot
    if ($res.ExitCode -ne 0) {
        throw "DESIGN_CATALOG_SEARCH_FAILED:$($res.StdErr.Trim())"
    }
    return ($res.StdOut | ConvertFrom-Json)
}

function Get-DfDesignThemes {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ControlPlaneRoot)
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $themesPath = Join-Path $engineDir 'dist\themes-18.json'
    if (-not (Test-Path -LiteralPath $themesPath -PathType Leaf)) {
        $null = Invoke-DfDesignTokens -ControlPlaneRoot $ControlPlaneRoot -Mode build
    }
    return (Get-Content -LiteralPath $themesPath -Raw -Encoding utf8 | ConvertFrom-Json)
}

function Invoke-DfDesignAudit {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$ProjectRoot,
        [switch]$Strict,
        [string]$SarifOutPath = ''
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $validatePath = Join-Path $engineDir 'validate.mjs'

    $scanTarget = $ProjectRoot
    $ccUiDir = Join-Path $ProjectRoot 'control-center\src\ui\views\design-system-view.mjs'
    if (Test-Path -LiteralPath $ccUiDir -PathType Leaf) {
        $scanArgs = @($ccUiDir)
    } else {
        $scanArgs = @('--scan', $scanTarget)
    }

    $jsonRes = Invoke-DfDesignNodeScript -ScriptPath $validatePath -Arguments ($scanArgs + @('--json')) -WorkingDirectory $ProjectRoot
    $report = if (-not [string]::IsNullOrWhiteSpace($jsonRes.StdOut)) {
        $jsonRes.StdOut | ConvertFrom-Json
    } else {
        [pscustomobject]@{ pass = $false; score = 0; blockerCount = 1; verdict = 'FAIL'; findings = @() }
    }

    if (-not [string]::IsNullOrWhiteSpace($SarifOutPath)) {
        $sarifRes = Invoke-DfDesignNodeScript -ScriptPath $validatePath -Arguments ($scanArgs + @('--sarif')) -WorkingDirectory $ProjectRoot
        if ([string]::IsNullOrWhiteSpace($sarifRes.StdOut)) {
            throw 'DESIGN_SARIF_GENERATION_FAILED'
        }
        $parentDir = Split-Path -Parent ([IO.Path]::GetFullPath($SarifOutPath))
        if (-not (Test-Path -LiteralPath $parentDir -PathType Container)) {
            $null = New-Item -ItemType Directory -Path $parentDir -Force
        }
        $utf8NoBom = [Text.UTF8Encoding]::new($false)
        $tmpFile = Join-Path $parentDir ('.' + [IO.Path]::GetFileName($SarifOutPath) + '.' + $PID + '.tmp')
        [IO.File]::WriteAllText($tmpFile, ($sarifRes.StdOut -replace "`r`n", "`n"), $utf8NoBom)
        [IO.File]::Move($tmpFile, $SarifOutPath, $true)
    }

    $manifestFile = Join-Path $engineDir 'dist\tokens.manifest.json'
    if (-not (Test-Path -LiteralPath $manifestFile -PathType Leaf)) {
        $null = Invoke-DfDesignTokens -ControlPlaneRoot $ControlPlaneRoot -Mode build
    }
    $tokensCheck = Invoke-DfDesignTokens -ControlPlaneRoot $ControlPlaneRoot -Mode check
    $passed = ($jsonRes.ExitCode -eq 0) -and ($tokensCheck.status -ceq 'pass')
    if ($Strict -and [double]$report.score -lt 9.0) {
        $passed = $false
    }

    return [ordered]@{
        status       = if ($passed) { 'pass' } else { 'fail' }
        score        = [double]$report.score
        verdict      = [string]$report.verdict
        blockerCount = [int]$report.blockerCount
        tokensStatus = $tokensCheck.status
        sarifPath    = if ($SarifOutPath) { [IO.Path]::GetFileName($SarifOutPath) } else { $null }
        findings     = @($report.findings)
    }
}

function Invoke-DfDesignCompileDna {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [string]$DnaJson = '',
        [string]$Archetype = '',
        [string]$ProjectId = 'df-product',
        [string]$Targets = 'tailwind-v4,ts,variables',
        [string]$OutDir = '',
        [switch]$IncludeFileContents
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'dna-compiler.mjs'
    $argsList = [Collections.Generic.List[string]]::new()
    $stdinPayload = ''
    if (-not [string]::IsNullOrWhiteSpace($DnaJson)) {
        $argsList.Add('--stdin')
        $stdinPayload = $DnaJson
    } elseif (-not [string]::IsNullOrWhiteSpace($Archetype)) {
        $argsList.Add('--archetype')
        $argsList.Add($Archetype)
        $argsList.Add('--project')
        $argsList.Add($ProjectId)
    } else {
        throw 'DESIGN_DNA_INPUT_REQUIRED'
    }
    $argsList.Add('--targets')
    $argsList.Add($Targets)
    if (-not [string]::IsNullOrWhiteSpace($OutDir)) {
        $argsList.Add('--out')
        $argsList.Add($OutDir)
    }
    if ($IncludeFileContents) {
        $argsList.Add('--json-files')
    }
    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @($argsList) -WorkingDirectory $ControlPlaneRoot -StdInText $stdinPayload
    if ($res.ExitCode -ne 0) {
        throw "DESIGN_COMPILE_DNA_FAILED:$($res.StdErr.Trim())"
    }
    return ($res.StdOut | ConvertFrom-Json)
}

function Get-DfDesignRegistry {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [string]$Category = '',
        [string]$Maturity = ''
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $regPath = Join-Path $engineDir 'registry.json'
    if (-not (Test-Path -LiteralPath $regPath -PathType Leaf)) {
        throw "DESIGN_REGISTRY_MISSING:$regPath"
    }
    $reg = [IO.File]::ReadAllText($regPath, [Text.UTF8Encoding]::new($false)) | ConvertFrom-Json
    $filtered = @($reg.components | Where-Object {
        ([string]::IsNullOrWhiteSpace($Category) -or $_.category -ceq $Category) -and
        ([string]::IsNullOrWhiteSpace($Maturity) -or $_.maturity -ceq $Maturity)
    })
    return [ordered]@{
        schema     = [string]$reg.schema_id
        version    = [string]$reg.version
        total      = @($reg.components).Count
        filtered   = $filtered.Count
        components = $filtered
    }
}

function Invoke-DfDesignValidateUiSpec {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$UiSpecJson,
        [string]$DnaJson = ''
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'uispec-validator.mjs'
    $uiObj = $UiSpecJson | ConvertFrom-Json
    $wrapper = [ordered]@{ uiSpec = $uiObj }
    if (-not [string]::IsNullOrWhiteSpace($DnaJson)) {
        $wrapper['dna'] = ($DnaJson | ConvertFrom-Json)
    }
    $payload = $wrapper | ConvertTo-Json -Depth 20 -Compress
    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @('--stdin') -WorkingDirectory $ControlPlaneRoot -StdInText $payload
    if ([string]::IsNullOrWhiteSpace($res.StdOut)) {
        throw "DESIGN_UISPEC_FAILED:$($res.StdErr.Trim())"
    }
    return ($res.StdOut | ConvertFrom-Json)
}

function Get-DfDesignComponent {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$ComponentId,
        [ValidateSet('web', 'webview2', 'flutter')][string]$Platform = 'web'
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'registry-templates.mjs'
    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @('--get', $ComponentId, '--platform', $Platform) -WorkingDirectory $ControlPlaneRoot
    if ($res.ExitCode -ne 0) {
        throw "DESIGN_COMPONENT_GET_FAILED:$($res.StdErr.Trim())"
    }
    return ($res.StdOut | ConvertFrom-Json)
}

function Install-DfDesignComponent {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ControlPlaneRoot,
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$ComponentId,
        [ValidateSet('web', 'webview2', 'flutter')][string]$Platform = 'web',
        [switch]$DryRun,
        [switch]$Force
    )
    $engineDir = Resolve-DfDesignEngineDir -ControlPlaneRoot $ControlPlaneRoot
    $scriptPath = Join-Path $engineDir 'registry-templates.mjs'
    $argsList = [Collections.Generic.List[string]]::new()
    $argsList.Add('--add')
    $argsList.Add($ComponentId)
    $argsList.Add('--project')
    $argsList.Add($ProjectRoot)
    $argsList.Add('--platform')
    $argsList.Add($Platform)
    if ($DryRun) { $argsList.Add('--dry-run') }
    if ($Force) { $argsList.Add('--force') }
    $res = Invoke-DfDesignNodeScript -ScriptPath $scriptPath -Arguments @($argsList) -WorkingDirectory $ControlPlaneRoot
    if ($res.ExitCode -ne 0) {
        throw "DESIGN_COMPONENT_ADD_FAILED:$($res.StdErr.Trim())"
    }
    return ($res.StdOut | ConvertFrom-Json)
}

Export-ModuleMember -Function @(
    'Invoke-DfDesignTokens',
    'Invoke-DfDesignSynthesize',
    'Invoke-DfDesignCompileDna',
    'Get-DfDesignRegistry',
    'Get-DfDesignComponent',
    'Install-DfDesignComponent',
    'Invoke-DfDesignValidateUiSpec',
    'Search-DfDesignCatalog',
    'Get-DfDesignThemes',
    'Invoke-DfDesignAudit'
)
