[CmdletBinding(PositionalBinding = $false)]
param(
    [Parameter(Mandatory)][ValidateSet('copy', 'prune')][string]$Mode,
    [Parameter(Mandatory)][string]$Root,
    [string]$Name,
    [Parameter(ValueFromRemainingArguments)][string[]]$Items
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$idPattern = '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
$extensions = @('.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg')

function Read-BigEndian16([byte[]]$Bytes, [int]$At) { ([int]$Bytes[$At] -shl 8) -bor [int]$Bytes[$At + 1] }
function Read-BigEndian32([byte[]]$Bytes, [int]$At) {
    ([long]$Bytes[$At] -shl 24) -bor ([long]$Bytes[$At + 1] -shl 16) -bor ([long]$Bytes[$At + 2] -shl 8) -bor [long]$Bytes[$At + 3]
}

function Get-PixelSize([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    try {
        $bytes = [byte[]]::new([Math]::Min($stream.Length, 262144))
        $read = $stream.Read($bytes, 0, $bytes.Length)
    } finally { $stream.Dispose() }
    if ($read -ge 24 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50 -and $bytes[2] -eq 0x4E -and $bytes[3] -eq 0x47) {
        return @{ w = Read-BigEndian32 $bytes 16; h = Read-BigEndian32 $bytes 20 }
    }
    if ($read -ge 10 -and $bytes[0] -eq 0x47 -and $bytes[1] -eq 0x49 -and $bytes[2] -eq 0x46) {
        return @{ w = [BitConverter]::ToUInt16($bytes, 6); h = [BitConverter]::ToUInt16($bytes, 8) }
    }
    if ($read -ge 26 -and $bytes[0] -eq 0x42 -and $bytes[1] -eq 0x4D) {
        return @{ w = [Math]::Abs([BitConverter]::ToInt32($bytes, 18)); h = [Math]::Abs([BitConverter]::ToInt32($bytes, 22)) }
    }
    if ($read -ge 4 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8) {
        $at = 2
        while ($at + 9 -lt $read) {
            if ($bytes[$at] -ne 0xFF) { $at++; continue }
            $marker = $bytes[$at + 1]
            if ($marker -eq 0xFF) { $at++; continue }
            if ($marker -ge 0xC0 -and $marker -le 0xCF -and $marker -notin 0xC4, 0xC8, 0xCC) {
                return @{ w = Read-BigEndian16 $bytes ($at + 7); h = Read-BigEndian16 $bytes ($at + 5) }
            }
            $at += 2 + (Read-BigEndian16 $bytes ($at + 2))
        }
    }
    return $null
}

if ($Mode -eq 'prune') {
    if (-not (Test-Path -LiteralPath $Root)) { return }
    $keep = [Collections.Generic.HashSet[string]]::new([string[]]@($Items | Where-Object { $_ }))
    Get-ChildItem -LiteralPath $Root -Directory | Where-Object {
        $_.Name -match $idPattern -and -not $keep.Contains($_.Name)
    } | Remove-Item -Recurse -Force
    return
}

if ($Name -notmatch $idPattern) { throw "Invalid card id: $Name" }
$folder = Join-Path $Root $Name
$null = [IO.Directory]::CreateDirectory($folder)
$results = [Collections.Generic.List[object]]::new()
for ($i = 0; $i -lt $Items.Count; $i++) {
    $source = $Items[$i]
    $result = [ordered]@{ i = $i; file = $null; w = $null; h = $null; error = $null }
    try {
        if (-not [IO.Path]::IsPathRooted($source)) { throw 'not an absolute path' }
        $info = [IO.FileInfo]::new($source)
        if (-not $info.Exists) { throw 'not found' }
        $extension = $info.Extension.ToLowerInvariant()
        if ($extension -notin $extensions) { throw "unsupported type $extension" }
        $file = '{0}-{1}{2}' -f $i, $info.LastWriteTimeUtc.Ticks, $extension
        $target = Join-Path $folder $file
        if (-not [IO.File]::Exists($target)) { [IO.File]::Copy($info.FullName, $target, $true) }
        $size = if ($extension -ne '.svg') { Get-PixelSize $target }
        $result.file = $file
        if ($size -and $size.w -gt 0 -and $size.h -gt 0) {
            $result.w = [int]$size.w
            $result.h = [int]$size.h
        }
    } catch {
        $result.error = $_.Exception.Message
    }
    $results.Add($result)
}
ConvertTo-Json -InputObject $results -Depth 3 -Compress
