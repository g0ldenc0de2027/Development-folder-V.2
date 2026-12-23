#Requires -Version 7.6
# Shared by the real CLI process tests. Never include captured payloads in failures.
function Read-DfJsonObject {
    param(
        [Parameter(Mandatory)][AllowEmptyString()][string]$Text,
        [Parameter(Mandatory)][string]$Command,
        [switch]$AsHashtable
    )
    try {
        $doc = [Text.Json.JsonDocument]::Parse($Text, [Text.Json.JsonDocumentOptions]::new())
    } catch { throw "CLI_JSON_SYNTAX $Command" }
    try {
        if ($doc.RootElement.ValueKind -ne 'Object') { throw "CLI_JSON_ROOT $Command" }
        # Reject duplicate keys before ConvertFrom-Json can silently overwrite a status.
        $pending = [Collections.Generic.Stack[Text.Json.JsonElement]]::new()
        $pending.Push($doc.RootElement)
        while ($pending.Count) {
            $node = $pending.Pop()
            if ($node.ValueKind -eq 'Object') {
                $names = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
                foreach ($prop in $node.EnumerateObject()) {
                    if (!$names.Add($prop.Name)) { throw "CLI_JSON_DUPLICATE $Command" }
                    $pending.Push($prop.Value)
                }
            } elseif ($node.ValueKind -eq 'Array') {
                foreach ($item in $node.EnumerateArray()) { $pending.Push($item) }
            }
        }
    } finally { $doc.Dispose() }

    try {
        ConvertFrom-Json -InputObject $Text -DateKind String -AsHashtable:$AsHashtable
    } catch { throw "CLI_JSON_CONVERSION $Command" }
}

function Read-DfContract {
    param(
        [Parameter(Mandatory)]$Run,
        [ValidateSet('check','doctor','get','quick','audit')][string]$Command,
        [ValidateSet('success','rejected','stale')][string]$Expected = 'success'
    )
    $code = if ($Expected -eq 'success') { 0 } else { 1 }
    if ($Run.ExitCode -ne $code) { throw "CLI_JSON_EXIT $Command expected $code got $($Run.ExitCode)" }
    if ($code -and [string]::IsNullOrWhiteSpace($Run.StdErr)) { throw "CLI_JSON_DIAGNOSTIC $Command" }
    if ($Expected -eq 'rejected') {
        if ($Run.StdOut.Length) { throw "CLI_JSON_UNEXPECTED_OUTPUT $Command" }
        return
    }
    $obj = Read-DfJsonObject $Run.StdOut $Command -AsHashtable
    $ok = switch ($Command) {
        'quick' {
            $obj.mode -is [string] -and $obj.mode -ceq 'quick' -and
                $obj.status -is [string] -and $obj.status -ceq 'pass' -and
                $obj.kbCheck -is [string] -and $obj.kbCheck -ceq 'pass' -and
                $obj.mcpSmoke -is [string] -and $obj.mcpSmoke -ceq 'pass' -and
                $obj.parsedFiles -is [long] -and $obj.parsedJson -is [long] -and
                $obj.mcpTools -is [long] -and $obj.elapsedMs -is [ValueType] -and
                $obj.elapsedMs -isnot [bool] -and $obj.elapsedMs -ge 0
        }
        'audit' {
            foreach ($key in 'stale','missingAcceptance') {
                $count = $obj["${key}Count"]
                $cards = $obj["${key}Cards"]
                if ($count -isnot [long] -or $cards -isnot [array] -or $count -ne $cards.Length) {
                    throw "CLI_JSON_COUNT $key"
                }
            }
            $state = if ($Expected -eq 'stale') { 'fail' } else { 'pass' }
            $obj.status -is [string] -and $obj.status -ceq $state -and
                $obj.worktreeAuditOk -is [bool] -and $obj.worktreeAuditOk -and
                (($obj.staleCount -gt 0) -eq ($Expected -eq 'stale'))
        }
        default {
            if ($obj.schemaVersion -isnot [long] -or $obj.schemaVersion -ne 1 -or
                $obj.command -isnot [string] -or $obj.command -cne $Command -or
                $obj.result -isnot [Collections.IDictionary]) { throw "CLI_JSON_ENVELOPE $Command" }
            $result = $obj.result
            switch ($Command) {
                'check' { $result.integrity -is [string] -and $result.integrity -ceq 'pass' }
                'doctor' {
                    $result.federation.recallSupported -is [bool] -and
                        $result.federation.promoteSupported -is [bool]
                }
                'get' {
                    $result.record.id -is [string] -and $result.record.id -ceq 'local-first' -and
                        $result.recordTrust -is [string] -and $result.recordTrust -ceq 'untrusted'
                }
            }
        }
    }
    if (!$ok) { throw "CLI_JSON_FIELDS $Command" }
    return $obj
}

function Test-DfJsonContracts {
    $valid = '{"schemaVersion":1,"command":"check","result":{"integrity":"pass"}}'
    $sample = @{ ExitCode = 0; StdErr = 'предупреждение'; StdOut = $valid }
    $null = Read-DfContract $sample check
    foreach ($bad in @($valid.Replace('1','"1"'),
        $valid.Replace('"pass"', '"fail"'))) {
        $sample.StdOut = $bad
        try { $null = Read-DfContract $sample check }
        catch { if ($_.Exception.Message -like 'CLI_JSON_*') { continue }; throw }
        throw 'CLI_JSON_ORACLE accepted invalid data'
    }
    # Test the parser directly so an unrelated schema failure cannot hide a permissive parser.
    foreach ($probe in @(
        @{ Text = '{"a":1,}'; Error = 'CLI_JSON_SYNTAX' }
        @{ Text = "warning`n$valid"; Error = 'CLI_JSON_SYNTAX' }
        @{ Text = "$valid`n$valid"; Error = 'CLI_JSON_SYNTAX' }
        @{ Text = "[$valid]"; Error = 'CLI_JSON_ROOT' }
        @{ Text = '{"nested":[{"status":0,"Status":1}]}'; Error = 'CLI_JSON_DUPLICATE' }
    )) {
        try { $null = Read-DfJsonObject $probe.Text probe }
        catch { if ($_.Exception.Message -ceq "$($probe.Error) probe") { continue }; throw }
        throw "CLI_JSON_ORACLE missed $($probe.Error)"
    }
    foreach ($case in @(
        @{ Command = 'check'; Args = @('kb','check','-InvalidT464') }
        @{ Command = 'doctor'; Args = @('kb','doctor','-InvalidT464') }
        @{ Command = 'quick'; Args = @('gate','-Quick','-Full','-Json') }
        @{ Command = 'audit'; Args = @('task','audit','-Json','-InvalidT464') }
        @{ Command = 'get'; Args = @('kb','get','-Id','t464-missing-id') }
    )) {
        $failure = Invoke-DfProcess -Arguments $case.Args
        Read-DfContract $failure $case.Command rejected
    }
    $get = Invoke-DfProcess -Arguments @('kb','get','-Id','local-first')
    $null = Read-DfContract $get get
    Write-Host 'PASS: CLI-JSON-01 rejects noisy output, false success and malformed envelopes'
}
