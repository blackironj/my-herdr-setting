param(
    [ValidateSet('claude', 'codex')][string]$Agent,
    [Parameter(Mandatory)][string]$Node
)

$ErrorActionPreference = 'Stop'
$OutputEncoding = [Text.UTF8Encoding]::new($false)
$payload = [Console]::In.ReadToEnd()
$payload | & $Node (Join-Path $PSScriptRoot 'vendor/revive.mjs') hook --agent $Agent
exit $LASTEXITCODE
