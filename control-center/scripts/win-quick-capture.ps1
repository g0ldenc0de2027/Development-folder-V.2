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
$effectiveDataDir = if ($DataDir) { $DataDir } else { $pluginRoot }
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

$startupDir = Join-Path ([Environment]::GetFolderPath('Startup')) ''
$startupCmdPath = Join-Path $startupDir 'DF-Todo-QuickCapture.cmd'

if ($UninstallStartup) {
    if (Test-Path -LiteralPath $startupCmdPath) {
        Remove-Item -LiteralPath $startupCmdPath -Force
    }
    Write-Output "REMOVED:$startupCmdPath"
    exit 0
}

if ($InstallStartup) {
    $pwshPath = (Get-Process -Id $PID).Path
    $cmdBody = "@echo off`r`nstart `"`" `"$pwshPath`" -NoProfile -STA -WindowStyle Hidden -File `"$PSCommandPath`" -Hotkey `"$Hotkey`" -DataDir `"$effectiveDataDir`"`r`n"
    [System.IO.File]::WriteAllText($startupCmdPath, $cmdBody, [System.Text.Encoding]::ASCII)
    Write-Output "INSTALLED:$startupCmdPath"
    exit 0
}

if ([System.Threading.Thread]::CurrentThread.GetApartmentState() -ne [System.Threading.ApartmentState]::STA) {
    throw 'STA_APARTMENT_REQUIRED:Re-run pwsh with -STA'
}

$createdNew = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\DF_ControlCenter_TodoQuickCapture', [ref]$createdNew)
if (-not $createdNew) {
    exit 0
}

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
    $stdout = $proc.StandardOutput.ReadToEnd()
    $stderr = $proc.StandardError.ReadToEnd()
    $proc.WaitForExit(15000) | Out-Null
    if ($proc.ExitCode -ne 0) {
        throw "TODO_CLI_FAILED:$stderr"
    }
    if (-not $stdout.Trim()) { return $null }
    return ($stdout | ConvertFrom-Json)
}

[xml]$xaml = @'
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Title="DF To-Do Quick Capture"
        Width="660" SizeToContent="Height"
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
      <DockPanel Margin="0,10,0,0">
        <StackPanel Orientation="Horizontal" VerticalAlignment="Center">
          <CheckBox x:Name="ChkMyDay" Content="☀ Мой день" IsChecked="True" Foreground="#E2E8F0" Margin="0,0,14,0" VerticalContentAlignment="Center"/>
          <CheckBox x:Name="ChkImportant" Content="★ Важно" IsChecked="False" Foreground="#FBBF24" Margin="0,0,14,0" VerticalContentAlignment="Center"/>
          <ComboBox x:Name="ListPicker" Width="175" Height="26" FontSize="12"/>
        </StackPanel>
        <StackPanel DockPanel.Dock="Right" Orientation="Horizontal" HorizontalAlignment="Right">
          <Button x:Name="BtnCancel" Content="Esc" Width="54" Height="28" Margin="0,0,8,0" Background="#1E293B" Foreground="#CBD5E1" BorderBrush="#334155"/>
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
$chkMyDay = $window.FindName('ChkMyDay')
$chkImportant = $window.FindName('ChkImportant')
$listPicker = $window.FindName('ListPicker')
$btnCancel = $window.FindName('BtnCancel')
$btnSave = $window.FindName('BtnSave')
$statusText = $window.FindName('StatusText')

$hotkeyBadge.Text = $parsedHotkey.Normalized

$script:allowDeactivateHide = $true

function Refresh-ListPicker {
    $selectedTag = $null
    if ($listPicker.SelectedItem -and $listPicker.SelectedItem.Tag) {
        $selectedTag = [string]$listPicker.SelectedItem.Tag
    }
    $listPicker.Items.Clear()
    $inboxItem = New-Object System.Windows.Controls.ComboBoxItem
    $inboxItem.Content = '📥 Входящие / Идеи'
    $inboxItem.Tag = ''
    [void]$listPicker.Items.Add($inboxItem)

    try {
        $res = Invoke-TodoCli -CliArgs @('lists')
        if ($res -and $res.ok -and $res.lists) {
            foreach ($lst in $res.lists) {
                $ci = New-Object System.Windows.Controls.ComboBoxItem
                $ci.Content = "$($lst.icon) $($lst.name)"
                $ci.Tag = [string]$lst.id
                [void]$listPicker.Items.Add($ci)
                if ($selectedTag -and $selectedTag -eq [string]$lst.id) {
                    $listPicker.SelectedItem = $ci
                }
            }
        }
    } catch {}

    if (-not $listPicker.SelectedItem) {
        $listPicker.SelectedIndex = 0
    }
}

