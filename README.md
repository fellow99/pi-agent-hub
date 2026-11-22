[中文](./README_zh.md) | English

---

# pi-agent-hub

> **Multi-agent session aggregation, read-only inspection and governed prompt delivery.**
> One `sync-daemon` per machine reads every local agent's own session archive, normalizes the heterogeneous
> formats into **one canonical structure (pi session format v3)** and pushes it to a central `hub-service`;
> a self-built `hub-console` (Vue 3 + Element Plus) renders lists, transcripts, project file trees and sub-agent
> contexts, and can push a single chat prompt back to a chosen `host + agent + session` over **SSE**.
> `pi-web` is **not** part of this project — the session viewer is implemented here.

---

## What this is

Agents (`pi`, `opencode`, `deepseek-harness`, …) each persist their conversations in their own format on the
machine that runs them. `pi-agent-hub` turns those scattered archives into one browsable, searchable mirror
**without forking or patching any upstream agent**:

| Concern | Who does it | How |
|---|---|---|
| Reading agent archives | `sync-plugin-*` (one child process per agent) | direct storage read → agent API → CLI, per plugin |
| Normalization | `sync-plugin-*` | heterogeneous archive → **canonical pi v3 entries** |
| Scheduling / transport | `sync-daemon` | `manifest → timestamp delta → REST sync`, SSE downlink |
| Storage authority | `hub-service` | merges into pi v3 JSONL + SQLite index |
| Viewing | `hub-console` | read-only viewer (list / transcript / files / sub-agents) |
| Acting on a session | `hub-service` + `sync-daemon` + plugin | SSE `deliver` → agent's own ACP / native API / CLI |

Design decisions worth knowing up front:

