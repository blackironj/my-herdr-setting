param([string]$ForwardCommandBase64)

$ErrorActionPreference = 'Stop'

$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

$raw = [Console]::In.ReadToEnd()
$cache = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../data/agent-quota/antigravity.json'))
$temporary = "$cache.$PID.tmp"
$payload = $null

function Select-QuotaBucket($Quota, [string[]]$PreferredKeys, [string]$FallbackPattern) {
    if (-not $Quota) { return $null }
    foreach ($key in $PreferredKeys) {
        $prop = $Quota.PSObject.Properties[$key]
        if ($prop -and $null -ne $prop.Value -and $null -ne $prop.Value.remaining_fraction) {
            return $prop.Value
        }
    }
    foreach ($prop in $Quota.PSObject.Properties) {
        if ($prop.Name -match $FallbackPattern -and $null -ne $prop.Value -and $null -ne $prop.Value.remaining_fraction) {
            return $prop.Value
        }
    }
    return $null
}

function Convert-QuotaWindow($Bucket, [int]$Minutes) {
    if (-not $Bucket -or $null -eq $Bucket.remaining_fraction) { return $null }
    try {
        $fraction = [double]$Bucket.remaining_fraction
    } catch {
        return $null
    }
    $used = [Math]::Round([Math]::Min(100.0, [Math]::Max(0.0, (1.0 - $fraction) * 100.0)), 1)
    $resetsAt = $null
    if ($Bucket.reset_time -is [DateTimeOffset]) {
        $resetsAt = $Bucket.reset_time.ToUnixTimeSeconds()
    } elseif ($Bucket.reset_time -is [DateTime]) {
        $dt = $Bucket.reset_time
        if ($dt.Kind -eq [DateTimeKind]::Unspecified) {
            $dt = [DateTime]::SpecifyKind($dt, [DateTimeKind]::Utc)
        }
        $resetsAt = [DateTimeOffset]::new($dt).ToUnixTimeSeconds()
    } elseif ($Bucket.reset_time) {
        try {
            $resetsAt = [DateTimeOffset]::Parse(
                [string]$Bucket.reset_time,
                [Globalization.CultureInfo]::InvariantCulture,
                [Globalization.DateTimeStyles]::AssumeUniversal
            ).ToUnixTimeSeconds()
        } catch {
            $resetsAt = $null
        }
    }
    if ($null -eq $resetsAt -and $null -ne $Bucket.reset_in_seconds) {
        try {
            $seconds = [double]$Bucket.reset_in_seconds
            if ($seconds -ge 0) {
                $resetsAt = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + [long][Math]::Round($seconds)
            }
        } catch {
            $resetsAt = $null
        }
    }
    return @{
        minutes = $Minutes
        usedPercent = $used
        resetsAt = $resetsAt
    }
}

function Format-TokenCount([double]$Count) {
    if ($Count -lt 0) { $Count = 0 }
    if ([Math]::Abs($Count - 1048576) -lt 1) { return '1M' }
    if ([Math]::Abs($Count - 2097152) -lt 1) { return '2M' }
    if ($Count -ge 1000000) {
        $millions = [Math]::Round($Count / 1000000.0, 1)
        if ($millions -eq [Math]::Floor($millions)) { return "$([int]$millions)M" }
        return ($millions.ToString('0.0', [Globalization.CultureInfo]::InvariantCulture) + 'M')
    }
    if ($Count -ge 1000) {
        return "$([long][Math]::Round($Count / 1000.0))k"
    }
    return "$([long][Math]::Round($Count))"
}