function Show-CaptureWindow {
    Refresh-ListPicker
    $captureInput.Text = ''
    $statusText.Foreground = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#94A3B8')
    $statusText.Text = 'NLP: сегодня · завтра · 15:00 · !1..4 · * · #тег · @мойдень · ~25м'
    $wa = [System.Windows.SystemParameters]::WorkArea
    $window.Left = $wa.Left + (($wa.Width - $window.Width) / 2)
    $window.Top = $wa.Top + ($wa.Height * 0.18)
    $window.Show()
    $window.Activate() | Out-Null
    $hwnd = (New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
    [void][DFTodoWin32]::SetForegroundWindow($hwnd)
    $captureInput.Focus() | Out-Null
}

function Submit-Capture {
    $rawText = $captureInput.Text.Trim()
    if (-not $rawText) {
        $statusText.Foreground = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#FBBF24')
        $statusText.Text = 'Введите текст задачи или мысли'
        return
    }
    try {
        $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($rawText))
        $cliArgs = [System.Collections.Generic.List[string]]::new()
        $cliArgs.Add('add')
        $cliArgs.Add('--input-b64')
        $cliArgs.Add($b64)
        if ($chkMyDay.IsChecked) { $cliArgs.Add('--my-day') }
        if ($chkImportant.IsChecked) { $cliArgs.Add('--important') }
        if ($listPicker.SelectedItem -and $listPicker.SelectedItem.Tag) {
            $cliArgs.Add('--list-id')
            $cliArgs.Add([string]$listPicker.SelectedItem.Tag)
        }
        $res = Invoke-TodoCli -CliArgs $cliArgs.ToArray()
        $savedTitle = if ($res.task.title) { $res.task.title } else { $rawText }
        $statusText.Foreground = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#34D399')
        $statusText.Text = "✓ Сохранено: $savedTitle"
        $timer = New-Object System.Windows.Threading.DispatcherTimer
        $timer.Interval = [TimeSpan]::FromMilliseconds(320)
        $timer.Add_Tick({
            param($s)
            $s.Stop()
            $window.Hide()
        })
        $timer.Start()
    } catch {
        $statusText.Foreground = [System.Windows.Media.BrushConverter]::new().ConvertFromString('#F87171')
        $statusText.Text = "Ошибка: $($_.Exception.Message)"
    }
}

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
    $hotkeyHost.Dispose()
    $mutex.ReleaseMutex()
    $mutex.Dispose()
    throw "HOTKEY_REGISTER_FAILED:$($parsedHotkey.Normalized)"
}

# System Tray icon + menu
$notifyIcon = New-Object System.Windows.Forms.NotifyIcon
$notifyIcon.Icon = [System.Drawing.SystemIcons]::Application
$notifyIcon.Text = "DF To-Do Quick Capture ($($parsedHotkey.Normalized))"
$notifyIcon.Visible = $true

$trayMenu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $trayMenu.Items.Add("⚡ Быстрый вброс ($($parsedHotkey.Normalized))")
$miExit = $trayMenu.Items.Add('✖ Выход')
$notifyIcon.ContextMenuStrip = $trayMenu

$miOpen.Add_Click({ Show-CaptureWindow })
$notifyIcon.Add_MouseClick({
    param($s, $e)
    if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) {
        Show-CaptureWindow
    }
})

$app = New-Object System.Windows.Application
$app.ShutdownMode = [System.Windows.ShutdownMode]::OnExplicitShutdown

$cleanupAndExit = {
    try { [void][DFTodoWin32]::UnregisterHotKey($hotkeyHost.Handle, $HOTKEY_ID) } catch {}
    try { $hotkeyHost.Dispose() } catch {}
    try { $notifyIcon.Visible = $false; $notifyIcon.Dispose() } catch {}
    try { $window.Close() } catch {}
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch {}
    $app.Shutdown()
}
$miExit.Add_Click($cleanupAndExit)

if ($OpenImmediately) {
    Show-CaptureWindow
}

try {
    [void]$app.Run()
} finally {
    try { [void][DFTodoWin32]::UnregisterHotKey($hotkeyHost.Handle, $HOTKEY_ID) } catch {}
    try { $hotkeyHost.Dispose() } catch {}
    try { $notifyIcon.Visible = $false; $notifyIcon.Dispose() } catch {}
    try { $mutex.ReleaseMutex(); $mutex.Dispose() } catch {}
}
