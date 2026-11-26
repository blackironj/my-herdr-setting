$ErrorActionPreference = 'Stop'

$codex = Get-Command codex -CommandType Application -ErrorAction SilentlyContinue
$executable = if ($codex) { $codex.Source }
    elseif ($IsWindows) { Join-Path $env:LOCALAPPDATA 'Programs/OpenAI/Codex/bin/codex.exe' }
    else { throw 'Codex CLI was not found on PATH.' }

$process = [System.Diagnostics.Process]::new()
$process.StartInfo.FileName = $executable
$process.StartInfo.Arguments = 'app-server --listen stdio://'
$process.StartInfo.UseShellExecute = $false
$process.StartInfo.CreateNoWindow = $true
$process.StartInfo.RedirectStandardInput = $true
$process.StartInfo.RedirectStandardOutput = $true
$process.StartInfo.RedirectStandardError = $true
$started = $false
$clock = [System.Diagnostics.Stopwatch]::StartNew()

function Receive-Response($Id) {
    while ($clock.ElapsedMilliseconds -lt 15000) {
        $read = $process.StandardOutput.ReadLineAsync()
        if (-not $read.Wait([Math]::Max(0, 15000 - [int]$clock.ElapsedMilliseconds)) -or $null -eq $read.Result) {
            break
        }
        $message = ConvertFrom-Json -InputObject $read.Result
        if ($message.id -eq $Id) {
            if ($message.error) { throw 'Codex rejected the quota request.' }
            return $message.result
        }
    }
    throw 'Codex quota request timed out.'
}

try {
    $started = $process.Start()
    $null = $process.StandardError.ReadToEndAsync()
    $process.StandardInput.WriteLine('{"id":1,"method":"initialize","params":{"clientInfo":{"name":"herdr_agent_quota","version":"1.0.0"}}}')
    $null = Receive-Response 1
    $process.StandardInput.WriteLine('{"method":"initialized"}')
    $process.StandardInput.WriteLine('{"id":2,"method":"account/rateLimits/read"}')
    $quota = Receive-Response 2
    $bucket = if ($quota.rateLimitsByLimitId.codex) { $quota.rateLimitsByLimitId.codex } else { $quota.rateLimits }
    $windows = foreach ($window in @($bucket.primary, $bucket.secondary)) {
        if ($window -and $null -ne $window.usedPercent) {
            @{ minutes = $window.windowDurationMins; usedPercent = $window.usedPercent; resetsAt = $window.resetsAt }
        }
    }
    @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); plan = if ($bucket.planType) { $bucket.planType } else { $quota.rateLimits.planType }; windows = @($windows | Where-Object { $_ }) } |
        ConvertTo-Json -Compress -Depth 4
} finally {
    if ($started) {
        $process.StandardInput.Close()
        if (-not $process.WaitForExit(750)) { $process.Kill() }
    }
    $process.Dispose()
}
