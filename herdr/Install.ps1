[CmdletBinding()]
param(
    [ValidateSet('default', 'windows-wsl')]
    [string]$Profile = 'default',
    [switch]$WithoutClaudeHud,
    [switch]$WithWsl,
    [switch]$SkipWslSetup,
    [string]$WslDistro = 'Ubuntu',
    [string]$WslMachine = 'wsl'
)

$ErrorActionPreference = 'Stop'

if ($WithWsl) { $Profile = 'windows-wsl' }
if ($Profile -eq 'windows-wsl' -and -not $IsWindows) {
    throw "The 'windows-wsl' profile is only supported on Windows."
}

$app = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME }
    elseif ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'herdr-app' }
    else { Join-Path $HOME '.config/herdr-app' }
$claude = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR }
    else { Join-Path $HOME '.claude' }
$antigravity = if ($env:ANTIGRAVITY_CONFIG_DIR) { $env:ANTIGRAVITY_CONFIG_DIR }
    else { Join-Path $HOME '.gemini/antigravity-cli' }
$antigravityHooks = if ($env:ANTIGRAVITY_HOOKS_DIR) { $env:ANTIGRAVITY_HOOKS_DIR }
    else { Join-Path $HOME '.gemini/config' }
$app = [IO.Path]::GetFullPath($app)
$claude = [IO.Path]::GetFullPath($claude)
$antigravity = [IO.Path]::GetFullPath($antigravity)
$antigravityHooks = [IO.Path]::GetFullPath($antigravityHooks)
$backup = Join-Path $app ('backups/my-setting-' + (Get-Date -Format 'yyyyMMdd-HHmmss-ffff'))
$utf8 = [Text.UTF8Encoding]::new($false)
$null = Get-Command node -CommandType Application -ErrorAction Stop
& node -e 'if (Number(process.versions.node.split(".")[0]) < 20) { console.error("Node.js 20 or later is required."); process.exit(1); }'
if ($LASTEXITCODE -ne 0) { throw 'Node.js 20 or later is required for lazy session restore.' }

function Install-File($Destination, $BackupName, $Content) {
    if ([IO.File]::Exists($Destination)) {
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($Destination)) -eq [Convert]::ToBase64String($Content)) { return }
        $saved = Join-Path $backup $BackupName
        $null = [IO.Directory]::CreateDirectory((Split-Path $saved))
        [IO.File]::Copy($Destination, $saved)
    }
    $null = [IO.Directory]::CreateDirectory((Split-Path $Destination))
    [IO.File]::WriteAllBytes($Destination, $Content)
}

$staged = [ordered]@{}
function Collect-Tree($SourceDir) {
    if (-not (Test-Path -LiteralPath $SourceDir)) { return }
    Get-ChildItem -LiteralPath $SourceDir -File -Recurse | Where-Object {
        $_.Name -notin @('jsconfig.json', 'gpui-kit.d.ts', 'herdr.d.ts')
    } | ForEach-Object {
        $relative = ([IO.Path]::GetRelativePath($SourceDir, $_.FullName)) -replace '\\', '/'
        $staged[$relative] = [IO.File]::ReadAllBytes($_.FullName)
    }
}

function Apply-ProfileOverlay($OverlayPath) {
    if (-not (Test-Path -LiteralPath $OverlayPath)) { return }
    $overlay = [System.Text.Json.Nodes.JsonNode]::Parse([IO.File]::ReadAllText($OverlayPath))
    $jsonOpts = [System.Text.Json.JsonSerializerOptions]::new()
    $jsonOpts.WriteIndented = $true
    $jsonOpts.Encoder = [System.Text.Encodings.Web.JavaScriptEncoder]::UnsafeRelaxedJsonEscaping

    if ($overlay['keys'] -and $staged.Contains('keys.json')) {
        $keysNode = [System.Text.Json.Nodes.JsonNode]::Parse($utf8.GetString($staged['keys.json']))
        foreach ($section in $overlay['keys'].AsObject()) {
            $targetSection = $keysNode[$section.Key]
            if (-not $targetSection) {
                $targetSection = [System.Text.Json.Nodes.JsonObject]::new()
                $keysNode[$section.Key] = $targetSection
            }
            foreach ($binding in $section.Value.AsObject()) {
                $targetSection[$binding.Key] = $binding.Value.DeepClone()
            }
        }
        $staged['keys.json'] = $utf8.GetBytes(($keysNode.ToJsonString($jsonOpts)) + "`n")
    }

    if ($overlay['layout'] -and $staged.Contains('layouts/my-main.json')) {
        $layoutPatch = $overlay['layout']
        $layoutNode = [System.Text.Json.Nodes.JsonNode]::Parse($utf8.GetString($staged['layouts/my-main.json']))
        if ($layoutPatch['toast']) {
            $layoutNode['toast'] = $layoutPatch['toast'].DeepClone()
        }
        if ($layoutPatch['sidebarBlock']) {
            $sidebar = $layoutNode['children'].AsArray() | Where-Object { [string]$_['id'] -eq 'sidebar' } | Select-Object -First 1
            if ($sidebar) {
                $children = $sidebar['children'].AsArray()
                $afterId = [string]$layoutPatch['insertInSidebarAfter']
                $afterIdx = -1
                for ($i = 0; $i -lt $children.Count; $i++) {
                    if ([string]$children[$i]['id'] -eq $afterId) { $afterIdx = $i; break }
                }
                $block = $layoutPatch['sidebarBlock'].DeepClone()
                if ($afterIdx -ge 0) { $children.Insert($afterIdx + 1, $block) } else { $children.Insert(0, $block) }
            }
        }
        if ($layoutPatch['workBlock']) {
            $work = $layoutNode['children'].AsArray() | Where-Object { [string]$_['id'] -eq 'work' } | Select-Object -First 1
            if ($work) {
                $children = $work['children'].AsArray()
                $replaceId = [string]$layoutPatch['replaceInWork']
                $block = $layoutPatch['workBlock'].DeepClone()
                $replaced = $false
                for ($i = 0; $i -lt $children.Count; $i++) {
                    if ([string]$children[$i]['id'] -eq $replaceId) {
                        $children[$i] = $block
                        $replaced = $true
                        break
                    }
                }
                if (-not $replaced) { $children.Add($block) }
            }
        }
        $staged['layouts/my-main.json'] = $utf8.GetBytes(($layoutNode.ToJsonString($jsonOpts)) + "`n")
    }
}

