# Herdr settings

## Source and behavior

- Treat `herdr/` as the source for installed settings. Edit it before applying changes to a running Herdr instance.
- `herdr/app/layouts/my-main.json` owns the sidebar layout. Keep `agent-quota` immediately above `sidebar-footer`.
- `herdr/app/mods/agent-quota/` owns the usage UI and collectors. Consult the guide shipped with the installed Herdr Desktop for mod APIs.
- Fetch Codex quota through `account/rateLimits/read` and collect Claude and Antigravity quota from their official status-line payloads. Distinguish missing or expired windows from 0% used.
- Keep the shared installer and collectors compatible with PowerShell 7 on Windows and Linux. Respect the configuration roots in README.md. Preserve the existing Claude status line unless the installer receives `-WithoutClaudeHud`, preserve Antigravity's built-in or custom status line, and only fill in unset recommended Antigravity CLI defaults.
- `herdr/install.sh` is the Linux Desktop entry point. Keep its dependency check and argument forwarding aligned with `herdr/Install.ps1`. The collectors also require `pwsh` on the Desktop process PATH.
- `herdr/app/mods/lazy-restore/` records exact local session identities for Claude Code, Codex, and Antigravity CLI through pinned Revive hooks and restores only the selected space. Keep the shell startup auto-resume disabled. Preserve the upstream license and document vendor modifications in `vendor/UPSTREAM.md`. Codex launches and resumes must use `--no-daemon --enable hooks` so hooks belong to the correct terminal.
- `herdr/tui/` targets the terminal `herdr` on Linux and macOS only. Its installer is `install.sh`, and its plugin is Python. Test them against a Herdr server started with a short `XDG_CONFIG_HOME` and `XDG_STATE_HOME`, with the `HERDR_*` pane variables unset so commands cannot reach the live server.
- Keep generated mod typings, authentication files, session state, quota snapshots, and backups out of Git. Preserve bundled licenses when updating Better Sidebar.

## Verification

- For installer and collector changes, use isolated configuration roots. Check default paths and overrides on each platform, repeat the install to check idempotence, and verify backup and Claude/Antigravity status-line handling with fixtures. Use paths containing spaces in fixtures.
- For the Desktop shell entry point, check shell syntax, the missing-PowerShell message, argument forwarding, and execution from another working directory. Keep its documentation distinct from the TUI installer at `herdr/tui/install.sh`.
- For layout or UI changes, run `herdr-app check <mod-folder>`, then inspect `my-main` in the running desktop. Verify the Settings placement, all providers, and a missing quota window.
- For session recovery changes, run `node --test herdr/tests/lazy-restore.test.mjs`. Verify separate conversations in one folder, deferral when space changes, a busy terminal, duplicate recovery requests, and normal exit under a surviving shell. Exercise recovery in test terminals without restarting a shared core.
- Report installer and fixture checks separately from live desktop and signed-in provider verification. Keep the README commands and refresh intervals in sync with the code.
