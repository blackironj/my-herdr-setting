# my-herdr-setting

Cross-platform Herdr Desktop settings for **Windows**, **macOS**, and **Linux** using one universal layout and mod set that automatically adapts between single-machine and multi-machine (WSL / SSH) setups.

## Repository layout

```text
herdr/
├── Install.ps1                         # Windows installer (optional -WithWsl)
├── install.sh                          # macOS / Linux installer (POSIX sh + Node.js, no pwsh)
├── merge-settings.mjs                  # Both installers: merge app/settings.json into the installed one
├── app/                                # Single cross-platform Desktop configuration
│   ├── layouts/my-main.json            # Modern Herdr Sheet layout (adapts to 1 or N machines)
│   ├── keys.json                       # Shared keybindings
│   ├── settings.json                   # Default fonts & appearance (merged, never replaced)
│   └── mods/
│       ├── agent-quota/                # Codex / Claude / Antigravity / OpenCode usage cards (with ⚙ picker)
│       ├── better-sidebar/             # Spaces + Agents + Git/PR status (+ multi-machine filter)
│       ├── context-bar/                # Auto-hides at 0px with 1 machine; shows Local + remote tabs with 2+
│       ├── context-status/             # Bottom status bar (env pill when multi-machine, branch, alerts)
│       ├── desk/                       # Right-hand column where agents ask and you answer (cards on disk)
│       ├── lazy-restore/               # Lazy per-space session recovery (local + remote dispatch)
│       └── my-toast/                   # Notification toasts (+ Windows desktop toast via toast.ps1)
├── desk/desk.ps1                       # Agent-side helper: post a desk card, read its answer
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

Install [Herdr Desktop](https://herdr.dev/download/) and Node.js 20 or later. On Windows, also install [PowerShell 7 (`pwsh`)](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell) and make `node` and `pwsh` available on Herdr's PATH. On macOS and Linux, `node` only needs to be on the PATH of the shell that runs `install.sh`, because the installer records its absolute path. Sign in to the CLIs you use (Codex CLI, Claude Code, Antigravity CLI, and optionally OpenCode CLI).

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

1. Open `my-main` and look immediately above Settings for the usage rows. All providers start as one-line rows (`5h` / `W` percentages; OpenCode also shows `M` and hover shows reset times). Click a row to expand it in place into a full card with plan, progress bars, and reset times for its windows; click the expanded card again to collapse it (only one stays expanded at a time). The block resizes with the content: `140px` with all four local rows collapsed and ~`184px` with one expanded.
2. Reorder providers by dragging the grip to the left of a provider icon (or any part of its row/expanded card) in the sidebar; an accent line marks the drop position. Click the **`⚙`** button on the right of the usage header to toggle which providers (`Codex`, `Claude`, `Antigravity`, `OpenCode`) are shown and polled per environment (defaults: `local: ["codex", "claude", "antigravity", "opencode"]`, remote machines: `["claude"]`).
   - Selections and order persist in `localStorage` and can be reset via `Reset to defaults`.
3. Refresh cadence: Codex refreshes every 60 seconds via `account/rateLimits/read`; OpenCode refreshes every 60 seconds via the local OpenCode CLI (`opencode api get /api/experimental/usage/limits`), showing its `Go` 5-hour, Weekly, and Monthly meters as three columns in the expanded card; Claude Code and Antigravity CLI update within 10 seconds of a response. Expired or missing windows show `No data` (or `—` in compact rows) until a fresh reading arrives. Amber begins at 75% used and red begins at 90%.

## Desk: agents ask, you answer in place

`my-main` has a `desk` column at the right end of the sheet. It stays at `0px` while nothing waits and opens (to your last width, 440px at first) when an agent posts a card. Drag its left edge to resize it. Cards from the focused space's project (matched by space name) come first, then newest first; each card is labelled with its project. Answered cards leave the list.

- **Judgment card**: title, Markdown body, numbered questions, pictures with captions, an optional `▶` that starts `play.argv` detached in `play.cwd` (it only reports whether it started), a text box and `보내기`.
- **Pick card** (has `options`): picture tiles; click a tile to select it (with `multi`, toggle several). `보내기` is enabled once something is chosen; the note is optional.
- **Large view**: click a card picture, or the `⤢` button in a tile's corner, to see it fitted to the window. Click it or press Esc to close.
- **Sending** writes `~/.herdr-desk/answers/<id>.json` and runs `hc send <from> "desk: <id> answered; <answer path>"`. If that send fails, the answer stays written and the card stays as `전달 안 됨` with `다시 알리기` and `닫기`.

Cards live in `~/.herdr-desk/cards/<id>.json` (paths absolute):

```json
{
  "id": "20261211-153012-ab12cd",
  "project": "shardline",
  "from": "t167",
  "title": "Emitter opening: keep it?",
  "body": "Markdown, optional",
  "questions": ["Is the light column too bright?"],
  "play": { "label": "Run build", "argv": ["cmd", "/c", "run.bat"], "cwd": "C:/game" },
  "images": [{ "path": "D:/media/before-after.png", "caption": "before | after" }],
  "options": [{ "id": "a", "label": "Grid", "image": "D:/media/grid.png" }],
  "multi": false,
  "created": "2026-12-11T06:30:12.000Z"
}
```

`project`, `from`, `title` and `created` are required; the file name must be `<id>.json`. With `options` it is a pick card, without it a judgment card. An answer is `{ "id", "choice"?: [option ids], "text", "answered_at" }`.

Agents post and read cards with the helper (PowerShell 7) from this repository:

```powershell
pwsh -NoProfile -File <repo>/herdr/desk/desk.ps1 post ./card.json   # prints the card path
pwsh -NoProfile -File <repo>/herdr/desk/desk.ps1 answer <id>        # prints the answer JSON, or nothing yet
```

`post` refuses a card the desk would drop: every text field and every `questions`, `play.argv`, option `id` and `label` entry must be a non-empty string (so `cmd /c start "" file` is refused; give `start` a title such as `"play"`), `body`, `play.label` and captions may be left out but not empty, `play.cwd` and picture paths must be absolute (`C:/…`, `/…` or `\\server\…`), pictures must exist, and option ids must be unique. It fills `id` when missing, `from` from `$env:HC_TERMINAL_ID` and `created` when missing, and refuses an id that already exists. The column watches `cards/` (and checks every 5 seconds while the folder does not exist yet). Herdr mods can only draw pictures from inside the Herdr app home, so the mod copies each card's pictures to `data/desk/images/<id>/` there (with `pwsh`) and deletes the copies once the card is answered.

## Lazy Desktop session recovery

The installer merges `SessionStart` and `SessionEnd` hooks into Claude Code settings and Codex hooks, merges `revive` `SessionStart` and `Stop` hooks into Antigravity CLI's global `hooks.json`, configures the Desktop's Codex menu launcher with `--no-daemon --enable hooks`, and adds the `herdr.lazy-restore` OpenCode TUI plugin to OpenCode's `cli.json`. The OpenCode plugin records the active session on its terminal and clears it on a normal `/exit`; `lazy-restore` reopens it with `opencode --session <id>` in its recorded folder. After a reboot or lost core, `my-main` resumes recorded conversations only in the selected space (prioritizing the focused pane first, one at a time, deferring remaining tabs when you switch spaces, and skipping helper spawns completely when all recorded agents in the space are already running). Before sending any resume command, the restore helper checks the shell's live child processes so it never types a resume command into an agent that is already starting or running. If the shell holds unsent input for 10 seconds, or you start another agent there yourself, recovery stops and shows `Retry`. Each space restores independently, so a slow or failed recovery does not hold up another space.

With `-WithWsl`, `Setup-Wsl.ps1` deploys `~/.config/herdr-wsl-revive/revive-wsl.py` and runs `configure-wsl.py` to merge `SessionStart`/`SessionEnd` hooks into WSL `~/.claude/settings.json` and `~/.codex/hooks.json` (preserving existing hooks) using the same `revive.*` label schema as the local Revive engine.

Recovery on the local host uses a pinned [Revive engine](https://github.com/dmazlum/herdr-revive), with provenance and local changes documented under `herdr/app/mods/lazy-restore/vendor/UPSTREAM.md`.

## Paths and backups

| Component | Windows default | macOS / Linux default | Override |
| --- | --- | --- | --- |
| Herdr Desktop | `%USERPROFILE%/.config/herdr-app` | `~/.config/herdr-app` | `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app` |
| Claude Code settings | `%USERPROFILE%/.claude/settings.json` | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |
| Antigravity CLI settings | `%USERPROFILE%/.gemini/antigravity-cli/settings.json` | `~/.gemini/antigravity-cli/settings.json` | `$ANTIGRAVITY_CONFIG_DIR/settings.json` |
| Antigravity CLI hooks | `%USERPROFILE%/.gemini/config/hooks.json` | `~/.gemini/config/hooks.json` | `$ANTIGRAVITY_HOOKS_DIR/hooks.json` |
| OpenCode CLI config | `%USERPROFILE%/.config/opencode/cli.json` | `~/.config/opencode/cli.json` | `$OPENCODE_CONFIG_DIR/cli.json`, then `$XDG_CONFIG_HOME/opencode/cli.json` |

The installer merges `herdr/app/settings.json` into the Desktop's `settings.json`: the repository's keys win, nested objects merge key by key, and keys only in the installed file (a font picked in Settings, layout choices) stay. `keys.json` and the other files under `herdr/app/` replace their installed copies. The installer backs up replaced files under `backups/my-setting-*` inside the Herdr app home. Credentials, machine connections, live sessions, and quota snapshots stay local.

## Tests

```sh
node --test herdr/tests/agent-quota.test.mjs herdr/tests/app-settings.test.mjs herdr/tests/desk.test.mjs herdr/tests/wsl-context.test.mjs herdr/tests/lazy-restore.test.mjs
```

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods) with its upstream license, notices, and local modifications documented in `herdr/app/mods/better-sidebar/UPSTREAM.md`.
