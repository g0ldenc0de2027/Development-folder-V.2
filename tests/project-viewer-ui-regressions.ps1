#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$htmlPath = Join-Path $repoRoot 'scripts/project-viewer.html'
$utf8 = [Text.UTF8Encoding]::new($false, $true)
$html = [IO.File]::ReadAllText($htmlPath, $utf8)

function Assert-That([bool]$Condition, [string]$Name) {
    if (-not $Condition) { throw "FAIL: $Name" }
    Write-Host "PASS: $Name"
}

function ConvertFrom-HexColor([string]$Hex) {
    $h = $Hex.TrimStart('#')
    $r = [Convert]::ToInt32($h.Substring(0, 2), 16) / 255.0
    $g = [Convert]::ToInt32($h.Substring(2, 2), 16) / 255.0
    $b = [Convert]::ToInt32($h.Substring(4, 2), 16) / 255.0
    return @($r, $g, $b)
}

function Get-RelativeLuminance([string]$Hex) {
    $rgb = ConvertFrom-HexColor $Hex
    $lin = foreach ($c in $rgb) {
        if ($c -le 0.03928) { $c / 12.92 } else { [Math]::Pow(($c + 0.055) / 1.055, 2.4) }
    }
    return 0.2126 * $lin[0] + 0.7152 * $lin[1] + 0.0722 * $lin[2]
}

function Get-ContrastRatio([string]$HexA, [string]$HexB) {
    $la = Get-RelativeLuminance $HexA
    $lb = Get-RelativeLuminance $HexB
    $hi = [Math]::Max($la, $lb)
    $lo = [Math]::Min($la, $lb)
    return ($hi + 0.05) / ($lo + 0.05)
}

# 1. CSP hygiene and reduced-motion checks
Assert-That ($html.Contains('<style nonce="{{CSP_NONCE}}">') -and $html.Contains('<script nonce="{{CSP_NONCE}}">')) 'project-viewer.html preserves CSP nonces'
$markupOnly = [regex]::Replace([regex]::Replace($html, '(?s)<style\b[^>]*>.*?</style>', ''), '(?s)<script\b[^>]*>.*?</script>', '')
Assert-That ($markupOnly -notmatch '\sstyle\s*=' -and $markupOnly -notmatch '\son[a-z]+\s*=') 'project-viewer.html has zero inline style or event handler attributes'
Assert-That ($html.Contains('prefers-reduced-motion:reduce')) 'project-viewer.html defines prefers-reduced-motion CSS rule'

# 2. Extract and verify all 18 theme x accent combinations meet WCAG 2.2 AA (>= 4.5:1)
$accents = @('blue', 'indigo', 'purple', 'pink', 'red', 'orange', 'amber', 'green', 'teal')

$lightSurfaces = @{
    bg      = ([regex]::Match($html, 'html\[data-theme="light"\]\s*\{[^}]*--bg:(#[0-9a-fA-F]{6})')).Groups[1].Value
    surface = ([regex]::Match($html, 'html\[data-theme="light"\]\s*\{[^}]*--surface:(#[0-9a-fA-F]{6})')).Groups[1].Value
    ink     = ([regex]::Match($html, 'html\[data-theme="light"\]\s*\{[^}]*--ink:(#[0-9a-fA-F]{6})')).Groups[1].Value
}
$darkSurfaces = @{
    bg      = ([regex]::Match($html, 'html\[data-theme="dark"\]\s*\{[^}]*--bg:(#[0-9a-fA-F]{6})')).Groups[1].Value
    surface = ([regex]::Match($html, 'html\[data-theme="dark"\]\s*\{[^}]*--surface:(#[0-9a-fA-F]{6})')).Groups[1].Value
    ink     = ([regex]::Match($html, 'html\[data-theme="dark"\]\s*\{[^}]*--ink:(#[0-9a-fA-F]{6})')).Groups[1].Value
}

Assert-That ((Get-ContrastRatio $lightSurfaces.ink $lightSurfaces.bg) -ge 4.5 -and
    (Get-ContrastRatio $lightSurfaces.ink $lightSurfaces.surface) -ge 4.5) 'Light ink passes >= 4.5:1 WCAG AA on bg and surface'
Assert-That ((Get-ContrastRatio $darkSurfaces.ink $darkSurfaces.bg) -ge 4.5 -and
    (Get-ContrastRatio $darkSurfaces.ink $darkSurfaces.surface) -ge 4.5) 'Dark ink passes >= 4.5:1 WCAG AA on bg and surface'

