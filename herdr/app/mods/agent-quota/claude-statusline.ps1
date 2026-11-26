$ErrorActionPreference = 'Stop'

$cache = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../data/agent-quota/claude.json'))
$temporary = "$cache.$PID.tmp"

try {
    $payload = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
    $windows = @(foreach ($period in @('five_hour', 'seven_day')) {
        $window = $payload.rate_limits.$period
        if ($window -and $null -ne $window.used_percentage) {
            @{
                minutes = if ($period -eq 'five_hour') { 300 } else { 10080 }
                usedPercent = $window.used_percentage
                resetsAt = $window.resets_at
            }
        }
    })
    if ($windows.Count -gt 0) {
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($cache))
        $snapshot = @{ at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds(); windows = $windows }
        [IO.File]::WriteAllText($temporary, ($snapshot | ConvertTo-Json -Compress -Depth 4))
        [IO.File]::Move($temporary, $cache, $true)
    }
} finally {
    [IO.File]::Delete($temporary)
}
