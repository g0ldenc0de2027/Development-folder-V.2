#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path,
    [switch]$VerifyOnly,
    [ValidatePattern('\A(?:[a-f0-9]{40}|[a-f0-9]{64})\z')]
    [string]$TrustedMainSha,
    [string]$CanonicalMainRoot
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($TrustedMainSha -and -not $VerifyOnly) { throw 'PORTABLE_HOOK_TRUSTED_MAIN_REQUIRES_VERIFY_ONLY' }
if ($CanonicalMainRoot -and -not $TrustedMainSha) { throw 'PORTABLE_HOOK_CANONICAL_ROOT_REQUIRES_TRUSTED_MAIN' }

function Assert-NoReparseChain {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$Label,
        [switch]$RequireExists
    )
    $full = [IO.Path]::GetFullPath($Path)
    if ($RequireExists -and -not (Test-Path -LiteralPath $full)) {
        throw "PORTABLE_HOOK_PATH_MISSING:$Label"
    }
    $cursor = $full
    while (-not [string]::IsNullOrWhiteSpace($cursor)) {
        if (Test-Path -LiteralPath $cursor) {
            $attributes = [IO.File]::GetAttributes($cursor)
            if (($attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "PORTABLE_HOOK_REPARSE_POINT:$Label"
            }
        }
        $parent = [IO.Directory]::GetParent($cursor)
        $cursor = if ($null -eq $parent) { $null } else { $parent.FullName }
    }
    return $full
}

function Get-PortableHookShimContent {
    param([Parameter(Mandatory)][ValidateSet('pre-commit','commit-msg','pre-push','pre-auto-gc')][string]$HookName)
    $template = @'
#!/bin/sh
set -eu
hook_name="__HOOK_NAME__"
main_root=
main_count=0
first_non_bare=
current_path=
current_branch=
current_bare=0

finish_stanza() {
    if [ -n "$current_path" ]; then
        if [ "$current_bare" -eq 0 ] && [ -z "$first_non_bare" ]; then
            first_non_bare=$current_path
        fi
        if [ "$current_branch" = "refs/heads/main" ]; then
            main_root=$current_path
            main_count=$((main_count + 1))
        fi
    fi
    current_path=
    current_branch=
    current_bare=0
}

worktree_list=$(git worktree list --porcelain | tr -d '\r') || {
    echo "portable-hook ($hook_name): could not enumerate git worktrees" >&2
    exit 1
}
old_ifs=$IFS
IFS='
'
set -f
for line in $worktree_list; do
    case "$line" in
        '')
            finish_stanza
            ;;
        'worktree '*)
            finish_stanza
            current_path=${line#worktree }
            ;;
        'branch '*)
            current_branch=${line#branch }
            ;;
        'bare')
            current_bare=1
            ;;
    esac
done
set +f
IFS=$old_ifs
finish_stanza

if [ "$main_count" -gt 1 ]; then
    echo "portable-hook ($hook_name): multiple main worktrees detected; fail closed" >&2
    exit 1
fi
if [ -z "$main_root" ] && [ -n "$first_non_bare" ]; then
    main_root=$first_non_bare
fi
if [ -z "$main_root" ]; then
    echo "portable-hook ($hook_name): canonical main worktree could not be resolved" >&2
    exit 1
fi
if [ -L "$main_root/.githooks" ] || [ ! -d "$main_root/.githooks" ]; then
    echo "portable-hook ($hook_name): canonical .githooks directory missing or reparse point" >&2
    exit 1
fi
target_hook="$main_root/.githooks/$hook_name"
if [ -L "$target_hook" ] || [ ! -f "$target_hook" ]; then
    echo "portable-hook ($hook_name): canonical hook '$hook_name' missing or reparse point" >&2
    exit 1
fi
exec /bin/sh "$target_hook" "$@"
'@
    return ($template.Replace('__HOOK_NAME__', $HookName).Replace("`r`n", "`n").TrimEnd("`n") + "`n")
}

$repoRoot = Assert-NoReparseChain -Path $RepositoryRoot -Label 'RepositoryRoot' -RequireExists
Import-Module (Join-Path $PSScriptRoot '../lib/GitIdentity.psm1') -Force
$commonDirResult = Invoke-CleanGit -RepositoryRoot $repoRoot -Arguments @('rev-parse','--path-format=absolute','--git-common-dir')
if ($commonDirResult.ExitCode -ne 0 -or $commonDirResult.Lines.Count -ne 1 -or [string]::IsNullOrWhiteSpace($commonDirResult.Lines[0])) {
    throw 'PORTABLE_HOOK_COMMON_DIR_UNVERIFIABLE'
}
$commonDir = Assert-NoReparseChain -Path $commonDirResult.Lines[0].Trim() -Label 'GitCommonDir' -RequireExists
$hooksDir = Assert-NoReparseChain -Path (Join-Path $commonDir 'hooks') -Label 'GitCommonHooksDir'
$hookNames = @('pre-commit','commit-msg','pre-push','pre-auto-gc')
$utf8NoBom = [Text.UTF8Encoding]::new($false)

