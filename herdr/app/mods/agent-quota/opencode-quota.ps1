$ErrorActionPreference = 'Stop'

$opencode = Get-Command opencode -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$executable = if ($opencode) { $opencode.Source } else { throw 'OpenCode CLI was not found on PATH.' }

$output = & $executable api get /api/experimental/usage/limits 2>$null
if ($LASTEXITCODE -ne 0) { throw 'OpenCode usage request failed.' }
$response = ConvertFrom-Json -InputObject (($output | Out-String).Trim())
$go = $response.data.go
$windows = @()
if ($go) {
    foreach ($entry in @(
        @{ minutes = 300; meter = $go.rolling },
        @{ minutes = 10080; meter = $go.weekly },
        @{ minutes = 43200; meter = $go.monthly }
    )) {
        $meter = $entry.meter
        if ($null -ne $meter -and $null -ne $meter.percent -and $null -ne $meter.resetsAt) {
            $windows += @{
                minutes = $entry.minutes
                usedPercent = [double]$meter.percent
                resetsAt = [long][Math]::Floor([double]$meter.resetsAt / 1000)
            }
        }
    }
}
@{
    at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    plan = if ($go) { 'Go' } else { $null }
    windows = @($windows)
} | ConvertTo-Json -Compress -Depth 4
