# my-herdr-setting

Herdr Desktop settings for Windows and Linux, plus Herdr TUI settings for Linux and macOS. The Desktop `my-main` layout uses Better Sidebar and places Codex, Claude, and Antigravity subscription usage cards directly above Settings.

## Install Herdr Desktop settings

Install [Herdr Desktop](https://herdr.dev/download/), [PowerShell 7](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell), and Node.js 20 or later. Make `node` and `pwsh` available to Herdr. Sign in to Codex CLI, Claude Code, and Antigravity CLI on the machine running Herdr. Run the commands below from the repository root.

### Windows

Make `pwsh.exe` available on PATH, then run:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/Install.ps1
```

### Linux

Install PowerShell 7 using the instructions for your Linux distribution. Check that Herdr can inherit the tools from your shell:

```sh
command -v herdr-app
command -v pwsh
command -v node
command -v codex
command -v claude
command -v agy
sh ./herdr/install.sh
```

If a tool is installed in a user directory such as `~/.local/bin`, add that directory to PATH before starting Herdr. If Herdr is already open with an older PATH, reopen it from a shell where the commands above resolve.

The shell installer checks for PowerShell 7 and Node.js, then runs the shared `Install.ps1`. It accepts the same options. For example, use `sh ./herdr/install.sh -WithoutClaudeHud` to use only the quota collector as Claude Code's status line. The script installs this repository's settings into an existing Herdr Desktop installation.

### Open the layout

The installer copies the layout, keybindings, app settings, and mods. It selects `my-main` if the desktop window is open. Otherwise, open Herdr and select `my-main` in the layout picker.

By default the installer preserves the existing Claude Code status line and runs the quota collector alongside it. Add `-WithoutClaudeHud` to the install command to use only the quota collector. For Antigravity CLI, the installer enables `statusLine` collection while keeping the built-in status line (`stack_with_default: true`) and rendering active model, reasoning effort, execution mode/sandbox state, context window usage, and Git branch directly below it (or wrapping an existing custom status line command if one is already configured). It also fills in recommended Antigravity CLI defaults (`$schema`, `agentMode: "auto"`, `enableTerminalSandbox: true`, `effort: "medium"`, `useG1Credits: true`) when those keys are not already set. Open a new Claude Code or Antigravity CLI session and send a normal prompt to populate its usage card.

## Lazy Desktop session recovery

The installer merges SessionStart and SessionEnd hooks into Claude Code settings and Codex hooks, merges `revive` SessionStart and Stop hooks into Antigravity CLI's global `hooks.json`, and configures the Desktop's Codex menu launcher with `--no-daemon --enable hooks`. Review the two new Codex lifecycle hooks on the first launch and trust them to enable recording. Hooks remember the exact conversation on each local terminal as `revive.*` labels in herdr-core. Codex and Antigravity record a conversation after its first message.

After a reboot or lost core, `my-main` resumes recorded Claude Code, Codex, and Antigravity CLI conversations only in the selected space, one at a time. Selecting another space defers the remaining queue. Running sessions are left in place. A normal agent exit under a surviving shell clears its record. The mod shows recovery progress or a Retry button above the usage cards when needed. Reopening the Desktop while its agents are still running reconnects to them.

Start new Codex sessions through the Desktop menu or use `codex --no-daemon --enable hooks` in its terminal. Shared-daemon sessions and sessions started before installation may have no terminal-specific record. Remote machines are outside this Desktop module's scope. Recovery opens the saved conversation and waits for input.

Recovery uses a pinned [Revive engine](https://github.com/dmazlum/herdr-revive), with provenance and local changes documented under `herdr/app/mods/lazy-restore/vendor/UPSTREAM.md`. Its shell startup auto-resume and upstream dialog are unused. Per-process recovery claims under the Herdr app home's `data/lazy-restore/` prevent duplicate attempts across windows.

Run `node --test herdr/tests/lazy-restore.test.mjs` for session identity, space selection, exit handling, and hook preservation checks. Windows recording and controlled resume have been exercised. Full reboot recovery and the Linux Desktop GUI still require testing on their target systems.

## Paths and backups

| Component | Windows default | Linux default | Override |
| --- | --- | --- | --- |
| Herdr Desktop | `%USERPROFILE%/.config/herdr-app` | `~/.config/herdr-app` | `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app` |
| Claude Code settings | `%USERPROFILE%/.claude/settings.json` | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |
| Antigravity CLI settings | `%USERPROFILE%/.gemini/antigravity-cli/settings.json` | `~/.gemini/antigravity-cli/settings.json` | `$ANTIGRAVITY_CONFIG_DIR/settings.json` |
| Antigravity CLI hooks | `%USERPROFILE%/.gemini/config/hooks.json` | `~/.gemini/config/hooks.json` | `$ANTIGRAVITY_HOOKS_DIR/hooks.json` |

The installer backs up files it replaces under `backups/my-setting-*` inside the Herdr app home. To restore a previous file, copy its counterpart under `app/`, `claude/`, or `antigravity/` from that backup to the corresponding configuration root. Credentials, machine connections, live sessions, and quota snapshots stay local.

## Check the usage cards

1. Open `my-main` and look above Settings for the Codex, Claude, and Antigravity cards. Each shows the plan and the percentage **used** for the 5-hour and weekly windows reported by the provider. A window omitted by the provider is hidden, and a single window fills the card width.
2. Wait up to one minute for a Codex refresh. The collector reads account limits from the local Codex App Server.
3. After a Claude Code or Antigravity CLI response, allow up to 10 seconds for Herdr to read the local snapshot. A reported window whose reset time has passed shows `No data` until a fresh reading arrives.
4. Each usage bar shows the time until its window resets. The countdown updates with the card every 10 seconds. Amber begins at 75% used and red begins at 90%.

All three refresh paths read usage data without sending a model prompt. If the cards do not load, run `herdr-app status` and check that the running desktop inherited the PATH described above.

## Install Herdr TUI settings

`herdr/tui/` holds settings for the terminal `herdr` on Linux and macOS. It needs `python3`. Install it from the repository root:

```sh
./herdr/tui/install.sh
```

The TUI installer copies `config.toml` to `$HERDR_CONFIG_PATH`, or `${XDG_CONFIG_HOME:-~/.config}/herdr/config.toml`, and copies the lazy-restore plugin to `${XDG_CONFIG_HOME:-~/.config}/herdr/my-setting-plugins/` and links it. Replaced files are backed up under `${XDG_CONFIG_HOME:-~/.config}/herdr/backups/my-setting-*`. If a server is running, the installer reloads its config.

Automatic agent resume is off. After a server restart, the plugin resumes Claude Code and Codex panes in the focused space, then resumes each other space the first time you focus it. Panes that you started after the restart are left alone.

Check the plugin with `herdr plugin list` and `herdr plugin log list --plugin my-setting.lazy-restore`. Plugin state lives under `${XDG_STATE_HOME:-~/.local/state}/herdr/plugins/`.

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods). The mod includes its upstream license and notices.
