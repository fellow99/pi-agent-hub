[中文](./README_zh.md) | English

# @pi-agent-hub/hub-console

> The read-only session viewer and control surface. A single-page Vue 3 app served by `hub-service` under
> `/hub/`: three columns (project → `host|agent` → session tree / transcript / project files & sub-agents),
> a bottom chat composer for governed prompt delivery, and a login screen. It talks only to `/api/hub/*`.

```bash
pnpm --filter @pi-agent-hub/hub-console dev       # Vite on 5173, /api proxied to http://127.0.0.1:8443
pnpm --filter @pi-agent-hub/hub-console build     # dist/, hosted by hub-service
pnpm --filter @pi-agent-hub/hub-console typecheck # vue-tsc
```

Stack: Vue 3 (`<script setup>`), Vue Router, Element Plus (+ icons), `md-editor-v3` for Markdown preview,
Vite 6. No state library, no SSR.

## Routes

| Route (under the app base) | Component | Notes |
|---|---|---|
| `/login` | `views/Login.vue` | Username + password → cookie session + CSRF token |
| `/` | `views/Viewer.vue` | The three-column viewer (requires login) |
| everything else | — | Redirects to `/` (old `/sessions`, `/agents`, `/hosts` links land here) |

Navigation guards: unauthenticated users go to `/login`; an authenticated user visiting `/login` is sent to `/`.
A `401` from any API call clears local credentials and returns to the login page.

## Layout

| Area | Component | Behaviour |
|---|---|---|
| Left | `SessionTreePanel.vue` | `project → <host>\|<agent> → session` tree with a debounced keyword filter; duplicate project names are disambiguated by their parent directory; selecting a session closes the drawer on compact viewports |
| Center | `TranscriptPane.vue` | Loads the last 100 items, then infinite-scrolls backwards via an `IntersectionObserver` cursor (`before=seq`); renders one `BlockCard` per item; hosts the `ChatComposer` at the bottom |
| Center | `BlockCard.vue` | Renders text / thinking / tool call / tool result / bash / summary / image / attachment / meta / sub-agent marker blocks (any other kind, e.g. `diff` or `unknown`, falls back to a kind tag); Markdown via `MdPreview` with light/dark theming; images are thumbnails with a click-to-zoom and a graceful placeholder on load failure |
| Right | `FileTreePanel.vue` | Live project directory tree via the FS Bridge, rooted at the selected session's `cwd`: lazy `list_dir` per expansion, directory LRU of 30 (file content is never cached), plus a file viewer for text and image/video/PDF previews. The server-side *virtual* tree derived from tool activity (`/sessions/{id}/files`) is implemented but not consumed by this component yet |
| Right | `SubagentPanel.vue` | Sub-agent invocations with a jump-to-marker link into the transcript |
| Bottom | `ChatComposer.vue` | Text + images (drag/paste, preview, remove) + model selector + thinking-level selector + policy (`idle-only` / `force`) + delivery polling; disabled for `viewer` role and when no session is selected |
| Header | `App.vue` | Brand, theme dropdown (system / light / dark), user menu (logout) |

Responsive breakpoints come from `composables/viewport.ts`: `compact` ≤ 1023 px (side panels become overlay
drawers, composer becomes a bottom sheet) and `narrow` ≤ 480 px. The same numbers must stay in sync with the
media queries in `styles.css`.

## API client

`src/api.ts` is the only network layer:

- `api(path, init)` prefixes `currentApiBase()`, sends cookies (`credentials: "same-origin"`) and adds
  `X-CSRF-Token` for non-`GET` requests.
- Session tree, transcript, virtual files, file content, sub-agents and their transcripts.
- FS Bridge: `listDir` / `readFile` wrap create → 1 s poll with per-kind timeouts (30 s / 60 s) and typed
  `FsRequestError` codes.
- Model info: `getModelInfo` wraps create → 1 s poll with a 30 s cache per session.
- Delivery: `sendDelivery`, `pollDelivery`, `cancelDelivery`.
- Role is cached in `localStorage` (`pi-agent-hub.role`) for UI gating only — the server still enforces
  `admin` + CSRF on every write.

## Runtime base path

The same build must work both directly (`/hub/…`) and behind a sub-path reverse proxy (e.g.
`/hub-service/hub/…`). An inline script in `index.html` (before any module loads) finds the last `/hub` segment
of `location.pathname`, injects `<base href>` and exposes `window.__APP_BASE__`; `base-path.ts` derives the app
base and the API base (`<prefix>/api/`) from it. Vite builds with a relative `base: "./"`, so nothing is baked in.

## Dev proxy and build

```ts
// vite.config.ts
server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:8443", changeOrigin: true } } }
build:  { outDir: "dist", manualChunks: { "md-editor": ["md-editor-v3"], "element-plus": [...], vue: [...] } }
```

`hub-service` serves `dist/` when it exists (`HUB_CONSOLE_DIR` overrides the location).

## Notes and limits

- **Read-only viewer**: there is no button anywhere to edit, rename or delete a session. Sending a prompt is a
  separate, admin-only action that goes through the delivery API.
- **No session export / sharing** — deliberately absent (see `docs/000-工程规划.md` Q8).
- **No i18n yet**: UI strings are Chinese; `vue-i18n` is planned but not present in `package.json`.
- Search is only the tree keyword filter (`?q=` on `/api/hub/session-tree`). The server also exposes `/api/hub/search` (title/cwd substring), but no console component calls it yet, and there is no transcript full-text search UI.
- The composer only appears meaningfully for `pi`-family agents whose plugins expose model metadata; other kinds
  fall back to the plugin's conservative projection.
