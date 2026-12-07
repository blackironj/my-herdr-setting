[CmdletBinding()]
param(
    [string]$Distro = 'Ubuntu',
    [string]$Machine = 'wsl',
    [switch]$WithoutClaudeHud
)

$ErrorActionPreference = 'Stop'

if (-not $IsWindows) {
    throw 'Setup-Wsl.ps1 is for Windows hosts running Herdr Desktop with WSL 2.'
}

$env:WSL_UTF8 = '1'
$utf8 = [Text.UTF8Encoding]::new($false)

$app = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME }
    elseif ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'herdr-app' }
    else { Join-Path $HOME '.config/herdr-app' }
$app = [IO.Path]::GetFullPath($app)

function Invoke-WslText([string[]]$WslArgs) {
    $out = & wsl.exe @WslArgs
    if ($LASTEXITCODE -ne 0) {
        throw "wsl.exe failed (exit $LASTEXITCODE): $($WslArgs -join ' ')"
    }
    return ($out | ForEach-Object { $_.Replace([string][char]0, '').Replace([string][char]0xFEFF, '') })
}

# Stream file contents via stdin rather than command-line args so large scripts
# never hit Windows CreateProcess's 32,767-character command-line limit.
function Copy-WslExecutable([string]$SourcePath, [string]$DestPath) {
    $bytes = $utf8.GetBytes([IO.File]::ReadAllText($SourcePath).Replace("`r`n", "`n"))
    $proc = [System.Diagnostics.Process]::new()
    $proc.StartInfo.FileName = 'wsl.exe'
    foreach ($arg in @(
        '-d', $Distro, '-e', 'python3', '-c',
        'import os, pathlib, sys; p=pathlib.Path(sys.argv[1]); p.parent.mkdir(parents=True, exist_ok=True); p.write_bytes(sys.stdin.buffer.read()); os.chmod(p, 0o755)',
        $DestPath
    )) {
        $null = $proc.StartInfo.ArgumentList.Add($arg)
    }
    $proc.StartInfo.UseShellExecute = $false
    $proc.StartInfo.RedirectStandardInput = $true
    $proc.StartInfo.RedirectStandardError = $true
    try {
        $null = $proc.Start()
        $stderrTask = $proc.StandardError.ReadToEndAsync()
        $proc.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $proc.StandardInput.BaseStream.Flush()
        $proc.StandardInput.Close()
        $proc.WaitForExit()
        $err = $stderrTask.GetAwaiter().GetResult()
        if ($proc.ExitCode -ne 0) {
            throw "Failed to copy $SourcePath to WSL ${DestPath}: $err"
        }
    } finally {
        $proc.Dispose()
    }
}

$hcCmd = Get-Command hc -CommandType Application -ErrorAction SilentlyContinue
$hcExe = if ($hcCmd) { $hcCmd.Source }
    else { Join-Path $env:LOCALAPPDATA 'Programs/herdr-core/hc.exe' }
if (-not (Test-Path -LiteralPath $hcExe)) {
    throw 'hc.exe (herdr-core) was not found. Install Herdr Desktop first.'
}

Write-Output "==> Verifying WSL distro '$Distro'"
$wslHome = (Invoke-WslText @('-d', $Distro, '-e', 'sh', '-c', 'printf "%s" "$HOME"') | Select-Object -First 1).Trim()
if (-not $wslHome) { throw "Could not determine `$HOME inside WSL distro '$Distro'." }
Write-Output "    WSL HOME: $wslHome"

Write-Output "==> Ensuring herdr-core (hc) is installed inside '$Distro'"
$null = & wsl.exe -d $Distro -e sh -c 'PATH="$HOME/.local/bin:$PATH"; command -v hc >/dev/null 2>&1'
if ($LASTEXITCODE -ne 0) {
    & wsl.exe -d $Distro -e sh -c 'curl -fsSL https://releases.herdr.dev/core/install.sh | sh' | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "Failed to install herdr-core (hc) inside WSL '$Distro'." }
}
$wslHcVersion = (Invoke-WslText @('-d', $Distro, '-e', 'sh', '-c', 'PATH="$HOME/.local/bin:$PATH"; hc --version') | Select-Object -First 1).Trim()
Write-Output "    WSL hc: $wslHcVersion"

Write-Output "==> Ensuring WSL machine '$Machine' is registered in Windows hc"
$machineJson = & $hcExe machine ls --json | ConvertFrom-Json
$existing = $machineJson.machines | Where-Object { $_.name -eq $Machine } | Select-Object -First 1
if (-not $existing) {
    $via = "wsl.exe -d $Distro -e sh -c"
    & $hcExe machine add --via $via --name $Machine | Out-Host
    if ($LASTEXITCODE -ne 0) {
        throw "hc machine add failed for '$Machine' via '$via'."
    }
    Write-Output "    Registered machine '$Machine' via '$via'"
} else {
    Write-Output "    Machine '$Machine' already registered ($($existing.state))"
}

Write-Output "==> Installing WSL quota collectors and lazy-restore engine"
$null = Invoke-WslText @('-d', $Distro, '-e', 'sh', '-c', 'mkdir -p "$HOME/.config/herdr-wsl-quota" "$HOME/.cache/herdr-agent-quota" "$HOME/.config/herdr-wsl-revive" "$HOME/.local/state/herdr-wsl-revive/claims"')
foreach ($file in @('claude-statusline.py', 'codex-quota.py')) {
    Copy-WslExecutable (Join-Path $PSScriptRoot $file) "$wslHome/.config/herdr-wsl-quota/$file"
}
Copy-WslExecutable (Join-Path $PSScriptRoot 'revive-wsl.py') "$wslHome/.config/herdr-wsl-revive/revive-wsl.py"
Copy-WslExecutable (Join-Path $PSScriptRoot 'configure-wsl.py') "$wslHome/.config/herdr-wsl-revive/configure-wsl.py"

Write-Output "==> Configuring WSL Claude statusLine and Claude/Codex revive hooks"
$cfgArgs = @('-d', $Distro, '-e', 'python3', "$wslHome/.config/herdr-wsl-revive/configure-wsl.py")
if ($WithoutClaudeHud) { $cfgArgs += '--without-claude-hud' }
& wsl.exe @cfgArgs | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Failed to configure WSL Claude/Codex settings and hooks.' }

Write-Output "==> Writing context-bar config.json"
$configDir = Join-Path $app 'mods/context-bar'
$null = [IO.Directory]::CreateDirectory($configDir)
$configPath = Join-Path $configDir 'config.json'
$configJson = ([ordered]@{
    machine = $Machine
    distro  = $Distro
    wslHome = $wslHome
} | ConvertTo-Json -Depth 4) + [Environment]::NewLine
[IO.File]::WriteAllBytes($configPath, $utf8.GetBytes($configJson))
Write-Output "    Wrote $configPath"