if ($VerifyOnly) {
    $null = & git -C $repoRoot config --get-all core.hooksPath 2>$null
    $hooksPathExit = $LASTEXITCODE
    if ($hooksPathExit -eq 0) {
        throw 'PORTABLE_HOOK_CORE_HOOKSPATH_STILL_SET'
    }
    if ($hooksPathExit -notin @(0, 1)) {
        throw 'PORTABLE_HOOK_CONFIG_READ_FAILED'
    }
    $null = Assert-NoReparseChain -Path $hooksDir -Label 'GitCommonHooksDir' -RequireExists
    foreach ($hookName in $hookNames) {
        $hookPath = Assert-NoReparseChain -Path (Join-Path $hooksDir $hookName) -Label $hookName -RequireExists
        $item = Get-Item -LiteralPath $hookPath -Force -ErrorAction Stop
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "PORTABLE_HOOK_INVALID_FILE:$hookName"
        }
        $expected = $utf8NoBom.GetBytes((Get-PortableHookShimContent -HookName $hookName))
        if ($item.Length -ne $expected.Length -or
            [Convert]::ToHexString([IO.File]::ReadAllBytes($hookPath)) -cne [Convert]::ToHexString($expected)) {
            throw "PORTABLE_HOOK_SHIM_DRIFT:$hookName"
        }
    }
    if ($TrustedMainSha) {
        $mainRoot = $repoRoot
        if ($CanonicalMainRoot) {
            $mainRoot = Assert-NoReparseChain -Path $CanonicalMainRoot -Label 'CanonicalMainRoot' -RequireExists
            $mainCommon = Invoke-CleanGit -RepositoryRoot $mainRoot -Arguments @('rev-parse','--path-format=absolute','--git-common-dir')
            if ($mainCommon.ExitCode -ne 0 -or $mainCommon.Lines.Count -ne 1 -or
                [IO.Path]::GetFullPath($mainCommon.Lines[0]) -ine $commonDir) {
                throw 'PORTABLE_HOOK_CANONICAL_REPOSITORY_MISMATCH'
            }
        }
        $branch = Invoke-CleanGit -RepositoryRoot $mainRoot -Arguments @('symbolic-ref','--quiet','HEAD')
        $head = Invoke-CleanGit -RepositoryRoot $mainRoot -Arguments @('rev-parse','--verify','HEAD^{commit}')
        if ($branch.ExitCode -ne 0 -or $branch.StdOut.Trim() -cne 'refs/heads/main' -or
            $head.ExitCode -ne 0 -or $head.StdOut.Trim() -ine $TrustedMainSha) {
            throw 'PORTABLE_HOOK_TRUSTED_MAIN_MISMATCH'
        }

        $relativeHooks = @($hookNames | ForEach-Object { ".githooks/$_" })
        $tree = Invoke-CleanGit -RepositoryRoot $mainRoot -Arguments (@('ls-tree',$TrustedMainSha,'--') + $relativeHooks)
        if ($tree.ExitCode -ne 0) { throw 'PORTABLE_HOOK_TRUSTED_TREE_UNAVAILABLE' }
        $expectedBlobs = @{}
        foreach ($entry in $tree.Lines) {
            if ($entry -cnotmatch '^100(?:644|755) blob ([0-9a-f]+)\t(\.githooks/[a-z-]+)$' -or
                $Matches[1].Length -ne $TrustedMainSha.Length) {
                throw 'PORTABLE_HOOK_TRUSTED_TREE_ENTRY_INVALID'
            }
            $expectedBlobs[$Matches[2]] = $Matches[1]
        }

        foreach ($hookName in $hookNames) {
            $relative = ".githooks/$hookName"
            if (-not $expectedBlobs.ContainsKey($relative)) { throw "PORTABLE_HOOK_TRUSTED_BLOB_MISSING:$hookName" }
            $hookFile = Assert-NoReparseChain -Path (Join-Path $mainRoot $relative) -Label $relative -RequireExists
            if (-not (Test-Path -LiteralPath $hookFile -PathType Leaf)) { throw "PORTABLE_HOOK_INVALID_FILE:$relative" }
            $actualBlob = Invoke-CleanGit -RepositoryRoot $mainRoot -Arguments @('hash-object','--no-filters','--',$hookFile)
            if ($actualBlob.ExitCode -ne 0 -or $actualBlob.StdOut.Trim() -cne $expectedBlobs[$relative]) {
                throw "PORTABLE_HOOK_CANONICAL_DRIFT:$hookName"
            }
        }
        Write-Output "PASS: canonical .githooks files match trusted main $TrustedMainSha"
    }
    Write-Output 'PASS: portable canonical Git hook shims verified (core.hooksPath unset)'
    exit 0
}

$null = & git -C $repoRoot config --local --unset-all core.hooksPath 2>$null
if ($LASTEXITCODE -notin @(0, 5)) {
    throw 'PORTABLE_HOOK_UNSET_HOOKSPATH_FAILED'
}
$global:LASTEXITCODE = 0
if (-not (Test-Path -LiteralPath $hooksDir -PathType Container)) {
    [void][IO.Directory]::CreateDirectory($hooksDir)
}
$hooksDir = Assert-NoReparseChain -Path $hooksDir -Label 'GitCommonHooksDir' -RequireExists

foreach ($hookName in $hookNames) {
    $hookPath = Join-Path $hooksDir $hookName
    if (Test-Path -LiteralPath $hookPath) {
        $item = Get-Item -LiteralPath $hookPath -Force -ErrorAction Stop
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "PORTABLE_HOOK_TARGET_UNSAFE:$hookName"
        }
    }
    $content = Get-PortableHookShimContent -HookName $hookName
    [IO.File]::WriteAllText($hookPath, $content, $utf8NoBom)
}

Write-Output 'PASS: portable canonical Git hook shims installed in shared git-common-dir/hooks (core.hooksPath unset)'
