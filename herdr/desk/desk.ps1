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

# The desk (mods/desk/main.js parseCard) drops a card that breaks these rules, so post refuses it.
# ConvertFrom-Json turns ISO date strings into DateTime; they are written back as strings.
function Assert-Text($Value, [string]$Where, [switch]$Optional) {
    if ($Optional -and $null -eq $Value) { return }
    if ($Value -is [datetime]) { return }
    if (-not ($Value -is [string] -and $Value.Trim())) { throw "$Where needs a non-empty string." }
}

function Assert-List($Value, [string]$Where) {
    if ($Value -isnot [Collections.IList]) { throw "$Where must be a list." }
}

function Assert-Absolute($Value, [string]$Where) {
    Assert-Text $Value $Where
    if ($Value -notmatch '^([A-Za-z]:[\\/]|/|\\\\)') { throw "$Where must be an absolute path: $Value" }
}

function Assert-Picture($Path, [string]$Where) {
    Assert-Absolute $Path $Where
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
$created = [DateTimeOffset]::MinValue
if (-not ($card.created -is [datetime] -or ($card.created -is [string] -and [DateTimeOffset]::TryParse(
    $card.created, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$created)))) {
    throw '"created" must be an ISO time.'
}
foreach ($field in 'project', 'from', 'title') { Assert-Text $card[$field] "`"$field`"" }
Assert-Text $card.body '"body"' -Optional
if ($card.Contains('questions')) {
    Assert-List $card.questions '"questions"'
    for ($i = 0; $i -lt $card.questions.Count; $i++) { Assert-Text $card.questions[$i] "questions[$i]" }
}
if ($card.Contains('images')) {
    Assert-List $card.images '"images"'
    for ($i = 0; $i -lt $card.images.Count; $i++) {
        $picture = $card.images[$i]
        if ($picture -isnot [Collections.IDictionary]) { throw "images[$i] must be an object." }
        Assert-Picture $picture.path "images[$i].path"
        Assert-Text $picture.caption "images[$i].caption" -Optional
    }
}
if ($card.Contains('options')) {
    Assert-List $card.options '"options"'
    if (-not $card.options.Count) { throw '"options" needs at least one option.' }
    for ($i = 0; $i -lt $card.options.Count; $i++) {
        $option = $card.options[$i]
        if ($option -isnot [Collections.IDictionary]) { throw "options[$i] must be an object." }
        Assert-Text $option.id "options[$i].id"
        Assert-Text $option.label "options[$i].label"
        if ($option.Contains('image')) { Assert-Picture $option.image "options[$i].image" }
    }
    $ids = @($card.options | ForEach-Object { $_.id })
    if (($ids | Select-Object -Unique).Count -ne $ids.Count) { throw 'Option ids must be unique.' }
}
if ($null -ne $card.play) {
    if ($card.play -isnot [Collections.IDictionary]) { throw '"play" must be an object.' }
    Assert-List $card.play.argv 'play.argv'
    if (-not $card.play.argv.Count) { throw '"play" needs a non-empty "argv" list.' }
    for ($i = 0; $i -lt $card.play.argv.Count; $i++) { Assert-Text $card.play.argv[$i] "play.argv[$i]" }
    Assert-Text $card.play.label 'play.label' -Optional
    Assert-Absolute $card.play.cwd 'play.cwd'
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
