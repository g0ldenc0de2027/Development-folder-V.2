[CmdletBinding()]
param(
    [string]$Hotkey = 'Ctrl+Alt+Space',
    [string]$DataDir = '',
    [switch]$OpenImmediately,
    [switch]$DryRun,
    [switch]$InstallStartup,
    [switch]$UninstallStartup
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Parse-HotkeySpec {
    param([Parameter(Mandatory)][string]$Spec)
    $parts = @($Spec.Split('+', [System.StringSplitOptions]::RemoveEmptyEntries) | ForEach-Object { $_.Trim() })
    if ($parts.Count -lt 2) {
        throw "INVALID_HOTKEY:Expected Modifier+Key (got '$Spec')"
    }

    [uint32]$mods = 0x4000 # MOD_NOREPEAT
    $hasMod = $false
    for ($i = 0; $i -lt ($parts.Count - 1); $i++) {
        switch ($parts[$i].ToLowerInvariant()) {
            'ctrl'    { $mods = $mods -bor 0x0002; $hasMod = $true }
            'control' { $mods = $mods -bor 0x0002; $hasMod = $true }
            'alt'     { $mods = $mods -bor 0x0001; $hasMod = $true }
            'shift'   { $mods = $mods -bor 0x0004; $hasMod = $true }
            'win'     { $mods = $mods -bor 0x0008; $hasMod = $true }
            default   { throw "INVALID_HOTKEY_MODIFIER:$($parts[$i])" }
        }
    }
    if (-not $hasMod) {
        throw "INVALID_HOTKEY_NO_MODIFIER:$Spec"
    }

    $keyToken = $parts[-1].ToUpperInvariant()
    [uint32]$vk = 0
    if ($keyToken -eq 'SPACE') {
        $vk = 0x20
    } elseif ($keyToken -match '^[A-Z0-9]$') {
        $vk = [uint32][char]$keyToken[0]
    } elseif ($keyToken -match '^F([1-9]|1[0-2])$') {
        $fNum = [int]$Matches[1]
        $vk = [uint32](0x6F + $fNum)
    } else {
        throw "INVALID_HOTKEY_KEY:$($parts[-1])"
    }

    return [PSCustomObject]@{
        Normalized    = $Spec
        ModifiersMask = $mods
        VkCode        = $vk
    }
}

function Assert-SafeShortcutValue {
    param([string]$Val, [string]$Name)
    if ($Val -match '["\r\n]') {
        throw "UNSAFE_SHORTCUT_VALUE:$Name"
    }
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$pluginRoot = Split-Path -Parent $scriptDir
$cliPath = Join-Path $scriptDir 'todo-cli.mjs'
if (-not (Test-Path -LiteralPath $cliPath)) {
    throw "TODO_CLI_NOT_FOUND:$cliPath"
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    throw 'NODE_EXECUTABLE_NOT_FOUND'
}
$nodePath = $nodeCmd.Source
$canonicalDataDir = Join-Path $HOME '.gemini\antigravity\plugin_data\df-control-center'
$effectiveDataDir = if ($DataDir) { $DataDir } elseif ($env:DF_CONTROL_DATA_DIR) { $env:DF_CONTROL_DATA_DIR } else { $canonicalDataDir }
$effectiveDataDir = $effectiveDataDir.TrimEnd('\')
if (-not $effectiveDataDir) { $effectiveDataDir = $canonicalDataDir }
$parsedHotkey = Parse-HotkeySpec -Spec $Hotkey

if ($DryRun) {
    [PSCustomObject]@{
        ok            = $true
        hotkey        = $parsedHotkey.Normalized
        modifiersMask = $parsedHotkey.ModifiersMask
        vkCode        = $parsedHotkey.VkCode
        nodePath      = $nodePath
        cliPath       = $cliPath
        dataDir       = $effectiveDataDir
    } | ConvertTo-Json -Compress
    exit 0
}

$startupDir = [Environment]::GetFolderPath('Startup')
$startupLnkPath = Join-Path $startupDir 'DF-Todo-QuickCapture.lnk'
$legacyCmdPath = Join-Path $startupDir 'DF-Todo-QuickCapture.cmd'

function Remove-StartupShortcut {
    if (Test-Path -LiteralPath $startupLnkPath) {
        Remove-Item -LiteralPath $startupLnkPath -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $legacyCmdPath) {
        Remove-Item -LiteralPath $legacyCmdPath -Force -ErrorAction SilentlyContinue
    }
}

function Install-StartupShortcut {
    $pwshPath = (Get-Process -Id $PID).Path
    Assert-SafeShortcutValue -Val $pwshPath -Name 'pwshPath'
    Assert-SafeShortcutValue -Val $PSCommandPath -Name 'scriptPath'
    Assert-SafeShortcutValue -Val $parsedHotkey.Normalized -Name 'hotkey'
    Assert-SafeShortcutValue -Val $effectiveDataDir -Name 'dataDir'

    Remove-StartupShortcut
    $wsh = New-Object -ComObject WScript.Shell
    try {
        $sc = $wsh.CreateShortcut($startupLnkPath)
        $sc.TargetPath = $pwshPath
        $sc.Arguments = "-NoProfile -STA -WindowStyle Hidden -File `"$PSCommandPath`" -Hotkey `"$($parsedHotkey.Normalized)`" -DataDir `"$($effectiveDataDir.TrimEnd('\'))`""
        $sc.WorkingDirectory = $pluginRoot
        $sc.WindowStyle = 7 # Minimized / hidden
        $sc.Description = 'DF Control Center To-Do Global Quick Capture'
        $sc.Save()
    } finally {
        [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($wsh)
    }
}

if ($UninstallStartup) {
    Remove-StartupShortcut
    Write-Output "REMOVED:$startupLnkPath"
    exit 0
}

if ($InstallStartup) {
    Install-StartupShortcut
    Write-Output "INSTALLED:$startupLnkPath"
    exit 0
}

if ([System.Threading.Thread]::CurrentThread.GetApartmentState() -ne [System.Threading.ApartmentState]::STA) {
    throw 'STA_APARTMENT_REQUIRED:Re-run pwsh with -STA'
}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\DF_ControlCenter_TodoQuickCapture', [ref]$createdNew)
$hasMutex = $createdNew
if (-not $hasMutex) {
    try {
        $hasMutex = $mutex.WaitOne(1500)
    } catch [System.Threading.AbandonedMutexException] {
        $hasMutex = $true
    }
}
if (-not $hasMutex) {
    try { $mutex.Dispose() } catch {}
    exit 0
}

$stopEvent = New-Object System.Threading.EventWaitHandle($false, [System.Threading.EventResetMode]::ManualReset, 'Local\DF_ControlCenter_TodoQuickCapture_Stop')
$null = $stopEvent.Reset()

Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase, System.Windows.Forms, System.Drawing

if (-not ('DFTodoWin32' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class DFTodoWin32 {
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr hWnd);
}
'@
}

function Invoke-TodoCli {
    param([string[]]$CliArgs)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $nodePath
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $psi.ArgumentList.Add($cliPath)
    if ($effectiveDataDir) {
        $psi.ArgumentList.Add('--data-dir')
        $psi.ArgumentList.Add($effectiveDataDir)
    }
    foreach ($arg in $CliArgs) {
        $psi.ArgumentList.Add($arg)
    }

    $proc = [System.Diagnostics.Process]::Start($psi)
    if ($null -eq $proc) {
        throw 'TODO_CLI_START_FAILED'
    }
    try {
        # Parallel async stream reads avoid pipe deadlock when stderr emits warnings (e.g. ExperimentalWarning).
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(15000)) {
            try { $proc.Kill($true) } catch {}
            throw 'TODO_CLI_TIMEOUT'
        }
        [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($outTask, $errTask), 2000)
        $stdout = $outTask.GetAwaiter().GetResult()
        $stderr = $errTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) {
            throw "TODO_CLI_FAILED:$stderr"
        }
        if (-not $stdout.Trim()) { return $null }
        return ($stdout | ConvertFrom-Json)
    } finally {
        $proc.Dispose()
    }
}

function Get-TodoNlpChips {
    param([string]$Text)
    $chips = [System.Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrWhiteSpace($Text)) { return $chips }

    if ($Text -match '(?i)(?:^|\s)(сегодня|today|завтра|tomorrow|послезавтра|dayafter|через\s+\d{1,3}\s*(?:д|дн|дня|дней)|\+\d{1,3}[dд]|\d{4}-\d{2}-\d{2}|(?<!\d)\d{2}\.\d{2}(?:\.\d{2,4})?)(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = "📅 $($Matches[1])"; Bg = '#0C4A6E'; Fg = '#38BDF8' })
    }
    if ($Text -match '(?i)(?:^|\s)(?:в\s+|@)?((?:[01]?\d|2[0-3]):[0-5]\d)(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = "⏰ $($Matches[1])"; Bg = '#0C4A6E'; Fg = '#7DD3FC' })
    }
    if ($Text -match '(?i)(?:^|\s)!(p?[1-4]|срочно|urgent|высокий|high|средний|medium|med|низкий|low)(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = "🔥 !$($Matches[1])"; Bg = '#7F1D1D'; Fg = '#FCA5A5' })
    }
    if ($Text -match '(?i)(?:^|\s)(!важно|!star|!important|[*★])(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = '★ Важно'; Bg = '#78350F'; Fg = '#FCD34D' })
    }
    if ($Text -match '(?i)(?:^|\s)@(мойдень|мой_день|myday|день)(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = '☀ Мой день'; Bg = '#064E3B'; Fg = '#34D399' })
    }
    if ($Text -match '(?i)(?:^|\s)(каждый\s+день|ежедневно|daily|по\s+будням|weekdays|каждую\s+неделю|еженедельно|weekly|каждый\s+месяц|ежемесячно|monthly)(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = "🔁 $($Matches[1])"; Bg = '#1E1B4B'; Fg = '#A5B4FC' })
    }
    if ($Text -match '(?i)(?:^|\s)~(\d{1,3}(?:[.,]\d)?\s*(?:h|ч|m|м|min|мин)?)(?=[,.;:!?\s]|$)') {
        $chips.Add(@{ Label = "⏱ ~$($Matches[1])"; Bg = '#1E293B'; Fg = '#CBD5E1' })
    }
    foreach ($tm in [regex]::Matches($Text, '(?:^|\s)(#[\p{L}\p{N}_-]{1,32})')) {
        $chips.Add(@{ Label = $tm.Groups[1].Value.ToLowerInvariant(); Bg = '#1E293B'; Fg = '#38BDF8' })
    }
    return $chips
}

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="DF To-Do Quick Capture"
        Width="680" SizeToContent="Height"
        WindowStyle="None" AllowsTransparency="True" Background="Transparent"
        Topmost="True" ShowInTaskbar="False" ResizeMode="NoResize">
  <Border CornerRadius="14" Background="#F50F172A" BorderBrush="#38BDF8" BorderThickness="1.5" Padding="16">
    <Border.Effect>
      <DropShadowEffect BlurRadius="26" ShadowDepth="6" Opacity="0.55" Color="#000000"/>
    </Border.Effect>
    <StackPanel>
      <DockPanel Margin="0,0,0,10">
        <TextBlock Text="☑ Быстрый вброс мысли в DF To-Do" Foreground="#E2E8F0" FontSize="13.5" FontWeight="SemiBold" VerticalAlignment="Center"/>
        <Border DockPanel.Dock="Right" Background="#1E293B" BorderBrush="#334155" BorderThickness="1" CornerRadius="6" Padding="7,2">
          <TextBlock x:Name="HotkeyBadge" Text="Ctrl+Alt+Space" Foreground="#38BDF8" FontSize="11" FontWeight="Bold"/>
        </Border>
      </DockPanel>
      <TextBox x:Name="CaptureInput"
               Background="#1E293B" Foreground="#F8FAFC" CaretBrush="#38BDF8"
               BorderBrush="#334155" BorderThickness="1" Padding="10,9" FontSize="14.5"
               TextWrapping="NoWrap"/>
      <WrapPanel x:Name="PreviewChips" Margin="0,7,0,0"/>
      <TextBox x:Name="NotesInput" Visibility="Collapsed" Margin="0,8,0,0"
               Background="#162032" Foreground="#CBD5E1" CaretBrush="#38BDF8"
               BorderBrush="#334155" BorderThickness="1" Padding="8,6" FontSize="12.5"
               AcceptsReturn="True" TextWrapping="Wrap" Height="64"/>
      <DockPanel Margin="0,10,0,0">
        <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
          <CheckBox x:Name="ChkMyDay" Content="☀ Мой день" IsChecked="True" Foreground="#E2E8F0" Margin="0,0,12,0" VerticalContentAlignment="Center"/>
          <CheckBox x:Name="ChkImportant" Content="★ Важно" IsChecked="False" Foreground="#FBBF24" Margin="0,0,12,0" VerticalContentAlignment="Center"/>
          <ComboBox x:Name="ListPicker" Width="165" Height="26" FontSize="12" Margin="0,0,8,0"/>
          <Button x:Name="BtnToggleNotes" Content="+ Заметка" Height="26" Padding="8,0" Background="#1E293B" Foreground="#CBD5E1" BorderBrush="#334155" FontSize="11.5"/>
        </StackPanel>
        <StackPanel DockPanel.Dock="Right" Orientation="Horizontal" HorizontalAlignment="Right">
          <Button x:Name="BtnCancel" Content="Esc" Width="50" Height="28" Margin="0,0,8,0" Background="#1E293B" Foreground="#CBD5E1" BorderBrush="#334155"/>
          <Button x:Name="BtnSave" Content="Добавить ↵" Width="106" Height="28" Background="#0284C7" Foreground="#FFFFFF" BorderBrush="#38BDF8" FontWeight="SemiBold"/>
        </StackPanel>
      </DockPanel>
      <DockPanel Margin="0,8,0,0">
        <TextBlock x:Name="StatusText" Text="NLP: сегодня · завтра · 15:00 · !1..4 · * · #тег · @мойдень · ~25м" Foreground="#94A3B8" FontSize="11"/>
      </DockPanel>
    </StackPanel>
  </Border>
</Window>
'@

$reader = New-Object System.Xml.XmlNodeReader $xaml
$window = [Windows.Markup.XamlReader]::Load($reader)
$hotkeyBadge = $window.FindName('HotkeyBadge')
$captureInput = $window.FindName('CaptureInput')
$previewChips = $window.FindName('PreviewChips')
$notesInput = $window.FindName('NotesInput')
$btnToggleNotes = $window.FindName('BtnToggleNotes')
$chkMyDay = $window.FindName('ChkMyDay')
$chkImportant = $window.FindName('ChkImportant')
$listPicker = $window.FindName('ListPicker')
$btnCancel = $window.FindName('BtnCancel')
$btnSave = $window.FindName('BtnSave')
$statusText = $window.FindName('StatusText')

$hotkeyBadge.Text = $parsedHotkey.Normalized
$brushConv = [System.Windows.Media.BrushConverter]::new()
$script:allowDeactivateHide = $true
$script:cachedLists = @()
$script:listFetchInFlight = $false
$script:submitting = $false
$script:hideTimer = $null
$script:metaFile = Join-Path $effectiveDataDir 'todo-hotkey.json'
$script:errFile = Join-Path $effectiveDataDir 'todo-hotkey-error.txt'

function Render-PreviewChips {
    param([string]$Text)
    $previewChips.Children.Clear()
    foreach ($c in (Get-TodoNlpChips -Text $Text)) {
        $b = New-Object System.Windows.Controls.Border
        $b.Background = $brushConv.ConvertFromString($c.Bg)
        $b.CornerRadius = [System.Windows.CornerRadius]::new(9)
        $b.Padding = [System.Windows.Thickness]::new(7, 2, 7, 2)
        $b.Margin = [System.Windows.Thickness]::new(0, 0, 5, 4)
        $tb = New-Object System.Windows.Controls.TextBlock
        $tb.Text = $c.Label
        $tb.Foreground = $brushConv.ConvertFromString($c.Fg)
        $tb.FontSize = 11
        $tb.FontWeight = [System.Windows.FontWeights]::SemiBold
        $b.Child = $tb
        [void]$previewChips.Children.Add($b)
    }
}

function Apply-ListsToPicker {
    param($Lists)
    $selectedTag = $null
    if ($listPicker.SelectedItem -and $listPicker.SelectedItem.Tag) {
        $selectedTag = [string]$listPicker.SelectedItem.Tag
    }
    $listPicker.Items.Clear()
    $inboxItem = New-Object System.Windows.Controls.ComboBoxItem
    $inboxItem.Content = '📥 Входящие / Идеи'
    $inboxItem.Tag = ''
    [void]$listPicker.Items.Add($inboxItem)

    foreach ($lst in $Lists) {
        $ci = New-Object System.Windows.Controls.ComboBoxItem
        $ci.Content = "$($lst.icon) $($lst.name)"
        $ci.Tag = [string]$lst.id
        [void]$listPicker.Items.Add($ci)
        if ($selectedTag -and $selectedTag -eq [string]$lst.id) {
            $listPicker.SelectedItem = $ci
        }
    }
    if (-not $listPicker.SelectedItem) {
        $listPicker.SelectedIndex = 0
    }
}

function Refresh-ListPickerAsync {
    if ($script:listFetchInFlight) { return }
    $script:listFetchInFlight = $true
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $nodePath
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
        $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
        $psi.ArgumentList.Add($cliPath)
        if ($effectiveDataDir) {
            $psi.ArgumentList.Add('--data-dir')
            $psi.ArgumentList.Add($effectiveDataDir)
        }
        $psi.ArgumentList.Add('lists')
        $proc = [System.Diagnostics.Process]::Start($psi)
        if ($null -eq $proc) {
            $script:listFetchInFlight = $false
            return
        }
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        $startedAt = [DateTime]::UtcNow
        $poll = New-Object System.Windows.Threading.DispatcherTimer
        $poll.Interval = [TimeSpan]::FromMilliseconds(45)
        $poll.Add_Tick({
            param($s)
            try {
                if (-not $proc.HasExited) {
                    if (([DateTime]::UtcNow - $startedAt).TotalSeconds -lt 10) { return }
                    try { $proc.Kill($true) } catch {}
                }
                $s.Stop()
                [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($outTask, $errTask), 500)
                if ($proc.ExitCode -eq 0 -and -not $listPicker.IsDropDownOpen) {
                    $stdout = $outTask.GetAwaiter().GetResult()
                    if (-not [string]::IsNullOrWhiteSpace($stdout)) {
                        $res = $stdout | ConvertFrom-Json
                        if ($res -and $res.ok -and $res.lists) {
                            $script:cachedLists = @($res.lists)
                            Apply-ListsToPicker -Lists $script:cachedLists
                        }
                    }
                }
            } catch {} finally {
                try { $proc.Dispose() } catch {}
                $script:listFetchInFlight = $false
            }
        })
        $poll.Start()
    } catch {
        $script:listFetchInFlight = $false
    }
}

function Set-WindowPositionOnCursorScreen {
    $cursor = [System.Windows.Forms.Cursor]::Position
    $wa = [System.Windows.Forms.Screen]::FromPoint($cursor).WorkingArea
    $dpiX = 1.0
    $dpiY = 1.0
    $ps = [System.Windows.PresentationSource]::FromVisual($window)
    if ($ps -and $ps.CompositionTarget) {
        $m = $ps.CompositionTarget.TransformFromDevice
        $dpiX = $m.M11
        $dpiY = $m.M22
    }
    $waLeft = $wa.Left * $dpiX
    $waTop = $wa.Top * $dpiY
    $waWidth = $wa.Width * $dpiX
    $waHeight = $wa.Height * $dpiY
    $window.Left = $waLeft + (($waWidth - $window.Width) / 2)
    $window.Top = $waTop + ($waHeight * 0.16)
}

function Show-CaptureWindow {
    if ($script:hideTimer) {
        try { $script:hideTimer.Stop() } catch {}
        $script:hideTimer = $null
    }
    if ($window.IsVisible) {
        Set-WindowPositionOnCursorScreen
        $window.Activate() | Out-Null
        $hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
        [void][DFTodoWin32]::SetForegroundWindow($hwnd)
        $captureInput.Focus() | Out-Null
        [void][System.Windows.Input.Keyboard]::Focus($captureInput)
        return
    }
    if ($listPicker.Items.Count -eq 0) {
        Apply-ListsToPicker -Lists $script:cachedLists
    }
    $captureInput.Text = ''
    $notesInput.Text = ''
    $notesInput.Visibility = [System.Windows.Visibility]::Collapsed
    $btnToggleNotes.Content = '+ Заметка'
    $chkMyDay.IsChecked = $true
    $chkImportant.IsChecked = $false
    Render-PreviewChips -Text ''
    $statusText.Foreground = $brushConv.ConvertFromString('#94A3B8')
    $statusText.Text = 'NLP: сегодня · завтра · 15:00 · !1..4 · * · #тег · @мойдень · ~25м'
    $window.Show()
    Set-WindowPositionOnCursorScreen
    $window.Activate() | Out-Null
    $hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    [void][DFTodoWin32]::SetForegroundWindow($hwnd)
    $captureInput.Focus() | Out-Null
    [void][System.Windows.Input.Keyboard]::Focus($captureInput)

    [void]$window.Dispatcher.BeginInvoke([System.Windows.Threading.DispatcherPriority]::Background, [Action]{
        Refresh-ListPickerAsync
    })
}

function Submit-Capture {
    if ($script:submitting) { return }
    $rawText = $captureInput.Text.Trim()
    if (-not $rawText) {
        $statusText.Foreground = $brushConv.ConvertFromString('#FBBF24')
        $statusText.Text = 'Введите текст задачи или мысли'
        return
    }
    $script:submitting = $true
    $btnSave.IsEnabled = $false
    try {
        $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($rawText))
        $cliArgs = [System.Collections.Generic.List[string]]::new()
        $cliArgs.Add('add')
        $cliArgs.Add('--input-b64')
        $cliArgs.Add($b64)
        $notesRaw = $notesInput.Text.Trim()
        if ($notesRaw) {
            $nb64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($notesRaw))
            $cliArgs.Add('--notes-b64')
            $cliArgs.Add($nb64)
        }
        if ($chkMyDay.IsChecked) { $cliArgs.Add('--my-day') }
        if ($chkImportant.IsChecked) { $cliArgs.Add('--important') }
        if ($listPicker.SelectedItem -and $listPicker.SelectedItem.Tag) {
            $cliArgs.Add('--list-id')
            $cliArgs.Add([string]$listPicker.SelectedItem.Tag)
        }
        $res = Invoke-TodoCli -CliArgs $cliArgs.ToArray()
        $taskProp = if ($res) { $res.PSObject.Properties['task'] } else { $null }
        $taskObj = if ($taskProp) { $taskProp.Value } else { $null }
        $titleProp = if ($taskObj) { $taskObj.PSObject.Properties['title'] } else { $null }
        $savedTitle = if ($titleProp -and $titleProp.Value) { [string]$titleProp.Value } else { $rawText }
        $statusText.Foreground = $brushConv.ConvertFromString('#34D399')
        $statusText.Text = "✓ Сохранено: $savedTitle"
        if ($script:hideTimer) {
            try { $script:hideTimer.Stop() } catch {}
        }
        $script:hideTimer = New-Object System.Windows.Threading.DispatcherTimer
        $script:hideTimer.Interval = [TimeSpan]::FromMilliseconds(300)
        $script:hideTimer.Add_Tick({
            param($s)
            $s.Stop()
            $script:hideTimer = $null
            $window.Hide()
        })
        $script:hideTimer.Start()
    } catch {
        $statusText.Foreground = $brushConv.ConvertFromString('#F87171')
        $statusText.Text = "Ошибка: $($_.Exception.Message)"
    } finally {
        $script:submitting = $false
        $btnSave.IsEnabled = $true
    }
}

