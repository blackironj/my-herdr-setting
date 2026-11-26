# Herdr settings

- Make changes under `herdr/`. Treat these files as the source for installed settings.
- `herdr/app/layouts/my-main.json` owns the sidebar layout. Keep `agent-quota` immediately above `sidebar-footer`.
- `herdr/app/mods/agent-quota/` owns the usage UI and collectors. Follow the shipped Herdr Desktop mod guide in the local app home for runtime APIs.
- Keep the Codex lookup on `account/rateLimits/read` and the Claude collector on the official status-line payload. Show percentage used and handle missing windows separately from zero usage.
- Keep installers and collectors compatible with PowerShell 7 on Windows and Linux. Keep Claude's existing status line when the installer is run without `-WithoutClaudeHud`.
- Leave generated mod typings, authentication files, running session state, quota snapshots, and backups out of Git. Preserve bundled licenses when updating Better Sidebar.
- Verify the installer using isolated configuration roots when changing paths or settings. For UI changes, run `herdr-app check <mod-folder>` and inspect the live sidebar. Validate template arguments with `hc templates` when changing template commands.
