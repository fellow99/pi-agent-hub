[中文](./README_zh.md) | English

# @pi-agent-hub/sync-plugin-opencode-serve

> `opencode` adapter in **Server API shape**: talks HTTP to a running `opencode` headless server
> (**v2.x, ≥ 2.3.0**). Collection, model information and prompt delivery all go through `/api/*`; there is no
> disk/SQLite schema reading path any more.

```jsonc
"piAgentHub": {
  "kind": "opencode",
  "protocolVersion": "1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": false, "losslessImport": false,
    "exportNative": true, "controlInterface": "native-api",
    "readStrategy": ["api"], "deliveryStrategy": ["api"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": { "net": ["127.0.0.1:*", "localhost:*"] },
  "timeouts": { "list": 30, "read": 120, "deliver": 600, "import": 1800 },
  "maxConcurrency": 2
}
```

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `server` | — | opencode server base URL, e.g. `http://127.0.0.1:4096`. Required for every method except `detect` |
| `token` | — | Bearer token (wins over `password`) |
| `password` | — | Basic auth (`opencode:<password>`) |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-opencode-serve",
  "options": { "server": "http://127.0.0.1:4096", "password": "<from opencode serve>" } }
```

> `opencode serve` generates a random password and prints it on startup; declare it here (or a token) or the
> plugin will attempt unauthenticated calls.

## HTTP surface used

| Call | Purpose |
|---|---|
| `GET /api/session` | Session list (id, title, `location.directory`, `time.updated`, `model`) |
| `GET /api/session/:id` | Session info (cwd, title) |
| `GET /api/session/:id/message?limit=200&cursor=…` | Paged messages (max 20 pages), filtered to `user` / `assistant` / `system` / `synthetic` |
| `GET /api/model` | Model catalog |
| `GET /api/model/default` | Default model fallback |
| `POST /api/session/:id/model` | Switch model before a prompt |
| `POST /api/session/:id/prompt` | Deliver (`text`, `delivery: "steer"`, optional `files` as data-URI) |
| `GET /api/experimental/session/:id/export` | Native snapshot for `export_native` |

## Methods

| Method | Behaviour |
|---|---|
| `list_sessions` | `GET /api/session`, tolerant field mapping (`info.*`, `time.updated`, `location.directory`), sorted by `updatedAt` |
| `read_session` | Info + paged messages → canonical entries (`parentId` chained in order, `linearize` for full mode); `since` filtering for delta; large output via `entriesPath` |
| `get_model_info` | `/api/model` → provider/model/name/reasoning; thinking levels are a **placeholder** (`["off","high"]` for reasoning models) until the v2 thinking API is confirmed on a real device. Current model prefers the session's `model`, then `/api/model/default` |
| `deliver` | Optional `POST /session/:id/model`, then `POST /session/:id/prompt` with `delivery: "steer"` and image files as data-URI. v2 headless executes on its own, so no client-side event loop is required |
| `check_idle` | Always `idle: true` — `/api/session/active` is ⬜ not wired |
| `import_session` | Throws `unsupported` |
| `export_native` | Download of the experimental export endpoint → `<workDir>/native/<nativeId>.json` with `sha256` + `bytes` |

## Notes and limits

- **opencode 1.x is no longer supported**; the disk schema path was removed.
- The server must be running and reachable from the daemon (`net: 127.0.0.1:*`, `localhost:*`). Typical setup:
  `pm2` keeps `opencode serve` alive on a fixed port.
- Message edits/regenerations in opencode can rewrite history. The current delta implementation filters by
  timestamp, so a rewritten history may be missed until a `mode=full` re-sync is requested.
- `thinkingLevels` and `currentThinkingLevel` are approximations (⬜ real-device calibration pending).
