Chase is a dependency-free, offline-first, local-first Pokémon TCG wishlist PWA with no accounts and a small Cloudflare Worker (`/card-image/*`).

Read [GUIDELINES.md](GUIDELINES.md) before changing frontend, browser-storage, service-worker, or Worker code, and keep it concise and up to date when modules, formats, tokens, or documented invariants change.

## Core rules

- **Data formats:** Preserve existing user data in the current storage, backup, and share formats (see [GUIDELINES.md](GUIDELINES.md)); do not add unrequested migrations or compatibility layers for retired formats.
- **PWA releases:** For each related batch of cached frontend changes, bump `CHASE_VERSION` in [js/version.js](js/version.js) once and never reuse an earlier value (not needed for docs, tests, or Worker-only changes). Never edit `.static/` directly — [scripts/prepare-assets.mjs](scripts/prepare-assets.mjs) builds it from source. New service workers must wait for existing windows to close — never call `skipWaiting()`, claim open windows, or auto-reload for an update.
- **Verification:** After code changes, run `git diff --check` and the relevant browser suites via `node scripts/check.mjs <suites>` (requires `agent-browser`; also runs `tests/*.test.mjs` and rebuilds `.static/`; use `--list` to see suites, or omit arguments for the full run). Use `node --test tests/*.test.mjs` for quick unit-only checks; docs-only changes only need link verification and `git diff --check`.

## Local dev server

At the start of development or testing, check whether port `5520` is listening. If not, start `npx wrangler dev --port 5520` in the background (Wrangler runs [scripts/prepare-assets.mjs](scripts/prepare-assets.mjs) and the `/card-image/*` fallback Worker automatically) and verify the server log reports `Ready on ...` on port `5520`. Once ready, share a clickable link to http://127.0.0.1:5520 once in the conversation (do not repeat it unless asked).
