# Better Sidebar

Source: https://github.com/munza/herdr-mods (`better-sidebar`)

Bundled licenses (`LICENSE`, `LICENSE-Lucide.txt`, `NOTICE`) are preserved verbatim.

## Local modifications

- Added `views/context.js` to read optional `shared("my.contexts")` / `shared("my.context")` state published by `context-bar`. When no contexts are published (standard `default` profile), all helpers remain inert.
- Updated `views/spaces.js` and `views/agents.js` to filter spaces/agents by the selected context, show cross-context alert pills, and switch context when jumping to an agent in another environment.
