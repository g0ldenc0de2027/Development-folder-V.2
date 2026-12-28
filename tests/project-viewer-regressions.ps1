#Requires -Version 7.6
param([string]$TempRoot = [IO.Path]::GetTempPath(), [string]$V2Root)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-That([bool]$Condition, [string]$Name) {
    if (!$Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function Start-RegressionViewer([string]$ScriptPath, [string]$Registry, [int]$FirstPort = 0) {
    $rng = [Random]::new()
    for ($attempt = 0; $attempt -lt 15; $attempt++) {
        $port = $FirstPort
        $FirstPort = 0
        if (!$port) {
            $candidate = $rng.Next(20000, 60000)
            try {
                $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $candidate)
                try {
                    $probe.Start()
                    $port = $probe.LocalEndpoint.Port
                } finally { $probe.Stop() }
            } catch {
                $probe0 = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
                try {
                    $probe0.Start()
                    $port = $probe0.LocalEndpoint.Port
                } finally { $probe0.Stop() }
            }
        }
        $info = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
        $info.UseShellExecute = $false
        $info.CreateNoWindow = $true
        $info.RedirectStandardOutput = $true
        $info.RedirectStandardError = $true
        foreach ($arg in @('-NoLogo', '-NoProfile', '-File', $ScriptPath, '-RegistryPath', $Registry, '-Port', "$port")) {
            $info.ArgumentList.Add($arg)
        }
        $child = [Diagnostics.Process]::Start($info)
        $ready = $false
        try {
            $errors = $child.StandardError.ReadToEndAsync()
            $line = $child.StandardOutput.ReadLineAsync()
            if (!$line.Wait(15000)) { throw 'Viewer startup timed out' }
            if ($line.Result) {
                $ready = $true
                return @{ process = $child; url = $line.Result; port = $port; stderrTask = $errors }
            }
            if (!$errors.Wait(5000)) { throw 'Viewer error stream did not close' }
            if ($errors.Result -notmatch 'PROJECT_VIEWER_PORT_IN_USE') {
                throw "Viewer startup failed: $($errors.Result)"
            }
            Start-Sleep -Milliseconds $rng.Next(50, 151)
        } finally {
            if (!$ready) {
                if (!$child.HasExited) { $child.Kill($true); $child.WaitForExit() }
                $child.Dispose()
            }
        }
    }
    throw 'Viewer could not bind a port after 15 attempts'
}

$temp = [IO.Path]::GetFullPath($TempRoot)
$ancestor = Get-Item -LiteralPath $temp
while ($ancestor) {
    if ($ancestor -isnot [IO.DirectoryInfo] -or ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Test-Path -LiteralPath (Join-Path $ancestor.FullName '.git')) -or
        ((Test-Path -LiteralPath (Join-Path $ancestor.FullName 'HEAD')) -and
         (Test-Path -LiteralPath (Join-Path $ancestor.FullName 'objects')))) {
        throw 'Test root must be outside Git repositories and reparse points'
    }
    $ancestor = $ancestor.Parent
}
$root = Join-Path $temp ('ptr-' + [guid]::NewGuid().ToString('N'))
$process = $null
$junction = Join-Path $root 'linked'
if ((Test-Path -LiteralPath $root) -or
    ![IO.Path]::GetFullPath($root).StartsWith([IO.Path]::TrimEndingDirectorySeparator($temp) + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Unexpected test root'
}
try {
    foreach ($folder in @('Проект А', 'copy', 'other')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $root "$folder/tasks"))
    }
    $a = Join-Path $root 'Проект А/tasks/T-001-test.md'
    $b = Join-Path $root 'copy/tasks/T-001-test.md'
    $c = Join-Path $root 'other/tasks/T-001-test.md'
    $tableStatuses = [ordered]@{
        'новая' = 'draft'; 'в работе' = 'in_progress'; 'на проверке' = 'in_review'
        'возвращена' = 'in_progress'; 'готово' = 'closed'; 'отменена' = 'cancelled'
        'неизвестный статус' = ''
    }
    $idNumber = 910
    foreach ($entry in $tableStatuses.GetEnumerator()) {
        $idNumber++
        $id = "T-$idNumber"
        $card = @("# $id", '| Поле | Значение |', '|---|---|',
            "| Статус | $($entry.Key) |", '| Исполнитель | Codex |') -join [char]10
        [IO.File]::WriteAllText((Join-Path $root "other/tasks/$id-table.md"), $card)
    }
    $exampleOnly = @('# T-919', '## Пример', '~~~markdown', '| Поле | Значение |', '|---|---|',
        '| Статус | готово |', '| Исполнитель | Codex |', '~~~') -join [char]10
    [IO.File]::WriteAllText((Join-Path $root 'other/tasks/T-919-example.md'), $exampleOnly)
    $conflictingCard = @('# T-918', '| Поле | Значение |', '|---|---|',
        '| Статус | готово |', '| Статус | на проверке |', '| Исполнитель | Codex |') -join [char]10
    [IO.File]::WriteAllText((Join-Path $root 'other/tasks/T-918-table.md'), $conflictingCard)
    $head = 'a' * 40
    $old = 'b' * 40
    $sample = @"