$captureInput.Add_TextChanged({
    Render-PreviewChips -Text $captureInput.Text
})
$btnToggleNotes.Add_Click({
    if ($notesInput.Visibility -eq [System.Windows.Visibility]::Visible) {
        $notesInput.Visibility = [System.Windows.Visibility]::Collapsed
        $btnToggleNotes.Content = '+ Заметка'
    } else {
        $notesInput.Visibility = [System.Windows.Visibility]::Visible
        $btnToggleNotes.Content = '− Заметка'
        $notesInput.Focus() | Out-Null
    }
})
$btnCancel.Add_Click({ $window.Hide() })
$btnSave.Add_Click({ Submit-Capture })
$captureInput.Add_PreviewKeyDown({
    param($s, $e)
    if ($e.Key -eq [System.Windows.Input.Key]::Enter) {
        $e.Handled = $true
        Submit-Capture
    } elseif ($e.Key -eq [System.Windows.Input.Key]::Escape) {
        $e.Handled = $true
        $window.Hide()
    }
})
$notesInput.Add_PreviewKeyDown({
    param($s, $e)
    if ($e.Key -eq [System.Windows.Input.Key]::Enter -and ([System.Windows.Input.Keyboard]::Modifiers -band [System.Windows.Input.ModifierKeys]::Control)) {
        $e.Handled = $true
        Submit-Capture
    } elseif ($e.Key -eq [System.Windows.Input.Key]::Escape) {
        $e.Handled = $true
        $window.Hide()
    }
})
$window.Add_KeyDown({
    param($s, $e)
    if ($e.Key -eq [System.Windows.Input.Key]::Escape) {
        $e.Handled = $true
        $window.Hide()
    }
})
$window.Add_Deactivated({
    if ($script:allowDeactivateHide -and $window.IsVisible) {
        $window.Hide()
    }
})