- **Single storage format**: pi session format **v3** (`JSONL` + pi's directory layout). The mirror is readable by
  `pi` itself and survives as the source of truth; the SQLite DB is only an index and can be rebuilt.
- **Plugins are child processes** speaking JSON-RPC 2.0 over stdio (NDJSON). A crashing or leaking plugin cannot
  take down the daemon.
- **Read-only by construction**: every console-facing session-content route is `GET`; there is no edit/delete
  session endpoint; native archives are never written by the viewer path.
- **Downlink is SSE only** (hub → daemon); execution results come back over plain REST (`ack` / `result`).
- **No RBAC**: two roles (`admin`, `viewer`) plus per-host daemon tokens, all declared in one config file.

---

## Architecture

```text
┌──────────────────────── host (Windows / macOS / Linux) ────────────────────────┐
│                                                                               │
│  pi (agentDir/sessions)   opencode (serve / CLI)   dsh (session.vN.jsonl.zstd) │
│         │ JSONL                  │ HTTP / spawn            │ JSONL + zstd     │
│         ▼                        ▼                         ▼                  │
│  sync-plugin-pi-cli / -pi-web / -opencode-serve / -opencode-cli / -dsh         │
│         ▲  JSON-RPC 2.0 over stdio (NDJSON, one child process per agent)       │
│         │                                                                     │
│  sync-daemon ── local control API (127.0.0.1, token file) ◄── sync-daemon-tray │
│         │                                                    (Tauri, Win/mac) │
└─────────┼──────────────────────────────────────────────▲──────────────────────┘
          │ REST up (manifest / sync / uploads / ack / result / fs / model-info)
          │                                              │ SSE down (deliver /
          ▼                                              │ import / fs_request /
┌─────────────────────────────────────────────────────┐  │ model_info_request)
│ hub-service (Node + Express 5 + node:sqlite)        │──┘
│  /api/v1/*   daemon track (Bearer token)            │
│  /api/hub/*  console track (Cookie + CSRF + role)   │
│  /hub/*      hub-console static build               │
│  mirror: <dataDir>/agent/sessions/**/*.jsonl (pi v3)│
│  index:  <dataDir>/hub.db                           │
└───────────────────────┬─────────────────────────────┘
                        │ same-origin XHR
                        ▼
              hub-console (Vue 3 SPA)
```

Nothing here talks to an LLM provider: no model proxying, no API keys, no inference hosting.

---

## Packages

pnpm workspace, 12 packages, one responsibility each.

| Package | Role | Notes |
|---|---|---|
| `@pi-agent-hub/protocol` | Shared contracts: config models, DTOs, state enums, capability bits, transcript blocks | type-only, single source of truth |
| `@pi-agent-hub/pi-session` | pi session v3 parse / validate / linearize / encode / serialize | directory + file naming matches `pi` |
| `@pi-agent-hub/sync-plugin-sdk` | Plugin process framework: JSON-RPC/stdio server + client, error mapping, CLI runner | used by the daemon and every plugin |
| `@pi-agent-hub/sync-plugin-pi-cli` | pi adapter — storage read + `pi --mode rpc` downlink | kind `pi` |
| `@pi-agent-hub/sync-plugin-pi-web` | pi adapter — pi-web HTTP API downlink, disk read | kind `pi-web` |
| `@pi-agent-hub/sync-plugin-opencode-serve` | opencode adapter over `opencode serve` HTTP API (v2, ≥ 2.3.0) | kind `opencode` |
| `@pi-agent-hub/sync-plugin-opencode-cli` | opencode adapter by spawning the CLI | kind `opencode-cli` |
| `@pi-agent-hub/sync-plugin-dsh` | deepseek-harness adapter — zstd JSONL read + dsh web RPC | kind `dsh` |
| `@pi-agent-hub/sync-daemon` | Host daemon: plugin supervision, delta sync, SSE dispatch, local control API | `run [--config] [--once]` |
| `@pi-agent-hub/hub-service` | Central service: sync API, SSE, console API, console static hosting | Express 5 + `node:sqlite` |
| `@pi-agent-hub/hub-console` | Console SPA: login, session tree, transcript, virtual file tree, sub-agent panel, chat composer | Vue 3 + Element Plus |
| `@pi-agent-hub/sync-daemon-tray` | Tauri v2 tray: daemon supervision + config editor | Windows / macOS only |

Every package has its own `README.md` (English) and `README_zh.md` (Chinese) under `packages/<name>/`.

---

## Feature status

Legend: ✅ implemented end-to-end · 🔶 partial / minimal · ⬜ not implemented yet.

| Capability | Status | Where |
|---|---|---|
| Multi-host onboarding via pre-shared daemon tokens | ✅ | `hub-service` config `daemonTokens[]` |
| `manifest → timestamp delta → merge` session aggregation | ✅ | `sync-daemon/src/daemon.ts`, `hub-service/src/session-store.ts` |
| Large-payload upload stream (create → gzip PUT → `entriesRef`) | ✅ | `/api/v1/uploads`, daemon `syncLarge` |
| pi v3 mirror + deterministic `hubSessionId` | ✅ | `hub-service/src/session-store.ts` |
| Read-only transcript with pagination + raw block fetch | ✅ | `/api/hub/sessions/:id/transcript`, `.../blocks/:seq/raw` |
| Full-text search | 🔶 title / cwd substring only (`/api/hub/search`) | `hub-service/src/app.ts` |
| Session tree (project → host\|agent → session) | ✅ | `/api/hub/session-tree` |
| Virtual project file tree + file content derived from session activity | ✅ API (`/files`, `/files/content`); the console currently renders the live FS Bridge tree instead | `hub-service/src/file-tree.ts` |
| Sub-agent invocation list + sub transcript | ✅ | `/subagents`, `/subagents/:id/transcript` |
| Image / attachment persistence (inbound base64 → sha256 store → `url`) | ✅ | `sync-attachment-store.ts` |
| Prompt delivery (text + images + model + thinking level + idempotency) | ✅ | `/api/hub/deliveries`, SSE `deliver` |
| Delivery state machine + cancel | ✅ | `hub-service/src/deliveries.ts` |
| Offline delivery catch-up | 🔶 hub exposes `GET /api/v1/deliveries?state=pending`; the daemon does not poll it yet | `hub-service`, `sync-daemon` |
| Model catalog / current model per session | ✅ | `/api/hub/model-info-requests`, SSE `model_info_request` |
| Host filesystem browsing (FS Bridge, read-only, 2-layer allowlist) | ✅ | `/api/hub/fs-requests`, SSE `fs_request` |
| Session import (one-shot copy into a target agent) | ⬜ | `POST /api/hub/imports` answers `501`; plugin `import_session` exists |
| Native snapshot export (`export_native`) | 🔶 | plugin + daemon handlers exist, hub/console path not wired |
| SSE replay via `Last-Event-ID` | ⬜ | client sends the header, hub has no event buffer |
| Retention / GC / pin | ⬜ | config keys exist, no scheduler |
| Redaction rules on the daemon | ⬜ | config key exists, no implementation |
| Offline spool + retry/backoff budget | ⬜ | failures are logged and retried on the next 30 s round |
| Audit log / `/api/hub/audit` | ⬜ | — |
| i18n of the console UI | ⬜ | console UI strings are Chinese today |
| Tray installers (Windows NSIS / macOS DMG) | 🔶 | Tauri app + CI workflow exist; no code signing/notarization |

---

## How the flows work

### 1. Session aggregation (uplink, continuous)

```text
plugin.list_sessions()  ──►  daemon  ──►  POST /api/v1/sync/manifest
                                            └─► per session: status(new|ok|skipped), lastTimestamp, lastEntryId
status != skipped  ──►  plugin.read_session({since, lastEntryId})
                        └─► canonical pi v3 entries (inline, or entriesPath for big chunks)
                       ──►  POST /api/v1/sync/sessions/{hubSessionId}  {mode: delta|full}
                            └─► merge: dedupe by entryId, append (delta) or atomic replace (full)
```

- `lastTimestamp: null` means "never synced" → full sync.
- `since` is exclusive; ties inside the same millisecond are broken by `lastEntryId` on the plugin side.
- A payload estimated above **8 MiB** is sent through the upload stream instead of the JSON body.
- A pi session is a tree; the mirror is always a **single chain**. If a delta no longer continues the known leaf,
  the pi plugin falls back to `mode=full` and re-linearizes.

### 2. Prompt delivery (downlink, SSE)

```text
console POST /api/hub/deliveries {sessionId, text, images?, model?, thinkingLevel?, policy}
  → hub: validate session/host → persist delivery(queued) → SSE event `deliver`
  → daemon: idempotency table → idle check (native-api plugins) → download images
  → plugin.deliver() → agent's own interface (pi RPC / pi-web API / opencode HTTP / opencode CLI / dsh RPC)
  → POST /api/v1/deliveries/{id}/ack → POST /api/v1/deliveries/{id}/result
  → daemon triggers a single-session sync so the new turns appear in the mirror quickly
```

Per-session serialization (single-writer reality), `policy: idle-only | force`, `idempotencyKey`,
image limits (10 images × 10 MB, 32 MB total) and a 10-minute delivery TTL are all enforced on the hub side.

### 3. Project directory browsing (FS Bridge, read-only)

```text
console POST /api/hub/fs-requests {hostId, kind: list_dir|read_file, path}
  → hub: path must live inside that host's known session cwds (string-level, no real FS access)
  → SSE `fs_request` → daemon: ack → realpath + fsAllowedDirs check → readdir/readFile
  → POST /api/v1/fs-requests/{id}/result → console polls GET /api/hub/fs-requests/{id} every 1 s
```

Limits: 1 MiB text, 10 MB image/video/PDF (base64 data URL), 2 000 entries per directory,
60 s request TTL.

### 4. Model information

```text
console POST /api/hub/model-info-requests {sessionId}
  → SSE `model_info_request` → daemon → plugin.get_model_info()
  → sanitized projection (provider/modelId/name/reasoning/input/thinkingLevels) → console 30 s cache
```

---

## Getting started

### Prerequisites

- **Node.js ≥ 22.19** (engine requirement; Node 24 LTS recommended) — `node:sqlite`, `node:zlib` zstd and global
  `fetch` are used directly.
- **pnpm 11.7** (`packageManager` field).
- Rust/Cargo + platform WebView requirements **only** if you want to build the tray app.
- Docker (optional) for the compose deployment.

```bash
pnpm install
pnpm build        # tsc for every package + vite build for the console
pnpm typecheck
pnpm test         # vitest (real unit tests exist in hub-service / sync-daemon / sdk / plugins)
```

### Run a local stack

```bash
# 1) hub-service on 127.0.0.1:8443, using the example config, serving the built console at /hub/
HUB_CONFIG_FILE=./examples/hub-service.json pnpm dev:hub

# 2) console dev server (Vite, /api proxied to 127.0.0.1:8443) — optional, pick one
pnpm dev:console

# 3) daemon: reads ~/.pi/agent/sessions, talks to the hub above
pnpm dev:daemon -- --config ./examples/sync-daemon.json
#    add --once for a single manifest → sync round and exit
```

Login with the example credentials in `examples/hub-service.json` (`admin` / `change-me`,
`viewer` / `change-me-too`) and **change them before any real deployment**. The console lives at
`http://127.0.0.1:8443/hub/` when served by the hub, or `http://127.0.0.1:5173/hub/` under Vite.

See [`examples/README.md`](./examples/README.md) for the same flow in more detail.

### Docker deployment

```bash
# edit deploy/data/hub-service.json first (replace the placeholder passwords and daemon tokens)
docker compose -f deploy/docker-compose.yml up --build -d
# console: http://<host>:12380/hub/     (nginx is the only exposed port)
```

Three services: `hub-service` (`node:24-alpine`, internal 8000), `hub-console` (nginx static, internal 80) and
`nginx` (reverse proxy, `12380:80`). SSE buffering is disabled in the proxy config. Full notes in
[`deploy/README.md`](./deploy/README.md).

---

## Configuration

### `hub-service` — `~/.pi-agent-hub/hub-service.json` (or `.yml` / `.yaml`)

Resolution order: CLI argument → `HUB_CONFIG_FILE` → `~/.pi-agent-hub/hub-service.json`.
Data directory: `dataDir` → `PI_AGENT_HUB_HOME` → `~/.pi-agent-hub`.

```jsonc
{
  "server": { "port": 8443, "hostname": "127.0.0.1" },
  "dataDir": "~/.pi-agent-hub",
  "users": [
    { "username": "admin",  "password": "change-me",      "role": "admin"  },
    { "username": "viewer", "passwordHash": "scrypt$<salt>$<hex>", "role": "viewer" }
  ],
  "daemonTokens": [
    { "name": "laptop-win", "token": "phk_dev_laptop_win", "hostName": "laptop-win", "labels": ["dev"] }
  ]
}
```

- At least one user is required; `daemonTokens` may be empty (console-only deployment).
- `passwordHash` accepts `scrypt$<salt>$<hex>`; `tokenHash` accepts `sha256:<hex>`. Plaintext values are for
  development only — put the file at mode `0600` and terminate TLS in front of the service.
- The **host identity is the token**: `daemonTokens[].name` is the `hostId` used everywhere (session IDs, SSE
  routing, delivery ownership). `hostName` is the human label.

### `sync-daemon` — `~/.pi-agent-hub/sync-daemon.json`

Resolution order: `run --config <path>` → `~/.pi-agent-hub/sync-daemon.json`.

```jsonc
{
  "hub": { "url": "http://127.0.0.1:8443", "token": "phk_dev_laptop_win",
           "heartbeatSeconds": 30, "sse": { "retryMs": 3000 } },
  "host": { "name": "laptop-win", "labels": ["dev"] },
  "plugins": [
    "./packages/sync-plugin-pi-cli",
    "@pi-agent-hub/sync-plugin-opencode-serve",
    { "package": "@pi-agent-hub/sync-plugin-dsh", "options": { "host": "http://127.0.0.1:8080" } }
  ],
  "pluginInstall": true,
  "pluginAllowlist": ["@pi-agent-hub/*"],
  "pluginRoot": "~/.pi-agent-hub/plugins",
  "fsAllowedDirs": ["D:\\pi-workspace"],

  "agents": {
    "pi": { "instances": [{ "name": "default", "agentDir": "~/.pi/agent" }],
            "deliver": { "enabled": true, "policy": "idle-only", "idleSeconds": 120 },
            "import": { "enabled": true, "allowedRoots": ["D:\\work"] } }
  }
}
```

Required: `hub.url`, `hub.token`, `host.name`, and a non-empty `plugins` array (validated at startup).

`fsAllowedDirs` semantics — the FS Bridge allowlist:

| Value | Meaning |
|---|---|
| `null` / omitted | Fall back to the set of known session `cwd`s (refreshed every sync round) |
| `["/abs/path", …]` | Only these directories (entries are `realpath`-normalized; a drive root or a non-existent path is a config error) |
| `[]` | Deny everything |

### Environment variables

| Variable | Used by | Meaning |
|---|---|---|
| `HUB_CONFIG_FILE` | `hub-service` | Config path override |
| `PI_AGENT_HUB_HOME` | `hub-service` | Data directory override |
| `PORT` | `hub-service` | Port when `server.port` is absent (default `8443`) |
| `HUB_CONSOLE_DIR` | `hub-service` | Console build directory (default `../hub-console/dist`) |
| `PI_AGENT_HUB_NODE` | tray | Node executable to launch the daemon chain |
| `PI_AGENT_HUB_DAEMON` | tray / starter | Explicit daemon entry file |
| `PI_AGENT_HUB_STARTER` | tray | Explicit starter script |
| `PI_CODING_AGENT_DIR` | pi plugin | Passed to the spawned `pi` process (agent dir) |

---

## HTTP API overview

Two independent auth tracks: `/api/v1/*` uses `Authorization: Bearer <daemon token>`; `/api/hub/*` uses the
console cookie plus `X-CSRF-Token` for every non-`GET` request and requires the `admin` role.

### Daemon track `/api/v1/*`

| Method | Path | Purpose |
|---|---|---|
| GET | `/meta` | API version, server time, limits |
| POST | `/sync/manifest` | Report sessions, receive per-session watermarks |
| POST | `/sync/sessions/{hubSessionId}` | Submit canonical entries (`delta` / `full`, inline or `entriesRef`) |
| POST | `/uploads` · PUT `/uploads/{uploadId}` | Large payload stream (gzip NDJSON, `Digest: sha-256=…`) |
| GET | `/events` | SSE downlink (`deliver`, `import`, `export_native`, `fs_request`, `model_info_request`, `reset`) |
| GET | `/deliveries?state=pending` | Pending deliveries (available for catch-up; the daemon does not poll it yet) |
| POST | `/deliveries/{id}/ack` · `/deliveries/{id}/result` | Delivery progress / terminal state |
| GET | `/deliveries/{id}/images/{index}` | Delivery image download (Bearer, host-scoped) |
| POST | `/imports/{id}/result` · `/exports/{id}/result` | Import / native-export results (currently accepted only) |
| POST | `/fs-requests/{id}/ack` · `/fs-requests/{id}/result` | FS Bridge callbacks |
| POST | `/model-info-requests/{id}/ack` · `/model-info-requests/{id}/result` | Model catalog callbacks |

### Console track `/api/hub/*`

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/logout` |
| Hosts / agents | `GET /hosts`, `GET /tokens` (masked), `GET /agents` |
| Sessions | `GET /sessions`, `GET /session-tree`, `GET /sessions/{id}`, `GET /sessions/{id}/transcript`, `GET /sessions/{id}/blocks/{seq}/raw`, `GET /search` |
| Attachments | `GET /sessions/{id}/attachments/{sha256}` |
| Derived views | `GET /sessions/{id}/files`, `GET /sessions/{id}/files/content`, `GET /sessions/{id}/subagents`, `GET /sessions/{id}/subagents/{subagentId}/transcript` |
| Delivery | `POST /deliveries`, `GET /deliveries/{id}`, `POST /deliveries/{id}/cancel` |
| Model info | `POST /model-info-requests`, `GET /model-info-requests/{requestId}` |
| FS Bridge | `POST /fs-requests`, `GET /fs-requests/{requestId}` |
| Ops | `GET /health` |
| Not wired | `POST /imports` → `501`, `POST /reload` → no-op note |

The transcript route returns at most 500 items per page (`tail`, `before` = exclusive `seq` cursor); delivery
image downloads are sent with `Cache-Control: no-store`.

---

## Plugin model

A plugin is an npm package with a `bin` entry and a `piAgentHub` block in its `package.json`. The daemon spawns
`node <bin>` and speaks JSON-RPC 2.0 in NDJSON over stdio (stdout = protocol only, stderr = logs).

| Method | Purpose |
|---|---|
| `initialize` | Handshake: protocol version, daemon version, host id, agent id, work dir, agent config → plugin version + capabilities |
| `detect` | Enumerate local agent instances |
| `list_sessions` | All visible sessions with `updatedAt`, title, cwd |
| `read_session` | Canonical entries for `since` / `lastEntryId`, inline or via `entriesPath` + `sha256` + `count` |
| `deliver` | Send one prompt into a native session through the agent's own interface |
| `get_model_info` | Model catalog + current model / thinking level |
| `check_idle` | Optional busy check before delivery (single-writer safety) |
| `import_session` | Create a new native session from a bundle |
| `export_native` | Produce a native snapshot for same-kind imports |
| `ping` / `shutdown` | Health / graceful exit |

Capability advertisement (`initialize` result and `package.json`):

```jsonc
{ "collect": true, "deliver": true, "import": true, "losslessImport": true,
  "exportNative": true, "controlInterface": "acp | native-api | cli | null",
  "readStrategy": ["storage", "api", "acp", "cli"],
  "deliveryStrategy": ["acp", "api", "cli"],
  "largeReadMode": "temp-file | inline", "watch": false }
```

Resolution order for a plugin spec: local path → daemon's own `node_modules` → `pluginRoot` → `process.cwd()`.
If unresolved, `pluginInstall: true` plus an allowlist match triggers
`npm install --prefix <pluginRoot> --save-exact --ignore-scripts --no-audit --no-fund <spec>`.
A plugin process is re-spawned after a crash and the `initialize` handshake is replayed automatically.

---

## Storage layout

```text
~/.pi-agent-hub/                                  # dataDir (PI_AGENT_HUB_HOME)
├── hub-service.json                              # hub config (also .yml/.yaml)
├── hub.db                                        # node:sqlite index (rebuildable)
├── agent/sessions/<encoded-cwd>/<ts>_<hs_id>.jsonl   # pi v3 mirror, source of truth
├── sync/<host>/<agent>/<hubSessionId>/<sha256>   # inbound image/attachment store
├── uploads/<uploadId>                            # in-flight large payloads (1 h TTL)
├── deliveries/<deliveryId>/images/<index>        # outbound delivery images
├── sync-daemon.json                              # daemon config
└── plugins/                                      # pluginRoot (default)
    ├── node_modules/                             # dynamically installed plugins
    ├── .work/<kind>/                             # plugin scratch (entries dumps, native exports)
    ├── logs/sync-daemon.log                      # daemon + starter logs
    ├── daemon-control.json                       # control API port + token (mode 0600)
    └── deliveries-done.json                      # local delivery idempotency table (7 days)
```

Mirror file naming reproduces pi's own rules: directory `--` + cwd with `/ \ :` mapped to `-` + `--`,
file `<ISO timestamp with [:.]→-> _<sessionId>.jsonl`. `hubSessionId` is derived deterministically as
`hs_ + base64url(sha256(hostId \0 agentId \0 nativeId))[0..26]`, so re-ingesting the same native session never
creates a second mirror.

---

## Hosts: tray and Linux services

| Platform | Daemon supervision | Notes |
|---|---|---|
| Windows / macOS | `sync-daemon-tray` (Tauri v2) | Tray menu: config / pause-resume / quit; editor for `sync-daemon.json`; autostart; single instance; starter respawns the daemon with backoff |
| Linux / headless | `pm2` or `systemd` (user-level) | `pm2 start "<npm root -g>/@pi-agent-hub/sync-daemon/dist/main.js" --name pi-agent-hub-sync -- run --config ~/.pi-agent-hub/sync-daemon.json` |

The tray never touches business logic: it spawns the starter (`sync-daemon-starter.js`), which resolves the
daemon entry (env override → bundled `node_modules` → global npm), forwards signals, and restarts a crashed
daemon with exponential backoff (gives up after 5 fast failures).

The daemon also exposes a loopback control API (random port, bearer token written to
`plugins/daemon-control.json`, mode `0600`):

| Method | Path | Purpose |
|---|---|---|
| GET | `/local/status` | paused flag, host, plugin list |
| POST | `/local/pause` · `/local/resume` | stop / resume scheduled sync |
| POST | `/local/sync-now` | force one sync round |
| GET | `/local/logs?tail=200` | tail the daemon log |
| POST | `/local/quit` | graceful shutdown |

---

## Requirements and scripts

| Command | Effect |
|---|---|
| `pnpm install` | Install the workspace |
| `pnpm build` | `tsc` for all packages + `vite build` for the console (no Rust) |
| `pnpm typecheck` | Recursive type check (`vue-tsc` for the console) |
| `pnpm test` | Recursive vitest run |
| `pnpm dev:hub` | Start `hub-service` from TypeScript (`tsx`) |
| `pnpm dev:console` | Vite dev server on 5173, `/api` → 8443 |
| `pnpm dev:daemon` | Start the daemon (`dev:daemon -- --config <path>`) |
| `pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:build` | Build the tray installer (needs Rust) |

Packages that get published to npm use `workspace:^` for internal deps and ship `dist/` only. The console and the
tray are `private`.

---

## Documentation map

| Path | Contents |
|---|---|
| [`docs/000-工程规划.md`](./docs/000-工程规划.md) | Project plan: modules, flows, protocol outline, milestones, risks, open questions |
| [`docs/001-协议规范.md`](./docs/001-协议规范.md) | Field-level protocol specification: sync REST, SSE, control API, error codes, limits |
| [`docs/002-插件开发指南.md`](./docs/002-插件开发指南.md) | Plugin authoring guide: metadata, JSON-RPC contracts, canonical rules, supervision, publishing |
| [`docs/004-会话同步-附属文件.md`](./docs/004-会话同步-附属文件.md) | Image / attachment persistence design |
| [`docs/005-工程目录同步.md`](./docs/005-工程目录同步.md) | FS Bridge (read-only host filesystem browsing) design |
| [`docs/006-模型信息同步.md`](./docs/006-模型信息同步.md) | Model catalog synchronization design |
| [`docs/007-下发聊天消息.md`](./docs/007-下发聊天消息.md) | Prompt delivery design (text, images, model, thinking level) |
| [`specs/`](./specs/README.md) | As-built specs: architecture, tech stack, structure, data model, per-module `spec.md` / `plan.md` |
| [`deploy/README.md`](./deploy/README.md) | Docker Compose deployment and the reference test environment |
| [`examples/README.md`](./examples/README.md) | Local end-to-end walkthrough |

Documentation is written in Chinese; code, identifiers and technical terms are English.
Evidence markers used in the docs: `✅ verified in source`, `🔶 inherited from another project`,
`⬜ to be verified`, `⚠️ risk`.

---

## Known limitations

- **Import is not wired**: the plugins implement `import_session`/`export_native`, the daemon forwards the events,
  but the hub endpoint returns `501`, so the flow cannot be started from the console yet.
- **Search is not full-text**: `/api/hub/search` filters session `title`/`cwd` in memory. No FTS5 index, no
  snippet/offset navigation.
- **No SSE replay**: the hub keeps no event buffer, so a reconnecting daemon relies on the REST `pending` routes
  rather than `Last-Event-ID`.
- **No retention GC, no audit log, no daemon-side redaction**: the config keys exist as placeholders.
- **Delivery is best-effort**: no automatic retry after a terminal failure (`conflict` is reported, not retried);
  the 10-minute TTL and 5-attempt counter are enforced lazily when a client polls.
- **Single hub instance**: the SSE registry, in-memory upload/FS/model-info state and the SQLite writer are all
  process-local; multi-replica / HA is out of scope.
- **Tray packaging** is unsigned and un-notarized; Windows builds need the WebView2 runtime.

---

## License

MIT — see [`LICENSE`](./LICENSE). `pi`, `pi-web`, `opencode` and `deepseek-harness` are independent upstream
projects under their own licenses; this repository only integrates with them.
