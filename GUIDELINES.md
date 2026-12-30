# Chase Engineering & UI Guidelines

Concise architecture, persistence, visual, interaction, and release invariants for developing Chase without regressing existing behavior. Read [AGENTS.md](AGENTS.md) first; the source and regression tests in `tests/` define exact behavior.

## 1. Architecture and module boundaries

Keep the frontend dependency-free, offline-capable, and built on native HTML, CSS, and ES modules. Only startup recovery and the shared version use classic scripts. Avoid circular imports between sibling modules; coordinate controllers through explicit operations on `app` in [js/app.js](js/app.js). Use status codes and typed errors (`ChaseBackup.Error`, `ChaseShare.Error`) for control flow, never display wording.

| Source | Responsibility |
| --- | --- |
| [index.html](index.html), [style.css](style.css) | Semantic shell, components, `:root` design tokens, layout, focus, and motion |
| [js/startup.js](js/startup.js) | Classic startup recovery monitor (15s timeout) and pre-paint `startup-shared` guard |
| [js/version.js](js/version.js) | Classic `CHASE_VERSION` shared by About Chase and `sw.js` shell cache |
| [js/app.js](js/app.js) | Controller wiring, serialized write queue, restore revision, feedback, and SW lifecycle |
| [js/navigation.js](js/navigation.js) | Browser history depth, sheet lifecycle, `Tab` focus trapping, and Back/Forward restore |
| [js/collection.js](js/collection.js), [js/suggestions.js](js/suggestions.js), [js/thumbnails.js](js/thumbnails.js), [js/tags.js](js/tags.js) | Saved/search/shared views, search scrim and local autocomplete, bounded artwork pipeline, Unicode/emoji hashtag parsing |
| [js/explorer.js](js/explorer.js), [js/reorder.js](js/reorder.js) | Virtualized Sets/Pokédex catalogs and history; pointer reorder gestures and animations |
| [js/viewer.js](js/viewer.js), [js/note-editor.js](js/note-editor.js) | Fullscreen artwork, prices, Card Info/actions; note drafts, tag chips, mobile keyboard lock |
| [js/transfers.js](js/transfers.js) | Menu, About, sharing snapshots, metadata refresh, backups, and direct restore hydration |
| [js/cards.js](js/cards.js), [js/pokemon.js](js/pokemon.js), [js/analytics.js](js/analytics.js) | Validated English physical TCGdex metadata/search/pricing, live Pokédex catalog, origin-scoped anonymous counters |
| [js/idb.js](js/idb.js), [js/db.js](js/db.js), [js/backup.js](js/backup.js), [js/share.js](js/share.js) | Bounded IndexedDB wrapper, saved records/images, v1 TXT backups, v1 `#share=` links, optional shared cache |
| [sw.js](sw.js), [worker.mjs](worker.mjs), [scripts/](scripts/) | Versioned offline shell, sprite cache, fixed-host `/card-image/*` proxy, build and test runner |

## 2. Persistence, concurrency, and data formats

- **Current formats only:** Preserve data in `chase-cards` v1 (`cards` + `card_images`), `chase-shared-cache` v1, `chase-cards-backup` v1, `#share=v1&cards=...`, and current internal messages. Never add migrations or compatibility fallbacks for retired formats unless explicitly requested.
- **English physical cards only:** Exclude non-English and Pocket cards across search, details, artwork, sharing, and backups. Reject path-traversal segments (`.` / `..`) and malformed IDs in `ChaseCards.validId()`.
- **Atomic writes & concurrency:** Commit writes before reporting success and apply narrow mutations in single atomic IndexedDB transactions so concurrent edits from other tabs (notes, stars, order, artwork) survive. Keep slow network fetches outside the serialized write queue (`app.run()`), and verify request/session/`restoreRevision` ownership before mutating storage or UI.
- **DOM and draft stability:** Preserve existing tiles, decoded artwork, scroll positions, and active note drafts during refreshes, filtering, and restore hydration. Failed artwork upgrades must keep any already decoded image visible.
- **Disposable cache isolation:** `chase-shared-cache` (bounded to 64 MiB / 1,500 entries, 1h metadata TTL, 48h artwork TTL, 2s timeouts) is optional and independent; its failures must never block saved cards, and a failing `chase-cards` database must never block opening a valid `#share=` link.
- **Backups & direct restore:** Validate the entire backup before prompting or replacing. Confirmed restores replace the saved collection atomically (keeping order, stars, notes, and preserving matching local metadata/artwork), then hydrate missing data in the background (reusing local cache offline and resuming automatically when online). Never hold the transfer busy lock across native file picking.
- **Image Worker safety:** [worker.mjs](worker.mjs) proxies only `GET`/`HEAD` requests to exact numeric TCGplayer CDN product JPEGs (`400x400` / `1000x1000`), requires upstream HTTP `200` with `image/jpeg`, rejects known placeholder ETags as uncached `404`s, and never forwards client headers/cookies or follows redirects (`redirect: 'manual'`).