# Hidden message-only HwndSource host for global RegisterHotKey
$HOTKEY_ID = 0xDF39
$WM_HOTKEY = 0x0312
$hwndParams = New-Object System.Windows.Interop.HwndSourceParameters('DFTodoHotkeyHost')
$hwndParams.Width = 0
$hwndParams.Height = 0
$hwndParams.WindowStyle = 0
$hotkeyHost = New-Object System.Windows.Interop.HwndSource($hwndParams)

$hook = [System.Windows.Interop.HwndSourceHook]{
    param($hwnd, $msg, $wParam, $lParam, [ref]$handled)
    if ($msg -eq $WM_HOTKEY -and $wParam.ToInt32() -eq $HOTKEY_ID) {
        $handled.Value = $true
        Show-CaptureWindow
    }
    return [IntPtr]::Zero
}
$hotkeyHost.AddHook($hook)

$regOk = [DFTodoWin32]::RegisterHotKey($hotkeyHost.Handle, $HOTKEY_ID, $parsedHotkey.ModifiersMask, $parsedHotkey.VkCode)
if (-not $regOk) {
    try {
        [System.IO.Directory]::CreateDirectory($effectiveDataDir) | Out-Null
        [System.IO.File]::WriteAllText($script:errFile, "HOTKEY_REGISTER_FAILED:$($parsedHotkey.Normalized)", [System.Text.UTF8Encoding]::new($false))
    } catch {}
    $hotkeyHost.Dispose()
    $stopEvent.Dispose()
    $mutex.ReleaseMutex()
    $mutex.Dispose()
    throw "HOTKEY_REGISTER_FAILED:$($parsedHotkey.Normalized)"
}