$themeChecks = 0
foreach ($ac in $accents) {
    $lMatch = [regex]::Match($html, "html\[data-accent=`"$ac`"\]\s*\{--accent:(#[0-9a-fA-F]{6})\}")
    $dMatch = [regex]::Match($html, "html\[data-theme=`"dark`"\]\[data-accent=`"$ac`"\]\s*\{--accent:(#[0-9a-fA-F]{6})\}")
    Assert-That ($lMatch.Success -and $dMatch.Success) "Theme tokens exist for light+dark accent $ac"
    $lHex = $lMatch.Groups[1].Value
    $dHex = $dMatch.Groups[1].Value
    $lRatio = [Math]::Min((Get-ContrastRatio $lHex $lightSurfaces.bg), (Get-ContrastRatio $lHex $lightSurfaces.surface))
    $dRatio = [Math]::Min((Get-ContrastRatio $dHex $darkSurfaces.bg), (Get-ContrastRatio $dHex $darkSurfaces.surface))
    Assert-That ($lRatio -ge 4.5) ("WCAG AA >= 4.5:1 for light/$ac (got " + [Math]::Round($lRatio, 2) + ")")
    Assert-That ($dRatio -ge 4.5) ("WCAG AA >= 4.5:1 for dark/$ac (got " + [Math]::Round($dRatio, 2) + ")")
    $themeChecks += 2
}
Assert-That ($themeChecks -eq 18) 'All 18 theme x accent combinations verified >= 4.5:1'

# 3. Header controls & Rule 15 i18n / RTL checks
foreach ($ctrlId in @('id="ui-theme"', 'id="ui-accent"', 'id="ui-lang"', 'id="ui-autorefresh"', 'id="refresh"')) {
    Assert-That $html.Contains($ctrlId) "Header control present: $ctrlId"
}
Assert-That ($html.Contains('html[dir="rtl"]')) 'project-viewer.html defines RTL CSS rules for html[dir="rtl"]'

$langSelectMatch = [regex]::Match($html, '<select id="ui-lang">(.*?)</select>')
Assert-That $langSelectMatch.Success 'ui-lang select element extracted'
$langSelectHtml = $langSelectMatch.Groups[1].Value
Assert-That (-not $langSelectHtml.Contains('disabled')) 'All 10 Rule 15 locales are enabled in ui-lang select'

