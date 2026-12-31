#Requires -Version 7.6
param([Parameter(Mandatory)][string]$ProjectRoot, [Parameter(Mandatory)][string]$AuditFile)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $ProjectRoot 'scripts/lib/DfMcp.psm1') -Force
$context = @{ ProjectRoot = $ProjectRoot; AuditLogPath = $AuditFile; DefaultCallerProjectId = 'sample-01'; DefaultCallerRole = 'role:lead-ai' }
function Get-PreviewTree {
    $rows = foreach ($item in Get-ChildItem -LiteralPath $ProjectRoot -Force -Recurse | Sort-Object FullName) {
        $item.Refresh()
        $hash = if ($item.PSIsContainer) { 'directory' } else { (Get-FileHash -LiteralPath $item.FullName).Hash }
        '{0}|{1}|{2}|{3}' -f $item.FullName,$hash,$item.LastWriteTimeUtc.Ticks,$item.Attributes
    }
    return ($rows -join [Environment]::NewLine)
}
function Test-Preview([string]$Tool, [hashtable]$InputData, [string]$Expected = '') {
    $request = @{ jsonrpc='2.0'; id=17; method='tools/call'; params=@{ name=$Tool; arguments=$InputData } }
    $reply = Invoke-McpRequest -RequestJson ($request | ConvertTo-Json -Depth 8 -Compress) -Context $context | ConvertFrom-Json
    $result = $reply.result.content[0].text | ConvertFrom-Json
    $after = Get-PreviewTree
    if ($after -cne $before) {
        Compare-Object ($before -split '\r?\n') ($after -split '\r?\n') | ForEach-Object { Write-Host ('DIFF ' + $_.InputObject.Substring($ProjectRoot.Length)) }
        throw "PREVIEW_TREE_CHANGED:$Tool"
    }
    if ($Expected) {
        if (!$reply.result.isError -or $result.error -cne "MCP_INVALID_ARG:$Expected") { throw "PREVIEW_EXPECTED_REJECTION:$Tool/$Expected" }
    } elseif ($reply.result.isError -or $result.projectId -cne 'sample-01') { throw "PREVIEW_EXPECTED_SUCCESS:$Tool" }
}
$registry = Join-Path $ProjectRoot 'data/design-portfolio-fingerprints.json'
if (Test-Path -LiteralPath $registry) { throw 'EXPECTED_FRESH_FIXTURE' }
[IO.File]::WriteAllText($registry, '{"schemaVersion":1,"entries":[]}')
$before = Get-PreviewTree
$syn = 'design_synthesize'
$cmp = 'design_compile_tokens_preview'
Test-Preview $syn @{projectId='sample-01';domain='Дизайн и отчёты'}
Test-Preview $cmp @{projectId='sample-01';archetype='editorial-swiss';targets='ts,variables'}
foreach ($tool in $syn,$cmp) {
    foreach ($value in @('--invalid-option','bad name',('a' * 81),42)) {
        Test-Preview $tool @{projectId=$value} 'projectId'
    }
}
Test-Preview $syn @{domain='--invalid-option'} 'domain'
Test-Preview $cmp @{archetype='--invalid-option'} 'archetype'
Test-Preview $cmp @{archetype='editorial-swiss';targets='ts,unknown'} 'targets'
Test-Preview $cmp @{dnaJson=42} 'dnaJson'
Write-Host 'PASS: design previews preserve the isolated tree and registry on success and refusal'
