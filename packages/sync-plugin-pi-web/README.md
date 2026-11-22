[中文](./README_zh.md) | English

# @pi-agent-hub/sync-plugin-pi-web

> `pi` adapter in **Server API shape**: sessions are still read from disk (`~/.pi/agent/sessions`, shared with
> `pi-web`), but prompt delivery, model info and the idle probe go through a separately deployed **pi-web**
> Next.js server. This is the variant used when `pi` runs behind `pi-web` (the reference test host `.100`
> validates it).

```jsonc
"piAgentHub": {
  "kind": "pi-web",
  "protocolVersion": "1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": false, "losslessImport": false,
    "exportNative": true, "controlInterface": "native-api",
    "readStrategy": ["api", "storage"], "deliveryStrategy": ["api"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": { "fsRead": ["~/.pi/agent/**"], "net": ["127.0.0.1:*", "localhost:*"] },
  "timeouts": { "list": 30, "read": 120, "deliver": 600, "import": 600 },
  "maxConcurrency": 2
}
```

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `server` | — | pi-web base URL, e.g. `http://127.0.0.1:30142`. Required for `deliver` / `get_model_info` |
| `agentDir` | instance `agentDir` → `~/.pi/agent` | Where sessions are read from |
| `cwd` | first session's cwd, else `$HOME` | Project directory sent to `/api/models` |
| `password` | — | Basic-auth password (`pi:<password>`) |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-pi-web",
  "options": { "server": "http://127.0.0.1:30142", "agentDir": "~/.pi/agent" } }
```

## Methods

| Method | Implementation |
|---|---|
| `initialize` / `detect` | Resolve `agentDir` / `server`, derive `instanceId` from the agent dir |
| `list_sessions` | Disk scan of `<agentDir>/sessions/<project>/*.jsonl` (same scanning strategy as `sync-plugin-pi-cli`) |
| `read_session` | Reads the session file, supports `since` delta, returns `linearize`d entries for full mode; large output via `entriesPath` |
| `deliver` | `POST <server>/api/agent/<nativeId>`: `set_model` (if requested) → `set_thinking_level` (if requested) → `prompt` with optional inline base64 images. 60 s per HTTP call |
| `get_model_info` | `GET <server>/api/models?cwd=…` → `modelList`, `defaultModel`, `thinkingLevels` map (`{"provider:modelId": [...]}`) |
| `check_idle` | Currently always `idle: true` — the pi-web runtime-state field is ⬜ not wired |
| `import_session` | Throws `unsupported` (`capabilities.import = false`) |
| `export_native` | Copies the session file to `<workDir>/native/<nativeId>.jsonl` with `sha256` |

## Notes and limits

- **Collection never uses the server**: only disk reads, so the mirror works even when the HTTP server is down.
- The HTTP surface used here is pi-web's agent endpoint (`/api/agent/[id]` with `type: prompt | set_model |
  set_thinking_level`) and `/api/models`. Field mappings marked ⬜ in `specs/504-plugin-pi-web/` still need
  real-device calibration for new pi-web versions.
- `import` is intentionally disabled; use `sync-plugin-pi-cli` (or a future pi-web import path) for one-shot
  imports.
- Delivery is fire-and-forget: the plugin returns once the server accepted the prompt (`state: "completed"`);
  the following conversation turns arrive through the normal sync loop.
