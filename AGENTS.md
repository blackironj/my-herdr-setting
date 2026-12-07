# Herdr settings

## Repository structure

- `herdr/app/` is the shared cross-platform base for Herdr Desktop (Windows, macOS, Linux). Mods in `herdr/app/mods/` (`better-sidebar`, `agent-quota`, `lazy-restore`) remain inert toward multi-context/remote features when no contexts or remote machines are present.
- `herdr/profiles/windows-wsl/` is the Windows + WSL 2 overlay: `overlay.json` (declarative patches for `keys.json` and `layouts/my-main.json` applied by `Install.ps1`), `app/mods/` (`context-bar`, `context-status`, `my-toast` + `toast.ps1`, multi-context `agent-quota/mod.json`), `wsl/` (zero-dependency Python 3 scripts: `claude-statusline.py`, `codex-quota.py`, `revive-wsl.py`, `configure-wsl.py`), and `Setup-Wsl.ps1`.
- Treat `herdr/` as the source for installed settings. Edit it before applying changes to a running Herdr instance.

## Source and behavior

- `herdr/app/layouts/my-main.json` owns the base sidebar layout, and `herdr/profiles/windows-wsl/overlay.json` patches `toast`, `context-bar`, and `context-status` onto it. Keep `agent-quota` immediately above `sidebar-footer`.
- `herdr/app/mods/agent-quota/` owns the usage UI and local collectors. Consult the guide shipped with the installed Herdr Desktop for mod APIs. In standard mode (macOS/Linux/default Windows), hide remote/context UI and collectors; in `windows-wsl` mode, follow `shared("my.contexts")` (`Home · Win`, `Work · WSL`, and any additional connected machines) and respect user-selected providers (`localStorage` + `mod.json` `settings.providers`).
- Fetch Codex quota through `account/rateLimits/read` and collect Claude and Antigravity quota from their official status-line payloads. Distinguish missing or expired windows from 0% used.
- Keep `herdr/Install.ps1` and host collectors compatible with PowerShell 7 on Windows, macOS, and Linux. Respect the configuration roots in `README.md`. Preserve the existing Claude status line unless the installer receives `-WithoutClaudeHud`, preserve Antigravity's built-in or custom status line, and only fill in unset recommended Antigravity CLI defaults.
- `herdr/install.sh` is the macOS/Linux Desktop entry point. Keep its dependency check and argument forwarding aligned with `herdr/Install.ps1`. The host collectors also require `pwsh` on the Desktop process PATH.
- `herdr/profiles/windows-wsl/Setup-Wsl.ps1` installs Linux `hc` (`herdr-core`) inside WSL if missing, registers `hc machine add --via`, deploys the Python 3 stdlib scripts (`claude-statusline.py`, `codex-quota.py` under `~/.config/herdr-wsl-quota/`, and `revive-wsl.py`, `configure-wsl.py` under `~/.config/herdr-wsl-revive/`), and runs `configure-wsl.py` to wrap WSL `~/.claude/settings.json` `statusLine` and merge Claude/Codex `SessionStart`/`SessionEnd` revive hooks idempotently. Keep WSL scripts free of `pwsh` and `fnm`/`node` dependencies.
- `herdr/app/mods/lazy-restore/` records exact local session identities for Claude Code, Codex, and Antigravity CLI through pinned Revive hooks and restores only the selected space (focused pane first, fast-skipping when all recorded agents are already running). Keep the shell startup auto-resume disabled. Keep `revive-wsl.py` aligned with `vendor/lib/core.js`'s `revive.*` label schema (`revive.shell`, `revive.since`, `revive.resumed` epoch ms). Preserve upstream licenses and document vendor modifications in `vendor/UPSTREAM.md` and `better-sidebar/UPSTREAM.md`. Codex launches and resumes must use `--no-daemon --enable hooks` so hooks belong to the correct terminal.
- `herdr/profiles/windows-wsl/app/mods/my-toast/toast.ps1` runs under Windows PowerShell 5.1 (`powershell.exe`) because WinRT `ContentType = WindowsRuntime` was removed in `.NET 5+`/`pwsh`.
- Keep generated mod typings, authentication files, session state, quota snapshots, and backups out of Git. Preserve bundled licenses when updating Better Sidebar.

## Verification

- For installer and collector changes, use isolated configuration roots. Check default (`default`) and overlay (`windows-wsl -SkipWslSetup`) profiles, repeat the install to verify idempotence, and verify backup and Claude/Antigravity status-line handling with fixtures. Use paths containing spaces in fixtures.
- For the Desktop shell entry point (`herdr/install.sh`), check shell syntax, the missing-PowerShell message, argument forwarding, and execution from another working directory.
- For layout or UI changes, run `herdr-app check <mod-folder>`, then inspect `my-main` in the running desktop (`herdr-app shot`). Verify the Settings placement, configured providers, and a missing quota window.
- For session recovery changes, run `node --test herdr/tests/lazy-restore.test.mjs`. Verify separate conversations in one folder, deferral when space changes, a busy terminal, duplicate recovery requests, and normal exit under a surviving shell. Exercise recovery in test terminals without restarting a shared core.
- Report installer and fixture checks separately from live desktop and signed-in provider verification. Keep `README.md` commands, profiles, and refresh intervals in sync with the code.
