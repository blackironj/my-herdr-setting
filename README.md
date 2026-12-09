# my-herdr-setting

Cross-platform Herdr Desktop settings for **Windows**, **macOS**, and **Linux** using one universal layout and mod set that automatically adapts between single-machine and multi-machine (WSL / SSH) setups.

## Repository layout

```text
herdr/
├── Install.ps1                         # Windows installer (optional -WithWsl)
├── install.sh                          # macOS / Linux installer (POSIX sh + Node.js, no pwsh)
├── app/                                # Single cross-platform Desktop configuration
│   ├── layouts/my-main.json            # Modern Herdr Sheet layout (adapts to 1 or N machines)
│   ├── keys.json                       # Shared keybindings
│   ├── settings.json                   # Default fonts & appearance
│   └── mods/
│       ├── agent-quota/                # Codex / Claude / Antigravity usage cards (with ⚙ picker)
│       ├── better-sidebar/             # Spaces + Agents + Git/PR status (+ multi-machine filter)
│       ├── context-bar/                # Auto-hides at 0px with 1 machine; shows Local + remote tabs with 2+
│       ├── context-status/             # Bottom status bar (env pill when multi-machine, branch, alerts)
│       ├── lazy-restore/               # Lazy per-space session recovery (local + remote dispatch)
│       └── my-toast/                   # Notification toasts (+ Windows desktop toast via toast.ps1)
├── wsl/                                # Optional Windows WSL 2 provisioning
│   ├── Setup-Wsl.ps1                   # Installs WSL hc, registers machine, deploys WSL Python scripts
│   ├── claude-statusline.py            # WSL Claude Code quota collector
│   ├── codex-quota.py                  # WSL Codex quota collector
│   ├── revive-wsl.py                   # WSL lazy-restore engine (hook / settle / list / restore)
│   └── configure-wsl.py                # Idempotent WSL statusLine & Claude/Codex hook patcher
└── tests/                              # Automated unit & installer fixture tests
```

## Runtime split (Node.js on every host, pwsh on Windows, Python 3 stdlib in WSL)

- **Host (Windows / macOS / Linux)**: Herdr Desktop mods use JavaScript, and local `lazy-restore` runs on Node.js 20+ (reusing vendored `herdr-revive` ESM).
- **macOS / Linux**: `install.sh` is POSIX `sh` and edits JSON settings with the mods' `configure.mjs`. The quota collectors (`*.mjs`) and Revive hooks run on the Node.js the installer recorded, so PowerShell is not needed.
- **Windows**: `Install.ps1`, the quota collectors (`*.ps1`), and `hook.ps1` use PowerShell 7 (`pwsh`). Desktop toast notifications use built-in Windows PowerShell 5.1 (`toast.ps1`) because `.NET 5+`/`pwsh` dropped WinRT `ContentType=WindowsRuntime`.
- **WSL (`Ubuntu`)**: Non-interactive shells invoked via `hc exec --on wsl` or agent hooks do not load interactive version managers (`fnm`/`nvm`) and do not have `pwsh`, whereas `/usr/bin/python3` is always available with stdlib only. All WSL scripts therefore use zero-dependency Python 3.

## Prerequisites

