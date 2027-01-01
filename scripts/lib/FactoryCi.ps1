#Requires -Version 7.6
# The catalog comes from the trusted DF checkout, never from the target repository.
function Get-FactoryCiHash([string]$Text) {
    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($Text))).ToLowerInvariant()
}

function New-FactoryCiBundle {
    param(
        [string]$Name,
        [object[]]$Selected,
        [ValidateSet('bootstrap','release')][string]$CiMode,
        [ValidateSet('cloud','cloud-lean','hybrid-private')][string]$RunnerMode = 'cloud',
        [string]$RunnerLabel = ''
    )
    if ($Name -cnotmatch '\A[a-z][a-z0-9-]{1,48}\z') { throw 'FACTORY_INVALID_PROJECT_NAME' }
    $effectiveLabel = ''
    if ($RunnerMode -eq 'hybrid-private') {
        $effectiveLabel = if ($RunnerLabel) { $RunnerLabel } else { "$Name-win" }
        if ($effectiveLabel -cnotmatch '\A[a-z0-9][a-z0-9-]{1,48}\z') { throw 'CI_INVALID_RUNNER_LABEL' }
    }
    $ids = @($Selected | ForEach-Object { $_['id'] })
    $tools = [ordered]@{}
    $commands = [Collections.Generic.List[string]]::new()
    foreach ($sp in $Selected) {
        if ($sp.id -cnotmatch '\A[a-z0-9-]+\z') { throw 'BAD_PROFILE_ID' }
        foreach ($tool in $sp.miseTools.Keys) {
            $v = [string]$sp.miseTools[$tool]
            if ($tools.Contains($tool) -and $tools[$tool] -cne $v) { throw "CI_TOOL_CONFLICT:$tool" }
            $tools[$tool] = $v
        }
        $field = $CiMode + 'CiCommands'
        if (!$sp.Contains($field) -or !$sp[$field].Count) {
            if ($CiMode -eq 'release') { throw "CI_RELEASE_UNSUPPORTED:$($sp.id)" }
            $field = 'ciCommands'
        }
        if (!$sp.Contains($field) -or !$sp[$field].Count) { throw 'CI_STEPS_REQUIRED' }
        foreach ($line in $sp[$field]) {
            if ($line -isnot [string] -or !$line.Trim() -or $line -match '[\r\n]|\$\{\{|:\s|\s#') { throw 'UNSUPPORTED_ACTION' }
            if (!$commands.Contains($line)) { $commands.Add($line) }
        }
    }
    $jobs = [Collections.Generic.List[object]]::new()
    # A linear DAG is intentional until per-step filesystem isolation is available.
    function Add-FactoryJob($Id, $Kind, $Value, $Label = '') {
        $needs = @()
        if ($jobs.Count) { $needs = @($jobs[-1].id) }
        $jobs.Add([ordered]@{ id=$Id; kind=$Kind; value=$Value; label=$Label; needs=$needs; required=$true })
    }
    Add-FactoryJob checkout setup 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'
    Add-FactoryJob spec run 'test -f spec/spec.md && test -f plan/lifecycle-state.json' 'Walking Skeleton Spec Check'
    if ('ts-web' -in $ids -or 'flutter-app' -in $ids) {
        Add-FactoryJob design run 'test -f design/design-brief.json && test -f design/design-dna.json && test -f design/ux-states.json' 'Design System Artifacts Check'
    }
    if ($tools.Count) { Add-FactoryJob mise setup 'jdx/mise-action@c37c93293d6b742fc901e1406b8f764f6fb19dac # v2' }
    if ('flutter-app' -in $ids) { Add-FactoryJob flutter setup 'subosito/flutter-action@1a449444c387b1966244ae4d4f8c696479add0b2 # v2' }
    foreach ($command in $commands) { Add-FactoryJob ('check-' + (Get-FactoryCiHash $command).Substring(0,16)) run $command }
    $plan = [ordered]@{ schemaVersion=1; name=$Name; profiles=$ids; mode=$CiMode; tools=$tools; jobs=$jobs }
    if ($RunnerMode -ne 'cloud') {
        $plan['runnerMode'] = $RunnerMode
        if ($effectiveLabel) { $plan['runnerLabel'] = $effectiveLabel }
    }
    $files = [ordered]@{}
    $ciLines = [Collections.Generic.List[string]]::new()
    $ciLines.Add("name: ci-$Name")
    $ciLines.Add('')
    $ciLines.Add('on:')
    if ($RunnerMode -eq 'cloud') {
        $ciLines.Add('  pull_request:')
        $ciLines.Add('  push:')
        $ciLines.Add('    branches: [main]')
    } else {
        $ciLines.Add('  pull_request:')
        $ciLines.Add('    types: [opened, synchronize, reopened, ready_for_review]')
        $ciLines.Add('  push:')
        $ciLines.Add('    branches: [main]')
        $ciLines.Add('  workflow_dispatch:')
        if ($RunnerMode -eq 'hybrid-private') {
            $ciLines.Add('    inputs:')
            $ciLines.Add('      runner_mode:')
            $ciLines.Add('        description: Execution target (self-hosted or cloud-ubuntu)')
            $ciLines.Add('        type: choice')
            $ciLines.Add('        default: self-hosted')
            $ciLines.Add('        options:')
            $ciLines.Add('          - self-hosted')
            $ciLines.Add('          - cloud-ubuntu')
        }
    }
    $ciLines.Add('')
    $ciLines.Add('permissions:')
    $ciLines.Add('  contents: read')
    $ciLines.Add('')
    $ciLines.Add('jobs:')
    $ciLines.Add('  verify:')
    if ($RunnerMode -ne 'cloud') {
        $ciLines.Add('    if: ${{ github.event_name != ''pull_request'' || github.event.pull_request.draft == false }}')
    }
    if ($RunnerMode -eq 'hybrid-private') {
        $ciLines.Add("    runs-on: `${{ (github.event.repository.private == true && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository) && !((github.event_name == 'workflow_dispatch' && inputs.runner_mode == 'cloud-ubuntu') || (github.event_name != 'workflow_dispatch' && vars.CI_RUNNER_MODE == 'cloud'))) && '$effectiveLabel' || 'ubuntu-latest' }}")
    } else {
        $ciLines.Add('    runs-on: ubuntu-latest')
    }
    $ciLines.Add('    timeout-minutes: 20')
    $ciLines.Add('    steps:')
    $localSteps = [Collections.Generic.List[string]]::new()
    foreach ($job in $jobs) {
        if ($job.kind -eq 'setup') { $ciLines.Add("      - uses: $($job.value)"); continue }
        if ($job.label) {
            $ciLines.Add("      - name: $($job.label)")
            $ciLines.Add("        run: $($job.value)")
        } else { $ciLines.Add("      - run: $($job.value)") }
        $localSteps.Add($job.value)
    }
    if ($RunnerMode -ne 'cloud') {
        $ciLines.Add('      - name: Write verification receipt summary (0 MB storage)')
        $ciLines.Add('        if: always()')
        $ciLines.Add('        shell: pwsh')
        $ciLines.Add("        run: Add-Content -LiteralPath `$env:GITHUB_STEP_SUMMARY -Value `"### CI receipt (`$env:GITHUB_SHA) - mode=$RunnerMode`" -Encoding utf8")
    }
    $files['.github/workflows/ci.yml'] = $ciLines -join "`n"
    $gitScrubLines = if ($RunnerMode -ne 'cloud') {
        @('unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_QUARANTINE_PATH GIT_NAMESPACE GIT_SUPER_PREFIX')
    } else { @() }
    $files['scripts/local-ci.sh'] = (@(
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'umask 077'
    ) + $gitScrubLines + @(
        'cd "$(dirname "$0")/.."',
        'sha=$(git rev-parse --verify HEAD)',
        '[[ $# == 1 && "$1" == "$sha" ]] || { echo "Expected approved HEAD" >&2; exit 2; }',
        'git diff --quiet HEAD -- scripts/local-ci.sh || exit 3',
        'git ls-files --error-unmatch scripts/local-ci.sh >/dev/null',
        'reports=$(git rev-parse --absolute-git-dir)/local-ci',
        'mkdir -p "$reports"',
        'report=$(mktemp "$reports/$sha.XXXXXXXX")',
        'echo "Report $report"',
        'work=$(mktemp -d)',
        'trap ''rm -rf -- "$work"'' EXIT',
        'git clone -q --no-local --no-checkout --single-branch -- . "$work/repo"',
        'git -C "$work/repo" remote remove origin',
        'git -C "$work/repo" checkout -q --detach "$sha"',
        '(',
        'cd "$work/repo"',
        'echo "revision=$sha"',
        ('echo "profiles=' + ($ids -join ',') + ' mode=' + $CiMode + '"')
    ) + @($localSteps | ForEach-Object { '( ' + $_ + ' )' }) + @(
        ') 2>&1 | tee "$report"',
        '[[ $(git rev-parse HEAD) == "$sha" ]] || exit 4',
        'echo "PASS $sha" | tee -a "$report"'
    )) -join "`n"
    if ($RunnerMode -ne 'cloud') {
        $files['.githooks/pre-push'] = (@(
            '#!/usr/bin/env sh',
            'set -eu',
            'ZERO_SHA="0000000000000000000000000000000000000000"',
            'unset GIT_DIR GIT_WORK_TREE GIT_COMMON_DIR GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_PREFIX GIT_QUARANTINE_PATH GIT_NAMESPACE GIT_SUPER_PREFIX',
            'head_sha=$(git rev-parse --verify HEAD)',
            'has_push_update=0',
            'while read -r _local_ref local_sha _remote_ref _remote_sha; do',
            '  if [ "$local_sha" = "$ZERO_SHA" ]; then continue; fi',
            '  has_push_update=1',
            '  if [ "$local_sha" != "$head_sha" ]; then',
            '    echo "pre-push: refusing to push commit $local_sha != checked HEAD $head_sha" >&2',
            '    exit 2',
            '  fi',
            'done',
            'if [ "$has_push_update" -eq 0 ]; then exit 0; fi',
            'exec bash scripts/local-ci.sh "$head_sha"'
        )) -join "`n"
    }
    if ($RunnerMode -eq 'hybrid-private') {
        $runnerDirLine = "`$runnerDir = if (`$env:DF_RUNNER_DIR) { `$env:DF_RUNNER_DIR } else { Join-Path `$env:SystemDrive 'actions-runner/$Name' }"
        $files['scripts/runner-on-demand.ps1'] = (@(
            'param([switch]$Listen, [int]$IdleTimeoutSec = 25, [int]$MaxWaitSec = 600, [string]$Repo = "")',
            '$ErrorActionPreference = "Stop"',
            $runnerDirLine,
            'if (-not $Repo) {',
            '  $remoteUrl = (git config --get remote.origin.url 2>$null)',
            '  if ($remoteUrl -and $remoteUrl -match "github\.com[:/]([^/]+/[^/\.]+)(?:\.git)?$") { $Repo = $Matches[1] }',
            '}',
            'if (-not $Repo -or $Repo -notmatch "^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$") { throw "RUNNER_REPO_REQUIRED" }',
            '$metaRaw = gh repo view $Repo --json isPrivate,visibility 2>$null',
            'if ($LASTEXITCODE -ne 0 -or -not $metaRaw) { throw "REPO_VISIBILITY_UNVERIFIED" }',
            '$meta = $metaRaw | ConvertFrom-Json',
            'if ($meta.isPrivate -ne $true -or [string]$meta.visibility.ToUpperInvariant() -ne "PRIVATE") {',
            '  throw "PUBLIC_REPO_SELF_HOSTED_FORBIDDEN"',
            '}',
            '$runCmd = Join-Path $runnerDir "run.cmd"',
            '$runnerCfgPath = Join-Path $runnerDir ".runner"',
            'if (-not (Test-Path -LiteralPath $runCmd) -or -not (Test-Path -LiteralPath $runnerCfgPath)) {',
            '  throw "RUNNER_NOT_CONFIGURED:$runnerDir"',
            '}',
            '$runnerMeta = Get-Content -LiteralPath $runnerCfgPath -Raw | ConvertFrom-Json',
            '$expectedUrl = "https://github.com/$Repo"',
            '$actualUrl = ([string]$runnerMeta.gitHubUrl).TrimEnd("/")',
            'if ($actualUrl -ine $expectedUrl) {',
            '  throw "RUNNER_REPO_MISMATCH:$actualUrl!=$expectedUrl"',
            '}',
            'if ($Listen) { Push-Location $runnerDir; try { & $runCmd; exit $LASTEXITCODE } finally { Pop-Location } }',
            '$proc = Start-Process -FilePath $runCmd -WorkingDirectory $runnerDir -PassThru -NoNewWindow',
            '$startedAt = Get-Date; $lastActiveAt = Get-Date; $timedOut = $false',
            'try {',
            '  while (-not $proc.HasExited) {',
            '    Start-Sleep -Seconds 5',
            '    $now = Get-Date',
            '    $qRaw = gh api "repos/$Repo/actions/runs?status=queued&per_page=10" --jq ".total_count" 2>$null; $qCode = $LASTEXITCODE',
            '    $pRaw = gh api "repos/$Repo/actions/runs?status=in_progress&per_page=10" --jq ".total_count" 2>$null; $pCode = $LASTEXITCODE',
            '    if ($qCode -ne 0 -or $pCode -ne 0 -or -not $qRaw -or -not $pRaw) {',
            '      $lastActiveAt = $now',
            '    } else {',
            '      $pending = [int]$qRaw + [int]$pRaw',
            '      if ($pending -gt 0) { $lastActiveAt = $now }',
            '      elseif (($now - $lastActiveAt).TotalSeconds -ge $IdleTimeoutSec) { break }',
            '    }',
            '    if (($now - $startedAt).TotalSeconds -ge $MaxWaitSec) { $timedOut = $true; break }',
            '  }',
            '} finally {',
            '  if ($proc -and -not $proc.HasExited) { cmd /c "taskkill /PID $($proc.Id) /T /F" > $null 2>&1 }',
            '}',
            'if ($timedOut) { throw "RUNNER_DRAIN_TIMEOUT" }'
        )) -join "`n"
    }
    $files['plan/local-ci.json'] = $plan | ConvertTo-Json -Depth 10
    foreach ($k in @($files.Keys)) { $files[$k] = $files[$k].Replace("`r`n","`n").TrimEnd() + "`n" }
    return @{ files=$files; plan=$plan }
}

# Resolve literal paths, including absent files, without following project links.
function Resolve-FactoryCiPath($Root, $Relative) {
    $p = $Root
    foreach ($part in $Relative.Split('/')) {
        if (!$part -or $part -in '.', '..' -or $part -match '[:\\]') { throw 'CI_INVALID_PATH' }
        $p = Join-Path $p $part
        $item = [IO.FileInfo]::new($p)
        if ($item.LinkTarget -or ($item.Attributes -ne -1 -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
            throw "CI_LINK_BLOCKED:$Relative"
        }
    }
    return $p
}

function Read-FactoryCiText($Root, $Relative) {
    $p = Resolve-FactoryCiPath $Root $Relative
    if ([IO.Directory]::Exists($p)) { throw "CI_EXPECTED_FILE:$Relative" }
    if (![IO.File]::Exists($p)) { return $null }
    if ([IO.FileInfo]::new($p).Length -gt 2097152) { throw "CI_FILE_TOO_LARGE:$Relative" }
    return [IO.File]::ReadAllText($p,$script:FactoryUtf8).Replace("`r`n","`n")
}

function Invoke-DfCiProject {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string[]]$Profiles, [string]$Name,
        [ValidateSet('bootstrap','release')][string]$CiMode,
        [ValidateSet('cloud','cloud-lean','hybrid-private')][string]$RunnerMode,
        [string]$RunnerLabel,
        [hashtable]$ToolVersions=@{}, [switch]$IncludeWorkflow,
        [string]$ApplyDigest, [switch]$ShowContent, [ValidatePattern('\A[a-fA-F0-9]{64}\z')][string]$RecoverDigest
    )
    $root = Assert-KbLocalPath -Path $ProjectRoot -MustExist:$true
    if (![IO.Directory]::Exists($root)) { throw 'CI_DIRECTORY_REQUIRED' }
    if ($PSBoundParameters.ContainsKey('RecoverDigest')) {
        if ($PSBoundParameters.ContainsKey('ApplyDigest')) { throw 'CI_RECOVERY_EXCLUSIVE' }
        return Restore-FactoryCiJournal $root $RecoverDigest
    }
    $lockPath = Resolve-FactoryCiPath $root '.df-ci-install.lock'
    if ($PSBoundParameters.ContainsKey('ApplyDigest') -and (Test-Path -LiteralPath $lockPath)) {
        throw "CI_RECOVERY_REQUIRED:$lockPath"
    }
    $cfg = Read-ProjectProfilesCatalog -ControlPlaneRoot (Split-Path $PSScriptRoot -Parent | Split-Path -Parent)
    $detected = [ordered]@{}
    $markers = [ordered]@{
        'ts-web'='tsconfig.json'; 'py-api'='src/app.py'; 'go-service'='go.mod'
        'flutter-app'='pubspec.yaml'; 'docker-infra'='compose.dev.yaml'
        'rust-service'='Cargo.toml'; 'py-data'='src/pipeline.py'; 'db-stack'='compose.data.yaml'
    }
    foreach ($k in $markers.Keys) {
        if ([IO.File]::Exists((Resolve-FactoryCiPath $root $markers[$k]))) { $detected[$k]=$markers[$k] }
    }
    $dotnet = @([IO.Directory]::EnumerateFiles($root,'*.csproj'))
    if ($dotnet.Count) { $detected['dotnet-api']='*.csproj' }
    $package = Read-FactoryCiText $root 'package.json'
    if ($package -and $package -match '"typescript"\s*:') { $detected['ts-web']='package.json:typescript' }
    $py = Read-FactoryCiText $root 'pyproject.toml'
    if ($py -match '(?i)fastapi') { $detected['py-api']='pyproject.toml:fastapi' }
    if ($py -match '(?i)polars|pandas') { $detected['py-data']='pyproject.toml:data' }
    $prior = Read-FactoryCiText $root 'plan/local-ci.json'
    $old = @{}
    if ($prior) {
        try {
            $parsed = $prior | ConvertFrom-Json -AsHashtable
            if ($parsed -is [Collections.IDictionary] -and $parsed['schemaVersion'] -eq 1) { $old = $parsed }
        } catch { Write-Verbose 'Invalid project plan, compare against detected stack.' }
    }
    if (!$Name) { $Name = if ($old['name']) { $old.name } else { Split-Path $root -Leaf } }
    if (!$CiMode) { $CiMode = if ($old['mode']) { $old.mode } else { 'bootstrap' } }
    if (!$RunnerMode) { $RunnerMode = if ($old['runnerMode']) { $old.runnerMode } else { 'cloud' } }
    if (!$RunnerLabel -and $old['runnerLabel']) { $RunnerLabel = [string]$old['runnerLabel'] }
    if (!$Profiles) {
        $Profiles = if ($old['profiles']) { $old.profiles } else { @($detected.Keys) }
    }
    if (!$Profiles) { throw 'CI_UNDETECTED_STACK: specify -Profiles' }
    $selected = foreach ($p in ($Profiles | Select-Object -Unique)) {
        $match = @($cfg.profiles | Where-Object { $_.id -ceq $p })
        if ($match.Count -ne 1) { throw "FACTORY_UNKNOWN_PROFILE:$p" }
        $match[0]
    }
    $bundle = New-FactoryCiBundle -Name $Name -Selected @($selected) -CiMode $CiMode -RunnerMode $RunnerMode -RunnerLabel $RunnerLabel
    $issues = [Collections.Generic.List[string]]::new()
    if (Test-Path -LiteralPath $lockPath) { $issues.Add('RECOVERY_REQUIRED') }
    if (![IO.Directory]::Exists((Join-Path $root '.git')) -and ![IO.File]::Exists((Join-Path $root '.git'))) { $issues.Add('NO_GIT') }
    if ($package -and 'ts-web' -notin $Profiles) { $issues.Add('REVIEW_PACKAGE_JSON') }
    if ($py -and 'py-api' -notin $Profiles -and 'py-data' -notin $Profiles) { $issues.Add('REVIEW_PYPROJECT') }
    foreach ($k in $detected.Keys) {
        if ($k -cnotin $Profiles) { $issues.Add("UNDECLARED_STACK:$k") }
    }
    if ($dotnet.Count -gt 1) { $issues.Add('AMBIGUOUS_DOTNET_ROOT') }
    $needed = @('spec/spec.md','plan/lifecycle-state.json')
    if ('ts-web' -in $Profiles -or 'flutter-app' -in $Profiles) {
        $needed += @('design/design-brief.json','design/design-dna.json','design/ux-states.json')
    }
    $locks = @{'ts-web'='pnpm-lock.yaml';'py-api'='uv.lock';'py-data'='uv.lock';'dotnet-api'='packages.lock.json';'flutter-app'='pubspec.lock';'rust-service'='Cargo.lock'}
    $inputs = @{'ts-web'='package.json';'py-api'='pyproject.toml';'py-data'='pyproject.toml'}
    foreach ($p in $Profiles) {
        if ($inputs[$p]) { $needed += $inputs[$p] }
        elseif (!$detected.Contains($p)) { $issues.Add("MISSING_STACK_INPUT:$p") }
        if ($CiMode -eq 'release' -and $locks[$p]) { $needed += $locks[$p] }
    }
    foreach ($file in ($needed | Select-Object -Unique)) {
        if (![IO.File]::Exists((Resolve-FactoryCiPath $root $file))) { $issues.Add("MISSING:$file") }
    }
    $mise = Read-FactoryCiText $root 'mise.toml'
    $rawVersions = [ordered]@{}
    $versions = [ordered]@{}
    $availability = [ordered]@{}
    $required = [ordered]@{ git=''; bash='' }
    foreach ($k in $bundle.plan.tools.Keys) { $required[$k]=$bundle.plan.tools[$k] }
    if ('flutter-app' -in $Profiles) { $required['flutter']='' }
    if ('docker-infra' -in $Profiles -or 'db-stack' -in $Profiles) { $required['docker-compose']='2' }
    foreach ($tool in $required.Keys) {
        $expected = $required[$tool]
        $pattern = '^' + [regex]::Escape($expected) + '(?:\.\d+)*$'
        if (!$expected) { $pattern='^\d+(?:\.\d+)*$' }
        $setting = '(?m)^\s*'+[regex]::Escape($tool)+'\s*=\s*"([^"]+)"'
        if ($bundle.plan.tools.Contains($tool)) {
            $pins = [regex]::Matches([string]$mise,$setting)
            if ($pins.Count -ne 1) { $issues.Add("PIN_UNVERIFIED:$tool") }
            elseif ($pins[0].Groups[1].Value -notmatch $pattern) { $issues.Add("PIN_MISMATCH:$tool") }
            if ($tool -in 'node','python') {
                $pin = Read-FactoryCiText $root ('.'+$tool+'-version')
                if ($pin -and $pin.Trim().TrimStart('v') -notmatch $pattern) { $issues.Add("VERSION_FILE_MISMATCH:$tool") }
            }
        }
        $exe = switch($tool){'rust' {'cargo'} 'docker-compose' {'docker'} default {$tool}}
        $availability[$tool] = [bool](Get-Command -Name $exe -CommandType Application -ErrorAction SilentlyContinue)
        $actual = [string]$ToolVersions[$tool]
        $rawVersions[$tool] = $actual
        $versions[$tool] = if (!$availability[$tool] -and !$actual) { 'missing' } elseif (!$actual) { 'unknown' } elseif ($actual -cmatch $pattern) { 'compatible' } else { 'incompatible' }
        if ($versions[$tool] -ne 'compatible') { $issues.Add("TOOL_$($versions[$tool]):$tool") }
    }
    # A previous project manifest alone is not authority to replace manual content.
    # Only byte-equivalent trusted renderings of these profiles are auto-updatable.
    $alternateMode = if ($CiMode -eq 'release') { 'bootstrap' } else { 'release' }
    $trustedPriorModes = [Collections.Generic.List[object]]::new()
    $trustedPriorModes.Add((New-FactoryCiBundle -Name $Name -Selected @($selected) -CiMode $alternateMode -RunnerMode $RunnerMode -RunnerLabel $RunnerLabel))
    $priorRunnerMode = if ($old['runnerMode'] -in 'cloud','cloud-lean','hybrid-private') { [string]$old['runnerMode'] } else { 'cloud' }
    $priorRunnerLabel = if ($old['runnerLabel'] -is [string] -and $old['runnerLabel'] -cmatch '\A[a-z0-9][a-z0-9-]{1,48}\z') { [string]$old['runnerLabel'] } else { '' }
    if ($priorRunnerMode -cne $RunnerMode -or $priorRunnerLabel -cne $RunnerLabel) {
        $trustedPriorModes.Add((New-FactoryCiBundle -Name $Name -Selected @($selected) -CiMode $CiMode -RunnerMode $priorRunnerMode -RunnerLabel $priorRunnerLabel))
        $trustedPriorModes.Add((New-FactoryCiBundle -Name $Name -Selected @($selected) -CiMode $alternateMode -RunnerMode $priorRunnerMode -RunnerLabel $priorRunnerLabel))
    }
    $changes = [Collections.Generic.List[object]]::new()
    $inputHashes = [ordered]@{}
    $sources = @($needed) + @($markers.Values) + @('package.json','pyproject.toml','mise.toml','.node-version','.python-version') +
        @($dotnet | ForEach-Object { [IO.Path]::GetFileName($_) })
    foreach ($src in ($sources | Sort-Object -Unique -CaseSensitive)) {
        $sourcePath = Resolve-FactoryCiPath $root $src
        $inputHashes[$src] = if ([IO.File]::Exists($sourcePath)) { (Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash } else { '' }
    }
    foreach ($rel in $bundle.files.Keys) {
        $current = Read-FactoryCiText $root $rel
        $before = if ($null -ne $current) { Get-FactoryCiHash $current } else { '' }
        $targetPath = Resolve-FactoryCiPath $root $rel
        $rawBefore = if ($before) { (Get-FileHash -LiteralPath $targetPath -Algorithm SHA256).Hash } else { '' }
        $after = Get-FactoryCiHash $bundle.files[$rel]
        $matchesTrustedPrior = $false
        foreach ($cand in $trustedPriorModes) {
            if ($cand.files.Contains($rel) -and [string]::Equals($current,$cand.files[$rel],[StringComparison]::Ordinal)) {
                $matchesTrustedPrior = $true
                break
            }
        }
        $action = if ($before -ceq $after) { 'same' } elseif (!$before) { 'create' }
            elseif ($matchesTrustedPrior) { 'update' } else { 'conflict' }
        $enabled = $IncludeWorkflow.IsPresent -or $rel -ne '.github/workflows/ci.yml'
        $changes.Add([ordered]@{path=$rel;action=$action;enabled=$enabled;before=$before;rawBefore=$rawBefore;after=$after})
        if ($action -ne 'same') { $issues.Add("DRIFT:$rel") }
    }
    $token = Get-FactoryCiHash (ConvertTo-Json -InputObject @($root,$changes,$issues,$rawVersions,$availability,$detected,$inputHashes) -Depth 8 -Compress)
    $pending = @($changes | Where-Object { $_.enabled -and $_.action -ne 'same' })
    $result = [ordered]@{name=$Name; mode=$CiMode; profiles=$bundle.plan.profiles; detected=$detected
        tools=$versions; onPath=$availability; issues=$issues; changes=$changes; digest=$token; ready=($issues.Count -eq 0)
        status='preview'; graph=$bundle.plan.jobs}
    if ($ShowContent) { $result['proposed']=$bundle.files }
    if ($PSBoundParameters.ContainsKey('ApplyDigest')) {
        if (Test-Path -LiteralPath $lockPath) { throw 'CI_RECOVERY_REQUIRED' }
        if (![string]::Equals($token,$ApplyDigest,[StringComparison]::Ordinal)) { throw 'CI_STALE_PREVIEW' }
        if (@($pending | ForEach-Object { $_.action }) -contains 'conflict') { throw 'CI_LOCAL_CHANGES' }
        if ($pending.Count) { Install-FactoryCiFiles $root $pending $bundle.files }
        $result.status = if ($pending.Count) { 'applied-recheck' } else { 'unchanged' }
    }
    [pscustomobject]$result
}

# The exclusive lock doubles as the recovery journal. Only failed rollback
# entries are replayable. An empty or incomplete lock requires manual inspection.
function Undo-FactoryCiEntry($Root, $Entry) {
    $target = Resolve-FactoryCiPath $Root $Entry.path
    $backup = Resolve-FactoryCiPath $Root ($Entry.path + '.' + $Entry.id + '.previous')
    $temp = Resolve-FactoryCiPath $Root ($Entry.path + '.' + $Entry.id + '.tmp')
    if ([IO.Directory]::Exists($target) -or [IO.Directory]::Exists($backup) -or [IO.Directory]::Exists($temp)) {
        throw 'CI_EXPECTED_FILE'
    }
    $restore = $Entry.saved -and [IO.File]::Exists($backup)
    if ($restore -and (Get-FileHash -LiteralPath $backup -ErrorAction Stop).Hash -ne $Entry.before) {
        throw 'CI_BACKUP_CHANGED'
    }
    if ($Entry.saved -and !$restore) {
        # A previous recovery may already have completed the rename.
        if (![IO.File]::Exists($target) -or (Get-FileHash -LiteralPath $target -ErrorAction Stop).Hash -ne $Entry.before) {
            throw 'CI_BACKUP_MISSING'
        }
    } elseif ($Entry.published -and [IO.File]::Exists($target)) {
        if ((Get-FileHash -LiteralPath $target -ErrorAction Stop).Hash -ne $Entry.after) { throw 'CI_CONCURRENT_WRITE' }
        [IO.File]::Move($target,$temp)
        if ((Get-FileHash -LiteralPath $temp -ErrorAction Stop).Hash -ne $Entry.after) {
            [IO.File]::Move($temp,$target)
            throw 'CI_CONCURRENT_WRITE'
        }
    }
    if ($restore) {
        [IO.File]::Move($backup,$target)
    }
    if ($Entry.staged -and [IO.File]::Exists($temp)) {
        if ((Get-FileHash -LiteralPath $temp -ErrorAction Stop).Hash -ne $Entry.after) { throw 'CI_TEMP_CHANGED' }
        [IO.File]::Delete($temp)
    }
}

function Restore-FactoryCiJournal($Root, $Digest) {
    $path = Resolve-FactoryCiPath $Root '.df-ci-install.lock'
    if ([IO.Directory]::Exists($path)) { throw 'CI_RECOVERY_INVALID' }
    if (![IO.File]::Exists($path)) { return [pscustomobject]@{status='nothing-to-recover'} }
    try { $stream = [IO.File]::Open($path,'Open','ReadWrite','None') }
    catch { throw 'CI_RECOVERY_BUSY' }
    try {
        if (!$stream.Length -or $stream.Length -gt 16384) { throw 'CI_RECOVERY_INVALID' }
        $bytes = [byte[]]::new($stream.Length)
        $stream.ReadExactly($bytes,0,$bytes.Length)
        if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)) -ne $Digest) { throw 'CI_RECOVERY_STALE' }
        try {
            $log = $script:FactoryUtf8.GetString($bytes) | ConvertFrom-Json -AsHashtable -DateKind String -Depth 5
            if ($log -isnot [Collections.IDictionary] -or $log.schema -isnot [string] -or
                $log.root -isnot [string] -or $log.schema -cne 'df-ci-rollback-v1' -or $log.root -cne $Root -or
                $log.entries -isnot [array] -or $log.entries.Count -lt 1 -or $log.entries.Count -gt 5) { throw 'format' }
            $seen = @{}
            foreach ($e in $log.entries) {
                if ($e -isnot [Collections.IDictionary] -or $e.path -isnot [string] -or $e.path -cnotin '.github/workflows/ci.yml','scripts/local-ci.sh','plan/local-ci.json','.githooks/pre-push','scripts/runner-on-demand.ps1' -or
                    $seen.ContainsKey($e.path) -or $e.id -isnot [string] -or $e.id -cnotmatch '\A[a-f0-9]{32}\z' -or
                    $e.after -isnot [string] -or $e.after -notmatch '\A[a-f0-9]{64}\z' -or
                    $e.saved -isnot [bool] -or $e.published -isnot [bool] -or $e.staged -isnot [bool] -or
                    !$e.staged -or ($e.saved -and ($e.before -isnot [string] -or $e.before -notmatch '\A[a-f0-9]{64}\z'))) {
                    throw 'entry'
                }
                $seen[$e.path] = $true
            }
        } catch { throw 'CI_RECOVERY_INVALID' }
        foreach ($e in $log.entries) {
            try { Undo-FactoryCiEntry $Root $e }
            catch { throw "CI_RECOVERY_REQUIRED:$($e.path)" }
        }
    } finally { $stream.Dispose() }
    [IO.File]::Delete($path)
    [pscustomobject]@{status='recovered'; recoveredCount=$log.entries.Count}
}

