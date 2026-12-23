#Requires -Version 7.6
# Read syntax only. Never run commands discovered in the dispatch tables.
function Get-DfHelpSyntax([string]$Path) {
    $errors = $null
    $tree = [Management.Automation.Language.Parser]::ParseFile($Path, [ref]$null, [ref]$errors)
    if ($errors.Count) { throw "HELP_PARSE_FAILED $Path" }
    return $tree
}

function Assert-DfHelpParity([string]$Root, [object[]]$Commands) {
    $catalog = @{}
    foreach ($entry in $Commands) {
        if ($catalog.ContainsKey($entry.name)) { throw "HELP_DUPLICATE $($entry.name)" }
        $catalog[$entry.name] = $entry.summary
    }
    $routes = @{}
    $subs = @{}
    $modes = @()
    $kb = Get-DfHelpSyntax (Join-Path $Root 'scripts/kb.ps1')
    $param = $kb.ParamBlock.Parameters | Where-Object { $_.Name.VariablePath.UserPath -eq 'Command' }
    $valid = $param.Attributes | Where-Object { $_.TypeName.Name -eq 'ValidateSet' }
    $subs.kb = @($valid.PositionalArguments.Value)
    foreach ($file in 'df.ps1','lib/DfCliCommands.ps1','lib/DfCliDeskOrch.ps1','lib/DfCliTask.ps1') {
        $tree = Get-DfHelpSyntax (Join-Path $Root "scripts/$file")
        $switches = $tree.FindAll({ param($n) $n -is [Management.Automation.Language.SwitchStatementAst] }, $true)
        foreach ($sw in $switches) {
            $selector = $sw.Condition.Extent.Text
            if ($selector -eq '$commandKey') {
                foreach ($clause in $sw.Clauses) {
                    $names = $clause.Item1.FindAll({ param($n) $n -is [Management.Automation.Language.StringConstantExpressionAst] }, $true)
                    if (!$names.Count) { throw "HELP_UNKNOWN_DISPATCH $file" }
                    foreach ($name in $names.Value) {
                        if ($file -eq 'df.ps1') { $routes[$name] = $true }
                        if ($name -eq 'gate' -and $file -eq 'lib/DfCliCommands.ps1') {
                            $count = $clause.Item2.Find({ param($n)
                                $n -is [Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$modeCount'
                            }, $true)
                            $indexes = $count.Right.FindAll({ param($n)
                                $n -is [Management.Automation.Language.IndexExpressionAst] -and $n.Target.Extent.Text -eq '$parsed.Switches'
                            }, $true)
                            $modes = @($indexes | ForEach-Object { '-' + $_.Index.Value })
                        }
                    }
                }
            } elseif ($selector -in '$sub','$kbSub') {
                $owner = 'task'
                if ($file -ne 'lib/DfCliTask.ps1') {
                    $parent = $sw.Parent
                    while ($parent -and $parent -isnot [Management.Automation.Language.SwitchStatementAst]) {
                        $parent = $parent.Parent
                    }
                    $outer = $parent.Clauses | Where-Object {
                        $_.Item2.Extent.StartOffset -le $sw.Extent.StartOffset -and $_.Item2.Extent.EndOffset -ge $sw.Extent.EndOffset
                    }
                    $owner = $outer.Item1.Value
                }
                if (!$subs.ContainsKey($owner)) { $subs[$owner] = @() }
                foreach ($branch in $sw.Clauses) {
                    if ($branch.Item1 -isnot [Management.Automation.Language.StringConstantExpressionAst]) {
                        throw "HELP_UNKNOWN_BRANCH $owner"
                    }
                    $subs[$owner] += $branch.Item1.Value
                }
            }
        }
        foreach ($guard in $tree.FindAll({ param($n)
            $n -is [Management.Automation.Language.BinaryExpressionAst] -and $n.Left.Extent.Text -eq '$sub'
        }, $true)) {
            if ($file -eq 'lib/DfCliDeskOrch.ps1' -and $guard.Operator -eq 'Inotin') {
                $subs.orch = @($guard.Right.SafeGetValue())
            }
            if ($file -eq 'df.ps1' -and $guard.Operator -eq 'Cne') {
                $subs.agents = @($guard.Right.SafeGetValue())
            }
        }
    }
    $drift = Compare-Object @($routes.Keys) @($catalog.Keys) -CaseSensitive
    if ($drift) { throw "HELP_COMMAND_DRIFT $($drift.InputObject -join ',')" }
    if ($modes.Count -lt 13) { throw 'HELP_GATE_MODES_UNREADABLE' }
    $subs.gate = @($modes) + '-Strict'  # modifier advertised alongside mutually exclusive modes
    foreach ($owner in 'agents','backup','deps','design','desk','gate','kb','mcp','orch','pr','profile','spec','task','template','viewer') {
        if (!$subs[$owner]) { throw "HELP_DISPATCH_MISSING $owner" }
    }
    foreach ($owner in $subs.Keys) {
        # Subcommands are listed in the last parenthesis. Ignore prose and optional flags.
        if ($owner -eq 'gate') {
            $tokens = @([regex]::Matches($catalog[$owner], '(?<![\w-])-[A-Za-z][\w-]*').Value)
        } else {
            $list = [regex]::Match($catalog[$owner], '\(([^()]*)\)\s*$')
            if (!$list.Success) { throw "HELP_LIST_MISSING $owner" }
            $tokens = @((($list.Groups[1].Value -replace '\[[^\]]+\]', '') -split ',').Trim())
        }
        $expected = @($subs[$owner] | Sort-Object -Unique)
        foreach ($word in $expected) {
            if ($tokens -cnotcontains $word) { throw "HELP_MISSING $owner $word" }
        }
        foreach ($word in $tokens) {
            if ($expected -cnotcontains $word) { throw "HELP_OBSOLETE $owner $word" }
        }
    }
}
