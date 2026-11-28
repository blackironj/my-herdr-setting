param(
    [ValidateSet('claude', 'codex', 'agy')][string]$Agent,
    [Parameter(Mandatory)][string]$Node
)

$ErrorActionPreference = 'Stop'
$utf8 = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$payload = [Console]::In.ReadToEnd()
try {
    $payload | & $Node (Join-Path $PSScriptRoot 'vendor/revive.mjs') hook --agent $Agent
    exit $LASTEXITCODE
} catch {
    if ($Agent -eq 'agy') { [Console]::Out.WriteLine('{}') }
    exit 0
}
