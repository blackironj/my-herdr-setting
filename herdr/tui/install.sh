#!/usr/bin/env bash
# Install the Herdr TUI config and plugins (Linux and macOS).
set -euo pipefail

src=$(cd "$(dirname "$0")" && pwd)
root="${XDG_CONFIG_HOME:-$HOME/.config}/herdr"
config="${HERDR_CONFIG_PATH:-$root/config.toml}"
plugins="$root/my-setting-plugins"
backup="$root/backups/my-setting-$(date +%Y%m%d-%H%M%S)"
backed_up=

# install_file SOURCE DESTINATION BACKUP_NAME
install_file() {
  if [ -f "$2" ]; then
    cmp -s "$1" "$2" && return
    mkdir -p "$(dirname "$backup/$3")"
    cp -p "$2" "$backup/$3"
    backed_up=1
  fi
  mkdir -p "$(dirname "$2")"
  cp "$1" "$2"
}

install_file "$src/config.toml" "$config" config.toml
for dir in "$src"/plugins/*/; do
  name=$(basename "$dir")
  for file in "$dir"*; do
    [ -f "$file" ] || continue
    install_file "$file" "$plugins/$name/$(basename "$file")" "plugins/$name/$(basename "$file")"
  done
  herdr plugin link "$plugins/$name" >/dev/null
done

if herdr status server 2>/dev/null | grep -q 'status: running'; then
  herdr server reload-config >/dev/null || echo "Run 'herdr server reload-config' to apply the config." >&2
fi
if [ -n "$backed_up" ]; then echo "Backup: $backup"; fi