Collect-Tree (Join-Path $PSScriptRoot 'app')
if ($Profile -ne 'default') {
    $profileRoot = Join-Path $PSScriptRoot "profiles/$Profile"
    $profileApp = Join-Path $profileRoot 'app'
    if (-not (Test-Path -LiteralPath $profileApp)) {
        throw "Unknown profile '$Profile': missing $profileApp"
    }
    Collect-Tree $profileApp
    Apply-ProfileOverlay (Join-Path $profileRoot 'overlay.json')
}
foreach ($entry in $staged.GetEnumerator()) {
    Install-File (Join-Path $app $entry.Key) "app/$($entry.Key)" $entry.Value
}

$settingsPath = Join-Path $claude 'settings.json'
$settings = if (Test-Path -LiteralPath $settingsPath) {
    Get-Content -Raw -LiteralPath $settingsPath | ConvertFrom-Json -AsHashtable
} else { [ordered]@{} }
$previous = $settings.statusLine.command
$marker = ' | { : herdr-quota-original; '
$ends = '; }'
if ($previous -like 'herdr_quota_payload=*') {
    $offset = $previous.IndexOf($marker, [StringComparison]::Ordinal)
    $previous = if ($offset -ge 0 -and $previous.EndsWith($ends)) {
        $previous.Substring($offset + $marker.Length, $previous.Length - $offset - $marker.Length - $ends.Length)
    }
}
$collector = (Join-Path $app 'mods/agent-quota/claude-statusline.ps1') -replace '\\', '/'
$quoted = "'" + $collector.Replace("'", "'" + [char]34 + "'" + [char]34 + "'") + "'"
$command = 'herdr_quota_payload="$(cat)"; printf ''%s'' "$herdr_quota_payload" | pwsh -NoProfile -NonInteractive -File ' + $quoted
if ($previous -and -not $WithoutClaudeHud) {
    $command += '; printf ''%s'' "$herdr_quota_payload" | { : herdr-quota-original; ' + $previous + $ends
}
if ($settings.statusLine.command -cne $command) {
    if (-not $settings.statusLine) { $settings.statusLine = [ordered]@{type = 'command'} }
    $settings.statusLine.command = $command
    $json = ($settings | ConvertTo-Json -Depth 100) + [Environment]::NewLine
    Install-File $settingsPath 'claude/settings.json' ($utf8.GetBytes($json))
}

