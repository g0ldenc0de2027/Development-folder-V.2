#Requires -Version 7.6
Set-StrictMode -Version Latest

Import-Module (Join-Path $PSScriptRoot 'GitIdentity.psm1') -ErrorAction Stop

function Assert-PlainTempDirectory([string]$Path) {
    for ($directory = [IO.DirectoryInfo]::new($Path); $null -ne $directory; $directory = $directory.Parent) {
        $item = Get-Item -LiteralPath $directory.FullName -Force -ErrorAction Stop
        if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "TEMP_GUARD_UNSAFE_DIRECTORY:$($directory.FullName)"
        }
    }
}

function New-DfOwnedTempDirectory {
    param(
        [Parameter(Mandatory)][ValidatePattern('\A[a-z][a-z0-9-]{0,28}\z')][string]$Prefix,
        [string]$Parent = [IO.Path]::GetTempPath()
    )

    $parentPath = [IO.Path]::TrimEndingDirectorySeparator([IO.Path]::GetFullPath($Parent))
    Assert-PlainTempDirectory $parentPath
    $git = Invoke-CleanGit -RepositoryRoot $parentPath -Arguments @('rev-parse', '--git-dir')
    if ($git.ExitCode -ne 128 -or $git.StdErr -notmatch '^fatal: not a git repository(?:\s|$)') {
        throw "TEMP_GUARD_OUTSIDE_REPOSITORY_REQUIRED:$parentPath"
    }
    return New-DfOwnedDirectoryCore -Prefix $Prefix -ParentPath $parentPath
}

function New-DfOwnedPublicationDirectory {
    param(
        [Parameter(Mandatory)][ValidatePattern('\A[a-z][a-z0-9-]{0,28}\z')][string]$Prefix,
        [Parameter(Mandatory)][string]$Destination
    )
    # Publishing uses a same-volume rename of the payload into the destination.
    $parentPath = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Destination))
    if (!$parentPath) { throw "TEMP_GUARD_PUBLICATION_PARENT_REQUIRED:$Destination" }
    Assert-PlainTempDirectory $parentPath
    return New-DfOwnedDirectoryCore -Prefix $Prefix -ParentPath $parentPath
}

function New-DfOwnedDirectoryCore([string]$Prefix, [string]$ParentPath) {

    $token = [guid]::NewGuid().ToString('N')
    $name = $Prefix + '-' + $token.Substring(0, 12)
    $root = Join-Path $parentPath $name
    $marker = Join-Path $root '.df-temp-owner'
    $payload = Join-Path $root 'payload'
    New-Item -ItemType Directory -Path ([WildcardPattern]::Escape($parentPath)) -Name $name -ErrorAction Stop | Out-Null
    try {
        Assert-PlainTempDirectory $root
        $stream = [IO.File]::Open($marker, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        try {
            $bytes = [Text.Encoding]::ASCII.GetBytes($token)
            $stream.Write($bytes, 0, $bytes.Length)
        } finally {
            $stream.Dispose()
        }
        [IO.Directory]::CreateDirectory($payload) | Out-Null
    } catch {
        # A partially initialized directory is retained for inspection if it cannot be proven empty.
        $setupError = $_
        try {
            Assert-PlainTempDirectory $root
            [IO.Directory]::Delete($root, $false)
        } catch {
            [Console]::Error.WriteLine("TEMP_GUARD_SETUP_RETAINED: '$root': $($_.Exception.Message)")
        }
        throw $setupError
    }

    return [pscustomobject]@{ Root = $root; Parent = $parentPath; Name = $name; Token = $token; Payload = $payload }
}

function Remove-DfOwnedTempDirectory {
    param(
        [Parameter(Mandatory)]$Directory,
        [System.Management.Automation.ErrorRecord]$PrimaryError
    )

    $root = [IO.Path]::GetFullPath($Directory.Root)
    try {
        if ([IO.Path]::GetDirectoryName($root) -ine $Directory.Parent -or
            [IO.Path]::GetFileName($root) -cne $Directory.Name -or
            $Directory.Token -cnotmatch '\A[0-9a-f]{32}\z') {
            throw 'TEMP_GUARD_OWNER_MISMATCH'
        }
        Assert-PlainTempDirectory $root
        $marker = Join-Path $root '.df-temp-owner'
        $payload = Join-Path $root 'payload'
        $file = Get-Item -LiteralPath $marker -Force -ErrorAction Stop
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $file.Length -ne 32 -or [IO.File]::ReadAllText($marker) -cne $Directory.Token) {
            throw 'TEMP_GUARD_OWNER_MISMATCH'
        }

        $entries = @(Get-ChildItem -LiteralPath $root -Force -ErrorAction Stop)
        $unexpected = @($entries | Where-Object Name -CNotIn @('.df-temp-owner', 'payload'))
        if ($unexpected.Count) { throw 'TEMP_GUARD_UNEXPECTED_CONTENT' }

        if ($entries.Name -ccontains 'payload') {
            Assert-PlainTempDirectory $payload
            $pending = [Collections.Generic.Stack[string]]::new()
            $pending.Push($payload)
            while ($pending.Count) {
                foreach ($entry in (Get-ChildItem -LiteralPath $pending.Pop() -Force -ErrorAction Stop)) {
                    if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                        throw "TEMP_GUARD_UNSAFE_ENTRY:$($entry.FullName)"
                    }
                    if ($entry.PSIsContainer) { $pending.Push($entry.FullName) }
                }
            }
            # Delete the payload first so a failed cleanup keeps the ownership marker for diagnosis.
            Remove-Item -LiteralPath $payload -Recurse -Force -ErrorAction Stop
            if (Test-Path -LiteralPath $payload -ErrorAction Stop) { throw 'TEMP_GUARD_PAYLOAD_RETAINED' }
        }

        [IO.File]::Delete($marker)
        [IO.Directory]::Delete($root, $false)
        if (Test-Path -LiteralPath $root -ErrorAction Stop) { throw 'TEMP_GUARD_DIRECTORY_RETAINED' }
    } catch {
        $message = "TEMP_GUARD_CLEANUP_FAILED: '$root': $($_.Exception.Message)"
        if ($null -ne $PrimaryError) {
            [Console]::Error.WriteLine($message)
            return
        }
        throw [IO.IOException]::new($message, $_.Exception)
    }
}

Export-ModuleMember -Function New-DfOwnedTempDirectory, New-DfOwnedPublicationDirectory, Remove-DfOwnedTempDirectory
