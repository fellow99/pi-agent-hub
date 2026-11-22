[中文](./README_zh.md) | English

# @pi-agent-hub/hub-service

> The central service. It authenticates daemons and console users, merges canonical entries into the
> **pi v3 JSONL mirror**, keeps a SQLite index, serves the read-only session API, relays downlink events over SSE,
> runs the delivery state machine, and hosts the built console.

```bash
# production entry (bin: pi-agent-hub-service)
node dist/main.js [config-path]

# development
HUB_CONFIG_FILE=./examples/hub-service.json pnpm --filter @pi-agent-hub/hub-service dev
```

`main.ts` boots: load config → open `hub.db` → build the Express app → listen. Defaults: `127.0.0.1:8443`.

## Configuration

Resolution: CLI argument → `HUB_CONFIG_FILE` → `~/.pi-agent-hub/hub-service.json`. `.json`, `.yml` and `.yaml`
are supported (YAML is parsed with `yaml`). Data directory: `dataDir` → `PI_AGENT_HUB_HOME` → `~/.pi-agent-hub`.

```jsonc
{
  "server": { "port": 8443, "hostname": "127.0.0.1" },
  "users": [
    { "username": "admin",  "password": "change-me", "role": "admin" },
    { "username": "viewer", "passwordHash": "scrypt$<salt>$<hex>", "role": "viewer" }
  ],
  "daemonTokens": [
    { "name": "laptop-win", "token": "phk_dev_laptop_win", "hostName": "laptop-win", "labels": ["dev"] }
  ]
}
```

- At least one user is mandatory; `daemonTokens` may be omitted entirely (console-only deployment — every daemon
  request then fails `401 token_unknown`).
- `passwordHash` accepts `scrypt$<salt>$<hex>`; `tokenHash` accepts `sha256:<hex>`. Plaintext values are for
  development; use mode `0600` and TLS in front.
- `daemonTokens[].name` **is** the `hostId` used for sessions, SSE routing and delivery ownership.

## Authentication (two independent tracks)

| Track | Credential | Notes |
|---|---|---|
| `/api/v1/*` (daemon) | `Authorization: Bearer <token>` | Matched by sha256 hash of the presented token; the matched entry supplies the host identity |
| `/api/hub/*` (console) | `hub_session` cookie (HttpOnly, SameSite=Lax) | Login via `POST /api/hub/auth/login`; non-`GET` requests additionally need `X-CSRF-Token` **and** role `admin` |

Console sessions and CSRF tokens live in memory, so a restart requires logging in again. Timing-safe comparison is
used for both passwords and tokens.

## Storage

```text
<dataDir>/agent/sessions/<encoded-cwd>/<ts>_<hs_id>.jsonl   # mirror, source of truth (pi v3)
<dataDir>/hub.db                                            # node:sqlite index
<dataDir>/sync/<host>/<agent>/<hubSessionId>/<sha256>       # inbound image/attachment store
<dataDir>/uploads/<uploadId>                                # in-flight large payloads
<dataDir>/deliveries/<deliveryId>/images/<index>             # outbound delivery images
```

`hubSessionId` = `hs_` + `base64url(sha256(hostId \0 agentId \0 nativeId))[0..26]` (lowercase, deterministic).
The mirror file is named exactly like pi names its own sessions, so `pi` can read it directly.

SQLite (`node:sqlite` `DatabaseSync`) tables: `sessions` (watermarks, counters, state, `UNIQUE(agent_id, native_id)`),
`agents` (kind/version/capabilities/last seen), `deliveries` (state machine, payload references and an
`idempotency_key` column that the service looks up before creating a new delivery). Columns are migrated lazily via
`PRAGMA table_info` on startup.

## Merge semantics (`POST /api/v1/sync/sessions/{hubSessionId}`)

1. **Attachments first**: inbound `image` / `attachment` parts with inline base64 are validated
   (mime prefix allowlist, per-item/size limits), written to the content-addressed store, and rewritten to
   `{ mimeType, url }` — the mirror never stores base64. Any failure rejects the whole batch (`422`).
2. **`mode=full`**: `validateEntries` (unique ids, single chain, parseable timestamps) → write `<file>.tmp-<pid>` →
   `rename` (atomic replace).
3. **`mode=delta`**: entries older than `since` are rejected (`422 entry_before_since`); existing `entryId`s are
   skipped (idempotent); the rest is appended. `since` exclusivity and same-millisecond tie-breaking are the
   daemon/plugin's job.
4. Watermarks updated: `last_timestamp` = last entry timestamp, `last_entry_id` = last entry id,
   `entry_count`, `bytes`, `updated_at` from the request metadata.

Large payloads: `POST /api/v1/uploads` creates an upload (128 MiB cap, 1 h expiry), `PUT /api/v1/uploads/{id}`
streams gzip NDJSON (gunzip on the fly, optional `Digest: sha-256=<base64>` check), then the sync request carries
`entriesRef: { uploadId }`.

## Endpoints

