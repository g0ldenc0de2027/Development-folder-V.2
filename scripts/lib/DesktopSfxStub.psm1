#Requires -Version 7.6
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Build-DesktopSfxExecutable {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SourceDir,
        [Parameter(Mandatory)][string]$PayloadZip,
        [Parameter(Mandatory)][string]$BootstrapPs1Path,
        [Parameter(Mandatory)][string]$TargetExe
    )

    $utf8Bom = [System.Text.UTF8Encoding]::new($true, $true)
    $cscExe = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if ([IO.File]::Exists($cscExe)) {
        $stubCs = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Windows.Forms;

internal static class SetupStub
{
    private static string FindPowerShell()
    {
        string pf64 = Environment.GetEnvironmentVariable("ProgramW6432");
        string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
        string[] candidates = new[]
        {
            string.IsNullOrEmpty(pf64) ? null : Path.Combine(pf64, "PowerShell", "7", "pwsh.exe"),
            Path.Combine(pf, "PowerShell", "7", "pwsh.exe"),
            "pwsh.exe",
            Path.Combine(Environment.SystemDirectory, "WindowsPowerShell", "v1.0", "powershell.exe"),
            "powershell.exe"
        };
        string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? string.Empty;
        string[] pathDirs = pathEnv.Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries);
        foreach (string c in candidates)
        {
            if (string.IsNullOrEmpty(c)) continue;
            if (Path.IsPathRooted(c))
            {
                if (File.Exists(c)) return c;
            }
            else
            {
                foreach (string d in pathDirs)
                {
                    try
                    {
                        string full = Path.Combine(d.Trim(), c);
                        if (File.Exists(full)) return full;
                    }
                    catch { }
                }
            }
        }
        return "powershell.exe";
    }

    private static string JsonEscape(string s)
    {
        if (s == null) return "\"\"";
        StringBuilder sb = new StringBuilder(s.Length + 2);
        sb.Append('"');
        foreach (char ch in s)
        {
            switch (ch)
            {
                case '\\': sb.Append("\\\\"); break;
                case '"': sb.Append("\\\""); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                default:
                    if (ch < 0x20) sb.Append("\\u").Append(((int)ch).ToString("x4"));
                    else sb.Append(ch);
                    break;
            }
        }
        sb.Append('"');
        return sb.ToString();
    }

    private static string ToJsonArray(string[] items)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append('[');
        for (int i = 0; i < items.Length; i++)
        {
            if (i > 0) sb.Append(',');
            sb.Append(JsonEscape(items[i]));
        }
        sb.Append(']');
        return sb.ToString();
    }

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            string exePath = Assembly.GetExecutingAssembly().Location;
            if (string.IsNullOrEmpty(exePath))
            {
                exePath = Process.GetCurrentProcess().MainModule.FileName;
            }

            // ZERO disk writes in this unsigned stub (Windows Controlled Folder Access compatible):
            // delegate extraction & WinForms wizard directly to Microsoft-signed pwsh.exe.
            string loaderScript =
                "$ErrorActionPreference='Stop';" +
                "$exe=$env:DF_SETUP_EXE;" +
                "$rawArgs=ConvertFrom-Json -InputObject $env:DF_SETUP_ARGS_JSON;" +
                "$argArr=@(); if($null -ne $rawArgs){foreach($x in @($rawArgs)){$argArr+=[string]$x}};" +
                "$tmp=Join-Path ([IO.Path]::GetTempPath()) ('df-sfx-'+[guid]::NewGuid().ToString('N'));" +
                "[void][IO.Directory]::CreateDirectory($tmp);" +
                "try{" +
                "$asm=[Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe));" +
                "foreach($n in @('payload.zip','bootstrap.ps1')){" +
                "$s=$asm.GetManifestResourceStream($n);if($null -eq $s){throw ('MISSING_RESOURCE:'+$n)};" +
                "try{$d=Join-Path $tmp $n;$fs=[IO.File]::Open($d,[IO.FileMode]::Create,[IO.FileAccess]::Write);" +
                "try{$s.CopyTo($fs)}finally{$fs.Dispose()}}finally{$s.Dispose()}" +
                "};" +
                "$bp=Join-Path $tmp 'bootstrap.ps1';" +
                "& $bp @argArr; if($LASTEXITCODE){exit $LASTEXITCODE}" +
                "}finally{" +
                "if([IO.Directory]::Exists($tmp)){try{Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction Stop}catch{[Console]::Error.WriteLine('WARN: failed to remove temp dir: '+$tmp)}}" +
                "}";
            string encoded = Convert.ToBase64String(Encoding.Unicode.GetBytes(loaderScript));

            ProcessStartInfo psi = new ProcessStartInfo
            {
                FileName = FindPowerShell(),
                Arguments = "-STA -NoLogo -NoProfile -ExecutionPolicy Bypass -EncodedCommand " + encoded,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                StandardErrorEncoding = Encoding.UTF8
            };
            psi.EnvironmentVariables["DF_SETUP_EXE"] = exePath;
            psi.EnvironmentVariables["DF_SETUP_ARGS_JSON"] = ToJsonArray(args);

            using (Process proc = Process.Start(psi))
            {
                if (proc == null) throw new InvalidOperationException("Не удалось запустить PowerShell для мастера установки.");
                string errText = proc.StandardError.ReadToEnd();
                proc.WaitForExit();
                if (proc.ExitCode != 0 && !string.IsNullOrWhiteSpace(errText))
                {
                    string trimmedErr = errText.Trim();
                    if (args.Length == 0)
                    {
                        MessageBox.Show(
                            "Ошибка установщика DF Studio Desktop:\n\n" + trimmedErr,
                            "Ошибка установщика DF Studio Desktop",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                    }
                    else
                    {
                        try { Console.Error.WriteLine(trimmedErr); } catch { }
                    }
                }
                return proc.ExitCode;
            }
        }
        catch (Exception ex)
        {
            if (args.Length == 0)
            {
                MessageBox.Show(
                    "Не удалось запустить установщик DF Studio Desktop:\n\n" + ex.Message,
                    "Ошибка установщика DF Studio Desktop",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
            else
            {
                try { Console.Error.WriteLine(ex.Message); } catch { }
            }
            return 1;
        }
    }
}
'@
        $stubCsPath = Join-Path $SourceDir 'setup_stub.cs'
        [IO.File]::WriteAllBytes($stubCsPath, $utf8Bom.GetBytes(($stubCs -replace "`r`n", "`n")))
        $cscOut = & $cscExe /nologo /target:winexe /optimize+ /platform:x64 /utf8output /reference:System.Windows.Forms.dll "/resource:$PayloadZip,payload.zip" "/resource:$BootstrapPs1Path,bootstrap.ps1" "/out:$TargetExe" $stubCsPath 2>&1
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $TargetExe -PathType Leaf)) {
            throw ("CSC_SFX_BUILD_FAILED:$LASTEXITCODE " + (($cscOut | Out-String).Trim()))
        }
        return
    }

    $iexpress = Get-Command iexpress.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $iexpress) { throw 'IEXPRESS_EXE_NOT_FOUND' }
    $iexSrcList = [Collections.Generic.List[string]]::new()
    $iexSrcList.AddRange([string[]]@('payload.zip=', 'bootstrap.cmd=', 'bootstrap.ps1='))
    $sedPath = Join-Path $SourceDir 'installer.sed'
    $sedLines = @(
        '[Version]',
        'Class=IEXPRESS',
        'SEDVersion=3',
        '[Options]',
        'PackagePurpose=InstallApp',
        'ShowInstallProgramWindow=0',
        'HideExtractAnimation=1',
        'UseLongFileName=1',
        'InsideCompressed=0',
        'CAB_FixedSize=0',
        'CAB_ResvCodeSigning=0',
        'RebootMode=N',
        'InstallPrompt=',
        'DisplayLicense=',
        'FinishMessage=',
        "TargetName=$TargetExe",
        'FriendlyName=DF Studio Desktop',
        'AppLaunched=cmd /c bootstrap.cmd',
        'PostInstallCmd=<None>',
        'AdminQuietInstCmd=',
        'UserQuietInstCmd=',
        'SourceFiles=SourceFiles',
        '[SourceFiles]',
        "SourceFiles0=$SourceDir",
        '[SourceFiles0]'
    ) + $iexSrcList.ToArray()
    [IO.File]::WriteAllText($sedPath, ($sedLines -join "`r`n") + "`r`n", [Text.Encoding]::ASCII)
    & $iexpress.Source /N /Q $sedPath | Out-Null
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $TargetExe -PathType Leaf)) {
        throw "IEXPRESS_BUILD_FAILED:$LASTEXITCODE"
    }
}

Export-ModuleMember -Function Build-DesktopSfxExecutable
