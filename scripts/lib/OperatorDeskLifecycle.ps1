#Requires -Version 7.6
# Extracted from OperatorDesk.psm1 (Wave 9 / T-434): git export, TTL purge, and desk status.
function Export-DfDeskThreadToGit {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [Parameter(Mandatory)][string]$ThreadId,
        [string]$TaskId,
        [string]$OutPath,
        [switch]$DryRun
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $null = Get-DfDeskThreadDir -SafeDataRoot $safeRoot -ThreadId $ThreadId
    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName ("thread-$ThreadId") -ScriptBlock {
    $loaded = Read-DfDeskThreadMeta -SafeDataRoot $safeRoot -ThreadId $ThreadId
    $meta = $loaded.meta
    $blockedStates = @('STOPPED', 'KILLED', 'CANCELLED')
    if ($meta['status'] -in $blockedStates -or $meta['state'] -in $blockedStates -or
        $meta['cancel_intent'] -in @('IMMEDIATE', 'STOPPED')) {
        throw "DESK_EXPORT_BLOCKED_KILL_SWITCH:$ThreadId"
    }
    foreach ($entry in $meta['decisions']) {
        if ('KILL_SWITCH' -in @($entry['gate_type'], $entry['decision'], $entry['action'])) {
            throw "DESK_EXPORT_BLOCKED_KILL_SWITCH:$ThreadId"
        }
    }
    # D02: Verify thread belongs to requested ProjectRoot / matching .etalon.json projectId
    $proj = Assert-DfDeskThreadProjectBinding -Meta $meta -ProjectRoot $ProjectRoot

    $effectiveTaskId = if (-not [string]::IsNullOrWhiteSpace($TaskId)) {
        $TaskId
    } elseif (-not [string]::IsNullOrWhiteSpace([string]$meta['task_id'])) {
        [string]$meta['task_id']
    } else {
        throw 'DESK_EXPORT_TASK_ID_REQUIRED'
    }
    if ($effectiveTaskId -cnotmatch '^T-[0-9]{3,}$') {
        throw "DESK_INVALID_TASK_ID:$effectiveTaskId"
    }

    $destPath = if (-not [string]::IsNullOrWhiteSpace($OutPath)) {
        $fullOut = [IO.Path]::GetFullPath($OutPath)
        $projNorm = $proj.projectRoot.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
        if (-not $fullOut.StartsWith($projNorm, [StringComparison]::OrdinalIgnoreCase)) {
            throw "DESK_EXPORT_PATH_OUTSIDE_PROJECT:$OutPath"
        }
        $fullOut
    } else {
        Join-Path $proj.projectRoot ("tasks/$effectiveTaskId-dialog.md")
    }
    Assert-DfDeskPlainDirectoryChain -Path (Split-Path -Parent ([IO.Path]::GetFullPath($destPath))) -ErrorCodePrefix 'DESK_EXPORT'

    # D05 / 6A rule: export ONLY approved synthesis (live SHA-256 verified against allowlisted APPROVED gates), never unapproved synthesis or KILL_SWITCH/REJECTED.
    $exportableGates = @('G4_SPEC', 'G7_MERGE', 'G9_RELEASE', 'G10_UAT')
    $approvedDecisions = @($meta['decisions'] | Where-Object {
        [string]$_['gate_type'] -cin $exportableGates -and [string]$_['decision'] -ceq 'APPROVED'
    })
    $approvedShas = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($ad in $approvedDecisions) {
        if (-not [string]::IsNullOrWhiteSpace([string]$ad['target_sha256'])) {
            $null = $approvedShas.Add([string]$ad['target_sha256'])
        }
    }

    $synthSummaries = [Collections.Generic.List[string]]::new()
    foreach ($m in @($meta['messages'])) {
        if ([string]$m['author_kind'] -ceq 'SYSTEM_GATE') {
            $bodyAbs = if ($m.Contains('body_rel_path')) { Join-Path $loaded.dir ([string]$m['body_rel_path']) } else { '' }
            $fullSynthBody = ''
            if (-not [string]::IsNullOrWhiteSpace($bodyAbs) -and [IO.File]::Exists($bodyAbs)) {
                $rawMdBytes = [IO.File]::ReadAllBytes($bodyAbs)
                $liveFileSha = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($rawMdBytes)).ToLowerInvariant()
                if ($m.Contains('body_sha256') -and -not [string]::IsNullOrWhiteSpace([string]$m['body_sha256']) -and $liveFileSha -cne [string]$m['body_sha256']) {
                    throw "DESK_EXPORT_SYNTHESIS_TAMPERED:$($m['msg_id'])"
                }
                $rawMd = ($script:DeskUtf8.GetString($rawMdBytes) -replace "`r`n", "`n")
                if ($rawMd -match '(?s)\n## Содержание\n+(.*)$') {
                    $fullSynthBody = $matches[1].Trim()
                }
            }
            $card = Read-DfDeskJsonStrict -Path (Join-Path $loaded.dir ([string]$m['card_rel_path']))
            $cardBodySha = [string]$card['body_sha256']
            if ($m.Contains('body_sha256') -and $cardBodySha -cne [string]$m['body_sha256']) {
                throw "DESK_EXPORT_SYNTHESIS_TAMPERED:$($m['msg_id'])"
            }
            if ([string]::IsNullOrWhiteSpace($fullSynthBody)) {
                $fullSynthBody = [string]$card['summary_for_operator']
            }
            $liveContentSha = Get-DfDeskTextSha256 ($fullSynthBody + "`n")
            if (-not ($approvedShas.Contains($cardBodySha) -or $approvedShas.Contains($liveContentSha))) {
                continue
            }
            $synthSummaries.Add("### $($m['msg_id'])`n`n$fullSynthBody")
        }
    }
    if ($synthSummaries.Count -eq 0 -or $approvedDecisions.Count -eq 0) {
        throw "DESK_EXPORT_REQUIRES_APPROVED_SYNTHESIS:$ThreadId"
    }

    $decisionLines = [Collections.Generic.List[string]]::new()
    foreach ($d in $approvedDecisions) {
        $decisionLines.Add("- **$($d['decision_id'])** | gate=``$($d['gate_type'])`` | decision=``$($d['decision'])`` | sha=``$($d['target_sha256'])`` | op=``$($d['operation_key'])`` | permit=``$($d['permit_id'])``")
    }

    $md = @(
        "# $effectiveTaskId — Итоги диалога DF Studio Desk",
        '',
        "- **Thread ID:** ``$ThreadId``",
        "- **Project ID:** ``$($meta['project_id'])``",
        "- **Intent / Mode:** ``$($meta['intent'])`` / ``$($meta['dispatch_mode'])``",
        "- **Head SHA:** ``$($meta['head_sha'])``",
        "- **Export Policy:** ``6A (final synthesis & gate decisions only; raw turns excluded)``",
        '',
        '## Утверждённый синтез и итоги',
        '',
        ($synthSummaries -join "`n"),
        '',
        '## Решения владельца (Gates)',
        '',
        ($decisionLines -join "`n")
    ) -join "`n"

    if (-not $DryRun) {
        Write-DfDeskUtf8LfFile -Path $destPath -Content $md -EnsureTrailingNewline
    }

    return [ordered]@{
        status   = if ($DryRun) { 'dry_run' } else { 'exported' }
        outPath  = $destPath
        threadId = $ThreadId
        taskId   = $effectiveTaskId
        sha256   = Get-DfDeskTextSha256 ($md + "`n")
    }
    })
}

