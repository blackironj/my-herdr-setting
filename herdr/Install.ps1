[CmdletBinding()]
param([switch]$WithoutClaudeHud)

$ErrorActionPreference = 'Stop'

$app = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME }
    elseif ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'herdr-app' }
    else { Join-Path $HOME '.config/herdr-app' }
$core = if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME 'herdr-core' }
    elseif ($IsWindows) { Join-Path $env:APPDATA 'herdr-core' }
    else { Join-Path $HOME '.config/herdr-core' }
$claude = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR }
    else { Join-Path $HOME '.claude' }
$app = [IO.Path]::GetFullPath($app)
$core = [IO.Path]::GetFullPath($core)
$claude = [IO.Path]::GetFullPath($claude)
$backup = Join-Path $app ('backups/my-setting-' + (Get-Date -Format 'yyyyMMdd-HHmmss-ffff'))
$utf8 = [Text.UTF8Encoding]::new($false)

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

$appSource = Join-Path $PSScriptRoot 'app'
Get-ChildItem -LiteralPath $appSource -File -Recurse | Where-Object {
    $_.Name -notin @('jsconfig.json', 'gpui-kit.d.ts', 'herdr.d.ts')
} | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath($appSource, $_.FullName)
    Install-File (Join-Path $app $relative) "app/$relative" ([IO.File]::ReadAllBytes($_.FullName))
}

$coreSource = Join-Path $PSScriptRoot 'core'
Get-ChildItem -LiteralPath $coreSource -File -Recurse | ForEach-Object {
    $relative = [IO.Path]::GetRelativePath($coreSource, $_.FullName)
    $content = [IO.File]::ReadAllText($_.FullName).Replace('{{HERDR_CORE_CONFIG}}', ($core -replace '\\', '/'))
    Install-File (Join-Path $core $relative) "core/$relative" ($utf8.GetBytes($content))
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

$exe = Get-Command herdr-app -CommandType Application -ErrorAction SilentlyContinue
$appExe = if ($exe) { $exe.Source }
    elseif ($IsWindows) { Join-Path $env:LOCALAPPDATA 'Programs/herdr-app/herdr-app.exe' }
    else { Join-Path $HOME '.local/bin/herdr-app' }
if (Test-Path -LiteralPath $appExe) {
    & $appExe do layout.switch --name my-main | Out-Host
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Open Herdr and select my-main to activate the layout.' }
}
if (Test-Path -LiteralPath $backup) { Write-Output "Backup: $backup" }
