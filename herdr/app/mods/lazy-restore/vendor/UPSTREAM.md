# Revive engine

Source https://github.com/dmazlum/herdr-revive

Pinned commit b88c111988d1504ddae96eb52da20223317e1e44, MIT licensed.

The engine and its runtime modules are vendored for session recording, process ownership checks, and resume command construction. The upstream dialog, shell startup blocks, installation, and update checks are unused. Local changes expose `shellSince` in `revive.mjs` list output so the lazy coordinator can distinguish process incarnations, including reused PIDs. Changes in `lib/core.js` add `--no-daemon --enable hooks` to Codex resume commands and settle Codex's ambiguous SessionEnd reason against the surviving shell before retaining a record.
