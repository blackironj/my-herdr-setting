# Herdr settings

## Repository structure

- `herdr/app/` is the single cross-platform configuration for Herdr Desktop (Windows, macOS, Linux). All mods (`agent-quota`, `better-sidebar`, `context-bar`, `context-status`, `desk`, `lazy-restore`, `my-toast`) live here and automatically adapt to the number of connected machines: with 0 remote machines, `context-bar` stays hidden at `0px` and the rest operate in clean single-machine mode; with 1+ remote machines, multi-machine tabs and cross-environment alerts activate automatically.
- `herdr/wsl/` contains optional Windows WSL 2 provisioning (`Setup-Wsl.ps1` and zero-dependency Python 3 scripts: `claude-statusline.py`, `codex-quota.py`, `revive-wsl.py`, `configure-wsl.py`), invoked via `Install.ps1 -WithWsl` or standalone.
- Treat `herdr/` as the source for installed settings. Edit it before applying changes to a running Herdr instance.

## Source and behavior

- `herdr/app/layouts/my-main.json` owns the sidebar and workspace layout. Keep `agent-quota` immediately above `sidebar-footer` and `context-bar` starting at `0px` (resized dynamically to `36px` only when remote machines exist).
- `herdr/app/mods/agent-quota/` owns the usage UI and local collectors. Consult the guide shipped with the installed Herdr Desktop for mod APIs. In single-machine mode, hide remote tabs/collectors; in multi-machine mode, follow `shared("my.contexts")` and respect user-selected providers (`localStorage` + `mod.json` `settings.providers`).
- Fetch Codex quota through `account/rateLimits/read` and collect Claude and Antigravity quota from their official status-line payloads. Distinguish missing or expired windows from 0% used.
- Keep `herdr/Install.ps1` and host collectors compatible with PowerShell 7 on Windows, macOS, and Linux. Respect the configuration roots in `README.md`. Preserve the existing Claude status line unless the installer receives `-WithoutClaudeHud`, preserve Antigravity's built-in or custom status line, and only fill in unset recommended Antigravity CLI defaults.
- `herdr/install.sh` is the macOS/Linux Desktop entry point. Keep its dependency check and argument forwarding aligned with `herdr/Install.ps1`. The host collectors also require `pwsh` on the Desktop process PATH.
- `herdr/wsl/Setup-Wsl.ps1` installs Linux `hc` (`herdr-core`) inside WSL if missing, registers `hc machine add --via`, streams the Python 3 stdlib scripts (`claude-statusline.py`, `codex-quota.py` under `~/.config/herdr-wsl-quota/`, and `revive-wsl.py`, `configure-wsl.py` under `~/.config/herdr-wsl-revive/`) over `stdin` (avoiding Windows's 32,767-char command-line limit), and runs `configure-wsl.py` to wrap WSL `~/.claude/settings.json` `statusLine` and merge Claude/Codex `SessionStart`/`SessionEnd` revive hooks idempotently. Keep WSL scripts free of `pwsh` and `fnm`/`node` dependencies.
- `herdr/app/mods/lazy-restore/` records exact local session identities for Claude Code, Codex, and Antigravity CLI through pinned Revive hooks and restores only the selected space (focused pane first, fast-skipping when all recorded agents are already running). Keep the shell startup auto-resume disabled. Keep `herdr/wsl/revive-wsl.py` aligned with `vendor/lib/core.js`'s `revive.*` label schema (`revive.shell`, `revive.since`, `revive.resumed` epoch ms). Preserve upstream licenses and document vendor modifications in `vendor/UPSTREAM.md` and `better-sidebar/UPSTREAM.md`. Codex launches and resumes must use `--no-daemon --enable hooks` so hooks belong to the correct terminal.
- `herdr/app/mods/desk/` shows agent cards from `~/.herdr-desk/cards/` in the `desk` block at the right end of `sheet` (`0px` while nothing waits). `image()` only loads paths inside the app home, so `cache.ps1` copies card pictures to `data/desk/images/<id>/`. Keep the card and answer format in sync with `herdr/desk/desk.ps1` and `README.md`.
- `herdr/app/mods/my-toast/toast.ps1` runs under Windows PowerShell 5.1 (`powershell.exe`) with explicit `-Title`/`-Body` named arguments because WinRT `ContentType = WindowsRuntime` was removed in `.NET 5+`/`pwsh`.
- Keep generated mod typings, authentication files, session state, quota snapshots, and backups out of Git. Preserve bundled licenses when updating Better Sidebar.

## Verification

- For installer and collector changes, use isolated configuration roots. Verify universal `Install.ps1`, repeat the install to verify idempotence, and verify backup and Claude/Antigravity status-line handling with fixtures. Use paths containing spaces in fixtures.
- For the Desktop shell entry point (`herdr/install.sh`), check shell syntax, the missing-PowerShell message, argument forwarding, and execution from another working directory.
- For layout or UI changes, run `herdr-app check <mod-folder>`, then inspect `my-main` in the running desktop (`herdr-app shot`). Verify the Settings placement, configured providers, and a missing quota window.
- For session recovery changes, run `node --test herdr/tests/lazy-restore.test.mjs`. Verify separate conversations in one folder, deferral when space changes, a busy terminal, duplicate recovery requests, and normal exit under a surviving shell. Exercise recovery in test terminals without restarting a shared core.
- Report installer and fixture checks separately from live desktop and signed-in provider verification. Keep `README.md` commands and refresh intervals in sync with the code.