# T-001 — Кириллица
Статус: in_progress. Исполнитель: Codex.
Блокер: CI
Решение владельца: ожидается
PR_HEAD_SHA: $head
CI_HEAD_SHA: $old
<script>throw 1</script>
"@
    [IO.File]::WriteAllText($a, $sample)
    [IO.File]::WriteAllText($b, $sample)
    [IO.File]::WriteAllText($c, ('# T-001 — Другой проект' + [char]10 + '- **Статус:** merged · **Исполнитель и координатор:** Kimi.'))
    [void](New-Item -ItemType Junction -Path $junction -Target (Join-Path $root 'other'))
    foreach ($folder in 'tasks','reports','accepted') {
        [void][IO.Directory]::CreateDirectory((Join-Path $root "queue/$folder"))
    }
    foreach ($accepted in 'readable','missing','unavailable') {
        foreach ($reported in 'readable','missing','unavailable') {
            $id = "CASE-$accepted-$reported".ToUpperInvariant()
            [IO.File]::WriteAllText((Join-Path $root "queue/tasks/$id.md"), 'Исполнитель: Codex')
            foreach ($pair in @(@('accepted',$accepted), @('reports',$reported))) {
                $file = Join-Path $root "queue/$($pair[0])/$id.md"
                if ($pair[1] -eq 'readable') { [IO.File]::WriteAllText($file, 'report <script>throw 1</script>') }
                if ($pair[1] -eq 'unavailable') { [IO.File]::WriteAllBytes($file, [byte[]]@(255)) }
            }
        }
    }
    [IO.File]::WriteAllText((Join-Path $root 'Проект А/tasks/T-002-test.md'), "# T-002`nСтатус: in_progress")
    [IO.File]::WriteAllText((Join-Path $root 'Проект А/tasks/T-003-test.md'), "# T-003`nСтатус: in_progress")
    [IO.File]::WriteAllText((Join-Path $root 'queue/tasks/SECOND-REPORT.md'), 'Исполнитель: Codex')
    [IO.File]::WriteAllText((Join-Path $root 'queue/reports/SECOND-REPORT.md'), 'second report')
    $history = Join-Path $root 'history.json'
    @'
{"schemaVersion":1,"projectId":"first","coverage":[{"type":"accepted","from":"2026-01-01T00:00:00Z","until":"2026-01-02T00:00:00Z"}],"events":[{"at":"2026-01-01T00:00:00Z","sourceId":"local","eventId":"e1","taskId":"T-001","type":"accepted"},{"at":"2026-01-01T00:00:00Z","sourceId":"local","eventId":"e1","taskId":"T-001","type":"accepted"}]}
'@ | Set-Content -LiteralPath $history -Encoding utf8
    $evidenceFile = Join-Path $root 'evidence.json'
    $evidenceHead = 'a' * 40
    $evidenceBase = 'b' * 40
    $evidenceCi = @{
        status = 'success'; headSha = $evidenceHead; baseSha = $evidenceBase
        mergeResultSha = 'c' * 40; parents = @($evidenceBase, $evidenceHead)
    }
    $evidenceRow = @{
        taskId = 'T-001'; headSha = $evidenceHead; baseSha = $evidenceBase
        observedAt = '2026-01-01T00:00:00Z'; ci = $evidenceCi
        review = @{status = 'approved'; headSha = $evidenceHead; baseSha = $evidenceBase}
        mergeSha = 'd' * 40
    }
    $evidence = @{schemaVersion = 1; projectId = 'first'; tasks = @($evidenceRow)}
    $evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $evidenceFile -Encoding utf8
    $registry = Join-Path $root 'projects.json'
    @{
        queue = @{ id = 'pilot'; path = 'queue' }
        projects = @(
            @{ id = 'first'; name = 'Первый'; roots = @('Проект А', 'copy')
                progress = @{
                    schemaVersion = 1; asOf = '2026-01-03T00:00:00Z'; decisionsComplete = $true
                    baselines = @(@{ projectId = 'first'; version = 'v1'; approvedAt = '2026-01-01T00:00:00Z'
                        items = @(@{id = 'A'; criteriaVersion = 'v1'; weight = 3}, @{id = 'B'; criteriaVersion = 'v1'; weight = 5})
                    })
                    decisions = @(@{projectId = 'first'; eventId = 'accept-a'; itemId = 'A'; scopeVersion = 'v1'
                        criteriaVersion = 'v1'; at = '2026-01-02T00:00:00Z'; type = 'accepted'; evidenceId = 'synthetic'})
                }
                forecast = @{
                    schemaVersion = 1; scopeVersion = 'v1'; unitsPerDayLow = 1; unitsPerDayHigh = 2
                    workDays = @('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday')
                    planFinish = '2026-01-08'
                }
                cost = @{
                    schemaVersion = 1; asOf = '2026-11-26'; scopeVersion = 'v1'
                    planHours = @(40, 50, 60); planAiRub = @(5000, 5000, 5000); planAiUsd = @(0, 0, 0); planRubPerUsd = 100; planExchangeRateDate = '2026-01-01'; rubPerUsd = 80; exchangeRateDate = '2026-01-02'
                }
                historyPath = 'history.json'
                evidenceSnapshotPath = 'evidence.json'
                timeline = @{
                    timeZone = 'UTC'
                    startDate = '2026-11-20'
                    stages = @(@{ id = 'pilot'; name = 'Пилот'; plannedDate = '2026-11-26'; taskIds = @('T-001') })
                }
                bindings = @(
                    @{ taskId = 'T-001'; assignmentId = 'CASE-READABLE-READABLE' }
                    @{ taskId = 'T-002'; assignmentId = 'SECOND-REPORT' }
                    @{ taskId = 'T-002'; assignmentId = 'CASE-MISSING-READABLE' }
                )
                ownerActions = @(
                    @{ taskId = 'T-001'; text = 'Проверить результат'; requires = @('CASE-READABLE-READABLE') }
                    @{ taskId = 'T-003'; text = 'Проверить вручную'; requires = @() }
                )
            }
            @{ id = 'second'; name = 'Второй'; roots = @('other', 'linked') }
        )
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $registry -Encoding utf8
    if ($V2Root) {
        $config = Get-Content -LiteralPath $registry -Raw | ConvertFrom-Json -AsHashtable
        $config.projects += @{ id = 'v2'; name = 'V2'; roots = @($V2Root) }
        $config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $registry -Encoding utf8
    }
    $badVersions = @($true, '1', [double]1)
    $config = Get-Content -LiteralPath $registry -Raw | ConvertFrom-Json -AsHashtable
    for ($i = 0; $i -lt $badVersions.Count; $i++) {
        $cost = $config.projects[0].cost.Clone()
        $cost.schemaVersion = $badVersions[$i]
        $forecast = $config.projects[0].forecast.Clone()
        $forecast.schemaVersion = $badVersions[$i]
        $config.projects += @{ id = "bad-cost-$i"; name = "Снимок $i"; roots = @('other'); cost = $cost; forecast = $forecast }
        $config.projects[-1].progress = $config.projects[0].progress | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
        $config.projects[-1].progress.baselines[0].projectId = "bad-cost-$i"
        $config.projects[-1].progress.decisions[0].projectId = "bad-cost-$i"
    }
    $invalidProgress = $config.projects[0].progress | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidProgress.schemaVersion = '1'
    $invalidProgress.baselines[0].projectId = 'bad-progress'
    $invalidProgress.decisions[0].projectId = 'bad-progress'
    $config.projects += @{ id = 'bad-progress'; name = 'Invalid progress'; roots = @('other'); progress = $invalidProgress }
    $journalFixture = Join-Path $root 'owner-journal.json'
    $journalBaseline = @{ projectId = 'journal'; version = 'v1'; approvedAt = '2026-01-01T00:00:00Z'
        items = @(@{ id = 'result-a'; criteriaVersion = 'v1'; weight = 3 }, @{ id = 'result-b'; criteriaVersion = 'v1'; weight = 2 }) }
    $journalEvent = @{ projectId = 'journal'; eventId = 'a.1'; itemId = 'result-a'; scopeVersion = 'v1'; criteriaVersion = 'v1'
        type = 'accepted'; at = '2026-01-01T06:00:00Z'; evidenceId = 'synthetic' }
    $journalDocument = @{ schemaVersion = 1; projectId = 'journal'; events = @($journalEvent); coverage = @(foreach ($type in 'accepted','acceptance_revoked') {
        @{ type = $type; from = '2026-01-01T00:00:00Z'; until = '2026-01-02T00:00:00Z' }
    }) }
    [IO.File]::WriteAllText($journalFixture, ($journalDocument | ConvertTo-Json -Depth 8))
    $config.projects += @{
        id = 'journal'; name = 'Журнал'; roots = @('other'); decisionsPath = 'owner-journal.json'; historyPath = 'journal-activity.json'
        decisionTaskByItem = @{ 'result-a' = 'T-001'; 'result-b' = 'T-001' }
        progress = @{ schemaVersion = 1; asOf = '2026-01-01T08:00:00Z'; baselines = @($journalBaseline) }
    }
    $config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $registry -Encoding utf8
    $gapFixture = Join-Path $root 'gap.json'
    $gapBaseline = $journalBaseline.Clone()
    $gapBaseline.projectId = 'gap'
    $gapExpanded = @{projectId='gap';version='v2';previousVersion='v1';approvedAt='2026-01-02T06:00:00Z'
        reason='Добавлен отчёт';items=$gapBaseline.items + @(@{id='result-c';criteriaVersion='v1';weight=1})}
    $gap = @{schemaVersion=1;projectId='gap';events=@();coverage=$journalDocument.coverage.Clone()}
    [IO.File]::WriteAllText($gapFixture, ($gap | ConvertTo-Json -Depth 8))
    $config.projects += @{id='gap';name='Gap';roots=@('other');decisionsPath='gap.json';progress=@{schemaVersion=1;asOf='2026-01-02T08:00:00Z';baselines=@($gapBaseline,$gapExpanded)}}
    $config | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $registry -Encoding utf8
    $modulePath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../scripts/lib/ProjectPeriod.psm1')).Path
    Import-Module $modulePath -Force
    $replaceHistory = Join-Path $root 'history-replace.json'
    $replaceNext = Join-Path $root 'history-replace-next.json'
    $replaceDocument = @{
        schemaVersion = 1; projectId = 'replace'
        events = @(@{ at = '2026-01-01T00:00:00Z'; sourceId = 'local'; eventId = 'old'; taskId = 'T-001'; type = 'accepted' })
        coverage = @()
    }
    [IO.File]::WriteAllText($replaceHistory, ($replaceDocument | ConvertTo-Json -Depth 8))
    $replaceDocument.events[0].eventId = 'new'
    [IO.File]::WriteAllText($replaceNext, ($replaceDocument | ConvertTo-Json -Depth 8))
    $tokens = $null
    $parseErrors = $null
    $moduleAst = [Management.Automation.Language.Parser]::ParseFile($modulePath, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw 'Cannot parse ProjectPeriod module' }
    $historyFunction = $moduleAst.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Read-ProjectHistory' }, $true)
    $streamAssignment = $historyFunction.Body.Find({ param($node) $node -is [Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -ceq '$stream' }, $true)
    if (!$streamAssignment) { throw 'Cannot locate history stream opening' }
    $replaceBreakpoint = Set-PSBreakpoint -Script $modulePath -Line ($streamAssignment.Extent.EndLineNumber + 1) -Action {
        [IO.File]::Replace($replaceNext, $replaceHistory, [NullString]::Value)
    }
    try {
        $replacedSnapshot = Read-ProjectHistory -Path $replaceHistory -ProjectId 'replace'
    } finally {
        Remove-PSBreakpoint $replaceBreakpoint
    }
    Assert-That ($replacedSnapshot.events.Count -eq 1 -and $replacedSnapshot.events[0].EventId -ceq 'old') 'T-138 open history descriptor retains the previous snapshot during atomic replacement'
    $nextSnapshot = Read-ProjectHistory -Path $replaceHistory -ProjectId 'replace'
    Assert-That ($nextSnapshot.events.Count -eq 1 -and $nextSnapshot.events[0].EventId -ceq 'new') "T-138 next history open receives the replacement snapshot (actual=$($nextSnapshot.events[0].EventId))"
    $viewerPath = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../scripts/project-viewer.ps1')).Path
    $viewerAst = [Management.Automation.Language.Parser]::ParseFile($viewerPath, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw 'Cannot parse project viewer' }
    $evidenceFunction = $viewerAst.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Read-EvidenceSnapshot' }, $true)
    if (!$evidenceFunction) { throw 'Cannot locate evidence snapshot reader' }
    $shareAssignments = @($evidenceFunction.Body.FindAll({ param($node)
        $node -is [Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left -is [Management.Automation.Language.VariableExpressionAst] -and
        (($node.Left.VariablePath.UserPath -split ':')[-1]) -ieq 'share'
    }, $true))
    $streamAssignments = @($evidenceFunction.Body.FindAll({ param($node)
        $node -is [Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left -is [Management.Automation.Language.VariableExpressionAst] -and
        (($node.Left.VariablePath.UserPath -split ':')[-1]) -ieq 'stream'
    }, $true))
    if ($shareAssignments.Count -ne 1 -or $streamAssignments.Count -ne 1) {
        throw 'Evidence reader must assign share and stream exactly once'
    }
    $shareAssignment = $shareAssignments[0]
    $streamAssignment = $streamAssignments[0]
    if ($shareAssignment.Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $shareAssignment.Left.Extent.Text -cne '$share' -or
        ($shareAssignment.Right.Extent.Text -replace '\s+', '') -cne '[IO.FileShare]::Read-bor[IO.FileShare]::Delete' -or
        $streamAssignment.Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $streamAssignment.Left.Extent.Text -cne '$stream') {
        throw 'Evidence reader must construct the delete-sharing stream mode with exact assignments'
    }
    $evidenceStatements = @($evidenceFunction.Body.EndBlock.Statements)
    $shareIndex = [Array]::IndexOf($evidenceStatements, $shareAssignment)
    $streamIndex = [Array]::IndexOf($evidenceStatements, $streamAssignment)
    if ($shareIndex -lt 0 -or $streamIndex -ne $shareIndex + 1) {
        throw 'Evidence reader must assign delete-sharing immediately before opening the stream'
    }
    $openCalls = @($streamAssignment.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Expression.Extent.Text -ceq '[IO.File]' -and [string]$node.Member.Value -ieq 'Open'
    }, $true))
    if ($streamAssignment.Right -isnot [Management.Automation.Language.CommandExpressionAst] -or $openCalls.Count -ne 1) {
        throw 'Evidence reader must open the snapshot through File.Open'
    }
    $openCall = $openCalls[0]
    if ($streamAssignment.Right.Extent.Text -cne $openCall.Extent.Text -or $openCall.Arguments.Count -ne 4 -or
        $openCall.Arguments[0].Extent.Text -cne '$path' -or
        $openCall.Arguments[1].Extent.Text -cne '[IO.FileMode]::Open' -or
        $openCall.Arguments[2].Extent.Text -cne '[IO.FileAccess]::Read' -or
        $openCall.Arguments[3].Extent.Text -cne '$share') {
        throw 'Evidence reader must pass the delete-sharing mode to File.Open'
    }
    Assert-That $true 'T-138 evidence reader keeps delete-sharing during snapshot reads'
    $script = Join-Path $PSScriptRoot '../scripts/project-viewer.ps1'
    $tokens = $null
    $parseErrors = $null
    $viewerAst = [Management.Automation.Language.Parser]::ParseFile($script, [ref]$tokens, [ref]$parseErrors)
    if ($parseErrors.Count) { throw 'Cannot parse project viewer' }
    $viewerSource = [IO.File]::ReadAllText($script)
    if ($viewerSource -match "['`"]unsafe-inline['`"]") { throw 'Viewer CSP must not allow unsafe inline scripts or styles' }
    if ($viewerSource -notmatch '\[Security\.Cryptography\.RandomNumberGenerator\]::GetBytes\(16\)') { throw 'Viewer must generate a 16-byte CSP nonce' }
    if ($viewerSource -notmatch "script-src 'nonce-\`$nonce'; style-src 'nonce-\`$nonce'") { throw 'Viewer CSP must bind scripts and styles to the response nonce' }
    $argsReferences = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.VariableExpressionAst] -and
        $node.VariablePath.UserPath -ieq 'args'
    }, $true))
    if ($argsReferences.Count -ne 0) { throw 'Viewer must not use the automatic $args variable' }
    $listenerLoops = @($viewerAst.FindAll({ param($node)
        if ($node -isnot [Management.Automation.Language.WhileStatementAst]) { return $false }
        $conditionCalls = @($node.Condition.FindAll({ param($inner)
            $inner -is [Management.Automation.Language.MemberExpressionAst]
        }, $true))
        if ($conditionCalls.Count -ne 1) { return $false }
        $condition = $conditionCalls[0]
        [string]$condition.Member.Value -ieq 'IsListening' -and
            $condition.Expression -is [Management.Automation.Language.VariableExpressionAst] -and
            (($condition.Expression.VariablePath.UserPath -split ':')[-1]) -ieq 'listener'
    }, $true))
    if ($listenerLoops.Count -ne 1 -or $listenerLoops[0].Condition.Extent.Text -cne '$listener.IsListening') {
        throw 'Expected one exact HTTP listener loop'
    }
    $listenerLoop = $listenerLoops[0]
    $allContextCalls = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        [string]$node.Member.Value -ieq 'GetContext'
    }, $true))
    if ($allContextCalls.Count -ne 1) { throw 'Expected exactly one listener GetContext call in the viewer' }
    $tryStatements = @($listenerLoop.FindAll({ param($node) $node -is [Management.Automation.Language.TryStatementAst] }, $true))
    $contextCalls = @($listenerLoop.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Expression.Extent.Text -ceq '$listener' -and
        [string]$node.Member.Value -ieq 'GetContext' -and
        ($null -eq $node.Arguments -or $node.Arguments.Count -eq 0)
    }, $true))
    if ($contextCalls.Count -ne 1) { throw 'Expected one listener GetContext call' }
    $contextTries = @($tryStatements | Where-Object {
        @($_.Body.FindAll({ param($node)
            $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
            $node.Extent.StartOffset -eq $contextCalls[0].Extent.StartOffset -and
            $node.Extent.EndOffset -eq $contextCalls[0].Extent.EndOffset
        }, $true)).Count -eq 1
    })
    if ($contextTries.Count -ne 1 -or $contextTries[0].CatchClauses.Count -ne 1) {
        throw 'Listener accept must be protected by one try/catch'
    }
    $contextBody = @($contextTries[0].Body.Statements)
    if ($null -ne $contextTries[0].Finally -or $contextBody.Count -ne 1 -or
        $contextBody[0] -isnot [Management.Automation.Language.AssignmentStatementAst] -or
        $contextBody[0].Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $contextBody[0].Left -isnot [Management.Automation.Language.VariableExpressionAst] -or
        $contextBody[0].Left.Extent.Text -cne '$context' -or
        $contextBody[0].Right.Extent.Text -cne $contextCalls[0].Extent.Text) {
        throw 'Listener accept must assign the exact GetContext result to context without other body statements'
    }
    $contextCatch = $contextTries[0].CatchClauses[0]
    if ($contextCatch.CatchTypes.Count -ne 1 -or
        $contextCatch.CatchTypes[0].Extent.Text -cne '[Net.HttpListenerException]') {
        throw 'Listener accept must catch HttpListenerException'
    }
    $contextCatchStatements = @($contextCatch.Body.Statements)
    if ($contextCatchStatements.Count -ne 3) {
        throw 'Listener catch must contain only shutdown, classification and continue statements'
    }
    $listeningGuard = $contextCatchStatements[0]
    if ($listeningGuard -isnot [Management.Automation.Language.IfStatementAst] -or
        $listeningGuard.Clauses.Count -ne 1 -or $null -ne $listeningGuard.ElseClause -or
        ($listeningGuard.Clauses[0].Item1.Extent.Text -replace '\s+', '') -cne '!$listener.IsListening') {
        throw 'Listener shutdown must be the first guarded catch statement'
    }
    $listeningBranch = $listeningGuard.Clauses[0].Item2
    if ($listeningBranch -isnot [Management.Automation.Language.StatementBlockAst] -or
        $listeningBranch.Statements.Count -ne 1 -or
        $listeningBranch.Statements[0] -isnot [Management.Automation.Language.BreakStatementAst] -or
        $listeningBranch.Statements[0].Extent.Text -cne 'break') {
        throw 'Listener shutdown must execute only exact break'
    }
    $nativeGuard = $contextCatchStatements[1]
    if ($nativeGuard -isnot [Management.Automation.Language.IfStatementAst] -or
        $nativeGuard.Clauses.Count -ne 1 -or $null -ne $nativeGuard.ElseClause -or
        ($nativeGuard.Clauses[0].Item1.Extent.Text -replace '\s+', '') -cne '$_.Exception.NativeErrorCode-notin64,995,1236') {
        throw 'Unknown listener errors must be classified after shutdown'
    }
    $nativeBranch = $nativeGuard.Clauses[0].Item2
    if ($nativeBranch -isnot [Management.Automation.Language.StatementBlockAst] -or
        $nativeBranch.Statements.Count -ne 1 -or
        $nativeBranch.Statements[0] -isnot [Management.Automation.Language.ThrowStatementAst] -or
        $nativeBranch.Statements[0].Extent.Text -cne 'throw') {
        throw 'Unknown listener errors must preserve the original exception with bare throw'
    }
    if ($contextCatchStatements[2] -isnot [Management.Automation.Language.ContinueStatementAst] -or
        $contextCatchStatements[2].Extent.Text -cne 'continue') {
        throw 'Known listener disconnects must execute only exact bare continue'
    }
    $writeCalls = @($listenerLoop.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Expression.Extent.Text -ceq '$response.OutputStream' -and
        [string]$node.Member.Value -ieq 'Write' -and
        $null -ne $node.Arguments -and $node.Arguments.Count -eq 3
    }, $true))
    if ($writeCalls.Count -ne 1 -or
        $writeCalls[0].Arguments[0].Extent.Text -cne '$bytes' -or
        $writeCalls[0].Arguments[1].Extent.Text -cne '0' -or
        $writeCalls[0].Arguments[2].Extent.Text -cne '$bytes.Length') {
        throw 'Expected one exact response OutputStream write'
    }
    $writeTries = @($tryStatements | Where-Object {
        @($_.Body.FindAll({ param($node)
            $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
            $node.Extent.StartOffset -eq $writeCalls[0].Extent.StartOffset -and
            $node.Extent.EndOffset -eq $writeCalls[0].Extent.EndOffset
        }, $true)).Count -eq 1
    })
    if ($writeTries.Count -ne 1 -or $writeTries[0].CatchClauses.Count -ne 1 -or $null -eq $writeTries[0].Finally -or
        $writeTries[0].CatchClauses[0].CatchTypes.Count -ne 0) {
        throw 'Response write must have isolated catch and finally blocks'
    }
    $viewerTraps = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.TrapStatementAst]
    }, $true))
    if ($viewerTraps.Count -ne 0) {
        throw 'Viewer must not use trap statements that can preempt response error handling'
    }
    $loopStatements = @($listenerLoop.Body.Statements)
    if ($loopStatements.Count -ne 5 -or
        $loopStatements[0].Extent.StartOffset -ne $contextTries[0].Extent.StartOffset -or
        $loopStatements[0].Extent.EndOffset -ne $contextTries[0].Extent.EndOffset -or
        $loopStatements[1].Extent.Text -cne '$request = $context.Request' -or
        $loopStatements[2].Extent.Text -cne '$response = $context.Response' -or
        $loopStatements[3].Extent.Text -cne '$writeStarted = $false' -or
        $loopStatements[4].Extent.StartOffset -ne $writeTries[0].Extent.StartOffset -or
        $loopStatements[4].Extent.EndOffset -ne $writeTries[0].Extent.EndOffset) {
        throw 'HTTP listener loop must contain only accept, request state and the protected response write'
    }
    $viewerBreaks = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.BreakStatementAst]
    }, $true))
    if ($viewerBreaks.Count -ne 1 -or $viewerBreaks[0].Extent.Text -cne 'break') {
        throw 'Viewer must contain only the exact listener shutdown break'
    }
    $viewerExits = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.ExitStatementAst]
    }, $true))
    if ($viewerExits.Count -ne 0) {
        throw 'Viewer must not terminate its host process'
    }
    $loopReturns = @($listenerLoop.FindAll({ param($node)
        $node -is [Management.Automation.Language.ReturnStatementAst]
    }, $true))
    if ($loopReturns.Count -ne 0) {
        throw 'HTTP listener loop must not return before response cleanup'
    }
    $closeCalls = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        [string]$node.Member.Value -ieq 'Close'
    }, $true))
    if ($closeCalls.Count -ne 2 -or
        @($closeCalls | Where-Object { $_.Extent.Text -ceq '$response.Close()' }).Count -ne 1 -or
        @($closeCalls | Where-Object { $_.Extent.Text -ceq '$listener.Close()' }).Count -ne 1) {
        throw 'Viewer must close only the current response and the listener at their exact lifecycle points'
    }
    $abortCalls = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        [string]$node.Member.Value -ieq 'Abort'
    }, $true))
    if ($abortCalls.Count -ne 1 -or $abortCalls[0].Extent.Text -cne '$response.Abort()') {
        throw 'Viewer must abort only the current started response'
    }
    $stopCalls = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        [string]$node.Member.Value -ieq 'Stop'
    }, $true))
    if ($stopCalls.Count -ne 1 -or $stopCalls[0].Extent.Text -cne '$fxWorker.Stop()') {
        throw 'Viewer must stop only the FX worker at its exact lifecycle point'
    }
    $listenerOwnerTries = @($viewerAst.FindAll({ param($node)
        if ($node -isnot [Management.Automation.Language.TryStatementAst]) { return $false }
        @($node.Body.FindAll({ param($inner)
            $inner.Extent.StartOffset -eq $listenerLoop.Extent.StartOffset -and
            $inner.Extent.EndOffset -eq $listenerLoop.Extent.EndOffset
        }, $true)).Count -eq 1
    }, $true))
    if ($listenerOwnerTries.Count -ne 1 -or $listenerOwnerTries[0].CatchClauses.Count -ne 0 -or
        $null -eq $listenerOwnerTries[0].Finally) {
        throw 'Listener and FX cleanup must belong to one outer finally without a replacement catch'
    }
    $outerFinallyStatements = @($listenerOwnerTries[0].Finally.Statements)
    if ($outerFinallyStatements.Count -ne 2 -or
        $outerFinallyStatements[0].Extent.Text -cne '$listener.Close()' -or
        $outerFinallyStatements[1] -isnot [Management.Automation.Language.IfStatementAst]) {
        throw 'Outer finally must close the listener and enter the FX cleanup guard'
    }
    $fxCleanupGuard = $outerFinallyStatements[1]
    if ($fxCleanupGuard.Clauses.Count -ne 1 -or $null -ne $fxCleanupGuard.ElseClause -or
        $fxCleanupGuard.Clauses[0].Item1.Extent.Text -cne '$fxWorker') {
        throw 'Outer FX cleanup must run only when a worker exists'
    }
    $fxCleanupBody = $fxCleanupGuard.Clauses[0].Item2
    if ($fxCleanupBody -isnot [Management.Automation.Language.StatementBlockAst] -or
        $fxCleanupBody.Statements.Count -ne 2 -or
        $fxCleanupBody.Statements[0].Extent.Text -cne '$fxCancel.Cancel()' -or
        $fxCleanupBody.Statements[1] -isnot [Management.Automation.Language.TryStatementAst]) {
        throw 'Outer FX cleanup must cancel and protect worker shutdown'
    }
    $fxWaitTry = $fxCleanupBody.Statements[1]
    if ($fxWaitTry.CatchClauses.Count -ne 0 -or $null -eq $fxWaitTry.Finally -or
        $fxWaitTry.Body.Statements.Count -ne 1 -or
        $fxWaitTry.Body.Statements[0] -isnot [Management.Automation.Language.IfStatementAst]) {
        throw 'FX worker shutdown must use one guarded wait with finally disposal'
    }
    $fxWaitGuard = $fxWaitTry.Body.Statements[0]
    if ($fxWaitGuard.Clauses.Count -ne 1 -or $null -eq $fxWaitGuard.ElseClause -or
        $fxWaitGuard.Clauses[0].Item1.Extent.Text -cne '$fxPending -and $fxPending.AsyncWaitHandle.WaitOne(5000)') {
        throw 'FX cleanup must wait on the exact pending invocation'
    }
    $fxWaitBranch = $fxWaitGuard.Clauses[0].Item2
    $fxStopBranch = $fxWaitGuard.ElseClause
    if ($fxWaitBranch -isnot [Management.Automation.Language.StatementBlockAst] -or
        $fxWaitBranch.Statements.Count -ne 1 -or
        $fxWaitBranch.Statements[0].Extent.Text -cne '$null = $fxWorker.EndInvoke($fxPending)' -or
        $fxStopBranch -isnot [Management.Automation.Language.StatementBlockAst] -or
        $fxStopBranch.Statements.Count -ne 1 -or
        $fxStopBranch.Statements[0].Extent.Text -cne '$fxWorker.Stop()') {
        throw 'FX cleanup must end a completed invocation or stop the worker'
    }
    $fxDisposeStatements = @($fxWaitTry.Finally.Statements)
    if ($fxDisposeStatements.Count -ne 2 -or
        $fxDisposeStatements[0].Extent.Text -cne '$fxWorker.Dispose()' -or
        $fxDisposeStatements[1].Extent.Text -cne '$fxCancel.Dispose()') {
        throw 'FX cleanup finally must dispose the worker and cancellation source'
    }
    $writeStartedAssignments = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left.Extent.Text -ceq '$writeStarted'
    }, $true))
    $writeStartedReferences = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.VariableExpressionAst] -and
        (($node.VariablePath.UserPath -split ':')[-1]) -ieq 'writeStarted'
    }, $true))
    if ($writeStartedReferences.Count -ne 3 -or
        @($writeStartedReferences | Where-Object { $_.Extent.Text -cne '$writeStarted' }).Count -ne 0) {
        throw 'Response write state must not be accessed through alternate variable forms'
    }
    $allowedLoopCommands = @(
        'Assert-PlainPath','ConvertTo-Json','Get-ProjectHistoryCoverage','Get-ProjectPeriod',
        'Get-ProjectPeriodEvents','Get-ProjectSddStatus','Get-RemainingWorkView','Get-StudioStatus','Get-Summary','Get-VelocityView',
        'Read-CachedProjectHistory','Read-ProjectHistory','Read-ViewerSnapshot','Search-StudioKb','Select-Object','Sort-Object','Test-DecisionFrame',
        'Update-DecisionJournals','Update-Evidence','Update-Projects','Update-Queue','Where-Object'
    )
    $forbiddenViewerCommands = @(
        'Get-Variable','Set-Variable','New-Variable','Remove-Variable',
        'Set-Alias','New-Alias','Remove-Alias','Tee-Object','Out-Variable','Invoke-Expression',
        'Set-Item','New-Item','Remove-Item','Rename-Item','Move-Item','Copy-Item',
        'Set-ItemProperty','New-ItemProperty','Remove-ItemProperty','Clear-Item','Clear-ItemProperty','Invoke-Item',
        'Set-Content','Add-Content','Clear-Content'
    )
    $forbiddenViewerCommandNodes = @($viewerAst.FindAll({ param($node)
        if ($node -isnot [Management.Automation.Language.CommandAst]) { return $false }
        if ($node.Extent.Text -imatch '(?i)\b(?:variable|function|alias):') { return $true }
        $commandName = $node.GetCommandName()
        if ([string]::IsNullOrWhiteSpace($commandName)) { return $true }
        $resolvedCommands = @(Get-Command -Name $commandName -ErrorAction SilentlyContinue)
        if ($resolvedCommands.Count -eq 0) { return $commandName -in $forbiddenViewerCommands }
        foreach ($resolvedCommand in $resolvedCommands) {
            $canonicalName = if ($resolvedCommand.CommandType -eq [Management.Automation.CommandTypes]::Alias) {
                if ($null -eq $resolvedCommand.ResolvedCommand) { return $true }
                $resolvedCommand.ResolvedCommand.Name
            } else {
                $resolvedCommand.Name
            }
            if ($canonicalName -in $forbiddenViewerCommands) { return $true }
        }
        return $false
    }, $true))
    if ($forbiddenViewerCommandNodes.Count -ne 0) {
        throw 'Viewer must not mutate variables or aliases through alternate commands or provider paths'
    }
    $viewerStateMutationCalls = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        [string]$node.Member.Value -in 'Set', 'InvokeScript'
    }, $true))
    if ($viewerStateMutationCalls.Count -ne 0) {
        throw 'Viewer must not mutate session state or invoke scripts through member APIs'
    }
    $unapprovedLoopCommands = @($listenerLoop.FindAll({ param($node)
        if ($node -isnot [Management.Automation.Language.CommandAst]) { return $false }
        $commandName = $node.GetCommandName()
        if ([string]::IsNullOrWhiteSpace($commandName)) { return $true }
        $resolvedCommand = @(Get-Command -Name $commandName -ErrorAction SilentlyContinue)
        if ($resolvedCommand.Count -gt 1) { return $true }
        if ($resolvedCommand.Count -eq 0) { return $commandName -notin $allowedLoopCommands }
        $canonicalName = if ($resolvedCommand[0].CommandType -eq [Management.Automation.CommandTypes]::Alias) {
            if ($null -eq $resolvedCommand[0].ResolvedCommand) { return $true }
            $resolvedCommand[0].ResolvedCommand.Name
        } else {
            $resolvedCommand[0].Name
        }
        $canonicalName -notin $allowedLoopCommands
    }, $true))
    if ($unapprovedLoopCommands.Count -ne 0) {
        throw 'HTTP listener loop contains an unapproved command'
    }
    $dynamicEvaluationCalls = @($listenerLoop.FindAll({ param($node)
        $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        [string]$node.Member.Value -imatch '^(Create|Invoke|InvokeReturnAsIs|InvokeMember|DynamicInvoke|BeginInvoke)$'
    }, $true))
    if ($dynamicEvaluationCalls.Count -ne 0) {
        throw 'HTTP listener loop must not evaluate dynamic script blocks'
    }
    if ($writeStartedAssignments.Count -ne 2 -or
        @($writeStartedAssignments | Where-Object { $_.Operator -ne [Management.Automation.Language.TokenKind]::Equals }).Count -ne 0) {
        throw 'Response write state must have no additional assignments'
    }
    $responseAssignments = @($viewerAst.FindAll({ param($node)
        $node -is [Management.Automation.Language.AssignmentStatementAst] -and
        $node.Left -is [Management.Automation.Language.VariableExpressionAst] -and
        (($node.Left.VariablePath.UserPath -split ':')[-1]) -ieq 'response'
    }, $true))
    if ($responseAssignments.Count -ne 1 -or
        $responseAssignments[0].Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $responseAssignments[0].Extent.Text -cne '$response = $context.Response') {
        throw 'Response object must be assigned only from the accepted request context'
    }
    $writeStartedFalse = @($writeStartedAssignments | Where-Object { $_.Right.Extent.Text -ceq '$false' })
    $falseInitializers = @($listenerLoop.Body.Statements | Where-Object {
        $_ -is [Management.Automation.Language.AssignmentStatementAst] -and
        $_.Left.Extent.Text -ceq '$writeStarted' -and $_.Right.Extent.Text -ceq '$false'
    })
    if ($writeStartedFalse.Count -ne 1 -or $falseInitializers.Count -ne 1 -or
        $falseInitializers[0].Extent.StartOffset -ge $writeTries[0].Extent.StartOffset) {
        throw 'Response write state must be initialized before each request try'
    }
    $writeStartedTrue = @($writeStartedAssignments | Where-Object { $_.Right.Extent.Text -ceq '$true' })
    $trueAssignments = @($writeTries[0].Body.Statements | Where-Object {
        $_ -is [Management.Automation.Language.AssignmentStatementAst] -and
        $_.Left.Extent.Text -ceq '$writeStarted' -and $_.Right.Extent.Text -ceq '$true'
    })
    if ($writeStartedTrue.Count -ne 1 -or $trueAssignments.Count -ne 1) {
        throw 'Response write state must be set exactly once'
    }
    $writeBodyStatements = @($writeTries[0].Body.Statements)
    $trueIndex = [Array]::IndexOf($writeBodyStatements, $trueAssignments[0])
    if ($trueIndex -lt 0 -or $trueIndex + 1 -ge $writeBodyStatements.Count -or
        $writeBodyStatements[$trueIndex + 1].Extent.Text -cne $writeCalls[0].Extent.Text) {
        throw 'Response write state must be set immediately before OutputStream.Write'
    }
    if ($writeBodyStatements.Count -lt 4) {
        throw 'Response write tail is incomplete'
    }
    $writeTail = @($writeBodyStatements[($writeBodyStatements.Count - 4)..($writeBodyStatements.Count - 1)])
    if ($writeTail[0] -isnot [Management.Automation.Language.AssignmentStatementAst] -or
        $writeTail[0].Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $writeTail[0].Extent.Text -cne '$bytes = $utf8.GetBytes($body)' -or
        $writeTail[1] -isnot [Management.Automation.Language.AssignmentStatementAst] -or
        $writeTail[1].Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $writeTail[1].Extent.Text -cne '$response.ContentLength64 = $bytes.Length' -or
        $writeTail[2].Extent.Text -cne '$writeStarted = $true' -or
        $writeTail[3].Extent.Text -cne $writeCalls[0].Extent.Text) {
        throw 'Response write tail must contain only byte encoding, content length, state and the exact write'
    }
    $writeCatchStatements = @($writeTries[0].CatchClauses[0].Body.Statements)
    if ($writeCatchStatements.Count -ne 3 -or
        $writeCatchStatements[0].Extent.Text -cne '$failureType = $_.Exception.GetType().Name' -or
        $writeCatchStatements[1] -isnot [Management.Automation.Language.TryStatementAst] -or
        $writeCatchStatements[2] -isnot [Management.Automation.Language.TryStatementAst]) {
        throw 'Response write catch must capture the failure, protect the error response and then diagnose'
    }
    $failureDiagnosticTry = $writeCatchStatements[2]
    if ($null -ne $failureDiagnosticTry.Finally -or
        $failureDiagnosticTry.CatchClauses.Count -ne 1 -or
        $failureDiagnosticTry.Body.Statements.Count -ne 1 -or
        $failureDiagnosticTry.Body.Statements[0].Extent.Text -cne "[System.Console]::Error.WriteLine('HTTP request failed: ' + `$failureType)" -or
        $failureDiagnosticTry.CatchClauses[0].CatchTypes.Count -ne 0 -or
        $failureDiagnosticTry.CatchClauses[0].Body.Statements.Count -ne 0) {
        throw 'Response write failure diagnostics must use one protected static Console call after state handling'
    }
    $errorResponseTry = $writeCatchStatements[1]
    if ($errorResponseTry.CatchClauses.Count -ne 1 -or $null -ne $errorResponseTry.Finally -or
        $errorResponseTry.Body -isnot [Management.Automation.Language.StatementBlockAst] -or
        $errorResponseTry.Body.Statements.Count -ne 1 -or
        $errorResponseTry.Body.Statements[0] -isnot [Management.Automation.Language.IfStatementAst]) {
        throw 'Response error handling must contain only the writeStarted guard'
    }
    $abortGuard = $errorResponseTry.Body.Statements[0]
    if ($abortGuard.Clauses.Count -ne 1 -or $null -eq $abortGuard.ElseClause -or
        $abortGuard.Clauses[0].Item1.Extent.Text -cne '$writeStarted') {
        throw 'A failed response write must branch on writeStarted'
    }
    $abortBranch = $abortGuard.Clauses[0].Item2
    if ($abortBranch -isnot [Management.Automation.Language.StatementBlockAst] -or
        $abortBranch.Statements.Count -ne 1 -or
        $abortBranch.Statements[0].Extent.Text -cne '$response.Abort()') {
        throw 'A failed started response must execute only parameterless Abort'
    }
    $errorBranch = $abortGuard.ElseClause
    if ($errorBranch -isnot [Management.Automation.Language.StatementBlockAst] -or
        $errorBranch.Statements.Count -ne 2) {
        throw 'A failed unstarted response must contain only the two status assignments'
    }
    $errorAssignments = @($errorBranch.Statements)
    if ($errorAssignments[0] -isnot [Management.Automation.Language.AssignmentStatementAst] -or
        $errorAssignments[0].Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $errorAssignments[0].Left.Extent.Text -cne '$response.ContentLength64' -or
        $errorAssignments[0].Right.Extent.Text -cne '0' -or
        $errorAssignments[1] -isnot [Management.Automation.Language.AssignmentStatementAst] -or
        $errorAssignments[1].Operator -ne [Management.Automation.Language.TokenKind]::Equals -or
        $errorAssignments[1].Left.Extent.Text -cne '$response.StatusCode' -or
        $errorAssignments[1].Right.Extent.Text -cne '500') {
        throw 'A failed unstarted response must reset length and set HTTP 500'
    }
    $errorCatch = $errorResponseTry.CatchClauses[0]
    if ($errorCatch.CatchTypes.Count -ne 0 -or
        $errorCatch.Body.Statements.Count -ne 1 -or
        $errorCatch.Body.Statements[0] -isnot [Management.Automation.Language.TryStatementAst]) {
        throw 'Response error handling failures must be caught without rethrowing or other side effects'
    }
    $errorDiagnosticTry = $errorCatch.Body.Statements[0]
    if ($null -ne $errorDiagnosticTry.Finally -or
        $errorDiagnosticTry.CatchClauses.Count -ne 1 -or
        $errorDiagnosticTry.Body.Statements.Count -ne 1 -or
        $errorDiagnosticTry.Body.Statements[0].Extent.Text -cne "[System.Console]::Error.WriteLine('HTTP error response could not be sent: ' + `$_.Exception.GetType().Name)" -or
        $errorDiagnosticTry.CatchClauses[0].CatchTypes.Count -ne 0 -or
        $errorDiagnosticTry.CatchClauses[0].Body.Statements.Count -ne 0) {
        throw 'Response error handling diagnostics must use one protected static Console call'
    }
    $finallyStatements = @($writeTries[0].Finally.Statements)
    if ($finallyStatements.Count -ne 1 -or
        $finallyStatements[0] -isnot [Management.Automation.Language.TryStatementAst]) {
        throw 'Response finally must contain only the protected close'
    }
    $closeTries = @($finallyStatements)
    if ($closeTries.Count -ne 1 -or $closeTries[0].CatchClauses.Count -ne 1 -or
        $null -ne $closeTries[0].Finally -or
        $closeTries[0].Body -isnot [Management.Automation.Language.StatementBlockAst] -or
        $closeTries[0].Body.Statements.Count -ne 1 -or
        $closeTries[0].Body.Statements[0].Extent.Text -cne '$response.Close()') {
        throw 'Response finally must execute only parameterless Close in a protected try'
    }
    $closeCatch = $closeTries[0].CatchClauses[0]
    if ($closeCatch.CatchTypes.Count -ne 0 -or
        $closeCatch.Body.Statements.Count -ne 1 -or
        $closeCatch.Body.Statements[0] -isnot [Management.Automation.Language.TryStatementAst]) {
        throw 'Response close failures must be caught without rethrowing or other side effects'
    }
    $closeDiagnosticTry = $closeCatch.Body.Statements[0]
    if ($null -ne $closeDiagnosticTry.Finally -or
        $closeDiagnosticTry.CatchClauses.Count -ne 1 -or
        $closeDiagnosticTry.Body.Statements.Count -ne 1 -or
        $closeDiagnosticTry.Body.Statements[0].Extent.Text -cne "[System.Console]::Error.WriteLine('HTTP response could not be closed: ' + `$_.Exception.GetType().Name)" -or
        $closeDiagnosticTry.CatchClauses[0].CatchTypes.Count -ne 0 -or
        $closeDiagnosticTry.CatchClauses[0].Body.Statements.Count -ne 0) {
        throw 'Response close diagnostics must use one protected static Console call'
    }
    Assert-That $true 'T-139 HTTP loop isolates accept, write and close failures'

    $reparseRegistryPath = Join-Path $junction 'reparse-projects.json'
    [IO.File]::WriteAllText((Join-Path $root 'other/reparse-projects.json'), '{"projects":[{"id":"demo","name":"Demo","roots":["."]}]}')
    $reparseInfo = [Diagnostics.ProcessStartInfo]::new((Get-Process -Id $PID).Path)
    $reparseInfo.UseShellExecute = $false
    $reparseInfo.CreateNoWindow = $true
    $reparseInfo.RedirectStandardOutput = $true
    $reparseInfo.RedirectStandardError = $true
    foreach ($arg in @('-NoLogo', '-NoProfile', '-File', $script, '-RegistryPath', $reparseRegistryPath, '-Port', '29876')) {
        $reparseInfo.ArgumentList.Add($arg)
    }
    $reparseProc = [Diagnostics.Process]::Start($reparseInfo)
    try {
        if (!$reparseProc.WaitForExit(15000)) { $reparseProc.Kill($true); throw 'Reparse registry check timed out' }
        $reparseErr = $reparseProc.StandardError.ReadToEnd()
        Assert-That ($reparseProc.ExitCode -ne 0 -and $reparseErr -match 'REPARSE_POINT') 'V319-VIEWER-01 refuses RegistryPath under reparse point ancestor'
    } finally {
        $reparseProc.Dispose()
    }

    $faultRoot = Join-Path $root 'http-reset'
    $faultTasks = Join-Path $faultRoot 'tasks'
    [void][IO.Directory]::CreateDirectory($faultTasks)
    for ($i = 1000; $i -lt 2000; $i++) {
        [IO.File]::WriteAllText((Join-Path $faultTasks "T-$i.md"), "# T-$i`nСтатус: в работе`nИсполнитель: Codex")
    }
    $faultRegistry = Join-Path $faultRoot 'projects.json'
    @{ projects = @(@{ id = 'fault'; name = 'Fault'; roots = @('.') }) } |
        ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $faultRegistry -Encoding utf8
    $faultViewer = Start-RegressionViewer $script $faultRegistry
    $faultProcess = $faultViewer.process
    $faultPort = $faultViewer.port
    $faultUrl = $faultViewer.url
    $faultStderr = $faultViewer.stderrTask
    try {
        $retryViewer = Start-RegressionViewer $script $faultRegistry -FirstPort $faultPort
        try {
            Assert-That ($retryViewer.port -ne $faultPort -and !$retryViewer.process.HasExited) 'TEST-02 viewer retries an occupied port'
        } finally {
            if (!$retryViewer.process.HasExited) { $retryViewer.process.Kill($true); $retryViewer.process.WaitForExit() }
            $retryViewer.process.Dispose()
        }
        $faultTarget = ([uri]$faultUrl).AbsolutePath + 'summary'
        for ($i = 0; $i -lt 8; $i++) {
            $preDispatchClient = [Net.Sockets.TcpClient]::new()
            try {
                $preDispatchClient.Connect('127.0.0.1', $faultPort)
                $preDispatchClient.Client.LingerState = [Net.Sockets.LingerOption]::new($true, 0)
            } finally {
                $preDispatchClient.Dispose()
            }
        }
        for ($i = 0; $i -lt 4; $i++) {
            $client = [Net.Sockets.TcpClient]::new()
            try {
                $client.ReceiveBufferSize = 256
                $client.SendTimeout = 5000
                $client.ReceiveTimeout = 5000
                $client.Connect('127.0.0.1', $faultPort)
                $stream = $client.GetStream()
                $request = [Text.Encoding]::ASCII.GetBytes("GET $faultTarget HTTP/1.1`r`nHost: 127.0.0.1:$faultPort`r`nConnection: close`r`n`r`n")
                $stream.Write($request, 0, $request.Length)
                $buffer = [byte[]]::new(1)
                $readCount = $stream.Read($buffer, 0, 1)
                if ($readCount -ne 1 -or $buffer[0] -ne [byte][char]'H') {
                    throw "Expected the first HTTP response byte before reset (read=$readCount, byte=$($buffer[0]))"
                }
                $client.Client.LingerState = [Net.Sockets.LingerOption]::new($true, 0)
            } finally {
                $client.Dispose()
            }
        }
        $faultResponse = Invoke-WebRequest ($faultUrl + 'summary') -TimeoutSec 20 -SkipHttpErrorCheck
        $faultSummary = $faultResponse.Content | ConvertFrom-Json
        Assert-That ($faultResponse.StatusCode -eq 200 -and @($faultSummary[0].tasks).Count -eq 1000 -and !$faultProcess.HasExited) 'T-139 listener survives pre-dispatch and response-write resets'
    } finally {
        if (!$faultProcess.HasExited) { $faultProcess.Kill($true); $faultProcess.WaitForExit(5000) | Out-Null }
        $faultProcess.Dispose()
    }
    if (!$faultStderr.Wait(5000)) { throw 'Fault viewer stderr did not complete' }
    $faultErrText = $faultStderr.Result
    if ($faultErrText) {
        $faultErrLines = @($faultErrText -split "`r?`n" | Where-Object { $_.Trim() })
        Assert-That ($faultErrLines.Count -gt 0 -and @($faultErrLines | Where-Object { $_ -notmatch '^(HTTP request failed|HTTP error response could not be sent|HTTP response could not be closed): [A-Za-z0-9_]+$' }).Count -eq 0) 'V319-TEST-01 process-level abort diagnostics are sanitized without stack traces'
    }

    $viewer = Start-RegressionViewer $script $registry
    $process = $viewer.process
    $port = $viewer.port
    $url = $viewer.url
    $origin = "http://127.0.0.1:$port"
    $pageResponses = @(foreach ($requestIndex in 1..2) { Invoke-WebRequest $url -TimeoutSec 10 })
    $summaryResponse = Invoke-WebRequest ($url + 'summary') -TimeoutSec 10
    $missingResponse = Invoke-WebRequest ($url + 'missing') -SkipHttpErrorCheck -TimeoutSec 10
    Assert-That ($summaryResponse.StatusCode -eq 200 -and $missingResponse.StatusCode -eq 404) 'LOW-07 nonce checks include successful JSON and error responses'
    $nonces = @(foreach ($response in @($pageResponses[0], $pageResponses[1], $summaryResponse, $missingResponse)) {
        $responseCsp = [string]$response.Headers['Content-Security-Policy']
        $responseNonceMatch = [regex]::Match($responseCsp, "script-src 'nonce-([A-F0-9]{32})'; style-src 'nonce-([A-F0-9]{32})'")
        Assert-That ($responseNonceMatch.Success -and $responseNonceMatch.Groups[1].Value -ceq $responseNonceMatch.Groups[2].Value -and
            $responseCsp -notmatch 'unsafe-inline' -and $response.Content.Contains('{{CSP_NONCE}}') -eq $false -and
            [string]$response.Headers['Cache-Control'] -ceq 'no-store') 'LOW-07 every HTML, JSON and error response has a matching nonce CSP and no-store policy'
        $responseNonceMatch.Groups[1].Value
    })
    Assert-That (@($nonces | Select-Object -Unique).Count -eq 4) 'LOW-07 every viewer response uses a fresh nonce'
    foreach ($responseIndex in 0..1) {
        Assert-That ($pageResponses[$responseIndex].Content.Contains('<style nonce="' + $nonces[$responseIndex] + '">') -and
            $pageResponses[$responseIndex].Content.Contains('<script nonce="' + $nonces[$responseIndex] + '">')) 'LOW-07 CSP and HTML share the response nonce'
    }
    Assert-That ($pageResponses[0].Content.Contains('План: труд и ИИ') -and
        $pageResponses[0].Content.Contains('Остаток прогноза: труд и ИИ')) 'A30-P1-13 HTML renders separate native labor and AI cost rows'
    Assert-That ($pageResponses[0].Content.Contains('<main>') -and $pageResponses[0].Content.Contains('</main>') -and
        $pageResponses[0].Content.Contains('id="list-view" tabindex="0" role="region" aria-label="Список задач"') -and
        $pageResponses[0].Content.Contains('--progress-lightness:58%') -and
        $pageResponses[0].Content.Contains('labels[gap.eventType]') -and
        $pageResponses[0].Content.Contains('decisionsSlot.replaceChildren(list)') -and
        !$pageResponses[0].Content.Contains('container.prepend(list)') -and
        !$pageResponses[0].Content.Contains('Укажи ') -and
        !$pageResponses[0].Content.Contains('Проверь ') -and
        !$pageResponses[0].Content.Contains('Дата ожидания: нет даты') -and
        $pageResponses[0].Content.Contains('cardRefresh.disabled = true') -and
        $pageResponses[0].Content.Contains("if (!byId('refresh-card').disabled) load(true)")) 'T-171/V319 HTML satisfies A11y landmarks, dark progress contrast, gap label, zero-CLS decision slot and refresh-card guard'
    $corruptHistoryPath = Join-Path $root 'corrupt-history.json'
    foreach ($badEvent in @(
        @{ at='2026-01-01T00:00:00Z'; sourceId='BAD'; eventId='e1'; taskId='T-001'; type='accepted' },
        @{ at='2026-01-01T00:00:00Z'; sourceId='local'; eventId='e1'; taskId='BAD'; type='accepted' },
        @{ at='2026-01-01T00:00:00Z'; sourceId='local'; eventId='e1'; taskId='T-001'; type='unknown_type' }
    )) {
        [IO.File]::WriteAllText($corruptHistoryPath, (@{ schemaVersion=1; projectId='corrupt'; events=@($badEvent); coverage=@() } | ConvertTo-Json -Depth 6))
        $rejectedEvent = $false
        try { $null = Read-ProjectHistory -Path $corruptHistoryPath -ProjectId 'corrupt' }
        catch { if ($_.Exception.Message -cne 'PROJECT_HISTORY_INVALID_EVENT') { throw }; $rejectedEvent = $true }
        Assert-That $rejectedEvent "A30-P1-10 Read-ProjectHistory rejects invalid event ($($badEvent.sourceId)/$($badEvent.taskId)/$($badEvent.type))"
    }
    [IO.File]::WriteAllText($corruptHistoryPath, (@{ schemaVersion=1; projectId='corrupt'; events=@(); coverage=@(@{ type='accepted'; from='2026-01-02T00:00:00Z'; until='2026-01-01T00:00:00Z' }) } | ConvertTo-Json -Depth 6))
    $rejectedCoverage = $false
    try { $null = Read-ProjectHistory -Path $corruptHistoryPath -ProjectId 'corrupt' }
    catch { if ($_.Exception.Message -cne 'PROJECT_HISTORY_INVALID_COVERAGE') { throw }; $rejectedCoverage = $true }
    Assert-That $rejectedCoverage 'A30-P1-10 Read-ProjectHistory rejects invalid coverage bounds'
    [IO.File]::Delete($corruptHistoryPath)
    $journalSummary = (Invoke-RestMethod ($url + 'summary') -TimeoutSec 10) | Where-Object id -CEQ 'journal'
    Assert-That ($journalSummary.weightedProgress.percent -eq 60 -and $journalSummary.journal.state -ceq 'readable' -and
        $journalSummary.journal.PSObject.Properties.Name -notcontains 'path') 'PRG-003 loads a confirmed journal snapshot without a path'
    $frame = $journalSummary.frame
    $periodPath = $url + 'period?project=journal&from=2026-01-01&through=2026-01-01'
    $journalActivityFile = Join-Path $root 'journal-activity.json'
    try {
        [IO.File]::WriteAllText($journalActivityFile, '{"schemaVersion":1,"projectId":"journal","events":[{"at":"2026-01-01T00:00:00Z","sourceId":"local","eventId":"e1","taskId":"BAD","type":"accepted"}],"coverage":[]}')
        $corruptActivityPeriod = Invoke-RestMethod ($periodPath + "&frame=$frame") -TimeoutSec 10
        Assert-That ($corruptActivityPeriod.historyState -ceq 'partial' -and $corruptActivityPeriod.journalState -ceq 'readable' -and
            $corruptActivityPeriod.report.totals.accepted -eq 1 -and $corruptActivityPeriod.remainingWork.state -ceq 'available') 'A30-P1-10 corrupt activity history degrades to partial without HTTP 500 or losing owner decisions'
        [IO.File]::WriteAllText($journalActivityFile, '{"schemaVersion":1,"projectId":"journal","events":[],"coverage":[{"from":"2026-01-01T00:00:00Z","until":"2026-01-02T00:00:00Z"}]}')
        $badCoveragePeriod = Invoke-RestMethod ($periodPath + "&frame=$frame") -TimeoutSec 10
        Assert-That ($badCoveragePeriod.historyState -ceq 'partial' -and
            $badCoveragePeriod.report.totals.accepted -eq 1) 'A30-P1-10 missing coverage type preserves journal decisions'
    } finally {
        if (Test-Path -LiteralPath $journalActivityFile) { [IO.File]::Delete($journalActivityFile) }
    }
    $journalPeriod = Invoke-RestMethod ($periodPath + "&frame=$frame") -TimeoutSec 10
    Assert-That ($journalPeriod.report.totals.accepted -eq 1 -and $journalPeriod.journalGeneration -ceq $journalSummary.journal.generation) 'PRG-003 projects journal history from the summary snapshot'
    $longPeriod = Invoke-RestMethod ($url + "period?project=journal&from=2026-01-01&through=2026-01-02&frame=$frame") -TimeoutSec 10
    Assert-That ($longPeriod.remainingWork.state -ceq 'available' -and $longPeriod.remainingWork.points.Count -eq 1 -and
        $longPeriod.remainingWork.points[0].date -ceq '2026-01-01' -and
        $longPeriod.remainingWork.points[0].remainingWeight -eq 2) 'PRG-008 journal cutoff bounds the chart when the requested period extends past the snapshot'
    Assert-That ($journalPeriod.historyState -ceq 'partial' -and $journalPeriod.journalState -ceq 'readable' -and
        $journalPeriod.coverage.accepted.complete -and !$journalPeriod.coverage.merged.complete) 'PTR-VIS-005 unavailable activity history preserves confirmed journal metrics with a partial status'
    $cardVersion = $journalSummary.tasks[0].versions[0].hash
    $journalCard = Invoke-RestMethod ($url + "card?project=journal&task=T-001&version=$cardVersion&frame=$frame") -TimeoutSec 10
    Assert-That ($journalCard.ownerDecisions[0].status -ceq 'accepted' -and
        $journalCard.ownerDecisions[0].itemId -ceq 'result-a') 'PRG-003 projects acceptance onto the bound task version'
    $lateDecision = $journalEvent.Clone()
    $lateDecision.eventId = 'r.1'; $lateDecision.type = 'acceptance_revoked'; $lateDecision.at = '2026-01-01T07:00:00Z'
    $journalDocument.events += $lateDecision
    [IO.File]::WriteAllText($journalFixture, ($journalDocument | ConvertTo-Json -Depth 8))
    $unchanged = Invoke-RestMethod ($periodPath + "&frame=$frame") -TimeoutSec 10
    Assert-That ($unchanged.journalGeneration -ceq $journalSummary.journal.generation -and $unchanged.report.totals.accepted -eq 1) 'PRG-003 preserves the displayed frame before refresh'
    $nextFrame = (Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin=$origin} -TimeoutSec 10) | Where-Object id -CEQ 'journal'
    $oldFrame = Invoke-WebRequest ($periodPath + "&frame=$frame") -SkipHttpErrorCheck -TimeoutSec 10
    Assert-That ($oldFrame.StatusCode -eq 409 -and $nextFrame.weightedProgress.percent -eq 0 -and
        $nextFrame.journal.generation -cne $journalSummary.journal.generation) 'PRG-003 changes all projections together and refuses obsolete frame'
    $gapSummary = (Invoke-RestMethod ($url + 'summary') -TimeoutSec 10) | Where-Object id -CEQ 'gap'
    $gapPath = $url + 'period?project=gap&from=2026-01-01&through=2026-01-02&frame='
    $points = (Invoke-RestMethod ($gapPath + $gapSummary.frame) -TimeoutSec 10).remainingWork.points
    Assert-That ($gapSummary.weightedProgress.state -ceq 'incomplete' -and $points.Count -eq 2 -and
        $points[0].remainingWeight -eq 5 -and $points[1].state -ceq 'incomplete' -and $points[1].scopeChanged -and $points[1].scopeChanges[0].reason -ceq 'Добавлен отчёт') 'PRG-008 HTTP preserves confirmed points before gap'
    foreach ($interval in $gap.coverage) { $interval.until = '2026-01-03T00:00:00Z' }
    [IO.File]::WriteAllText($gapFixture, ($gap | ConvertTo-Json -Depth 8))
    $gapSummary = (Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin=$origin} -TimeoutSec 10) | Where-Object id -CEQ 'gap'
    $points = (Invoke-RestMethod ($gapPath + $gapSummary.frame) -TimeoutSec 10).remainingWork.points
    Assert-That ($points[0].remainingWeight -eq 5 -and $points[1].remainingWeight -eq 6 -and $points[1].scopeChanged) 'PRG-008 HTTP restores points after gap backfill'
    [IO.File]::Delete($journalFixture)
    $staleJournal = (Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin=$origin} -TimeoutSec 10) | Where-Object id -CEQ 'journal'
    Assert-That ($staleJournal.journal.state -ceq 'stale' -and
        $staleJournal.journal.generation -ceq $nextFrame.journal.generation) 'PRG-003 retains the previous journal when the source is unavailable'
    $periodUri = $url + 'period?project=first&from=2026-01-01&through=2026-01-01'
    $period = Invoke-RestMethod $periodUri -TimeoutSec 10
    $wire = (Invoke-WebRequest $periodUri -TimeoutSec 10).Content | ConvertFrom-Json -DateKind String
    Assert-That ($wire.period.From -ceq '2026-01-01' -and $wire.period.Through -ceq '2026-01-01' -and
        $wire.period.TimeZone -ceq 'UTC' -and $wire.historyReadAt) 'PTR-VIS-013 serializes calendar dates and source freshness'
    Assert-That ($period.historyState -ceq 'readable' -and $period.report.totals.accepted -eq 1 -and
        $period.report.events.Count -eq 1 -and $period.report.events[0].day -ceq '2026-01-01') 'PTR-VIS-005 period counts deduplicated events at midnight'
    Assert-That (!$period.coverage.accepted.complete -and $period.coverage.accepted.gaps.Count -eq 1 -and
        $period.coverage.accepted.gaps[0].eventType -ceq 'acceptance_revoked' -and
        !$period.coverage.merged.complete -and $period.coverage.merged.gaps.Count -eq 1) 'PTR-VIS-005 distinguishes complete metric from missing history'
    $historyBytes = [IO.File]::ReadAllText($history)
    $completeHistory = $historyBytes | ConvertFrom-Json -AsHashtable -DateKind String
    Assert-That ($period.remainingWork.points.Count -eq 1 -and
        $period.remainingWork.points[0].state -ceq 'incomplete' -and
        $null -eq $period.remainingWork.points[0].PSObject.Properties['remainingWeight']) 'PRG-008 refuses cumulative weight where revocation coverage is missing'
    $completeHistory.coverage += @{ type = 'acceptance_revoked'; from = '2026-01-01T00:00:00Z'; until = '2026-01-02T00:00:00Z' }
    try {
        [IO.File]::WriteAllText($history, ($completeHistory | ConvertTo-Json -Depth 6))
        $completePeriod = Invoke-RestMethod $periodUri -TimeoutSec 10
        Assert-That ($completePeriod.coverage.accepted.complete -and $completePeriod.coverage.accepted.gaps.Count -eq 0 -and
            $completePeriod.report.totals.accepted -eq 1) 'PTR-VIS-005 acceptance coverage includes revocations'
        $point = $completePeriod.remainingWork.points[0]
        Assert-That ($point.state -ceq 'available' -and $point.date -ceq '2026-01-01' -and
            $point.totalWeight -eq 8 -and $point.remainingWeight -eq 8 -and
            $point.acceptedWeight -eq 0) 'PRG-003 restores confirmed weight independently of merged or accepted event count'
    } finally {
        [IO.File]::WriteAllText($history, $historyBytes)
    }
    Assert-That ($wire.sourceFreshness.tasks.Count -eq 2 -and $wire.sourceFreshness.tasks[0].updated -and
        !$wire.sourceFreshness.tasks[0].stale -and
        $wire.sourceFreshness.tasks[0].PSObject.Properties.Name -notcontains 'path' -and
        $wire.sourceFreshness.queue.updated) 'PTR-VIS-013 source freshness excludes paths'
    $otherPeriod = Invoke-RestMethod ($url + 'period?project=second&days=3') -TimeoutSec 10
    Assert-That ($otherPeriod.historyState -ceq 'unconfigured' -and $null -eq $otherPeriod.report) 'PTR-VIS-005 history is isolated by project'
    $invalidPeriod = Invoke-WebRequest ($url + 'period?project=first&days=2') -SkipHttpErrorCheck -TimeoutSec 10
    Assert-That ($invalidPeriod.StatusCode -eq 400) 'PTR-VIS-005 unsupported period is refused'
    $offlineHistory = Join-Path $root 'history-offline.json'
    Move-Item -LiteralPath $history -Destination $offlineHistory
    $missingPeriod = Invoke-RestMethod $periodUri -TimeoutSec 10
    Assert-That ($missingPeriod.historyState -ceq 'unavailable' -and $null -eq $missingPeriod.report) 'PTR-VIS-005 missing history does not report zero'
    Move-Item -LiteralPath $offlineHistory -Destination $history
    $restoredPeriod = Invoke-RestMethod $periodUri -TimeoutSec 10
    Assert-That ($restoredPeriod.report.totals.accepted -eq 1) 'PTR-VIS-005 restored history does not duplicate events'
    $validHistoryJson = [IO.File]::ReadAllText($history)
    try {
        foreach ($version in 'true', '"1"', '1.0', '[1]') {
            $invalidHistoryJson = $validHistoryJson -replace '("schemaVersion"\s*:\s*)1', ('${1}' + $version)
            [IO.File]::WriteAllText($history, $invalidHistoryJson)
            $invalidPeriod = Invoke-RestMethod $periodUri -TimeoutSec 10
            Assert-That ($invalidPeriod.historyState -ceq 'unavailable' -and $null -eq $invalidPeriod.report) "T-154 history rejects schemaVersion $version"
        }
    } finally {
        [IO.File]::WriteAllText($history, $validHistoryJson)
    }
    $cachedPeriod1 = Invoke-RestMethod $periodUri -TimeoutSec 10
    $cachedPeriod2 = Invoke-RestMethod $periodUri -TimeoutSec 10
    Assert-That ($cachedPeriod1.historyState -ceq 'readable' -and $cachedPeriod2.historyState -ceq 'readable' -and
        $cachedPeriod1.report.totals.accepted -eq 1 -and $cachedPeriod2.report.totals.accepted -eq 1) 'T-171 cached history serves consistent period reports'
    $updatedHistory = $validHistoryJson | ConvertFrom-Json -AsHashtable -DateKind String
    $updatedHistory.events += @{ at = '2026-01-01T12:00:00Z'; sourceId = 'local'; eventId = 'e2'; taskId = 'T-002'; type = 'accepted' }
    try {
        [IO.File]::WriteAllText($history, ($updatedHistory | ConvertTo-Json -Depth 6))
        $invalidatedPeriod = Invoke-RestMethod $periodUri -TimeoutSec 10
        Assert-That ($invalidatedPeriod.report.totals.accepted -eq 2) 'T-171 history cache invalidates when history.json changes'
    } finally {
        [IO.File]::WriteAllText($history, $validHistoryJson)
    }
    $badOrigin = Invoke-WebRequest ($url + 'refresh') -Method Post -Headers @{ Origin = 'http://evil.example' } -SkipHttpErrorCheck -TimeoutSec 10
    Assert-That ($badOrigin.StatusCode -eq 404) 'T-171 POST /refresh rejects foreign Origin'
    $afterRefresh = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    $afterRefreshPeriod = Invoke-RestMethod $periodUri -TimeoutSec 10
    Assert-That ($afterRefresh.Count -gt 0 -and $afterRefreshPeriod.report.totals.accepted -eq 1) 'T-171 refresh clears history cache cleanly'
    $first = Invoke-RestMethod ($url + 'summary') -TimeoutSec 10
    Assert-That ($first[0].weightedProgress.state -ceq 'available' -and $first[0].weightedProgress.percent -eq 37.5 -and
        $first[0].weightedProgress.remainingWeight -eq 5 -and $first[1].weightedProgress.state -ceq 'unconfigured') 'PRG-003 weighted progress is isolated by project'
    $forecast = $first[0].dateForecast
    Assert-That ($forecast.state -ceq 'available' -and $forecast.method -ceq 'scenario' -and
        $forecast.asOf -ceq '2026-01-03' -and $forecast.earliest -ceq '2026-01-07' -and
        $forecast.latest -ceq '2026-01-09' -and $forecast.earliestDeltaDays -eq -1 -and
        $forecast.latestDeltaDays -eq 1) 'PRG-007 scenario range and plan deltas reach the project summary'
    Assert-That ($first[1].dateForecast.state -ceq 'not_assessed' -and
        $first[1].dateForecast.reason -ceq 'configuration_unavailable') 'PRG-008 forecast settings are isolated by project'
    $invalidProgress = $first | Where-Object id -CEQ 'bad-progress'
    Assert-That ($invalidProgress.weightedProgress.state -ceq 'invalid') 'T-154 progress rejects a string schema version'
    $invalidCosts = @($first | Where-Object id -Like 'bad-cost-*')
    Assert-That ($invalidCosts.Count -eq 3 -and @($invalidCosts | Where-Object { $_.cost.state -cne 'invalid' }).Count -eq 0) 'PRG-014 rejects boolean, string and floating-point JSON schema versions'
    Assert-That (@($invalidCosts | Where-Object { $_.dateForecast.reason -cne 'invalid_configuration' }).Count -eq 0) 'PRG-011 forecast rejects non-integer schema versions'
    Assert-That ($first[0].cost.state -ceq 'available' -and $first[0].cost.asOf -ceq '2026-11-26' -and
        $first[0].cost.values.plan.totalRub[1] -eq 80000 -and $first[0].cost.values.plan.totalUsd[1] -eq 800 -and
        $null -eq $first[0].cost.values.forecast.totalRub -and $first[1].cost.state -ceq 'unconfigured') 'PRG-012 cost snapshot is isolated by project'
    $rates = $first[0].cost.exchange
    Assert-That ($rates.plan.rubPerUsd -eq 100 -and $rates.plan.effectiveDate -ceq '2026-01-01' -and
        $rates.plan.source -ceq 'manual' -and $rates.forecast.rubPerUsd -eq 80 -and
        $rates.forecast.effectiveDate -ceq '2026-01-02' -and $rates.forecast.source -ceq 'manual') 'PRG-014 HTTP exposes independent plan and forecast rates'
    $view = $first[0].tasks[0].evidence
    $validEvidenceJson = [IO.File]::ReadAllText($evidenceFile)
    try {
        foreach ($version in 'true', '"1"', '1.0', '[1]') {
            $invalidEvidenceJson = $validEvidenceJson -replace '("schemaVersion"\s*:\s*)1', ('${1}' + $version)
            [IO.File]::WriteAllText($evidenceFile, $invalidEvidenceJson)
            $invalidEvidence = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin = $origin} -TimeoutSec 10
            $candidate = $invalidEvidence[0].tasks[0].evidence
            Assert-That ($candidate.state -ceq 'stale' -and $candidate.record.headSha -ceq $view.record.headSha) "T-154 evidence rejects schemaVersion $version"
        }
    } finally {
        [IO.File]::WriteAllText($evidenceFile, $validEvidenceJson)
    }
    Assert-That ($view.state -ceq 'readable' -and $view.record.ci.current -and $view.record.review.current -and
        !$view.record.ownerAcceptance -and $view.record.mergeSha -and !$first[1].tasks[0].evidence -and
        (($view | ConvertTo-Json -Depth 8) -notmatch 'evidence\.json')) 'PTR-VIS-007 isolated evidence and independent acceptance'
    Assert-That ($first[0].evidence.state -ceq 'readable' -and $null -eq $first[1].PSObject.Properties['evidence']) 'T-171 summary exposes project-level evidence state when configured'
    $evidenceRow.baseSha = 'e' * 40
    $evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $evidenceFile -Encoding utf8
    $changedEvidence = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin = $origin} -TimeoutSec 10
    Assert-That (!$changedEvidence[0].tasks[0].evidence.record.ci.current -and
        !$changedEvidence[0].tasks[0].evidence.record.review.current) 'PTR-VIS-007 base change marks evidence historical'
    $evidenceRow.baseSha = $evidenceBase
    $evidenceRow.headSha = 'e' * 40
    $evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $evidenceFile -Encoding utf8
    $changedEvidence = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin = $origin} -TimeoutSec 10
    Assert-That (!$changedEvidence[0].tasks[0].evidence.record.ci.current -and
        !$changedEvidence[0].tasks[0].evidence.record.review.current) 'PTR-VIS-007 head change marks evidence historical'
    $evidenceCi.parents = @($evidenceHead, $evidenceBase)
    $evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $evidenceFile -Encoding utf8
    $staleEvidence = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin = $origin} -TimeoutSec 10
    Assert-That ($staleEvidence[0].tasks[0].evidence.state -ceq 'stale' -and
        $staleEvidence[0].evidence.state -ceq 'stale' -and
        $staleEvidence[0].tasks[0].evidence.record.baseSha -ceq $evidenceBase) 'PTR-VIS-007 invalid parents keep last snapshot'
    $evidenceCi.parents = @($evidenceBase, $evidenceHead)
    $evidenceRow.headSha = $evidenceHead
    $evidenceRow.ownerAcceptance = @{status = 'accepted'; decidedAt = '2026-01-01T01:00:00Z'}
    $evidence | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $evidenceFile -Encoding utf8
    $recovered = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{Origin = $origin} -TimeoutSec 10
    Assert-That ($recovered[0].tasks[0].evidence.state -ceq 'readable' -and
        $recovered[0].tasks[0].evidence.record.ownerAcceptance.status -ceq 'accepted') 'PTR-VIS-007 recovery and explicit acceptance'
    Assert-That ($first[0].historyConfigured -and !$first[1].historyConfigured) 'PTR-VIS-005 summary distinguishes history configuration by project'
    Assert-That ($first.Count -eq (5 + [int][bool]$V2Root + $badVersions.Count) -and $first[1].tasks[0].versions[0].status -eq 'merged') 'PTR-001 independent projects'
    $timeline = $first[0].timeline
    Assert-That ($timeline.startDate -ceq '2026-11-20' -and $timeline.timeZone -ceq 'UTC' -and
        $timeline.today -in @([DateTime]::UtcNow.ToString('yyyy-MM-dd'), [DateTime]::UtcNow.AddDays(-1).ToString('yyyy-MM-dd')) -and
        $timeline.stages -is [array] -and $timeline.stages.Count -eq 1 -and
        $timeline.stages[0].plannedDate -ceq '2026-11-26' -and $null -eq $timeline.stages[0].actualDate -and
        $timeline.stages[0].taskIds.Count -eq 1 -and $timeline.stages[0].taskIds[0] -ceq 'T-001' -and $null -eq $first[1].timeline) 'PTR-VIS-002 timeline and project isolation'
    if ($V2Root) {
        $expected = @(Get-ChildItem -LiteralPath (Join-Path $V2Root 'tasks') -File -Filter 'T-*.md' |
            Where-Object Name -CMatch '^T-[0-9]{3,}(?:-[^.]+)?\.md$').Count
        Assert-That ($expected -gt 0 -and $first[2].tasks.Count -eq $expected -and !$first[2].sources[0].error) 'PTR-001 real V2 checkout'
    }
    $idNumber = 910
    foreach ($entry in $tableStatuses.GetEnumerator()) {
        $idNumber++
        $task = $first[1].tasks | Where-Object id -CEQ "T-$idNumber"
        Assert-That ($task.versions[0].status -ceq $entry.Value -and
            $task.versions[0].assignee -ceq 'Codex') "Etalon table: $($entry.Key)"
    }
    $exampleTask = $first[1].tasks | Where-Object id -CEQ 'T-919'
    Assert-That ($exampleTask.versions[0].status -ceq '' -and $exampleTask.versions[0].assignee -ceq '') 'Etalon table: example does not set task metadata'
    $conflictingTask = $first[1].tasks | Where-Object id -CEQ 'T-918'
    Assert-That ($conflictingTask.versions[0].status -ceq '') 'Etalon table: conflicting status is unknown'
    Assert-That ($first[1].tasks[0].versions[0].assignee -ceq 'Kimi' -and $first[1].tasks[0].versions[0].status -ceq 'merged') 'PTR-002 Markdown list status and inline assignee'
    Assert-That ($first[1].tasks[0].versions[0].sources[0].path -ceq (Get-Item -LiteralPath $c).FullName) 'PTR-003 native source path'
    $version = $first[0].tasks[0].versions[0]
    Assert-That ($version.blocker -eq 'CI' -and $version.needsDecision -and $version.assignee -eq 'Codex' -and $version.status -eq 'in_progress') 'PTR-002 explicit fields'
    Assert-That ($first[0].tasks[0].versions.Count -eq 1 -and $version.sources.Count -eq 2) 'PTR-003 duplicate grouping'
    $card = Invoke-RestMethod ($url + "card?project=first&task=T-001&version=$($version.hash)") -TimeoutSec 10
    Assert-That ($card.text -ceq $sample) 'PTR-003 exact card text'
    Assert-That ($version.binding -eq 'previous' -and $first[1].tasks[0].versions[0].binding -eq 'unknown') 'PTR-004 evidence binding'
    Assert-That ($null -ne $first[1].sources[1].error) 'PTR-005 junction rejected'
    $linked = $first[0].tasks[0].assignments[0]
    Assert-That ($linked.state -eq 'accepted' -and $linked.comparison -eq 'match' -and !$first[0].tasks[0].action.blocked -and
        !$first[1].tasks[0].assignments.Count -and $first[0].unlinkedAssignments.Count -eq 7) 'T-101 binding, owner instruction and project isolation'
    $grouped = $first[0].tasks[1]
    Assert-That ($grouped.action.assignments.Count -eq 2 -and $grouped.action.assignments[0] -eq 'CASE-MISSING-READABLE' -and
        $grouped.action.assignments[1] -eq 'SECOND-REPORT') 'T-101 grouped review action in stable order'
    Assert-That (!$first[0].tasks[2].action.blocked) 'T-101 owner instruction without evidence condition'
    $all = @($first[0].unlinkedAssignments) + @($linked) + @($grouped.assignments | Where-Object id -Like 'CASE-*')
    foreach ($accepted in 'readable','missing','unavailable') {
        foreach ($reported in 'readable','missing','unavailable') {
            $item = $all | Where-Object id -EQ "CASE-$accepted-$reported"
            $expected = switch ("$accepted/$reported") {
                'missing/missing' { 'assigned' }
                'missing/readable' { 'reported' }
                default { if ($accepted -eq 'readable') { 'accepted' } else { 'unknown' } }
            }
            Assert-That ($item.state -eq $expected -and $item.accepted.state -eq $accepted -and $item.report.state -eq $reported) "T-101 copy matrix $accepted/$reported"
        }
    }
    $reportUri = $url + 'report?assignment=CASE-READABLE-READABLE&copy=accepted'
    $document = Invoke-RestMethod $reportUri -TimeoutSec 10
    Assert-That ($document.text -ceq 'report <script>throw 1</script>' -and $document.hash -ceq $linked.accepted.hash) 'T-101 exact report snapshot'
    [IO.File]::WriteAllText((Join-Path $root 'queue/reports/CASE-READABLE-READABLE.md'), 'different')
    $changed = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    Assert-That ($changed[0].tasks[0].assignments[0].comparison -eq 'conflict' -and
        $changed[0].tasks[0].action.blocked -and $changed[0].tasks[0].action.text -eq 'Проверить результат') 'T-101 conflict blocks dependent owner instruction'
    $queueTasks = Join-Path $root 'queue/tasks'
    $originalTasks = Join-Path $root 'original-queue-tasks'
    Move-Item -LiteralPath $queueTasks -Destination $originalTasks
    try {
        [void][IO.Directory]::CreateDirectory($queueTasks)
        $empty = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
        Assert-That ($empty[0].unlinkedAssignments -is [array] -and $empty[0].unlinkedAssignments.Count -eq 0) 'T-101 empty unlinked assignments remain an array'
        Assert-That ($empty[0].tasks[0].action.blocked -and $empty[0].tasks[0].assignments[0].state -eq 'unknown' -and
            $empty[0].tasks[1].action.text -ceq 'Восстановить доступ к источнику') 'T-101 empty queue keeps missing bindings and blocks dependent instructions'
        [IO.File]::WriteAllText((Join-Path $queueTasks 'SINGLE.md'), '# Single assignment')
        $single = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
        Assert-That ($single[0].unlinkedAssignments -is [array] -and $single[0].unlinkedAssignments.Count -eq 1 -and
            $single[0].unlinkedAssignments[0].id -ceq 'SINGLE') 'T-101 singleton unlinked assignment remains an array'
    } finally {
        Move-Item -LiteralPath $queueTasks -Destination (Join-Path $root 'cardinality-queue-tasks')
        Move-Item -LiteralPath $originalTasks -Destination $queueTasks
    }
    $beforeOffline = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    Move-Item -LiteralPath (Join-Path $root 'queue') -Destination (Join-Path $root 'offline')
    $offline = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    Assert-That ($offline[0].queue.stale -and $offline[0].queue.updated -and
        $offline[0].tasks[0].assignments[0].comparison -eq 'conflict' -and
        [IO.File]::ReadAllText((Join-Path $root 'offline/reports/CASE-READABLE-READABLE.md')) -ceq 'different') 'T-101 read-only stale snapshot'
    Assert-That ($offline[0].stale -and $beforeOffline[0].snapshotAt -and
        $offline[0].snapshotAt -eq $beforeOffline[0].snapshotAt) 'DF-29 refresh retains a timestamped snapshot when the queue goes offline'
    $staleViewerHtml = [IO.File]::ReadAllText((Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/project-viewer.html'), [Text.UTF8Encoding]::new($false, $true))
    Assert-That (
        $staleViewerHtml.Contains('id="project-stale-banner"') -and
        $staleViewerHtml.Contains('staleSnapshotLabel') -and
        $staleViewerHtml.Contains('project.stale === true') -and
        $staleViewerHtml.Contains('Показан устаревший снимок') -and
        $staleViewerHtml.Contains('Showing a stale snapshot')
    ) 'DSK-PV-01 stale snapshot shows explicit banner with RU/EN i18n when project.stale is true'
    $wrong = Invoke-WebRequest ($origin + '/summary') -SkipHttpErrorCheck -TimeoutSec 10
    Assert-That ($wrong.StatusCode -eq 404) 'PTR-003 session isolation'
    [IO.File]::AppendAllText($b, ([char]10 + 'Следующее действие: повторить'))
    $refresh = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    Assert-That ($refresh[0].tasks[0].versions.Count -eq 2) 'PTR-003 divergent versions'
    Move-Item -LiteralPath (Join-Path $root 'Проект А') -Destination (Join-Path $root 'moved')
    $stale = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    Assert-That ($null -ne $stale[0].sources[0].error -and $stale[0].tasks[0].versions.sources.stale -contains $true) 'PTR-005 stale source retained'
    Assert-That ([IO.File]::ReadAllText((Join-Path $root 'moved/tasks/T-001-test.md')) -ceq $sample) 'PTR-005 source bytes unchanged'
    Move-Item -LiteralPath (Join-Path $root 'moved') -Destination (Join-Path $root 'Проект А')
    Move-Item -LiteralPath (Join-Path $root 'offline') -Destination (Join-Path $root 'queue')
    [IO.File]::WriteAllText((Join-Path $root 'queue/reports/CASE-READABLE-READABLE.md'), 'report <script>throw 1</script>')
    $restored = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    Assert-That (!$restored[0].stale -and $restored[0].snapshotAt -gt $offline[0].snapshotAt) 'DF-29 recovery publishes a fresh snapshot'
    Assert-That (!$restored[0].queue.stale -and $restored[0].tasks[0].assignments[0].comparison -eq 'match') 'T-101 queue recovered'
    Assert-That (!$restored[0].sources[0].error -and $restored[0].tasks[0].versions.Count -eq 2 -and
        $restored[0].tasks[0].versions.sources.stale -notcontains $true) 'PTR-005 source recovered'

    $limitCard = "# T-001 — Граница размера`nСтатус: in_progress`n"
    $limitCard += 'x' * (1MB - [Text.Encoding]::UTF8.GetByteCount($limitCard))
    [IO.File]::WriteAllText($a, $limitCard)
    $atLimit = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    $limitVersion = $atLimit[0].tasks[0].versions | Where-Object title -CEQ 'T-001 — Граница размера'
    Assert-That ($null -ne $limitVersion -and !$atLimit[0].sources[0].error) 'LOW-01 reads a card at the byte limit'
    [IO.File]::AppendAllText($a, 'x')
    $oversized = Invoke-RestMethod ($url + 'refresh') -Method Post -Headers @{ Origin = $origin } -TimeoutSec 10
    $retained = $oversized[0].tasks[0].versions | Where-Object hash -CEQ $limitVersion.hash
    Assert-That ($oversized[0].sources[0].error -and $null -ne $retained -and
        $retained.sources.stale -contains $true) 'LOW-01 preserves the last valid version when a card exceeds the byte limit'

    $mixedRoot = Join-Path $root 'mixed-tz'
    [void][IO.Directory]::CreateDirectory((Join-Path $mixedRoot 'tasks'))
    [IO.File]::WriteAllText((Join-Path $mixedRoot 'tasks/T-991-completed.md'), ("# T-991 Completed" + [char]10 + "Статус: completed" + [char]10 + "Блокер: CI"))
    $mixedJournal = Join-Path $mixedRoot 'decisions.json'
    $mixedBaseline1 = @{ projectId = 'mixed'; version = 'v1'; approvedAt = '2026-01-01T00:00:00Z'
        items = @(@{ id = 'm1'; criteriaVersion = 'v1'; weight = 3 }) }
    $mixedBaseline2 = @{ projectId = 'mixed'; version = 'v2'; previousVersion = 'v1'; approvedAt = '2026-01-01T09:00:00+03:00'
        items = @(@{ id = 'm1'; criteriaVersion = 'v1'; weight = 3 }, @{ id = 'm2'; criteriaVersion = 'v1'; weight = 2 }) }
    $mixedEvents = @(
        @{ projectId = 'mixed'; eventId = 'd1'; itemId = 'm1'; scopeVersion = 'v1'; criteriaVersion = 'v1'
            type = 'accepted'; at = '2026-01-01T03:00:00Z'; evidenceId = 'syn-1' },
        @{ projectId = 'mixed'; eventId = 'd2'; itemId = 'm2'; scopeVersion = 'v2'; criteriaVersion = 'v1'
            type = 'accepted'; at = '2026-01-01T07:00:00Z'; evidenceId = 'syn-2' }
    )
    $mixedCov = @(
        @{ type = 'accepted'; from = '2026-01-01T00:00:00Z'; until = '2026-01-02T00:00:00Z' },
        @{ type = 'acceptance_revoked'; from = '2026-01-01T00:00:00Z'; until = '2026-01-02T00:00:00Z' }
    )
    [IO.File]::WriteAllText($mixedJournal, (@{ schemaVersion = 1; projectId = 'mixed'; events = $mixedEvents; coverage = $mixedCov } | ConvertTo-Json -Depth 8))
    $tzBaseline = @{ projectId = 'tz-completed'; version = 'v1'; approvedAt = '2026-01-01T00:00:00Z'; items = @(@{ id = 'm1'; criteriaVersion = 'v1'; weight = 3 }) }
    $tzJournal = Join-Path $mixedRoot 'decisions-tz.json'
    [IO.File]::WriteAllText($tzJournal, (@{ schemaVersion = 1; projectId = 'tz-completed'; events = @(); coverage = $mixedCov } | ConvertTo-Json -Depth 8))
    $mixedRegistry = Join-Path $mixedRoot 'projects.json'
    [IO.File]::WriteAllText($mixedRegistry + '.usd-rub.json', '{"schemaVersion":1,"source":"cbr","ratePerUsd":91.5,"effectiveDate":"2026-01-01","fetchedAtUtc":"2026-01-01T00:00:00.0000000+00:00"}')
    @{
        projects = @(@{
            id = 'mixed'; name = 'Mixed'; roots = @('tasks')
            decisionsPath = 'decisions.json'; decisionTaskByItem = @{ 'm1' = 'T-001' }
            progress = @{ schemaVersion = 1; asOf = '2026-01-01T08:00:00Z'; baselines = @($mixedBaseline1, $mixedBaseline2) }
            cost = @{
                schemaVersion = 1; asOf = '2026-01-01'; scopeVersion = 'v2'; exchangeRateMode = 'cbr'
                planHours = @(10, 10, 10); planAiRub = @(0, 0, 0); planAiUsd = @(10, 10, 10); planRubPerUsd = 90
                remainingHours = @(10, 10, 10); remainingAiRub = @(0, 0, 0); remainingAiUsd = @(10, 10, 10)
                confirmedLaborRub = 0; confirmedAiRub = 0; confirmedAiUsd = 0
            }
        }, @{
            id = 'tz-completed'; name = 'TZ Completed'; roots = @('.')
            timeline = @{ timeZone = 'Russian Standard Time'; stages = @() }
            decisionsPath = 'decisions-tz.json'; decisionTaskByItem = @{ 'm1' = 'T-991' }
            progress = @{ schemaVersion = 1; asOf = '2026-01-01T22:00:00Z'; baselines = @($tzBaseline) }
        })
    } | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $mixedRegistry -Encoding utf8
    $isolatedBkDir = Join-Path $mixedRoot 'isolated-empty-backups'
    [void][IO.Directory]::CreateDirectory($isolatedBkDir)
    $prevMixedBkEnv = $env:DF_BACKUPS_DIR
    $env:DF_BACKUPS_DIR = $isolatedBkDir
    try {
        $mixedViewer = Start-RegressionViewer $script $mixedRegistry
    } finally {
        if ($null -ne $prevMixedBkEnv) { $env:DF_BACKUPS_DIR = $prevMixedBkEnv } else { Remove-Item Env:DF_BACKUPS_DIR -ErrorAction SilentlyContinue }
    }
    $mixedProcess = $mixedViewer.process
    $mixedUrl = $mixedViewer.url
    try {
        $mixedSummaryAll = Invoke-RestMethod ($mixedUrl + 'summary') -TimeoutSec 10
        $mixedSummary = @($mixedSummaryAll | Where-Object { $_.id -ceq 'mixed' })[0]
        $tzCompletedSummary = @($mixedSummaryAll | Where-Object { $_.id -ceq 'tz-completed' })[0]
        Assert-That ($mixedSummary.journal.unmappedCount -eq 1) 'Mixed fixture keeps unmapped item m2'
        Assert-That ($mixedSummary.cost.exchange.forecast.rubPerUsd -eq 91.5) 'A30-P1-13 pre-warms CBR cache synchronously before first request'
        Assert-That ($tzCompletedSummary.weightedProgress.state -ceq 'available' -and $tzCompletedSummary.weightedProgress.localDate -ceq '2026-01-02') 'T-208 weightedProgress.localDate uses project timezone'
        $completedTask = @($tzCompletedSummary.tasks | Where-Object id -CEQ 'T-991')
        Assert-That ($completedTask.Count -eq 1 -and $completedTask[0].versions[0].status -ceq 'completed' -and $completedTask[0].versions[0].blocker -ceq 'CI' -and $null -eq $completedTask[0].action) 'T-208 completed task suppresses inferred action'
        $mixedPeriod = Invoke-RestMethod ($mixedUrl + "period?project=mixed&from=2026-01-01&through=2026-01-01&frame=$($mixedSummary.frame)") -TimeoutSec 10
        Assert-That ($mixedPeriod.remainingWork.state -ceq 'available' -and $mixedPeriod.remainingWork.points[0].totalWeight -eq 5 -and $mixedPeriod.remainingWork.points[0].remainingWeight -eq 0) 'A30-P1-12 remainingWork keeps journal coverage even with unmappedItems and mixed baseline offsets'
        $mixedVelocity = Invoke-RestMethod ($mixedUrl + 'velocity?project=mixed&window=24h') -TimeoutSec 10
        Assert-That ($mixedVelocity.window.key -ceq '24h' -and $mixedVelocity.heatmap.rows.Count -eq 7 -and $mixedVelocity.bySize.Count -eq 4) 'VEL-01 GET /velocity returns 4-layer snapshot'
        $badVelStatus = $null
        $badVelErr = ''
        try { $null = Invoke-WebRequest ($mixedUrl + 'velocity?project=mixed&window=bogus') -TimeoutSec 10 -SkipHttpErrorCheck | ForEach-Object { $badVelStatus = [int]$_.StatusCode } } catch { $badVelErr = $_.Exception.Message }
        Assert-That ($badVelStatus -eq 400) 'VEL-01 GET /velocity rejects invalid window with HTTP 400'
        $missingVelStatus = $null
        $missingVelErr = ''
        try { $null = Invoke-WebRequest ($mixedUrl + 'velocity?project=missing&window=24h') -TimeoutSec 10 -SkipHttpErrorCheck | ForEach-Object { $missingVelStatus = [int]$_.StatusCode } } catch { $missingVelErr = $_.Exception.Message }
        Assert-That ($missingVelStatus -eq 404) 'VEL-01 GET /velocity rejects unknown project with HTTP 404'
        $studioRaw = Invoke-WebRequest ($mixedUrl + 'studio') -TimeoutSec 10
        Assert-That ($studioRaw.StatusCode -eq 200) 'T-216 GET /studio returns HTTP 200'
        Assert-That ($studioRaw.Content -notmatch '[A-Za-z]:\\\\') 'T-216 GET /studio payload leaks zero host drive paths'
        $studioData = $studioRaw.Content | ConvertFrom-Json
        Assert-That ($studioData.profiles.count -eq 9 -and $studioData.knowledge.localRecords -ge 24 -and $studioData.supplyChain.sbomFormat -ceq 'CycloneDX 1.5' -and $studioData.releaseReadiness.localeCount -eq 10 -and $studioData.releaseReadiness.mcpToolsCount -eq 41 -and $null -ne $studioData.backup -and $studioData.backup.PSObject.Properties.Name -ccontains 'verifiedSidecar' -and $studioData.automation.workflowCount -eq 12 -and $studioData.automation.safetyControlCount -eq 8 -and $studioData.automation.humanGates.Count -eq 3 -and $studioData.automation.specEngineReady -and $studioData.automation.workflowEngineReady -and $studioData.automation.doraFramework -ceq 'DORA-2025-2026+AI' -and $studioData.automation.governance.oarTargetMaxMinutes -eq 8 -and $studioData.automation.governance.reviewCorridor -ceq '60-85%' -and $studioData.automation.governance.dryRunDefault) 'T-218/T-225/T-230/T-236 GET /studio reports profiles, KB records, SBOM, backup telemetry, DORA, and OAR/corridor governance metadata'
        Assert-That (-not $studioData.backup.available -and $studioData.backup.verificationStatus -ceq 'NONE') 'T-580: explicit empty DF_BACKUPS_DIR isolates GET /studio from host Backups directory'
        $kbSearchRaw = Invoke-WebRequest ($mixedUrl + 'studio-kb?q=Studio&shared=1') -TimeoutSec 10
        Assert-That ($kbSearchRaw.StatusCode -eq 200 -and $kbSearchRaw.Content -notmatch '[A-Za-z]:\\\\') 'T-218 GET /studio-kb returns HTTP 200 without host paths'
        $kbSearchData = $kbSearchRaw.Content | ConvertFrom-Json
        Assert-That ($kbSearchData.hits.Count -ge 1 -and $kbSearchData.totalMatches -ge 1) 'T-218 GET /studio-kb returns KB hits'
        $emptyKbStatus = $null
        $emptyKbErr = ''
        try { $null = Invoke-WebRequest ($mixedUrl + 'studio-kb?q=') -TimeoutSec 10 -SkipHttpErrorCheck | ForEach-Object { $emptyKbStatus = [int]$_.StatusCode } } catch { $emptyKbErr = $_.Exception.Message }
        Assert-That ($emptyKbStatus -eq 400) 'T-218 GET /studio-kb rejects empty query with HTTP 400'
        $sddRaw = Invoke-WebRequest ($mixedUrl + 'project-sdd?project=mixed') -TimeoutSec 10
        Assert-That ($sddRaw.StatusCode -eq 200 -and $sddRaw.Content -notmatch '[A-Za-z]:\\\\') 'T-231 GET /project-sdd returns HTTP 200 without host paths'
        $sddData = $sddRaw.Content | ConvertFrom-Json
        Assert-That ($sddData.projectId -ceq 'mixed' -and $null -ne $sddData.lifecycle -and $null -ne $sddData.specConverge -and $null -ne $sddData.intake -and $null -ne $sddData.contract -and $null -ne $sddData.oracle) 'T-231 GET /project-sdd exposes lifecycle, specConverge, intake, contract, and oracle blocks'
        $missingSddStatus = $null
        $missingSddErr = ''
        try { $null = Invoke-WebRequest ($mixedUrl + 'project-sdd?project=missing') -TimeoutSec 10 -SkipHttpErrorCheck | ForEach-Object { $missingSddStatus = [int]$_.StatusCode } } catch { $missingSddErr = $_.Exception.Message }
        Assert-That ($missingSddStatus -eq 404) 'T-231 GET /project-sdd rejects unknown project with HTTP 404'

        # B04 & K11/K12: invalid backup + empty sidecars never report signed/verified, and studio-kb exposes scope/partial + UI race protection
        $viewerUtf8 = [Text.UTF8Encoding]::new($false)
        $badBkDir = Join-Path $root 'bad-viewer-backups'
        [void][IO.Directory]::CreateDirectory($badBkDir)
        $fakeBkZip = Join-Path $badBkDir 'studio-backup-99990101-000000-aaaaaaaaaaaa.zip'
        [IO.File]::WriteAllText($fakeBkZip, 'NOT-A-VALID-ZIP', $viewerUtf8)
        [IO.File]::WriteAllText("$fakeBkZip.sha256.json", '{}', $viewerUtf8)
        [IO.File]::WriteAllText("$fakeBkZip.sig.json", '{}', $viewerUtf8)
        $prevBkEnv = $env:DF_BACKUPS_DIR
        $env:DF_BACKUPS_DIR = $badBkDir
        try {
            $badBkProcess = Start-RegressionViewer $script $mixedRegistry
            try {
                $badStudio = Invoke-RestMethod ($badBkProcess.url + 'studio') -TimeoutSec 10
                Assert-That (
                    $badStudio.backup.available -and
                    -not $badStudio.backup.signed -and
                    -not $badStudio.backup.verifiedSidecar -and
                    $badStudio.backup.verificationStatus -ceq 'INVALID' -and
                    $badStudio.automation.customerDashboard.ops -ceq 'UnverifiedBackup'
                ) 'B04: GET /studio rejects unverified ZIP and empty sidecar/sig without green status'
            } finally {
                if (!$badBkProcess.process.HasExited) { $badBkProcess.process.Kill($true); $badBkProcess.process.WaitForExit(5000) | Out-Null }
                $badBkProcess.process.Dispose()
            }
        } finally {
            if ($null -ne $prevBkEnv) { $env:DF_BACKUPS_DIR = $prevBkEnv } else { Remove-Item Env:DF_BACKUPS_DIR -ErrorAction SilentlyContinue }
        }
        $prevViewerEnvKb = $env:ETALON_KNOWLEDGE_BASE
        Remove-Item Env:ETALON_KNOWLEDGE_BASE -ErrorAction SilentlyContinue
        try {
            $partialKb = Invoke-RestMethod ($mixedUrl + 'studio-kb?q=NoMatchZZZZ&shared=1') -TimeoutSec 10
            Assert-That ($partialKb.requestedShared -eq $true -and $partialKb.PSObject.Properties.Name -ccontains 'scope' -and $partialKb.PSObject.Properties.Name -ccontains 'partial') 'K12: GET /studio-kb reports requestedShared, scope, and partial fields'
        } finally {
            if ($null -ne $prevViewerEnvKb) { $env:ETALON_KNOWLEDGE_BASE = $prevViewerEnvKb } else { Remove-Item Env:ETALON_KNOWLEDGE_BASE -ErrorAction SilentlyContinue }
        }
        $viewerHtmlTxt = [IO.File]::ReadAllText((Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/project-viewer.html'), $viewerUtf8)
        Assert-That (
            $viewerHtmlTxt.Contains('studioKbSeq') -and
            $viewerHtmlTxt.Contains('new AbortController()') -and
            $viewerHtmlTxt.Contains('listEl.replaceChildren(...nextItems)') -and
            $viewerHtmlTxt.Contains('res.partial')
        ) 'K11/K12: project-viewer.html guards rapid search against stale races and renders partial shared notice'
    } finally {
        if (!$mixedProcess.HasExited) { $mixedProcess.Kill($true); $mixedProcess.WaitForExit(5000) | Out-Null }
        $mixedProcess.Dispose()
    }
} finally {
    if ($process) {
        if (!$process.HasExited) { $process.Kill(); $process.WaitForExit() }
        $process.Dispose()
    }
    if (Test-Path -LiteralPath $junction) { [IO.Directory]::Delete($junction) }
    if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
}
if (Test-Path -LiteralPath $root) { throw 'Cleanup failed' }
& (Join-Path $PSScriptRoot 'project-velocity-regressions.ps1')

$pwshForT489 = (Get-Command pwsh -ErrorAction Stop).Source
& $pwshForT489 -NoLogo -NoProfile -File (Join-Path $PSScriptRoot 'df-t489-cc-portfolio-viewer-checks.ps1')
if ($LASTEXITCODE -ne 0) {
    throw "T-489 CC/portfolio/viewer checks failed with exit code $LASTEXITCODE"
}
