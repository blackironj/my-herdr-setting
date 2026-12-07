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
$hasHc = & wsl.exe -d $Distro -e sh -c 'PATH="$HOME/.local/bin:$PATH"; command -v hc >/dev/null 2>&1'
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

Write-Output "==> Installing WSL quota collectors into '$wslHome/.config/herdr-wsl-quota'"
$wslSrcDir = Join-Path $PSScriptRoot 'wsl'
$quotaFiles = @('claude-statusline.py', 'codex-quota.py')
$null = Invoke-WslText @('-d', $Distro, '-e', 'sh', '-c', 'mkdir -p "$HOME/.config/herdr-wsl-quota" "$HOME/.cache/herdr-agent-quota"')
foreach ($file in $quotaFiles) {
    $srcPath = Join-Path $wslSrcDir $file
    $content = [IO.File]::ReadAllText($srcPath).Replace("`r`n", "`n")
    $b64 = [Convert]::ToBase64String($utf8.GetBytes($content))
    $dest = "$wslHome/.config/herdr-wsl-quota/$file"
    $null = Invoke-WslText @('-d', $Distro, '-e', 'python3', '-c', 'import base64, os, pathlib, sys; p=pathlib.Path(sys.argv[1]); p.write_bytes(base64.b64decode(sys.argv[2])); os.chmod(p, 0o755)', $dest, $b64)
}

Write-Output "==> Configuring WSL Claude Code statusLine (preserving existing HUD)"
$withoutHudFlag = if ($WithoutClaudeHud) { '1' } else { '0' }
$patchPy = @'
import json, os, shutil, sys, time

settings_path = os.path.expanduser("~/.claude/settings.json")
collector = os.path.expanduser("~/.config/herdr-wsl-quota/claude-statusline.py")
without_hud = sys.argv[1] == "1"

os.makedirs(os.path.dirname(settings_path), exist_ok=True)
if os.path.exists(settings_path):
    with open(settings_path, "r", encoding="utf-8") as f:
        data = json.load(f)
else:
    data = {}

status_line = data.get("statusLine") if isinstance(data.get("statusLine"), dict) else {}
previous = status_line.get("command") or ""
marker = " | { : herdr-quota-original; "
ends = "; }"
if previous.startswith("herdr_quota_payload="):
    idx = previous.find(marker)
    if idx >= 0 and previous.endswith(ends):
        previous = previous[idx + len(marker) : -len(ends)]
    else:
        previous = ""

quoted = "'" + collector.replace("'", "'\"'\"'") + "'"
cmd = 'herdr_quota_payload="$(cat)"; printf \'%s\' "$herdr_quota_payload" | python3 ' + quoted
if previous and not without_hud:
    cmd += '; printf \'%s\' "$herdr_quota_payload" | { : herdr-quota-original; ' + previous + ends

if status_line.get("command") != cmd:
    if os.path.exists(settings_path):
        backup = f"{settings_path}.herdr-backup-{time.strftime('%Y%m%d-%H%M%S')}"
        shutil.copy2(settings_path, backup)
        print(f"    Backed up WSL Claude settings to {backup}")
    status_line.setdefault("type", "command")
    status_line["command"] = cmd
    data["statusLine"] = status_line
    with open(settings_path, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
        f.write("\n")
    print("    Updated WSL ~/.claude/settings.json statusLine")
else:
    print("    WSL ~/.claude/settings.json statusLine already up to date")
'@
$patchB64 = [Convert]::ToBase64String($utf8.GetBytes($patchPy.Replace("`r`n", "`n")))
& wsl.exe -d $Distro -e python3 -c "import base64; exec(base64.b64decode('$patchB64'))" $withoutHudFlag | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Failed to update WSL Claude Code settings.json.' }

Write-Output "==> Installing WSL lazy-restore engine & hooks"
$null = Invoke-WslText @('-d', $Distro, '-e', 'sh', '-c', 'mkdir -p "$HOME/.config/herdr-wsl-revive" "$HOME/.local/state/herdr-wsl-revive/claims"')
$reviveSrc = Join-Path $wslSrcDir 'revive-wsl.py'
$reviveB64 = [Convert]::ToBase64String($utf8.GetBytes([IO.File]::ReadAllText($reviveSrc).Replace("`r`n", "`n")))
$reviveDest = "$wslHome/.config/herdr-wsl-revive/revive-wsl.py"
$null = Invoke-WslText @('-d', $Distro, '-e', 'python3', '-c', 'import base64, os, pathlib, sys; p=pathlib.Path(sys.argv[1]); p.write_bytes(base64.b64decode(sys.argv[2])); os.chmod(p, 0o755)', $reviveDest, $reviveB64)

$reviveHooksPy = @'
import json, os, shutil, time

script = os.path.expanduser("~/.config/herdr-wsl-revive/revive-wsl.py")
quoted = "'" + script.replace("'", "'\"'\"'") + "'"

def patch_hooks(path, agent, use_matcher):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    data = json.load(open(path, "r", encoding="utf-8")) if os.path.exists(path) else {}
    hooks = data.get("hooks")
    if not isinstance(hooks, dict):
        hooks = {}
    before = json.dumps(data, sort_keys=True)
    cmd = f"python3 {quoted} hook --agent {agent}"
    for event, timeout in (("SessionStart", 15), ("SessionEnd", 3)):
        groups = hooks.get(event)
        if not isinstance(groups, list):
            groups = []
        cleaned = []
        for group in groups:
            if not isinstance(group, dict):
                continue
            entries = [
                h for h in (group.get("hooks") or [])
                if isinstance(h, dict) and "herdr-wsl-revive/revive-wsl.py" not in str(h.get("command") or "")
            ]
            if entries:
                cleaned.append({**group, "hooks": entries})
        entry = {"hooks": [{"type": "command", "command": cmd, "timeout": timeout}]}
        if use_matcher:
            entry = {"matcher": "", **entry}
        cleaned.append(entry)
        hooks[event] = cleaned
    data["hooks"] = hooks
    after = json.dumps(data, sort_keys=True)
    if before != after:
        if os.path.exists(path):
            backup = f"{path}.herdr-revive-backup-{time.strftime('%Y%m%d-%H%M%S')}"
            shutil.copy2(path, backup)
            print(f"    Backed up {path} to {backup}")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\n")
        print(f"    Updated {agent} revive hooks in {path}")
    else:
        print(f"    {agent} revive hooks in {path} already up to date")

patch_hooks(os.path.expanduser("~/.claude/settings.json"), "claude", True)
patch_hooks(os.path.expanduser("~/.codex/hooks.json"), "codex", False)
'@
$reviveHooksB64 = [Convert]::ToBase64String($utf8.GetBytes($reviveHooksPy.Replace("`r`n", "`n")))
& wsl.exe -d $Distro -e python3 -c "import base64; exec(base64.b64decode('$reviveHooksB64'))" | Out-Host
if ($LASTEXITCODE -ne 0) { throw 'Failed to configure WSL lazy-restore hooks.' }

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