function Install-FactoryCiFiles($Root,$Pending,$Contents) {
    $journal = [Collections.Generic.List[object]]::new()
    $lockPath = Resolve-FactoryCiPath $Root '.df-ci-install.lock'
    $lock = [IO.File]::Open($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    $release = $false
    try {
        foreach ($change in $Pending) {
            $rel = $change.path
            $target = Resolve-FactoryCiPath $Root $rel
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            $target = Resolve-FactoryCiPath $Root $rel
            $id = [guid]::NewGuid().ToString('N')
            $temp = "$target.$id.tmp"
            $backup = "$target.$id.previous"
            $entry = @{path=$rel; id=$id; staged=$false; saved=$false; published=$false; before=''; after=$change.after}
            $journal.Add($entry)
            $stream = [IO.File]::Open($temp,[IO.FileMode]::CreateNew)
            $entry.staged = $true
            try {
                $bytes = $script:FactoryUtf8.GetBytes($Contents[$rel])
                $stream.Write($bytes,0,$bytes.Length)
                $stream.Flush($true)
            } finally { $stream.Dispose() }
            if ($change.action -eq 'update') {
                $entry.before = $change.rawBefore
                [IO.File]::Move($target,$backup)
                $entry.saved = $true
                $entry.before = (Get-FileHash -LiteralPath $backup -ErrorAction Stop).Hash
                $previous = [IO.File]::ReadAllText($backup,$script:FactoryUtf8).Replace("`r`n","`n")
                if ((Get-FactoryCiHash $previous) -cne $change.before -or $entry.before -cne $change.rawBefore) {
                    throw 'CI_STALE_PREVIEW'
                }
            }
            [IO.File]::Move($temp,$target)
            $entry.published=$true
        }
        $release = $true
    } catch {
        $pendingUndo = [Collections.Generic.List[object]]::new()
        for ($i=$journal.Count-1; $i -ge 0; $i--) {
            try { Undo-FactoryCiEntry $Root $journal[$i] }
            catch { $pendingUndo.Add($journal[$i]) }
        }
        if ($pendingUndo.Count) {
            $log = [ordered]@{schema='df-ci-rollback-v1';root=$Root;entries=$pendingUndo}
            $bytes = $script:FactoryUtf8.GetBytes(($log | ConvertTo-Json -Depth 5 -Compress))
            $lock.Write($bytes,0,$bytes.Length)
            $lock.Flush($true)
            throw "CI_RECOVERY_REQUIRED:$lockPath"
        }
        $release = $true
        throw
    } finally {
        $lock.Dispose()
        if ($release) { [IO.File]::Delete($lockPath) }
    }
    foreach ($entry in $journal) {
        if ($entry.saved) {
            $backup = Resolve-FactoryCiPath $Root ($entry.path + '.' + $entry.id + '.previous')
            if ((Get-FileHash -LiteralPath $backup -ErrorAction Stop).Hash -ne $entry.before) { throw 'CI_BACKUP_CHANGED' }
            [IO.File]::Delete($backup)
        }
    }
}
