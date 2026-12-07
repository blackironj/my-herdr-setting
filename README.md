# my-herdr-setting

Cross-platform Herdr Desktop settings for **Windows**, **macOS**, and **Linux**, structured as a shared base plus an optional **Windows + WSL 2 (`windows-wsl`)** profile for splitting personal (`Indiv`) and company (`Work`) environments.

## Repository layout

```text
herdr/
├── Install.ps1                     # Shared installer (-Profile default | windows-wsl)
├── install.sh                      # macOS / Linux entry point (delegates to Install.ps1)
├── app/                            # Shared cross-platform Desktop base (macOS / Linux / Windows)
│   ├── layouts/my-main.json        # Modern Herdr Sheet layout (single-environment)
│   ├── keys.json                   # Standard keybindings
│   ├── settings.json               # Default fonts & appearance
│   └── mods/
│       ├── better-sidebar/         # Spaces + Agents + Git/PR status
│       ├── agent-quota/            # Codex / Claude / Antigravity usage cards (with ⚙ picker)
│       └── lazy-restore/           # Lazy per-space session recovery
├── profiles/
│   └── windows-wsl/                # Windows-only Work (WSL) / Indiv (Windows) overlay
│       ├── Setup-Wsl.ps1           # Installs Linux hc in WSL, registers --via machine, sets up WSL quota
│       ├── wsl/                    # Python 3 WSL collectors (no pwsh/fnm required in WSL)
│       └── app/
│           ├── layouts/my-main.json
│           ├── keys.json
│           └── mods/
│               ├── context-bar/    # All / Indiv / Work switcher + WSL keepalive
│               ├── context-status/ # Bottom environment pill + clickable alert pills
│               ├── my-toast/       # Context-tagged notifications + unfocused Windows toast
│               └── agent-quota/mod.json
└── tests/                          # Automated unit & installer fixture tests
```

## Prerequisites