function Format-StatusLine($Data) {
    if (-not $Data) { return '' }
    $esc = [char]27
    $reset = "$esc[0m"
    $bold = "$esc[1m"
    $dim = "$esc[2m"
    $cyan = "$esc[36m"
    $magenta = "$esc[35m"
    $green = "$esc[32m"
    $yellow = "$esc[33m"
    $red = "$esc[31m"
    $sep = " ${dim}|${reset} "

    $modelName = ''
    $effort = ''
    if ($Data.model) {
        $modelName = if ($Data.model.display_name) { [string]$Data.model.display_name }
            elseif ($Data.model.id) { [string]$Data.model.id }
            else { '' }
        if ($Data.model.effort) { $effort = [string]$Data.model.effort }
    }
    if ($modelName -and $effort) {
        $escapedEffort = [regex]::Escape($effort)
        $modelName = [regex]::Replace($modelName, "\s*\($escapedEffort\)\s*$", '', [Text.RegularExpressions.RegexOptions]::IgnoreCase).Trim()
    }

    $cols = 0
    if ($null -ne $Data.terminal_width) {
        try { $cols = [int]$Data.terminal_width } catch { $cols = 0 }
    }
    $compact = $cols -gt 0 -and $cols -lt 72

    $parts = [System.Collections.Generic.List[string]]::new()
    if ($modelName) {
        $parts.Add("${cyan}${bold}${modelName}${reset}")
    }
    if ($effort) {
        if ($compact) {
            $parts.Add("${magenta}${effort}${reset}")
        } else {
            $parts.Add("${dim}effort${reset} ${magenta}${effort}${reset}")
        }
    }

    if (-not $compact) {
        $modeParts = [System.Collections.Generic.List[string]]::new()
        if ($Data.cycle_mode) {
            $modeParts.Add("${dim}$([string]$Data.cycle_mode)${reset}")
        }
        if ($Data.sandbox -and $Data.sandbox.enabled -eq $true) {
            $modeParts.Add("${cyan}sandbox${reset}")
        }
        if ($modeParts.Count -gt 0) {
            $dot = [char]0x00B7
            $parts.Add(($modeParts -join " ${dim}${dot}${reset} "))
        }
    }

    $ctx = $Data.context_window
    $usedPct = $null
    if ($ctx -and $null -ne $ctx.used_percentage) {
        try {
            $usedPct = [Math]::Min(100.0, [Math]::Max(0.0, [double]$ctx.used_percentage))
        } catch {
            $usedPct = $null
        }
    } elseif ($ctx -and $null -ne $ctx.context_window_size -and [double]$ctx.context_window_size -gt 0) {
        $total = 0.0
        if ($null -ne $ctx.total_input_tokens) { $total += [double]$ctx.total_input_tokens }
        if ($null -ne $ctx.total_output_tokens) { $total += [double]$ctx.total_output_tokens }
        if ($total -gt 0) {
            $usedPct = [Math]::Min(100.0, [Math]::Max(0.0, ($total / [double]$ctx.context_window_size) * 100.0))
        }
    }

    if ($null -ne $usedPct) {
        $ctxColor = if ($usedPct -gt 85.0) { $red } elseif ($usedPct -gt 60.0) { $yellow } else { $green }
        $pctText = $usedPct.ToString('0.0', [Globalization.CultureInfo]::InvariantCulture) + '%'
        if ($compact) {
            $parts.Add("${dim}ctx${reset} ${ctxColor}${pctText}${reset}")
        } else {
            $barWidth = 10
            $filled = [int][Math]::Round(($usedPct / 100.0) * $barWidth)
            $filled = [Math]::Min($barWidth, [Math]::Max(0, $filled))
            $bar = ('#' * $filled) + ('-' * ($barWidth - $filled))
            $bar = $bar.Replace('#', [char]0x2588).Replace('-', [char]0x2591)
            $tokenText = ''
            if ($ctx -and $null -ne $ctx.context_window_size -and [double]$ctx.context_window_size -gt 0) {
                $winSize = [double]$ctx.context_window_size
                $usedTokens = [Math]::Round(($usedPct / 100.0) * $winSize)
                $tokenText = " ${dim}($(Format-TokenCount $usedTokens)/$(Format-TokenCount $winSize))${reset}"
            }
            $parts.Add("${dim}ctx${reset} ${ctxColor}[${bar}] ${pctText}${reset}${tokenText}")
        }
    } else {
        $parts.Add("${dim}ctx --${reset}")
    }

    if (-not $compact -and $Data.vcs -and $Data.vcs.branch) {
        $parts.Add("${dim}$([string]$Data.vcs.branch)${reset}")
    }

    if ($parts.Count -eq 0) { return '' }
    return ($parts -join $sep)
}