$expectedLocales = @('ru', 'en', 'zh-Hans', 'hi', 'es', 'ar', 'fr', 'bn', 'pt-BR', 'de')
foreach ($loc in $expectedLocales) {
    Assert-That ($langSelectHtml.Contains("value=`"$loc`"")) "ui-lang select contains option $loc"
    $locEsc = [regex]::Escape($loc)
    Assert-That ($html -match ("['`"]?$locEsc['`"]?\s*:\s*\{[^\}]*active\s*:\s*true")) "SUPPORTED_LOCALES activates $loc"
}
Assert-That ($html -match "ar\s*:\s*\{\s*dir:\s*'rtl',\s*active:\s*true") 'Arabic locale declares RTL direction and active: true'

$i18nMatch = [regex]::Match($html, '(?s)const I18N = \{(.*?)\n\};')
Assert-That $i18nMatch.Success 'I18N object extracted'
$i18nBody = $i18nMatch.Groups[1].Value

$extractKeys = {
    param([string]$LocaleName)
    $esc = [regex]::Escape($LocaleName)
    $m = [regex]::Match($i18nBody, "(?sm)^\s*(?:$esc|'$esc')\s*:\s*\{(.*?)\n\s*\}")
    if (-not $m.Success) { throw "FAIL: Missing I18N block for locale $LocaleName" }
    $pairs = [regex]::Matches($m.Groups[1].Value, "['`"]([a-zA-Z0-9._-]+)['`"]\s*:\s*'([^']+)'")
    $keys = @($pairs | ForEach-Object { $_.Groups[1].Value } | Sort-Object)
    return $keys
}

$ruKeys = & $extractKeys 'ru'
Assert-That ($ruKeys.Count -eq 87) "Canonical RU dictionary defines 87 keys"
$ruJoined = $ruKeys -join ','
$totalStrings = 0
foreach ($loc in $expectedLocales) {
    $locKeys = & $extractKeys $loc
    Assert-That (($locKeys -join ',') -ceq $ruJoined) "I18N locale '$loc' has exact 87-key parity with RU"
    $totalStrings += $locKeys.Count
}
Assert-That ($totalStrings -eq 870) "All 10 Rule 15 locales verified (870 localized strings)"

# 4. T-205 Regressions: Velocity heatmap WCAG AA >= 4.5:1 light & dark, canvas redraw, A11y, RTL, uiLocale(), FixedTimeEquals & UNC roots guard
$velLight = [regex]::Match($html, ':root,\s*html\[data-theme="light"\]\s*\{[^}]*--vel-heat-3:\s*(#[0-9a-fA-F]{6});\s*--vel-heat-4:\s*(#[0-9a-fA-F]{6});\s*--vel-heat-ink:\s*(#[0-9a-fA-F]{6})')
$velDark = [regex]::Match($html, 'html\[data-theme="dark"\]\s*\{[^}]*--vel-heat-3:\s*(#[0-9a-fA-F]{6});\s*--vel-heat-4:\s*(#[0-9a-fA-F]{6});\s*--vel-heat-ink:\s*(#[0-9a-fA-F]{6})')
Assert-That ($velLight.Success -and $velDark.Success) 'Velocity heatmap light and dark tokens with --vel-heat-ink are defined explicitly'
foreach ($pair in @(
    @{ bg = $velLight.Groups[1].Value; ink = $velLight.Groups[3].Value; label = 'light/heat-3' },
    @{ bg = $velLight.Groups[2].Value; ink = $velLight.Groups[3].Value; label = 'light/heat-4' },
    @{ bg = $velDark.Groups[1].Value;  ink = $velDark.Groups[3].Value;  label = 'dark/heat-3' },
    @{ bg = $velDark.Groups[2].Value;  ink = $velDark.Groups[3].Value;  label = 'dark/heat-4' }
)) {
    $ratio = Get-ContrastRatio $pair.ink $pair.bg
    Assert-That ($ratio -ge 4.5) ("Velocity heatmap WCAG AA >= 4.5:1 for $($pair.label) (got " + [Math]::Round($ratio, 2) + ")")
}
Assert-That ($html.Contains('drawRemainingChart(lastRemainingCanvas, lastRemainingPoints)')) 'applyUiPrefs redraws remaining-work canvas when theme/accent changes'
Assert-That ($html.Contains("svg.setAttribute('role', isHourly ? 'group' : 'img')") -and $html.Contains("rect.setAttribute('role', 'button')") -and $html.Contains("rect.setAttribute('aria-pressed'") -and $html.Contains('.vel-bar:focus-visible')) 'Interactive velocity SVG exposes group/button/aria-pressed/focus-visible'
Assert-That ($html.Contains('id="vel-hour-detail" aria-live="polite"') -and $html.Contains('id="vel-heatmap" class="table" tabindex="0" role="region"') -and $html.Contains('id="vel-sizes" class="table" tabindex="0" role="region"') -and $html.Contains('id="vel-cats" class="table" tabindex="0" role="region"') -and $html.Contains('id="vel-worklog" class="table" tabindex="0" role="region"') -and $html.Contains('<th scope="col" data-i18n="col.task">')) 'Scrollable tables, live region, and list header scope=col follow A11y rules'
Assert-That ($html.Contains('html[dir="rtl"] .vel-svg, html[dir="rtl"] .vel-heatmap { direction: ltr; }') -and $html.Contains("node('bdi', label)")) 'RTL layout keeps velocity SVG/heatmap chronological and wraps task labels in <bdi>'
Assert-That ($html -notmatch "toLocaleString\('ru|Intl\.(?:NumberFormat|PluralRules)\('ru|toLocaleLowerCase\('ru") 'Viewer JS uses uiLocale() instead of hardcoded ru/ru-RU formatting'
Assert-That ($html.Contains('new Intl.DateTimeFormat(uiLocale(), { weekday:')) 'Velocity heatmap localizes weekday names for active uiLocale()'

$ps1Text = [IO.File]::ReadAllText((Join-Path $repoRoot 'scripts/project-viewer.ps1'), $utf8)
Assert-That ($ps1Text.Contains('FixedTimeEquals') -and $ps1Text.Contains("root -match '^[\\/]{2}'")) 'project-viewer.ps1 uses FixedTimeEquals token check and blocks UNC entry.roots'
Assert-That ($html.Contains('id="studio-section"') -and $html.Contains('data-i18n="section.studio"') -and $html.Contains('renderStudioPanel') -and $html.Contains("request('studio')")) 'Viewer HTML renders Studio OS Knowledge & Supply Chain panel and queries /studio'
Assert-That ($html.Contains('id="studio-kb-form"') -and $html.Contains('studio-kb?') -and $html.Contains('studio.backup') -and $html.Contains('studio.workflows') -and $html.Contains('studio.humanGates') -and (([regex]::Matches($html, 'function renderStudioPanel\(')).Count -eq 1) -and (-not $html.Contains('.innerHTML'))) 'Viewer HTML adds /studio-kb search form, automation/DORA metrics, single renderStudioPanel, and uses zero innerHTML'
Assert-That ($html.Contains('id="project-sdd-section"') -and $html.Contains('data-i18n="section.projectSdd"') -and $html.Contains('function renderProjectSdd(') -and $html.Contains('project-sdd?')) 'Viewer HTML renders Portfolio Project SDD & Quality Gates section and queries /project-sdd'
Assert-That ($html.Contains('html[dir="rtl"] code, html[dir="rtl"] pre, html[dir="rtl"] .ltr-isolate { direction: ltr; unicode-bidi: isolate; }') -and $html.Contains("c.setAttribute('dir', 'ltr')") -and $html.Contains("t('queue.why')") -and $html.Contains("t('studio.governance')") -and $html.Contains("t('studio.dryRunSafe')")) 'T-236 Viewer HTML adds explicit RTL bidi isolation dir="ltr", queue priority/why, OAR corridor, and Dry-Run clarity'

# Exercise the actual browser script with the active locale and integer count.
$node = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
Assert-That ($html.Contains('formatTaskCount(item.tasks.length)')) 'Task list uses the localized task count formatter'
& $node (Join-Path $PSScriptRoot 'fixtures/project-viewer-task-count.cjs') $htmlPath
Assert-That ($LASTEXITCODE -eq 0) 'Task count localizes language, plural forms and digits when switching locale'
