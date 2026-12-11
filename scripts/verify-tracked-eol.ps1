#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$RepositoryRoot = (Split-Path -Parent $PSScriptRoot)
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

Import-Module (Join-Path $PSScriptRoot 'lib/GitIdentity.psm1') -Force
$root = (Resolve-Path -LiteralPath $RepositoryRoot).Path
$result = Invoke-CleanGit -RepositoryRoot $root -Arguments @('ls-files', '--eol', '-z')
if ($result.ExitCode -ne 0) { throw 'EOL_TRACKED_FILES_UNAVAILABLE' }

$violations = @(foreach ($record in $result.StdOut.Split([char]0, [StringSplitOptions]::RemoveEmptyEntries)) {
    $delimiter = $record.IndexOf([char]9)
    if ($delimiter -le 0) { throw 'EOL_UNEXPECTED_GIT_RECORD' }
    $fields = [regex]::Match($record.Substring(0, $delimiter), '^i/(?<index>\S*)\s+w/(?<worktree>\S*)\s+attr/(?<attribute>.*?)\s*$')
    if (-not $fields.Success) { throw 'EOL_UNEXPECTED_GIT_RECORD' }
    $index = $fields.Groups['index'].Value
    $worktree = $fields.Groups['worktree'].Value
    $requiresLf = $fields.Groups['attribute'].Value -match '(?:^|\s)eol=lf(?:\s|$)'
    if ($index -eq 'mixed' -or $worktree -eq 'mixed' -or ($requiresLf -and ($index -eq 'crlf' -or $worktree -eq 'crlf'))) {
        $name = ConvertTo-Json -InputObject $record.Substring($delimiter + 1) -Compress
        "${name}: i/$index w/$worktree"
    }
})
if ($violations.Count) { throw ("EOL_POLICY_VIOLATION:`n" + ($violations -join "`n")) }
'PASS: tracked files match the Git line-ending policy'
