[中文](./README_zh.md) | English

# @pi-agent-hub/sync-daemon

> The host-side daemon. It supervises one child process per agent plugin, runs the
> `manifest → timestamp delta → sync` loop, keeps the SSE downlink open, executes `deliver` / `import` /
> `export_native` / `fs_request` / `model_info_request` events, and exposes a loopback control API for the tray.

```bash
pi-agent-hub-sync-daemon run [--config <path>] [--once]
# development
pnpm --filter @pi-agent-hub/sync-daemon dev -- run --config ./examples/sync-daemon.json
```

`--once` runs a single sync round and exits (useful for debugging and CI smoke tests).

## Responsibilities

| Area | Module | Behaviour |
|---|---|---|
| Config | `config.ts` | Loads `<path>` → `~/.pi-agent-hub/sync-daemon.json`; validates `hub.url`, `hub.token`, `host.name`, non-empty `plugins`, and normalizes `fsAllowedDirs` |
| Plugin supervision | `plugin-manager.ts` | Resolve → (optionally) `npm install` → read `piAgentHub` metadata → spawn `node <bin>` → `initialize` handshake → `detect` |
| Sync loop | `daemon.ts` | Every 30 s (serialized; a long round skips the next tick): `list_sessions` per plugin → manifest → per-session `read_session` → sync |
| Transport | `hub-client.ts` | REST with explicit timeouts (60 s request / 120 s sync / 600 s transfer) + SSE client with `Last-Event-ID` and 3 s reconnect |
| Event dispatch | `daemon.ts`, `deliver-executor.ts` | `deliver`, `import`, `export_native`, `fs_request`, `model_info_request`, `reset` |
| Delivery | `deliver-executor.ts` | Per-session serialization, local idempotency table, idle check, image download, ack/result, post-delivery sync |
| Host filesystem | `fs-bridge.ts` | Read-only `list_dir` / `read_file` behind a two-layer allowlist |
| Control API | `control.ts` | Loopback HTTP with a random bearer token |
| Logging | `logger.ts` | Structured lines to stderr + `<pluginRoot>/logs/sync-daemon.log`; crash handlers flush synchronously |

## Sync round

```text
for each runtime:  list_sessions()  →  ManifestAgent{sessions[]}
POST /api/v1/sync/manifest
for each result not in {skipped, quota, error}:
    read_session({agentId, nativeId, since: lastTimestamp, lastEntryId, workDir})
    entries = chunk.entries ?? read(entriesPath)
    if estimated bytes > 8 MiB:
        POST /api/v1/uploads → PUT gzip NDJSON (Digest: sha-256=…) → sync with entriesRef
    else:
        POST /api/v1/sync/sessions/{hubSessionId} {mode, since, session, entries}
```

Details worth knowing:

- `agentId` is derived, not configured: `a_` + `sha256(hostId \0 kind \0 instanceName)[0..26]` (lowercase) — stable
  across restarts and namespace-safe across hosts.
- The SSE connection is started **before** the first sync round and is not awaited, so a long first sync cannot
  starve the event stream (otherwise the hub reports `host_offline` for FS/model-info requests).
- A round that exceeds the 30 s interval is skipped rather than overlapped; RSS above 1 GiB logs a warning.
- A failing `list_sessions` for one plugin only logs and skips that plugin (single-point fault tolerance).

## SSE events handled

| Event | Action |
|---|---|
| `deliver` | `DeliverExecutor.execute` → plugin `deliver` → `ack` / `result` → single-session re-sync |
| `import` | Plugin `import_session` with the bundle path → `POST /api/v1/imports/{id}/result` |
| `export_native` | Plugin `export_native` → `POST /api/v1/exports/{id}/result` |
| `fs_request` | `ack` → `FsBridge` → `POST /api/v1/fs-requests/{id}/result` |
| `model_info_request` | `ack` → plugin `get_model_info` → `POST /api/v1/model-info-requests/{id}/result` |
| `reset` | Logged only. The hub's REST `pending` routes exist, but the daemon does not call them yet — a dropped event is not re-fetched automatically |

## Plugin resolution

1. Local path (`/…`, `./…`, `../…`, `D:\…`) → load directly, no install.
2. Package name → search `node_modules` upward from: the daemon's own package dir, `pluginRoot`, `process.cwd()`.
3. Not found + `pluginInstall: true` + allowlist match →
   `npm install --prefix <pluginRoot> --save-exact --ignore-scripts --no-audit --no-fund <spec>`.
4. Validate `package.json`: `name`, `version`, `piAgentHub`, and a `bin` entry → otherwise `plugin_invalid`.
5. Spawn with the handshake replaying `initialize` after any respawn.

`pluginAllowlist` supports exact names and `@scope/*` wildcards; the default is `["@pi-agent-hub/*"]`.

## Control API (loopback)

The daemon listens on `127.0.0.1:<random port>` and writes `{ port, token }` to
`<pluginRoot>/daemon-control.json` (mode `0600`). Every request needs `Authorization: Bearer <token>`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/local/status` | `{ paused, host, plugins[] }` |
| POST | `/local/pause` · `/local/resume` | Toggle scheduled sync (the process keeps running) |
| POST | `/local/sync-now` | Force one round |
| GET | `/local/logs?tail=200` | Tail of `logs/sync-daemon.log` |
| POST | `/local/quit` | Graceful shutdown |

## Delivery safety

- **Single writer**: deliveries for the same `(agentId, nativeSessionId)` are chained, never concurrent.
- **Idempotency**: completed delivery ids are persisted in `<pluginRoot>/deliveries-done.json` (kept 7 days) and
  replay the cached result on duplicate events.
- **Idle policy**: `idle-only` (default) calls the plugin's `check_idle` for `native-api` plugins and reports
  `conflict` instead of writing into a busy session; `force` skips the check.
- **Images**: delivered images are downloaded with a sha256 check into `<pluginRoot>/.work/deliveries/<id>/images/`
  and cleaned up afterwards.

## Files and directories

```text
~/.pi-agent-hub/sync-daemon.json        config
~/.pi-agent-hub/plugins/                pluginRoot (default)
├── node_modules/                       dynamically installed plugins
├── .work/<kind>/                       plugin scratch (entries dumps, native exports)
├── logs/sync-daemon.log                daemon + starter log
├── daemon-control.json                 control API port + token (0600)
└── deliveries-done.json                local delivery idempotency table
```

## Notes and limits

- **No redaction yet**: `redaction.enabled` / `patternsFile` are accepted but not implemented.
- **No offline spool**: a failed sync is logged and retried on the next round; there is no disk-based queue with
  a size cap or watermark replay.
- **No metric endpoint**: observability is the log file plus the control API status.
- `fsAllowedDirs: null` falls back to the session `cwd` set discovered during the last sync; `[]` denies all access.
- The daemon is not Windows-service aware by design; on Windows/macOS the tray owns its lifecycle, on Linux use
  pm2 or a user-level systemd unit.