$antigravitySettingsPath = Join-Path $antigravity 'settings.json'
$antigravitySettings = if (Test-Path -LiteralPath $antigravitySettingsPath) {
    Get-Content -Raw -LiteralPath $antigravitySettingsPath | ConvertFrom-Json -AsHashtable
} else { [ordered]@{} }
$agyExisting = if ($antigravitySettings.statusLine -is [Collections.IDictionary]) {
    [string]$antigravitySettings.statusLine.command
} else { $null }
$previousAgy = $null
if ($agyExisting -and $agyExisting -match 'antigravity-statusline\.ps1') {
    if ($agyExisting -match '-ForwardCommandBase64\s+([A-Za-z0-9+/=]+)') {
        $previousAgy = $utf8.GetString([Convert]::FromBase64String($Matches[1]))
    }
} elseif ($agyExisting -and $antigravitySettings.statusLine.enabled -ne $false) {
    $previousAgy = $agyExisting
}
$agyCollector = (Join-Path $app 'mods/agent-quota/antigravity-statusline.ps1') -replace '\\', '/'
$agyCommand = if ($IsWindows) {
    $psPath = "'" + $agyCollector.Replace("'", "''") + "'"
    "pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command . $psPath"
} else {
    $shPath = "'" + $agyCollector.Replace("'", "'" + [char]34 + "'" + [char]34 + "'") + "'"
    "pwsh -NoProfile -NonInteractive -File $shPath"
}
if ($previousAgy) {
    $agyCommand += ' -ForwardCommandBase64 ' + [Convert]::ToBase64String($utf8.GetBytes($previousAgy))
}
$agyChanged = $false
$recommendedAgyDefaults = [ordered]@{
    '$schema'             = 'https://antigravity.google/schemas/v1/settings.json'
    agentMode             = 'auto'
    enableTerminalSandbox = $true
    effort                = 'medium'
    useG1Credits          = $true
}
foreach ($entry in $recommendedAgyDefaults.GetEnumerator()) {
    if (-not $antigravitySettings.Contains($entry.Key)) {
        $antigravitySettings[$entry.Key] = $entry.Value
        $agyChanged = $true
    }
}
if (-not ($antigravitySettings.statusLine -is [Collections.IDictionary])) {
    $antigravitySettings.statusLine = [ordered]@{ type = 'command' }
    $agyChanged = $true
}
if ($antigravitySettings.statusLine.type -cne 'command') {
    $antigravitySettings.statusLine.type = 'command'
    $agyChanged = $true
}
if ($antigravitySettings.statusLine.enabled -ne $true) {
    $antigravitySettings.statusLine.enabled = $true
    $agyChanged = $true
}
if (-not $previousAgy -and $antigravitySettings.statusLine.stack_with_default -ne $true) {
    $antigravitySettings.statusLine.stack_with_default = $true
    $agyChanged = $true
}
if ($antigravitySettings.statusLine.command -cne $agyCommand) {
    $antigravitySettings.statusLine.command = $agyCommand
    $agyChanged = $true
}
if ($agyChanged) {
    $json = ($antigravitySettings | ConvertTo-Json -Depth 100) + [Environment]::NewLine
    Install-File $antigravitySettingsPath 'antigravity/settings.json' ($utf8.GetBytes($json))
}

$configure = Join-Path $app 'mods/lazy-restore/configure.mjs'
$codex = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
foreach ($target in @(
    @{ Kind = 'claude'; Path = $settingsPath; Backup = 'claude/settings.json' },
    @{ Kind = 'codex'; Path = (Join-Path $codex 'hooks.json'); Backup = 'codex/hooks.json' },
    @{ Kind = 'agy'; Path = (Join-Path $antigravityHooks 'hooks.json'); Backup = 'antigravity/hooks.json' },
    @{ Kind = 'programs'; Path = (Join-Path $app 'programs.json'); Backup = 'app/programs.json' },
    @{ Kind = 'runtime'; Path = (Join-Path $app 'data/lazy-restore/runtime.json'); Backup = 'app/data/lazy-restore/runtime.json' }
)) {
    $configured = & node $configure $target.Kind $target.Path
    if ($LASTEXITCODE -ne 0) { throw "Failed to configure $($target.Kind) session recording." }
    $json = ($configured -join [Environment]::NewLine) + [Environment]::NewLine
    # Claude settings may already have been backed up by the status-line edit.
    $backupName = $target.Backup
    if (Test-Path -LiteralPath (Join-Path $backup $backupName)) { $backupName += '.before-session-hooks' }
    Install-File $target.Path $backupName ($utf8.GetBytes($json))
}

$exe = Get-Command herdr-app -CommandType Application -ErrorAction SilentlyContinue
$appExe = if ($exe) { $exe.Source }
    elseif ($IsWindows) { Join-Path $env:LOCALAPPDATA 'Programs/herdr-app/herdr-app.exe' }
    elseif ($IsMacOS) { '/Applications/Herdr.app/Contents/MacOS/herdr-app' }
    else { Join-Path $HOME '.local/bin/herdr-app' }
if (Test-Path -LiteralPath $appExe) {
    & $appExe do layout.switch --name my-main | Out-Host
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Open Herdr and select my-main to activate the layout.' }
}
if ($Profile -eq 'windows-wsl' -and -not $SkipWslSetup) {
    $wslSetup = Join-Path $PSScriptRoot 'profiles/windows-wsl/Setup-Wsl.ps1'
    $wslParams = @{ Distro = $WslDistro; Machine = $WslMachine }
    if ($WithoutClaudeHud) { $wslParams.WithoutClaudeHud = $true }
    & $wslSetup @wslParams
}
if (Test-Path -LiteralPath $backup) { Write-Output "Backup: $backup" }
