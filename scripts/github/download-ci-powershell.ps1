#Requires -Version 7.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][uri]$Uri,
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][ValidatePattern('\A[0-9A-Fa-f]{64}\z')][string]$Sha256,
    [TimeSpan]$DownloadBudget = [TimeSpan]::FromSeconds(180),
    [TimeSpan]$AttemptBudget = [TimeSpan]::FromSeconds(60),
    [TimeSpan]$RetryDelay = [TimeSpan]::FromSeconds(5)
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# The workflow supplies its validated, pinned HTTPS URL. HTTP is for local fixtures only.
if (-not $Uri.IsAbsoluteUri -or ($Uri.Scheme -cne 'https' -and ($Uri.Scheme -cne 'http' -or -not $Uri.IsLoopback))) {
    throw 'CI PowerShell download requires an absolute HTTPS URL or a local HTTP fixture'
}
if ($DownloadBudget -le [TimeSpan]::Zero -or $AttemptBudget -le [TimeSpan]::Zero -or $RetryDelay -lt [TimeSpan]::Zero) {
    throw 'CI PowerShell download budgets must be positive, with a non-negative retry delay'
}

$destinationPath = [IO.Path]::GetFullPath($Destination)
$partialPath = $destinationPath + '.' + [guid]::NewGuid().ToString('N') + '.part'
$client = $null
$handler = $null
$deadline = $null
$ownsPartial = $false
try {
    $handler = [Net.Http.SocketsHttpHandler]::new()
    $handler.MaxAutomaticRedirections = 5
    $handler.MaxResponseDrainSize = 0
    $client = [Net.Http.HttpClient]::new($handler, $false)
    $client.Timeout = [Threading.Timeout]::InfiniteTimeSpan
    $deadline = [Threading.CancellationTokenSource]::new($DownloadBudget)
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        $deadline.Token.ThrowIfCancellationRequested()
        $operation = [Threading.CancellationTokenSource]::CreateLinkedTokenSource($deadline.Token)
        $response = $null
        $output = $null
        $transferError = $null
        try {
            $operation.CancelAfter($AttemptBudget)
            $response = $client.GetAsync($Uri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead, $operation.Token).GetAwaiter().GetResult()
            $null = $response.EnsureSuccessStatusCode()
            if ($Uri.Scheme -ceq 'https' -and $response.RequestMessage.RequestUri.Scheme -cne 'https') {
                throw 'CI PowerShell download did not end on HTTPS'
            }
            $output = [IO.FileStream]::new($partialPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None, 65536, $true)
            $ownsPartial = $true
            $null = $response.Content.CopyToAsync($output, $operation.Token).GetAwaiter().GetResult()
            $null = $output.FlushAsync($operation.Token).GetAwaiter().GetResult()
            $operation.Token.ThrowIfCancellationRequested()
        } catch {
            $transferError = $_
        } finally {
            if ($null -ne $output) { $output.Dispose() }
            if ($null -ne $response) { $response.Dispose() }
            $operation.Dispose()
        }
        $deadline.Token.ThrowIfCancellationRequested()
        if ($null -eq $transferError) { break }

        if ($ownsPartial) {
            [IO.File]::Delete($partialPath)
            $ownsPartial = $false
        }
        if ($attempt -eq 3) {
            throw [IO.IOException]::new('Official PowerShell download failed after three attempts', $transferError.Exception)
        }
        Write-Warning "Official PowerShell download attempt $attempt failed; retrying."
        $null = [Threading.Tasks.Task]::Delay(([TimeSpan]::FromTicks($RetryDelay.Ticks * $attempt)), $deadline.Token).GetAwaiter().GetResult()
    }
    $deadline.Token.ThrowIfCancellationRequested()
    $actualHash = (Get-FileHash -LiteralPath $partialPath -Algorithm SHA256).Hash
    if (-not [string]::Equals($actualHash, $Sha256, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Official PowerShell archive SHA-256 did not match the repository pin'
    }
    [IO.File]::Move($partialPath, $destinationPath, $true)
    $ownsPartial = $false
} catch {
    if ($null -ne $deadline -and $deadline.IsCancellationRequested -and $_.Exception.GetBaseException() -is [OperationCanceledException]) {
        throw [TimeoutException]::new('Official PowerShell download exceeded its total deadline', $_.Exception)
    }
    throw
} finally {
    if ($ownsPartial) { [IO.File]::Delete($partialPath) }
    if ($null -ne $client) { $client.Dispose() }
    if ($null -ne $handler) { $handler.Dispose() }
    if ($null -ne $deadline) { $deadline.Dispose() }
}
