#Requires -Version 7.6
[CmdletBinding()]
param(
    [string]$ProjectRoot,
    [string]$IndexPath,
    [string]$AuditLogPath,
    [string]$CallerProjectId,
    [string]$CallerRole = 'role:lead-ai'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ([string]::IsNullOrWhiteSpace($ProjectRoot)) {
    $ProjectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
}

Import-Module (Join-Path $PSScriptRoot 'lib/DfMcp.psm1') -Force

$utf8NoBom = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8NoBom
[Console]::OutputEncoding = $utf8NoBom

$context = @{
    ProjectRoot            = $ProjectRoot
    IndexPath              = $IndexPath
    AuditLogPath           = $AuditLogPath
    DefaultCallerProjectId = $CallerProjectId
    DefaultCallerRole      = $CallerRole
}

$stdin = [IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8NoBom)
$stdout = [IO.StreamWriter]::new([Console]::OpenStandardOutput(), $utf8NoBom)
$stdout.NewLine = "`n"
try {
    while ($null -ne ($line = $stdin.ReadLine())) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $reply = Invoke-McpRequest -RequestJson $line -Context $context
        if ($null -ne $reply) {
            $stdout.WriteLine($reply)
            $stdout.Flush()
        }
    }
} finally {
    $stdout.Dispose()
    $stdin.Dispose()
}
