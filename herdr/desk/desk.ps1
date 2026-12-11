[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory, Position = 0)][ValidateSet('post', 'answer')][string]$Command,
    [Parameter(Mandatory, Position = 1)][string]$Target
)

$ErrorActionPreference = 'Stop'
$desk = Join-Path $HOME '.herdr-desk'
$cards = Join-Path $desk 'cards'
$answers = Join-Path $desk 'answers'
$idPattern = '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
$utf8 = [Text.UTF8Encoding]::new($false)

function Assert-Picture([string]$Path, [string]$Where) {
    if (-not $Path) { throw "$Where needs a path." }
    if (-not [IO.Path]::IsPathRooted($Path)) { throw "$Where must be an absolute path: $Path" }
    if (-not [IO.File]::Exists($Path)) { throw "$Where not found: $Path" }
}

if ($Command -eq 'answer') {
    if ($Target -notmatch $idPattern) { throw "Invalid card id: $Target" }
    $answer = Join-Path $answers "$Target.json"
    if ([IO.File]::Exists($answer)) { [IO.File]::ReadAllText($answer, $utf8) }
    return
}

$card = Get-Content -Raw -LiteralPath $Target | ConvertFrom-Json -AsHashtable
if ($card -isnot [Collections.IDictionary]) { throw 'A card is a JSON object.' }
if (-not $card.id) {
    $card.id = '{0}-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), [Guid]::NewGuid().ToString('N').Substring(0, 6)
}
if ($card.id -notmatch $idPattern) { throw "Invalid card id: $($card.id) (letters, digits, '.', '_' and '-')" }
if (-not $card.from) { $card.from = $env:HC_TERMINAL_ID }
if (-not $card.from) { throw 'HC_TERMINAL_ID is not set; give the card a "from" terminal address.' }
if (-not $card.created) { $card.created = [DateTime]::UtcNow.ToString('o') }
foreach ($field in 'project', 'title') {
    if (-not ($card[$field] -is [string] -and $card[$field].Trim())) { throw "A card needs a non-empty `"$field`"." }
}
foreach ($picture in @($card.images)) {
    if ($null -ne $picture) { Assert-Picture $picture.path 'images[].path' }
}
if ($card.Contains('options')) {
    $options = @($card.options)
    if (-not $options.Count) { throw '"options" needs at least one option.' }
    $ids = @($options | ForEach-Object { $_.id })
    if (($ids | Where-Object { -not ($_ -is [string] -and $_) }).Count) { throw 'Every option needs an "id".' }
    if (($ids | Select-Object -Unique).Count -ne $ids.Count) { throw 'Option ids must be unique.' }
    foreach ($option in $options) {
        if (-not ($option.label -is [string] -and $option.label)) { throw "Option $($option.id) needs a `"label`"." }
        if ($option.image) { Assert-Picture $option.image "options[$($option.id)].image" }
    }
}
if ($card.play) {
    if (-not @($card.play.argv).Count) { throw '"play" needs an "argv" list.' }
    if (-not ($card.play.cwd -and [IO.Path]::IsPathRooted($card.play.cwd))) { throw '"play" needs an absolute "cwd".' }
}

$path = Join-Path $cards "$($card.id).json"
if ([IO.File]::Exists($path) -or [IO.File]::Exists((Join-Path $answers "$($card.id).json"))) {
    throw "Card $($card.id) already exists."
}
$null = [IO.Directory]::CreateDirectory($cards)
$null = [IO.Directory]::CreateDirectory($answers)
$staging = Join-Path $cards ".$($card.id).tmp"
[IO.File]::WriteAllText($staging, ($card | ConvertTo-Json -Depth 20) + [Environment]::NewLine, $utf8)
[IO.File]::Move($staging, $path)
$path