Install [Herdr Desktop](https://herdr.dev/download/), [PowerShell 7 (`pwsh`)](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell), and Node.js 20 or later. Make `node` and `pwsh` available on Herdr's PATH, and sign in to the CLIs you use (Codex CLI, Claude Code, Antigravity CLI).

## Install

Run the command for your machine from the repository root.

### macOS & Linux (Standard single-environment)

Check that Herdr inherits your tools from your shell, then install the shared `default` profile (no WSL UI or context split):

```sh
command -v herdr-app pwsh node
sh ./herdr/install.sh
```

If a tool lives in `~/.local/bin` or a version manager, add it to PATH before launching Herdr. `install.sh` forwards all arguments to `Install.ps1` (for example `sh ./herdr/install.sh -WithoutClaudeHud`).

### Windows — Standard (no WSL split)

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/Install.ps1
```

### Windows — Work (WSL) / Indiv (Windows) profile

Installs the shared base, overlays `herdr/profiles/windows-wsl/`, installs Linux `herdr-core` (`hc`) inside WSL if missing, registers the WSL distro via `hc machine add --via`, installs the WSL Python 3 quota collectors, and wraps WSL `~/.claude/settings.json` `statusLine` (preserving an existing HUD such as `claude-hud`):

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/Install.ps1 -Profile windows-wsl
```

Useful options:

- `-WithWsl`: Alias for `-Profile windows-wsl`.
- `-SkipWslSetup`: Re-apply only the Desktop UI/mods overlay without re-running WSL setup.
- `-WslDistro <name>` / `-WslMachine <name>`: Override the default `Ubuntu` / `wsl` names.
- `-WithoutClaudeHud`: Use only the quota collector for Claude Code's status line instead of wrapping the existing HUD.

You can also run WSL provisioning standalone:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/profiles/windows-wsl/Setup-Wsl.ps1 -Distro Ubuntu -Machine wsl
```

## Open the layout

The installer copies the layout, keybindings, app settings, and mods, and selects `my-main` if Herdr Desktop is open. Otherwise, open Herdr and select `my-main` in the layout picker (`Ctrl+Shift+L`).

By default the installer preserves any existing Claude Code status line alongside the quota collector. For Antigravity CLI, it enables `statusLine` collection while keeping the built-in status line (`stack_with_default: true`) and rendering active model, reasoning effort, execution mode/sandbox state, context window usage, and Git branch below it (or wrapping an existing custom status line command), and fills in unset recommended defaults (`$schema`, `agentMode: "auto"`, `enableTerminalSandbox: true`, `effort: "medium"`, `useG1Credits: true`).

## Multi-context UI & alerts (`windows-wsl` profile)

Contexts are defined as an extensible list in `herdr/profiles/windows-wsl/app/mods/context-bar/mod.json` (default: **`Home`** for local Windows + **`Work`** for WSL), and any additional Herdr machines you add automatically appear too:

- **Edit name & color in the UI**: Right-click or double-click any tab (`All`, `Home`, `Work`, ...) in the top switcher to rename it or change its accent color (saved in `localStorage`; leave name blank to restore the default).
- **Add contexts in the UI**: Click **`+`** on the right of the switcher to add a new context bound to a local or remote/WSL machine (with custom name & color, and a `Remove` button when editing custom contexts).
- **Shortcuts**:
  - `Alt+W`: Cycle through contexts
  - `Alt+Shift+A`: Switch to `All`
  - `Alt+Shift+1` / `2` / `3`: Jump directly to context 1 / 2 / 3 (`Alt+Shift+I` / `Alt+Shift+W` kept as aliases for 1 / 2)
  - `Ctrl+Shift+M`: Open a new space on the active (or first ready) remote/WSL context
- **Cross-context alerts**: Blocked (`Needs you`) and cross-context finished (`Done`) agents appear as count pills on their context tab, as compact rows above the sidebar list, as clickable pills in the bottom `context-status` bar, and via `my-toast` (plus a Windows desktop toast when Herdr is unfocused).

## Usage cards & provider picker

1. Open `my-main` and look immediately above Settings for the usage cards. Each shows the plan and percentage **used** for the 5-hour and weekly windows reported by the provider.
2. Click the **`⚙`** button on the right of the usage header to toggle which providers (`Codex`, `Claude`, `Antigravity`) are shown and polled.
   - In the `default` profile (macOS / Linux / standard Windows), the menu controls your single local environment.
   - In the `windows-wsl` profile, you can toggle `Indiv · Win` and `Work · WSL` independently (default `indiv: ["codex", "claude", "antigravity"]`, `work: ["claude"]`) and peek between `Win` / `WSL` tabs at any time.
   - Selections persist in `localStorage` and can be reset via `Reset to defaults` (which restores `mod.json`'s `settings.providers`).
3. Refresh cadence: Codex refreshes every 60 seconds via `account/rateLimits/read`; Claude Code and Antigravity CLI update within 10 seconds of a response. Expired windows show `No data` until a fresh reading arrives. Amber begins at 75% used and red begins at 90%.

## Lazy Desktop session recovery

The installer merges SessionStart and SessionEnd hooks into Claude Code settings and Codex hooks, merges `revive` SessionStart and Stop hooks into Antigravity CLI's global `hooks.json`, and configures the Desktop's Codex menu launcher with `--no-daemon --enable hooks`. After a reboot or lost core, `my-main` resumes recorded conversations only in the selected space, one at a time, deferring remaining tabs when you switch spaces. Before sending any resume command, the restore helper checks the shell's live child processes so it never types a resume command into an agent that is already starting or running.

With `-Profile windows-wsl`, `Setup-Wsl.ps1` also installs a Python 3 lazy-restore engine (`~/.config/herdr-wsl-revive/revive-wsl.py`) and merges `SessionStart`/`SessionEnd` hooks into WSL `~/.claude/settings.json` and `~/.codex/hooks.json` (preserving existing hooks) so WSL spaces recover lazily on space selection too.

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

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods) with its upstream license and notices preserved.
