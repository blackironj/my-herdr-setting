#!/bin/sh
# Install Herdr Desktop settings on macOS and Linux with POSIX sh and Node.js.
set -eu
# dash added pipefail in Debian 0.5.12-7; Debian 12 and Ubuntu 24.04 ship older builds.
if (set -o pipefail) 2>/dev/null; then set -o pipefail; fi

without_claude_hud=
for arg in "$@"; do
  case $arg in
    --without-claude-hud) without_claude_hud=--without-claude-hud ;;
    *)
      printf 'usage: %s [--without-claude-hud]\n' "$0" >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1 \
  || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)'; then
  printf '%s\n' 'Node.js 20 or later is required for quota collection and lazy session restore.' >&2
  exit 1
fi

src=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
app=${HERDR_APP_HOME:-${XDG_CONFIG_HOME:-$HOME/.config}/herdr-app}
claude=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
codex=${CODEX_HOME:-$HOME/.codex}
antigravity=${ANTIGRAVITY_CONFIG_DIR:-$HOME/.gemini/antigravity-cli}
antigravity_hooks=${ANTIGRAVITY_HOOKS_DIR:-$HOME/.gemini/config}
opencode=${OPENCODE_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}
backup=$app/backups/my-setting-$(date +%Y%m%d-%H%M%S)-$$
staged=$(mktemp)
trap 'rm -f "$staged"' EXIT

install_file() {
  destination=$1 original=$backup/$2 source=$3
  if [ -f "$destination" ]; then
    cmp -s "$source" "$destination" && return 0
    if [ ! -e "$original" ]; then
      mkdir -p "$(dirname -- "$original")"
      cp -p "$destination" "$original"
    fi
  fi
  mkdir -p "$(dirname -- "$destination")"
  cp "$source" "$destination"
}

configure() {
  mod=$1 kind=$2 target=$3 backup_name=$4
  shift 4
  node "$app/mods/$mod/configure.mjs" "$kind" "$target" "$@" >"$staged"
  install_file "$target" "$backup_name" "$staged"
}

find "$src/app" -type f ! -name '*.ps1' ! -name jsconfig.json ! -name gpui-kit.d.ts ! -name herdr.d.ts |
  while IFS= read -r file; do
    relative=${file#"$src/app/"}
    case $relative in settings.json) continue ;; esac
    install_file "$app/$relative" "app/$relative" "$file"
  done
node "$src/merge-settings.mjs" "$src/app/settings.json" "$app/settings.json" >"$staged"
if [ -s "$staged" ]; then install_file "$app/settings.json" app/settings.json "$staged"; fi

configure agent-quota claude "$claude/settings.json" claude/settings.json ${without_claude_hud:+"$without_claude_hud"}
configure agent-quota agy "$antigravity/settings.json" antigravity/settings.json
configure agent-quota runtime "$app/data/agent-quota/runtime.json" app/data/agent-quota/runtime.json
configure lazy-restore claude "$claude/settings.json" claude/settings.json
configure lazy-restore codex "$codex/hooks.json" codex/hooks.json
configure lazy-restore agy "$antigravity_hooks/hooks.json" antigravity/hooks.json
configure lazy-restore opencode "$opencode/cli.json" opencode/cli.json
configure lazy-restore programs "$app/programs.json" app/programs.json
configure lazy-restore runtime "$app/data/lazy-restore/runtime.json" app/data/lazy-restore/runtime.json

herdr_app=$(command -v herdr-app || true)
for candidate in /Applications/Herdr.app/Contents/MacOS/herdr-app "$HOME/.local/bin/herdr-app"; do
  if [ -z "$herdr_app" ] && [ -x "$candidate" ]; then herdr_app=$candidate; fi
done
if [ -n "$herdr_app" ] && ! "$herdr_app" do layout.switch --name my-main; then
  printf '%s\n' 'Open Herdr and select my-main to activate the layout.' >&2
fi
if [ -d "$backup" ]; then printf 'Backup: %s\n' "$backup"; fi