try {
    if ($raw) {
        $payload = ConvertFrom-Json -InputObject $raw
        $quota = $payload.quota
        $fiveHour = Convert-QuotaWindow (Select-QuotaBucket $quota @('gemini-5h', 'gemini_5h', 'five_hour', '5h') '(^|[-_])(5h|five_hour)$') 300
        $weekly = Convert-QuotaWindow (Select-QuotaBucket $quota @('gemini-weekly', 'gemini_weekly', 'seven_day', 'weekly') '(^|[-_])(weekly|seven_day|7d)$') 10080
        if ($quota -and -not $fiveHour -and -not $weekly) {
            $nowSec = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
            $ordered = @(
                @($quota.PSObject.Properties | Where-Object { $_.Name -match '^gemini' }) +
                @($quota.PSObject.Properties | Where-Object { $_.Name -notmatch '^gemini' })
            )
            foreach ($prop in $ordered) {
                $bucket = $prop.Value
                if (-not $bucket -or $null -eq $bucket.remaining_fraction) { continue }
                $candidate = Convert-QuotaWindow $bucket 10080
                if (-not $candidate) { continue }
                $remainingSec = if ($null -ne $candidate.resetsAt) { $candidate.resetsAt - $nowSec } else { $null }
                if ($null -ne $remainingSec -and $remainingSec -gt 0 -and $remainingSec -le 21600 -and -not $fiveHour) {
                    $candidate.minutes = 300
                    $fiveHour = $candidate
                } elseif (-not $weekly) {
                    $candidate.minutes = 10080
                    $weekly = $candidate
                }
            }
        }
        $windows = @($fiveHour, $weekly | Where-Object { $_ })
        if ($windows.Count -gt 0) {
            $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($cache))
            $snapshot = @{
                at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
                plan = if ($payload.plan_tier) { [string]$payload.plan_tier } else { $null }
                windows = $windows
            }
            [IO.File]::WriteAllText($temporary, ($snapshot | ConvertTo-Json -Compress -Depth 4), $utf8)
            [IO.File]::Move($temporary, $cache, $true)
        }
    }
} catch {
    if (-not $ForwardCommandBase64) { throw }
} finally {
    if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) }
}

if ($ForwardCommandBase64) {
    $forward = $utf8.GetString([Convert]::FromBase64String($ForwardCommandBase64))
    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo.UseShellExecute = $false
    $process.StartInfo.CreateNoWindow = $true
    $process.StartInfo.RedirectStandardInput = $true
    $process.StartInfo.RedirectStandardOutput = $true
    $process.StartInfo.RedirectStandardError = $true
    $process.StartInfo.StandardInputEncoding = $utf8
    $process.StartInfo.StandardOutputEncoding = $utf8
    $process.StartInfo.StandardErrorEncoding = $utf8
    if ($IsWindows) {
        $process.StartInfo.FileName = if ($env:ComSpec) { $env:ComSpec } else { 'cmd.exe' }
        $process.StartInfo.Arguments = '/d /s /c "' + $forward + '"'
    } else {
        $process.StartInfo.FileName = '/bin/sh'
        $null = $process.StartInfo.ArgumentList.Add('-c')
        $null = $process.StartInfo.ArgumentList.Add($forward)
    }
    try {
        $null = $process.Start()
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        $process.StandardInput.Write($raw)
        $process.StandardInput.Close()
        $process.WaitForExit()
        $out = $stdoutTask.GetAwaiter().GetResult()
        $err = $stderrTask.GetAwaiter().GetResult()
        if ($out) { [Console]::Out.Write($out) }
        if ($err) { [Console]::Error.Write($err) }
        exit $process.ExitCode
    } finally {
        $process.Dispose()
    }
}

$line = Format-StatusLine $payload
if ($line) {
    [Console]::Out.WriteLine($line)
}