### Daemon track

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/meta` | API version, min daemon version, limits |
| POST | `/api/v1/sync/manifest` | Upsert agents/sessions, return `{ status, lastTimestamp, lastEntryId }` per session |
| POST | `/api/v1/sync/sessions/{id}` | Merge delta/full entries or `entriesRef` |
| POST | `/api/v1/uploads` · PUT `/api/v1/uploads/{id}` | Large payload stream |
| GET | `/api/v1/events` | SSE downlink (heartbeat every 15 s, `retry: 3000`, `X-Accel-Buffering: no`) |
| GET | `/api/v1/deliveries?state=pending` | Pending deliveries for reconnect catch-up |
| POST | `/api/v1/deliveries/{id}/ack` · `/result` | Delivery lifecycle (host-scoped) |
| GET | `/api/v1/deliveries/{id}/images/{index}` | Delivery image download (`410 image_expired` after GC) |
| POST | `/api/v1/imports/{id}/result` · `/api/v1/exports/{id}/result` | Accepted and acknowledged (no state kept) |
| POST | `/api/v1/fs-requests/{id}/ack` · `/result` | FS Bridge callbacks |
| POST | `/api/v1/model-info-requests/{id}/ack` · `/result` | Model info callbacks (result sanitized before storage) |

SSE rule: **one active connection per host**; a new connection supersedes the old one, which receives
`event: reset` and is closed. There is no server-side event buffer, hence no `Last-Event-ID` replay yet.

### Console track

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/hub/auth/login` · `/api/hub/auth/logout` | Cookie session + CSRF token |
| GET | `/api/hub/health` | `{ db, mirror, sse, console, version }` (login required) |
| GET | `/api/hub/hosts` · `/api/hub/tokens` · `/api/hub/agents` | Hosts from config, masked tokens, agents from DB |
| GET | `/api/hub/sessions` · `/api/hub/session-tree` | Flat list / project → host\|agent → session tree (`?q=` filter) |
| GET | `/api/hub/sessions/{id}` | Session summary |
| GET | `/api/hub/sessions/{id}/transcript?tail=&before=` | Paged transcript (`tail` ≤ 500, `before` = exclusive `seq`) |
| GET | `/api/hub/sessions/{id}/blocks/{seq}/raw` | Raw entry JSON |
| GET | `/api/hub/sessions/{id}/attachments/{sha256}` | Attachment bytes (must match a `url` present in the mirror) |
| GET | `/api/hub/sessions/{id}/files` · `/files/content?path=` | Virtual file tree derived from tool calls, and file content (write input → read result). No console component consumes these yet — the right panel uses the FS Bridge |
| GET | `/api/hub/sessions/{id}/subagents` · `/subagents/{id}/transcript` | Sub-agent invocations and their transcript |
| GET | `/api/hub/search?q=` | Session `title` / `cwd` substring match (not full text) |
| POST | `/api/hub/deliveries` · GET `/deliveries/{id}` · POST `/deliveries/{id}/cancel` | Prompt delivery |
| POST | `/api/hub/model-info-requests` · GET `/model-info-requests/{id}` | Model catalog request / poll |
| POST | `/api/hub/fs-requests` · GET `/fs-requests/{id}` | FS Bridge request / poll |
| POST | `/api/hub/imports` | Returns `501 not_implemented` |
| POST | `/api/hub/reload` | Returns a note; restart the service to apply config changes |

Console content routes are read-only by construction: every session-content endpoint is `GET`, and there is no
edit/delete/rename session API.

## Delivery state machine

`queued → dispatched → accepted → completed | failed | expired | canceled`

- `POST /api/hub/deliveries` validates the session, host and payload (text or ≥ 1 image; `model` as
  `{provider, modelId}`; `thinkingLevel`; `policy` `idle-only|force`; optional `idempotencyKey` ≤ 128 chars),
  stores images, persists the row and pushes the SSE event. If the host has no live SSE connection the delivery stays
  `queued`; it is listable through `GET /api/v1/deliveries?state=pending`, but the daemon does not poll that route yet
  (a dropped event is currently not recovered).
- TTLs are evaluated lazily on read: ack within 60 s, result within 10 min, at most 5 attempts before `expired`.
- `cancel` is accepted only in `queued` / `dispatched`.

## Static console hosting

When a console directory exists (`HUB_CONSOLE_DIR` or `<service>/../../hub-console/dist`):

| Route | Behaviour |
|---|---|
| `/` | `302 → /hub/` |
| `/hub/assets/*` | `express.static` |
| `/hub`, `/hub/` | `index.html` |
| anything else | `index.html` (SPA fallback) |

The console derives its base path at runtime, so the same build works both directly (`/hub/`) and behind a
sub-path reverse proxy (e.g. `/hub-service/hub/`).

## Limits

| Item | Value |
|---|---|
| JSON body | `160mb` (`express.json`) |
| Inline sync request / upload | 128 MiB |
| Entry size / sessions per manifest | 8 MiB / 5 000 (advertised in `/api/v1/meta`) |
| Delivery images | 10 images, 10 MB each, 32 MB total, mime allowlist |
| Sync attachments | 10 MB each, 10 per message, 100 MB per batch |

## Notes and limits

- **Single instance only**: the SSE registry, upload/FS/model-info state and the SQLite writer are process-local.
- **Search is minimal**: `title`/`cwd` substring in memory; no FTS5 index.
- **Import is not wired**: `POST /api/hub/imports` answers `501`; `/api/v1/imports/{id}/result` and
  `/api/v1/exports/{id}/result` only acknowledge.
- **No retention GC / audit**: `retentionDays` and `maxSessionBytes` are accepted but unused; there is no
  `/api/hub/audit`.
- **Config reload** is a restart: `/api/hub/reload` does not rebuild users/tokens.
