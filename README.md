# my-herdr-setting

Personal Herdr Desktop settings for Windows and Linux. The `my-main` layout includes Better Sidebar and places Codex and Claude subscription usage cards directly above Settings.

## Install

Install [Herdr Desktop](https://herdr.dev/download/) and PowerShell 7. Make `pwsh` available on the Herdr process PATH. Sign in to the Codex CLI and Claude Code on the machine that runs Herdr.

From the repository root on Windows:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File ./herdr/Install.ps1 -WithoutClaudeHud
```

From the repository root on Linux:

```sh
pwsh -NoProfile -File ./herdr/Install.ps1 -WithoutClaudeHud
```

The installer copies settings and keys, the `my-main` layout, both mods, and the hc templates. It backs up changed files under `backups/my-setting-*` in the Herdr app home. Open Herdr and select `my-main` if the window was closed during installation. The Alice Dive templates require that project and its agent definitions. Their instructions also refer to the project's media library.

Without `-WithoutClaudeHud`, the installer chains the existing Claude Code status-line command. With the switch, Claude Code runs only the quota collector. Claude HUD can be uninstalled separately. Open a new Claude Code session and send a normal prompt to populate its quota card.

## Usage cards

- **Codex** refreshes once a minute through its local App Server quota method. The lookup does not send a model prompt.
- **Claude** saves the provider's status-line quota after a response. Herdr refreshes the local snapshot every 10 seconds. The refresh does not call a model.
- Each card displays the plan and the percentage **used** in the 5-hour and weekly windows. Amber starts at 75%, and red starts at 90%. Hover to see reset times and the last update. `No data` means Claude or Codex omitted the window, or the last value has expired.

Configuration roots follow `HERDR_APP_HOME`, `XDG_CONFIG_HOME`, and `CLAUDE_CONFIG_DIR` where applicable. On Windows, hc defaults to `%APPDATA%/herdr-core`. On Linux, it defaults to `~/.config/herdr-core`. Sessions, credentials, machine connections, and quota snapshots are local.

Better Sidebar is vendored from [munza/herdr-mods](https://github.com/munza/herdr-mods). Its license and notices are included with the mod.