function Invoke-DfDeskPurge {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [ValidateSet('manual', 'auto')][string]$Mode = 'manual',
        [int]$TtlDays = $script:DeskDefaultTtlDays,
        [string]$AsOfUtc,
        [string]$ThreadId,
        [string]$IndexDbPath,
        [switch]$Archive,
        [switch]$DryRun
    )

    if ($TtlDays -lt 0 -or $TtlDays -gt 3650) { throw "DESK_INVALID_TTL_DAYS:$TtlDays" }
    if (-not [string]::IsNullOrWhiteSpace($ThreadId) -and $Mode -cne 'manual') {
        throw 'DESK_PURGE_THREAD_ID_REQUIRES_MANUAL_MODE'
    }

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $now = if ([string]::IsNullOrWhiteSpace($AsOfUtc)) {
        [DateTimeOffset]::UtcNow
    } else {
        $parsedDt = [DateTimeOffset]::MinValue
        if (-not [DateTimeOffset]::TryParse($AsOfUtc, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$parsedDt)) {
            throw "DESK_INVALID_AS_OF_UTC:$AsOfUtc"
        }
        $parsedDt.ToUniversalTime()
    }

    return (Invoke-DfDeskWithLock -SafeDataRoot $safeRoot -LockName 'purge' -ScriptBlock {
    $threadsRoot = Join-Path $safeRoot 'dialog/threads'
    $archiveRoot = Join-Path $safeRoot 'dialog/archive'
    $cacheRoot = Join-Path $safeRoot 'dialog/cache'

    $purgedIds = [Collections.Generic.List[string]]::new()
    $archivedPaths = [Collections.Generic.List[string]]::new()
    $removedSidecars = [Collections.Generic.List[string]]::new()
    $stagedMoves = [Collections.Generic.List[hashtable]]::new()
    $pendingPurgeRoot = $null
    $sqliteRowsRemoved = 0

    $cleanupStarted = $false
    try {
    if ([IO.Directory]::Exists($threadsRoot)) {
        foreach ($dir in @(Get-ChildItem -LiteralPath $threadsRoot -Directory | Sort-Object Name)) {
            $metaPath = Join-Path $dir.FullName 'thread.meta.json'
            if (-not [IO.File]::Exists($metaPath)) { continue }
            $meta = Read-DfDeskJsonStrict -Path $metaPath
            $tid = [string]$meta['thread_id']

            $shouldPurge = $false
            if (-not [string]::IsNullOrWhiteSpace($ThreadId)) {
                if ($tid -ceq $ThreadId -and $Mode -ceq 'manual') {
                    $shouldPurge = $true
                }
            } else {
                # D06: Strict TryParse on timestamps (never treat malformed date as expired), and honor explicit thread expires_at_utc
                if ($meta.Contains('expires_at_utc') -and -not [string]::IsNullOrWhiteSpace([string]$meta['expires_at_utc'])) {
                    $expInstant = [DateTimeOffset]::MaxValue
                    if (-not [DateTimeOffset]::TryParse([string]$meta['expires_at_utc'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$expInstant)) {
                        throw "DESK_CORRUPT_EXPIRES_AT:$tid"
                    }
                    $shouldPurge = ($now -ge $expInstant.ToUniversalTime())
                } else {
                    $updInstant = [DateTimeOffset]::MinValue
                    if (-not $meta.Contains('updated_at_utc') -or -not [DateTimeOffset]::TryParse([string]$meta['updated_at_utc'], [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::AssumeUniversal, [ref]$updInstant)) {
                        throw "DESK_CORRUPT_UPDATED_AT:$tid"
                    }
                    $ttlCutoff = $updInstant.ToUniversalTime().AddDays($TtlDays)
                    $shouldPurge = ($now -ge $ttlCutoff)
                }
            }

            if ($shouldPurge) {
                $purgedIds.Add($tid)
                if (-not $DryRun) {
                    if ($Archive) {
                        if (-not [IO.Directory]::Exists($archiveRoot)) {
                            [void][IO.Directory]::CreateDirectory($archiveRoot)
                        }
                        $archDest = Join-Path $archiveRoot ($tid + '-' + $now.ToString('yyyyMMddHHmmss') + '.json')
                        Write-DfDeskJsonFile -Path $archDest -Data $meta -Depth 20
                        $archivedPaths.Add($archDest)
                    }
                    if ($null -eq $pendingPurgeRoot) {
                        $pendingPurgeRoot = Join-Path $safeRoot ('dialog/.purge-pending-' + [guid]::NewGuid().ToString('N'))
                        [void][IO.Directory]::CreateDirectory($pendingPurgeRoot)
                    }
                    $stagedDir = Join-Path $pendingPurgeRoot $tid
                    [IO.Directory]::Move($dir.FullName, $stagedDir)
                    $stagedMoves.Add(@{ src = $dir.FullName; staged = $stagedDir })
                }
            }
        }
    }

    if (-not $DryRun -and $purgedIds.Count -gt 0) {
            $dbCandidates = [Collections.Generic.List[string]]::new()
            if (-not [string]::IsNullOrWhiteSpace($IndexDbPath)) {
                $dbCandidates.Add($IndexDbPath)
            }
            $defaultRuntimeDb = Join-Path $safeRoot 'runtime.sqlite'
            if ([IO.File]::Exists($defaultRuntimeDb) -and -not $dbCandidates.Contains($defaultRuntimeDb)) {
                $dbCandidates.Add($defaultRuntimeDb)
            }

            foreach ($dbPath in $dbCandidates) {
                if ([IO.File]::Exists($dbPath)) {
                    $nodeCmd = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
                    if ($null -eq $nodeCmd) { throw 'DESK_PURGE_SQLITE_FAILED:node_missing' }
                    if ($null -ne $nodeCmd) {
                        $idsJson = ConvertTo-Json -InputObject @($purgedIds) -Compress
                        $js = @"
import { DatabaseSync } from 'node:sqlite';
const dbPath = process.argv[2];
import { readFileSync } from 'node:fs';
const parsedIds = JSON.parse(readFileSync(0, 'utf8'));
const ids = [parsedIds].flat(Infinity).map((x) => String(x));
const db = new DatabaseSync(dbPath);
let deleted = 0;
let checkpointBusy = false;
try {
  db.exec('BEGIN IMMEDIATE');
  const hasTable = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  for (const tid of ids) {
    if (hasTable('operator_decisions')) { deleted += db.prepare('DELETE FROM operator_decisions WHERE thread_id = ?').run(tid).changes; }
    if (hasTable('operator_messages')) { deleted += db.prepare('DELETE FROM operator_messages WHERE thread_id = ?').run(tid).changes; }
    if (hasTable('operator_threads')) { deleted += db.prepare('DELETE FROM operator_threads WHERE thread_id = ?').run(tid).changes; }
  }
  db.exec('COMMIT');
  // SQLite owns sidecar lifetime; report busy checkpoint honestly without rolling back files after a committed DB delete.
  const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get();
  checkpointBusy = Boolean(checkpoint && checkpoint.busy);
} finally {
  db.close();
}
console.log(JSON.stringify({ deleted, checkpointBusy }));
"@
                        $tmpJs = Join-Path $safeRoot ('dialog/cache/.purge-' + [guid]::NewGuid().ToString('N') + '.mjs')
                        if (-not [IO.Directory]::Exists((Split-Path -Parent $tmpJs))) {
                            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $tmpJs))
                        }
                        try {
                            [IO.File]::WriteAllText($tmpJs, ($js -replace "`r`n", "`n"), $script:DeskUtf8)
                            # Native Legacy argument passing strips the quotes from JSON arrays.
                            $OutputEncoding = [Text.UTF8Encoding]::new($false)
                            $out = $idsJson | & $nodeCmd.Source --disable-warning=ExperimentalWarning $tmpJs $dbPath 2>&1
                            if ($LASTEXITCODE -ne 0) {
                                throw ("DESK_PURGE_SQLITE_FAILED:" + ($out -join ' '))
                            }
                            if (-not [string]::IsNullOrWhiteSpace(($out -join ''))) {
                                $parsedRes = ($out -join '') | ConvertFrom-Json
                                $sqliteRowsRemoved += [int]$parsedRes.deleted
                            }
                        } finally {
                            if ([IO.File]::Exists($tmpJs)) { [IO.File]::Delete($tmpJs) }
                        }
                    }
                }
            }

            if ([IO.Directory]::Exists($cacheRoot)) {
                foreach ($cf in @(Get-ChildItem -LiteralPath $cacheRoot -Force)) {
                    if ($cf.Name -match '-(wal|shm)$') { continue }
                    Remove-Item -LiteralPath $cf.FullName -Recurse -Force -ErrorAction Stop
                    $removedSidecars.Add($cf.FullName)
                }
            }
            if ($null -ne $pendingPurgeRoot -and [IO.Directory]::Exists($pendingPurgeRoot)) {
                $cleanupStarted = $true
                Remove-Item -LiteralPath $pendingPurgeRoot -Recurse -Force -ErrorAction Stop
            }
    }
    } catch {
        $failure = $_.Exception.Message
        if ($cleanupStarted) {
            throw "DESK_PURGE_CLEANUP_FAILED:${pendingPurgeRoot}:$failure"
        }
        $rollbackErrors = [Collections.Generic.List[string]]::new()
        foreach ($mv in $stagedMoves) {
            try { [IO.Directory]::Move($mv.staged, $mv.src) }
            catch { $rollbackErrors.Add($_.Exception.Message) }
        }
        if ($pendingPurgeRoot -and [IO.Directory]::Exists($pendingPurgeRoot)) {
            try { [IO.Directory]::Delete($pendingPurgeRoot, $false) }
            catch { $rollbackErrors.Add($_.Exception.Message) }
        }
        if ($rollbackErrors.Count) {
            throw "DESK_PURGE_ROLLBACK_FAILED:${pendingPurgeRoot}:${failure}:$($rollbackErrors -join ' | ')"
        }
        throw
    }

    return [ordered]@{
        status              = if ($DryRun) { 'dry_run' } else { 'purged' }
        mode                = $Mode
        ttlDays             = $TtlDays
        asOfUtc             = Get-DfDeskUtcIso $now
        purgedCount         = $purgedIds.Count
        purgedThreadIds     = @($purgedIds)
        archivedCount       = $archivedPaths.Count
        archivedPaths       = @($archivedPaths)
        sqliteRowsRemoved   = $sqliteRowsRemoved
        removedSidecars     = @($removedSidecars)
    }
    })
}

