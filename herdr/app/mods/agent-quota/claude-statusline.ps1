$ErrorActionPreference = 'Stop'

$cache = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../data/agent-quota/claude.json'))
$temporary = "$cache.$PID.tmp"

# Every Claude Code session reports the limits from its own last API response, so an idle
# session repeats older numbers. Within one window usage only grows, and a later reset is a newer window.
function Test-Newer($incoming, $cached) {
    $incomingReset = if ($null -ne $incoming.resetsAt) { [double]$incoming.resetsAt } else { 0 }
    $cachedReset = if ($null -ne $cached.resetsAt) { [double]$cached.resetsAt } else { 0 }
    if ($incomingReset -ne $cachedReset) { return $incomingReset -gt $cachedReset }
    return [double]$incoming.usedPercent -ge [double]$cached.usedPercent
}

try {
    $payload = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
    $reported = @(foreach ($period in @('five_hour', 'seven_day')) {
        $window = $payload.rate_limits.$period
        if ($window -and $null -ne $window.used_percentage) {
            [pscustomobject]@{
                minutes = if ($period -eq 'five_hour') { 300 } else { 10080 }
                usedPercent = $window.used_percentage
                resetsAt = $window.resets_at
            }
        }
    })
    if ($reported.Count -gt 0) {
        $cached = @()
        try { $cached = @((Get-Content -LiteralPath $cache -Raw | ConvertFrom-Json).windows) } catch {}
        $windows = @(foreach ($minutes in @(300, 10080)) {
            $incoming = $reported | Where-Object minutes -eq $minutes | Select-Object -First 1
            $previous = $cached | Where-Object { $_ -and $_.minutes -eq $minutes } | Select-Object -First 1
            if ($incoming -and (-not $previous -or (Test-Newer $incoming $previous))) { $incoming }
            elseif ($previous) { $previous }
        })
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($cache))
        $snapshot = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); windows = $windows }
        [IO.File]::WriteAllText($temporary, ($snapshot | ConvertTo-Json -Compress -Depth 4))
        [IO.File]::Move($temporary, $cache, $true)
    }
} finally {
    [IO.File]::Delete($temporary)
}
