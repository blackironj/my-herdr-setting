# my-herdr-setting

Herdr Desktop settings for Windows and Linux. The `my-main` layout uses Better Sidebar and places Codex and Claude subscription usage cards directly above Settings.

## Install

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
pwsh -NoProfile -File ./herdr/Install.ps1
```

If a tool is installed in a user directory such as `~/.local/bin`, add that directory to PATH before starting Herdr. If Herdr is already open with an older PATH, reopen it from a shell where the commands above resolve.

### Open the layout

The installer copies the layout, keybindings, app settings, mods, and hc templates. It selects `my-main` if the desktop window is open. Otherwise, open Herdr and select `my-main` in the layout picker.

By default the installer preserves the existing Claude Code status line and runs the quota collector alongside it. Add `-WithoutClaudeHud` to the install command to use only the quota collector. Open a new Claude Code session and send a normal prompt to populate the Claude card.

The Alice Dive hc templates require that project and its agent definitions. Some template instructions refer to that project's media library.

## Paths and backups

| Component | Windows default | Linux default | Override |
| --- | --- | --- | --- |
| Herdr Desktop | `%USERPROFILE%/.config/herdr-app` | `~/.config/herdr-app` | `HERDR_APP_HOME`, then `$XDG_CONFIG_HOME/herdr-app` |
| herdr-core | `%APPDATA%/herdr-core` | `~/.config/herdr-core` | `$XDG_CONFIG_HOME/herdr-core` |
| Claude Code settings | `%USERPROFILE%/.claude/settings.json` | `~/.claude/settings.json` | `$CLAUDE_CONFIG_DIR/settings.json` |

The installer backs up files it replaces under `backups/my-setting-*` inside the Herdr app home. To restore a previous file, copy its counterpart under `app/`, `core/`, or `claude/` from that backup to the corresponding configuration root. Credentials, machine connections, live sessions, and quota snapshots stay local.

## Check the usage cards

1. Open `my-main` and look above Settings for both cards. Each shows the plan and the percentage **used** for the 5-hour and weekly windows reported by the provider. A window omitted by the provider is hidden, and a single window fills the card width.
2. Wait up to one minute for a Codex refresh. The collector reads account limits from the local Codex App Server.
3. After a Claude Code response, allow up to 10 seconds for Herdr to read the local snapshot. A reported window whose reset time has passed shows `No data` until a fresh reading arrives.
4. Each usage bar shows the time until its window resets. The countdown updates with the card every 10 seconds. Amber begins at 75% used and red begins at 90%.

Both refresh paths read usage data without sending a model prompt. If the cards do not load, run `herdr-app status` and check that the running desktop inherited the PATH described above.

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods). The mod includes its upstream license and notices.