function Get-DfDeskStatus {
    [CmdletBinding()]
    param(
        [string]$DataRoot,
        [string]$ProjectRoot,
        [string]$ExchangeRoot,
        [string]$HubRoot,
        [string]$OwnerDecisionsPath
    )

    $safeRoot = Resolve-DfDeskDataRoot -DataRoot $DataRoot -Create
    $roster = Get-DfDeskRoster -DataRoot $safeRoot
    $threads = Get-DfDeskThreadList -DataRoot $safeRoot

    $enabledAgents = @($roster['agents'] | Where-Object { [bool]$_['enabled_global'] } | ForEach-Object { [string]$_['agent_id'] })
    $disabledAgents = @($roster['agents'] | Where-Object { -not [bool]$_['enabled_global'] } | ForEach-Object { [string]$_['agent_id'] })

    $exchangeSummary = [ordered]@{
        configured = (-not [string]::IsNullOrWhiteSpace($ExchangeRoot))
        available  = $false
        agents     = @()
    }
    if (-not [string]::IsNullOrWhiteSpace($ExchangeRoot) -and [IO.Directory]::Exists($ExchangeRoot)) {
        $exchangeSummary.available = $true
        $agentStats = [Collections.Generic.List[object]]::new()
        foreach ($ag in @($roster['agents'])) {
            if ([string]$ag['transport'] -cne 'EXCHANGE' -or -not $ag.Contains('exchange_dir')) { continue }
            $dirName = [string]$ag['exchange_dir']
            $agPath = Join-Path $ExchangeRoot $dirName
            if (-not [IO.Directory]::Exists($agPath)) { continue }
            $tasksCnt = if ([IO.Directory]::Exists((Join-Path $agPath 'tasks'))) { @(Get-ChildItem -LiteralPath (Join-Path $agPath 'tasks') -File -Filter '*.md').Count } else { 0 }
            $reportsCnt = if ([IO.Directory]::Exists((Join-Path $agPath 'reports'))) { @(Get-ChildItem -LiteralPath (Join-Path $agPath 'reports') -File -Filter '*.md').Count } else { 0 }
            $acceptedCnt = if ([IO.Directory]::Exists((Join-Path $agPath 'accepted'))) { @(Get-ChildItem -LiteralPath (Join-Path $agPath 'accepted') -File -Filter '*.md').Count } else { 0 }
            $paused = [IO.File]::Exists((Join-Path $agPath 'PAUSED.md'))
            $agentStats.Add([ordered]@{
                agent_id       = $ag['agent_id']
                exchange_dir   = $dirName
                enabled_global = $ag['enabled_global']
                paused         = $paused
                tasks          = $tasksCnt
                reports        = $reportsCnt
                accepted       = $acceptedCnt
            })
        }
        $exchangeSummary.agents = @($agentStats)
    }

    $hubSummary = [ordered]@{
        configured = (-not [string]::IsNullOrWhiteSpace($HubRoot))
        available  = $false
        tickets    = @()
    }
    if (-not [string]::IsNullOrWhiteSpace($HubRoot) -and [IO.Directory]::Exists($HubRoot)) {
        $hubSummary.available = $true
        $stateDir = Join-Path $HubRoot 'state'
        if ([IO.Directory]::Exists($stateDir)) {
            $ticketList = [Collections.Generic.List[object]]::new()
            foreach ($sf in @(Get-ChildItem -LiteralPath $stateDir -File -Filter '*.json' | Sort-Object Name)) {
                try {
                    $stObj = Read-DfDeskJsonStrict -Path $sf.FullName
                    $ticketList.Add([ordered]@{
                        ticketId      = $stObj['ticketId']
                        assignedAgent = $stObj['assignedAgent']
                        status        = $stObj['status']
                        updatedAtUtc  = $stObj['updatedAtUtc']
                    })
                } catch {}
            }
            $hubSummary.tickets = @($ticketList)
        }
    }

    $decisionsSummary = [ordered]@{
        configured = (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath))
        available  = $false
        eventCount = 0
        sha256     = $null
    }
    if (-not [string]::IsNullOrWhiteSpace($OwnerDecisionsPath) -and [IO.File]::Exists($OwnerDecisionsPath)) {
        try {
            $odObj = Read-DfDeskJsonStrict -Path $OwnerDecisionsPath
            $decisionsSummary.available = $true
            $decisionsSummary.eventCount = if ($odObj.Contains('events')) { @($odObj['events']).Count } else { 0 }
            $decisionsSummary.sha256 = Get-DfDeskFileSha256 -Path $OwnerDecisionsPath
        } catch {}
    }

    return [ordered]@{
        status             = 'ok'
        dataRoot           = $safeRoot
        last_lead_agent_id = $roster['last_lead_agent_id']
        enabledAgents      = $enabledAgents
        disabledAgents     = $disabledAgents
        threadCount        = $threads.count
        exchange           = $exchangeSummary
        hub                = $hubSummary
        ownerDecisions     = $decisionsSummary
    }
}
