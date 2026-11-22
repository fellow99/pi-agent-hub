[中文](./README_zh.md) | English

# @pi-agent-hub/sync-plugin-pi-cli

> `pi` adapter for `sync-daemon`, in **CLI/RPC shape**: sessions are read straight from
> `<agentDir>/sessions/**/*.jsonl`, and prompts are delivered by spawning `pi --mode rpc --session <path>`.
> It is the only plugin with `import: true` + `losslessImport: true` today.

```jsonc
// package.json
"bin": { "pi-agent-hub-sync-plugin-pi-cli": "./dist/main.js" },
"piAgentHub": {
  "kind": "pi",
  "protocolVersion": "1.0",
  "minDaemonVersion": "0.1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": true, "losslessImport": true,
    "exportNative": true, "controlInterface": "native-api",
    "readStrategy": ["storage"], "deliveryStrategy": ["api"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": {
    "fsRead": ["~/.pi/agent/**"], "fsWrite": ["~/.pi/agent/sessions/**"], "spawn": ["pi"]
  },
  "timeouts": { "list": 30, "read": 120, "deliver": 600, "import": 1800 },
  "maxConcurrency": 2
}
```

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `agentDir` | instance `agentDir` → `~/.pi/agent` | pi agent directory; sessions live in `<agentDir>/sessions` |
| `piCommand` | `pi` | Executable used for delivery / model info. A path ending in `.js`/`.mjs`/`.cjs` is launched through `node` |

```jsonc
// sync-daemon.json
{ "plugins": ["@pi-agent-hub/sync-plugin-pi-cli"],
  "agents": { "pi": { "instances": [{ "name": "default", "agentDir": "~/.pi/agent" }],
                      "options": { "piCommand": "pi" } } } }
```

Multiple pi installations are supported by declaring several instances (each `agentDir` becomes its own
agent id).

## Methods

| Method | Implementation |
|---|---|
| `initialize` | Resolves `agentDir` / `piCommand`, derives `instanceId` from the agent dir, returns capabilities |
| `detect` | Returns the single configured instance |
| `list_sessions` | Scans `<agentDir>/sessions/<project>/*.jsonl`; reads a **128 KiB head** and a **64 KiB tail** (grown ×4 if no entry is found) instead of parsing whole files, and caches results by `(size, mtime)`. Title = last `session_info.name`, else first `user` message (80 chars). `updatedAt` = last entry timestamp, else mtime |
| `read_session` | `mode=full` when `since` is absent, else `delta`. Detects branch continuation (next entry not chaining the known leaf) and falls back to full + `linearize`. Output above 2 000 entries or 4 MiB is written to `<workDir>/native/<nativeId>.ndjson` and returned as `entriesPath` + `sha256` + `count` |
| `deliver` | Spawns `pi --mode rpc --session <path>` with `PI_CODING_AGENT_DIR`: `get_state` → `set_model` (if needed) → `set_thinking_level` (if needed) → `prompt` (text + inline base64 images) → wait for `agent_settled`. 10-minute timeout |
| `get_model_info` | `get_available_models` → `get_available_thinking_levels` → `get_state`; per-model `thinkingLevels` projected from `thinkingLevelMap` (same semantics as pi's `getSupportedThinkingLevels`) |
| `check_idle` | Compares the session file's `mtime` with the plugin's last successful prompt time (baseline `now − 120 s` if it never wrote) → `busy` means an external writer touched the file |
| `import_session` | Reads a bundle `{ canonical: { entries } }`, validates the chain, writes a **new** session (`randomUUID` id, fresh timestamp) under `<agentDir>/sessions/<encoded targetCwd>/` |
| `export_native` | Copies the session file to `<workDir>/native/<nativeId>.jsonl` with `sha256` + `bytes` |
| `ping` / `shutdown` | Uptime / graceful exit |

## Notes and limits

- **Read-only on the native archive**, with one exception: `import_session` creates a new file and never
  overwrites an existing session.
- `deliver` relies on pi's RPC surface (`prompt`, `get_state`, `set_model`, `set_thinking_level`,
  `agent_settled`); if a pi build does not expose them the call fails with `agent_error` rather than writing the
  JSONL directly.
- Single-writer reality: the agent may be editing the same session. The daemon's `idle-only` policy plus
  `check_idle` mitigate it; `force` skips the check.
- pi sessions are trees. The mirror is a single chain, so forks are resolved by full re-sync + linearization;
  discarded branches are not represented.
- v1/v2 session files are **not** migrated here; only v3 is read.