# Publish live runtime metadata only after RegisterHotKey succeeded
try {
    if (Test-Path -LiteralPath $script:errFile) {
        Remove-Item -LiteralPath $script:errFile -Force -ErrorAction SilentlyContinue
    }
    [System.IO.Directory]::CreateDirectory($effectiveDataDir) | Out-Null
    $metaJson = [PSCustomObject]@{
        pid          = $PID
        hotkey       = $parsedHotkey.Normalized
        startedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
    } | ConvertTo-Json -Compress
    [System.IO.File]::WriteAllText($script:metaFile, ($metaJson + "`n"), [System.Text.UTF8Encoding]::new($false))
} catch {}

# System Tray icon + menu
$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = [System.Drawing.SystemIcons]::Application
$rawTrayText = "DF To-Do Quick Capture ($($parsedHotkey.Normalized))"
$notifyIcon.Text = if ($rawTrayText.Length -gt 63) { $rawTrayText.Substring(0, 63) } else { $rawTrayText }
$notifyIcon.Visible = $true

$trayMenu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $trayMenu.Items.Add("⚡ Быстрый вброс ($($parsedHotkey.Normalized))")
$miStartup = $trayMenu.Items.Add('⚙ Автозапуск с Windows')
$miStartup.CheckOnClick = $true
$miStartup.Checked = (Test-Path -LiteralPath $startupLnkPath)
$miExit = $trayMenu.Items.Add('✖ Выход')
$notifyIcon.ContextMenuStrip = $trayMenu