## 3. Visual system and interaction invariants

- **Tokens & palette:** CSS owns static styling via `:root` tokens in [style.css](style.css) — single dark theme (`--color-canvas`, `--color-surface-1..4`, `--color-text-primary/secondary`, `--color-danger` reserved strictly for errors), 4px spacing scale, 12/14/16/20px Onest (+ bundled Nidoran `♀`/`♂` fallback), 16/20/24px Material Symbols Rounded (weight 500), `--radius-xs/sm/md/lg/xl/full`, `--shadow-sm/md/lg`, `--border` (`1px`), and `--z-*` layers. Keep `--color-canvas`, HTML `theme-color`/`color-scheme`, and `manifest.json` colors synchronized.
- **Focus rings:** Share one 2px outline (`--focus-ring-width`, `--focus-ring-offset`, `--color-focus-ring`) with zero layout shift: `:focus-visible` suppressed during pointer modality (`body.is-pointer-focus` + `app.focusElement()`) on buttons, links, and card tiles; `:focus` on text inputs (`#search-form`, `#card-note-field`, `#share-link`). Box/pill/input controls use inset rings; inline links and tiles use outer rings. Keep keyboard navigation and activation functional.
- **Pointer, hover, and motion:** Gate `:hover` and touch-sensitive `:active` highlights behind `@media (hover: hover)` as appropriate. Keep icon ligatures hidden until `html.icons-ready`. Disable decorative animation and spatial transitions under `prefers-reduced-motion: reduce` (using `app.prefersReducedMotion()` and cancelling running WAAPI animations on live toggle).
- **Layout & sheets:** Bottom sheets share 20px floating/header insets, `520px` max width, `680px` max height, contained body scrolling, fixed headers, and `Tab`/`Shift+Tab` focus trapping (both native `<dialog>` and custom `#viewer-sheet-layer`). Bottom action bars (`#collection-actions`, `#shared-actions`) precede `#content` in DOM order; viewer controls follow top-to-bottom, left-to-right reading order.
- **Search, offline, and viewer behavior:** Typing in Search never sends card-search requests; focusing dims/blurs the list behind `#search-scrim` and opens unified local autocomplete. Fresh online searches show card-shaped shimmer placeholders; offline searches and uncached offline explorers go directly to their inline error without flashing placeholders. Failed/offline searches retain `#search-clear` alongside `#search-retry` (`Enter` retries in place without flashing placeholders). Filtered viewer edits (unstarring or tag changes) keep the current card visible until navigating away or closing. Reordering in filtered views requires the one-time **Reorder Cards** notice and preserves the relative order of hidden cards.

## 4. HTML, CSS, and JS conventions

