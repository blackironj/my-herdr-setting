#!/bin/sh
# Install Herdr Desktop settings using the shared PowerShell 7 installer.
set -eu

if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 20 or later is required for lazy session restore.' >&2
  exit 1
fi

if ! command -v pwsh >/dev/null 2>&1; then
  printf '%s\n' \
    'PowerShell 7 (pwsh) is required for installation and quota collection.' \
    'Install it for your distribution, then run this script again:' \
    'https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell-on-linux' >&2
  exit 1
fi

src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec pwsh -NoProfile -NonInteractive -File "$src/Install.ps1" "$@"
