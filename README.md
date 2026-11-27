# my-herdr-setting

Herdr Desktop settings for Windows and Linux, plus Herdr TUI settings for Linux and macOS. The Desktop `my-main` layout uses Better Sidebar and places Codex and Claude subscription usage cards directly above Settings.

## Install Herdr Desktop settings

Install [Herdr Desktop](https://herdr.dev/download/) and [PowerShell 7](https://learn.microsoft.com/en-us/powershell/scripting/install/installing-powershell). Sign in to Codex CLI and Claude Code on the machine running Herdr. Run the commands below from the repository root.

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
command -v codex
command -v claude
sh ./herdr/install.sh
```

If a tool is installed in a user directory such as `~/.local/bin`, add that directory to PATH before starting Herdr. If Herdr is already open with an older PATH, reopen it from a shell where the commands above resolve.

The shell installer checks for PowerShell 7 and runs the shared `Install.ps1`. It accepts the same options. For example, use `sh ./herdr/install.sh -WithoutClaudeHud` to use only the quota collector as Claude Code's status line. The script installs this repository's settings into an existing Herdr Desktop installation.

### Open the layout

The installer copies the layout, keybindings, app settings, and mods. It selects `my-main` if the desktop window is open. Otherwise, open Herdr and select `my-main` in the layout picker.

By default the installer preserves the existing Claude Code status line and runs the quota collector alongside it. Add `-WithoutClaudeHud` to the install command to use only the quota collector. Open a new Claude Code session and send a normal prompt to populate the Claude card.

## Paths and backups

| Component | Windows default | Linux default | Override |
| --- | --- | --- | --- |
| Herdr Desktop | `%USERPROFILE%/.config/herdr-app` | `~/.config/herdr-app` | `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app` |
| Claude Code settings | `%USERPROFILE%/.claude/settings.json` | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |

The installer backs up files it replaces under `backups/my-setting-*` inside the Herdr app home. To restore a previous file, copy its counterpart under `app/` or `claude/` from that backup to the corresponding configuration root. Credentials, machine connections, live sessions, and quota snapshots stay local.

## Check the usage cards

1. Open `my-main` and look above Settings for both cards. Each shows the plan and the percentage **used** for the 5-hour and weekly windows reported by the provider. A window omitted by the provider is hidden, and a single window fills the card width.
2. Wait up to one minute for a Codex refresh. The collector reads account limits from the local Codex App Server.
3. After a Claude Code response, allow up to 10 seconds for Herdr to read the local snapshot. A reported window whose reset time has passed shows `No data` until a fresh reading arrives.
4. Each usage bar shows the time until its window resets. The countdown updates with the card every 10 seconds. Amber begins at 75% used and red begins at 90%.

Both refresh paths read usage data without sending a model prompt. If the cards do not load, run `herdr-app status` and check that the running desktop inherited the PATH described above.

## Install Herdr TUI settings

`herdr/tui/` holds settings for the terminal `herdr` on Linux and macOS. It needs `python3`, plus `git` and an authenticated `gh` for PR status. Install it from the repository root:

```sh
./herdr/tui/install.sh
```

The TUI installer copies `config.toml` to `$HERDR_CONFIG_PATH`, or `${XDG_CONFIG_HOME:-~/.config}/herdr/config.toml`, and copies the plugins to `${XDG_CONFIG_HOME:-~/.config}/herdr/my-setting-plugins/` and links them. Replaced files are backed up under `${XDG_CONFIG_HOME:-~/.config}/herdr/backups/my-setting-*`. If a server is running, the installer reloads its config.

- **Lazy restore.** Automatic agent resume is off. After a server restart, the plugin resumes Claude Code and Codex panes in the focused space, then resumes each other space the first time you focus it. Panes that you started after the restart are left alone.
- **PR status.** Each space shows the GitHub pull request for its active tab's branch, such as `Ready #12` or `Checks failed #12`, after `branch` and `git_status`. Every space is checked at server startup; a focused space is rechecked at most once per minute.

Check the plugins with `herdr plugin list` and `herdr plugin log list --plugin my-setting.lazy-restore`. Plugin state lives under `${XDG_STATE_HOME:-~/.local/state}/herdr/plugins/`.

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods). The mod includes its upstream license and notices.