Install [Herdr Desktop](https://herdr.dev/download/) and Node.js 20 or later. On Windows, also install [PowerShell 7 (`pwsh`)](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell) and make `node` and `pwsh` available on Herdr's PATH. On macOS and Linux, `node` only needs to be on the PATH of the shell that runs `install.sh`, because the installer records its absolute path. Sign in to the CLIs you use (Codex CLI, Claude Code, Antigravity CLI).

## Install

Run the command for your machine from the repository root.

### macOS & Linux

```sh
command -v herdr-app node
sh ./herdr/install.sh
```

Use `sh ./herdr/install.sh --without-claude-hud` to use only the quota collector for Claude Code's status line. Re-running `install.sh` over an earlier `pwsh`-based install replaces its collector and hook commands.

### Windows

Standard install (works on single-machine Windows or any SSH machines you connect later):

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/Install.ps1
```

With WSL 2 provisioning (also installs Linux `hc` inside WSL if missing, registers the distro via `hc machine add --via`, deploys the Python 3 quota collectors and lazy-restore engine, and configures WSL Claude `statusLine` and Claude/Codex revive hooks):

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/Install.ps1 -WithWsl
```

Useful options:

- `-WithWsl`: Also run `herdr/wsl/Setup-Wsl.ps1` (Windows only).
- `-WslDistro <name>` / `-WslMachine <name>`: Override the default `Ubuntu` / `wsl` names.
- `-WithoutClaudeHud`: Use only the quota collector for Claude Code's status line instead of wrapping an existing HUD.

You can also run WSL provisioning standalone:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/wsl/Setup-Wsl.ps1 -Distro Ubuntu -Machine wsl
```

## Open the layout

The installer copies the layout, keybindings, app settings, and mods, and selects `my-main` if Herdr Desktop is open. Otherwise, open Herdr and select `my-main` in the layout picker (`Ctrl+Shift+L`).

By default the installer preserves any existing Claude Code status line alongside the quota collector. For Antigravity CLI, it enables `statusLine` collection while keeping the built-in status line (`stack_with_default: true`) and rendering active model, reasoning effort, execution mode/sandbox state, context window usage, and Git branch below it (or wrapping an existing custom status line command), and fills in unset recommended defaults (`$schema`, `agentMode: "auto"`, `enableTerminalSandbox: true`, `effort: "medium"`, `useG1Credits: true`).

## Multi-machine switcher & alerts

When you have only the local machine, `context-bar` stays hidden (`0px`) and `better-sidebar`, `context-status`, `my-toast`, and `agent-quota` operate cleanly in single-machine mode.

As soon as one or more remote machines (WSL, SSH, etc.) are registered in Herdr, `context-bar` automatically appears with **`All` | `Local` | `<machine>` | `+`**:

- **Rename & recolor in the UI**: Right-click or double-click any tab (`All`, `Local`, `wsl`, ...) to give it a custom name (such as `Home` or `Work`) and accent color (saved in `localStorage`; leave blank to reset).
- **Add machines**: Click **`+`** on the right of the switcher to open Herdr's `machine-add` dialog.
- **Shortcuts**:
  - `Alt+W`: Cycle through environments
  - `Alt+Shift+A`: Switch to `All`
  - `Alt+Shift+1` / `2` / `3`: Jump directly to environment 1 / 2 / 3
  - `Ctrl+Shift+M`: Open a new space on the active (or first ready) remote machine
- **Cross-machine alerts**: Blocked (`Needs you`) and cross-environment finished (`Done`) agents appear as count pills on their tab, as compact rows above the sidebar list, as clickable pills in `context-status`, and via `my-toast` (plus a Windows desktop toast when Herdr is unfocused on Windows).

## Usage cards & provider picker

1. Open `my-main` and look immediately above Settings for the usage cards. Each shows the plan and percentage **used** for the 5-hour and weekly windows reported by the provider.
2. Click the **`⚙`** button on the right of the usage header to toggle which providers (`Codex`, `Claude`, `Antigravity`) are shown and polled per environment (defaults: `local: ["codex", "claude", "antigravity"]`, remote machines: `["claude"]`).
   - Selections persist in `localStorage` and can be reset via `Reset to defaults`.
3. Refresh cadence: Codex refreshes every 60 seconds via `account/rateLimits/read`; Claude Code and Antigravity CLI update within 10 seconds of a response. Expired windows show `No data` until a fresh reading arrives. Amber begins at 75% used and red begins at 90%.

## Lazy Desktop session recovery

The installer merges `SessionStart` and `SessionEnd` hooks into Claude Code settings and Codex hooks, merges `revive` `SessionStart` and `Stop` hooks into Antigravity CLI's global `hooks.json`, and configures the Desktop's Codex menu launcher with `--no-daemon --enable hooks`. After a reboot or lost core, `my-main` resumes recorded conversations only in the selected space (prioritizing the focused pane first, one at a time, deferring remaining tabs when you switch spaces, and skipping helper spawns completely when all recorded agents in the space are already running). Before sending any resume command, the restore helper checks the shell's live child processes so it never types a resume command into an agent that is already starting or running.

With `-WithWsl`, `Setup-Wsl.ps1` deploys `~/.config/herdr-wsl-revive/revive-wsl.py` and runs `configure-wsl.py` to merge `SessionStart`/`SessionEnd` hooks into WSL `~/.claude/settings.json` and `~/.codex/hooks.json` (preserving existing hooks) using the same `revive.*` label schema as the local Revive engine.

Recovery on the local host uses a pinned [Revive engine](https://github.com/dmazlum/herdr-revive), with provenance and local changes documented under `herdr/app/mods/lazy-restore/vendor/UPSTREAM.md`.

## Paths and backups

| Component | Windows default | macOS / Linux default | Override |
| --- | --- | --- | --- |
| Herdr Desktop | `%USERPROFILE%/.config/herdr-app` | `~/.config/herdr-app` | `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app` |
| Claude Code settings | `%USERPROFILE%/.claude/settings.json` | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |
| Antigravity CLI settings | `%USERPROFILE%/.gemini/antigravity-cli/settings.json` | `~/.gemini/antigravity-cli/settings.json` | `$ANTIGRAVITY_CONFIG_DIR/settings.json` |
| Antigravity CLI hooks | `%USERPROFILE%/.gemini/config/hooks.json` | `~/.gemini/config/hooks.json` | `$ANTIGRAVITY_HOOKS_DIR/hooks.json` |

The installer backs up replaced files under `backups/my-setting-*` inside the Herdr app home. Credentials, machine connections, live sessions, and quota snapshots stay local.

## Tests

```sh
node --test herdr/tests/agent-quota.test.mjs herdr/tests/wsl-context.test.mjs herdr/tests/lazy-restore.test.mjs
```

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods) with its upstream license, notices, and local modifications documented in `herdr/app/mods/better-sidebar/UPSTREAM.md`.