$miOpen.Add_Click({ Show-CaptureWindow })
$miStartup.Add_Click({
    try {
        if ($miStartup.Checked) {
            Install-StartupShortcut
        } else {
            Remove-StartupShortcut
        }
    } catch {
        $miStartup.Checked = (Test-Path -LiteralPath $startupLnkPath)
    }
})
$notifyIcon.Add_MouseClick({
    param($s, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        Show-CaptureWindow
    }
})

$app = New-Object System.Windows.Application
$app.ShutdownMode = [System.Windows.ShutdownMode]::OnExplicitShutdown

function Remove-OwnedHotkeyMeta {
    try {
        if (Test-Path -LiteralPath $script:metaFile) {
            $rawMeta = Get-Content -LiteralPath $script:metaFile -Raw -ErrorAction SilentlyContinue
            if ($rawMeta) {
                $parsedMeta = $rawMeta | ConvertFrom-Json -ErrorAction SilentlyContinue
                if ($parsedMeta -and [int]$parsedMeta.pid -eq $PID) {
                    Remove-Item -LiteralPath $script:metaFile -Force -ErrorAction SilentlyContinue
                }
            }
        }
    } catch {}
}

$cleanupAndExit = {
    Remove-OwnedHotkeyMeta
    try { [void][DFTodoWin32]::UnregisterHotKey($hotkeyHost.Handle, $HOTKEY_ID) } catch {}
    try { $hotkeyHost.Dispose() } catch {}
    try { $notifyIcon.Visible = $false; $notifyIcon.Dispose() } catch {}
    try { $window.Close() } catch {}
    try { $stopEvent.Dispose() } catch {}
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch {}
    $app.Shutdown()
}
$miExit.Add_Click($cleanupAndExit)

# Clean shutdown signal watcher (set by todo-planner.mjs hotkey_stop)
$stopWatcher = New-Object System.Windows.Threading.DispatcherTimer
$stopWatcher.Interval = [TimeSpan]::FromMilliseconds(450)
$stopWatcher.Add_Tick({
    if ($stopEvent.WaitOne(0)) {
        $stopWatcher.Stop()
        & $cleanupAndExit
    }
})
$stopWatcher.Start()

if ($OpenImmediately) {
    Show-CaptureWindow
}

try {
    [void]$app.Run()
} finally {
    Remove-OwnedHotkeyMeta
    try { $stopWatcher.Stop() } catch {}
    try { [void][DFTodoWin32]::UnregisterHotKey($hotkeyHost.Handle, $HOTKEY_ID) } catch {}
    try { $hotkeyHost.Dispose() } catch {}
    try { $notifyIcon.Visible = $false; $notifyIcon.Dispose() } catch {}
    try { $stopEvent.Dispose() } catch {}
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch {}
}