- **CSS ([style.css](style.css)):** Keep component sections ordered: `Foundations`, `Shared controls and patterns`, `Shell, startup recovery, and empty states`, `Search and suggestions`, `Bottom action bars`, `Card grid, tiles, and reordering`, `Bottom sheets`, `Fullscreen viewer`, `Viewer controls and marketplace prices`, `Card information and notes`, `Feedback, viewport locks, and reduced motion` (keep `@media (prefers-reduced-motion: reduce)` last). Keep zero unused custom properties, dead selectors, or redundant declarations. Editable/copyable inputs must opt back into `user-select: text` and `-webkit-touch-callout: default`.
- **HTML ([index.html](index.html)):** No inline `style` attributes. Every `<button>` has an explicit `type`. Every decorative icon span uses `class="icon notranslate" translate="no" aria-hidden="true"`. Native `<dialog>` sheets use `.open` (`showModal()`/`close()`) and never `hidden`. Placeholder `<a>` elements omit `target` and `rel` until JavaScript sets `href`. Keep `:empty` containers (`#grid`, `#explore-status`) and `textContent`-read elements free of stray whitespace.
- **JavaScript (`js/`, `scripts/`, `sw.js`, `worker.mjs`):** Follow consistent top-to-bottom layout: alphabetical ES imports (alphabetized specifiers), brief file-purpose comment, `UPPER_SNAKE_CASE` constants, DOM/state, sectioned functions (`// Section title`), grouped `// Event bindings`, compact public API object. Reuse shared `app.*` helpers and `js/cards.js` patterns. Never keep dead exports or test-only hooks in production code (isolated test factories like `createCards` and `ChaseCards.prices` are intentional).
- **Formatting & comments:** 2-space indent, LF endings, single trailing newline, no trailing whitespace or consecutive blank lines. Write concise, neutral, present-tense English comments explaining non-obvious invariants, browser quirks, and cross-file contracts rather than restating code.

## 5. Feedback, copy, and privacy rules

- **Three feedback buckets:**
  1. **Inline errors** stay inside the affected screen/sheet with a recovery control (`Try Again`, manual share input, or Home).
  2. **Toasts (`#toast`)** auto-hide after **3s** (**7s** with `Undo`). Unrelated toasts defer behind an active `Undo` (neutral toasts never overwrite a deferred error).
  3. **Job progress (`#job-status`)** stacks independently below toasts while a background job runs and announces each phase start once via `#job-announcement`.
- **Tone & wording:** Use `--color-danger` only for errors (keep `Undo`, confirmations, progress, and `Image unavailable` neutral). Use straight apostrophes (`'`), trailing periods on errors/toasts/sentences (omit on action labels, progress bars, and `Image unavailable`), Title Case with lowercase short prepositions for action labels, lowercase `untagged`, and plain digit counts without separators (`1200`). Opt out of translation globally (`translate="no"`, `notranslate`).
- **Privacy:** Never expose raw browser, storage, or upstream errors in UI copy, and never log private notes, backup contents, or share URLs (zero `console.*` calls in browser modules).

## 6. Startup and PWA releases

- **Startup:** [js/startup.js](js/startup.js) adds `html.startup-shared` before first paint on any `#share` launch and exposes `Try Again` if the entry module fails or initialization exceeds 15s. `app.ready()` fires as soon as the saved list, shared view, or storage-retry screen renders — never blocked on network or icon fonts.
- **Release integrity:** Increment `CHASE_VERSION` in [js/version.js](js/version.js) once per related cached frontend batch (never reuse a version; docs/tests/Worker-only changes do not require a bump). [sw.js](sw.js) precaches `SHELL` into `chase-shell-${CHASE_VERSION}`, verifies SHA-256 hashes from `shell-hashes.js`, serves shell files strictly from its own cache, and waits for all windows to close before activating. Keep `HASHED_SHELL` in [sw.js](sw.js) aligned with the exclusion rule in [scripts/prepare-assets.mjs](scripts/prepare-assets.mjs) (excluding `./` for edge-injected analytics and `.png` for edge optimization).
- **Adding shell files or icons:** Add new offline shell files to `SHELL` in [sw.js](sw.js) (from which [scripts/shell-manifest.mjs](scripts/shell-manifest.mjs) derives public copies), `<link rel="modulepreload">` in [index.html](index.html) for ES modules, and `watch_dir` in [wrangler.jsonc](wrangler.jsonc) if outside `js/` or `assets/`. When adding a Material icon, regenerate `assets/material-symbols-rounded.woff2` (`Material+Symbols+Rounded:opsz,wght,FILL,GRAD@24,500,0..1,0&icon_names=...` alphabetically) and update [tests/icons.browser.mjs](tests/icons.browser.mjs).
