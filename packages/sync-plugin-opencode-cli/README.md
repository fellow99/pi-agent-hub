[中文](./README_zh.md) | English

# @pi-agent-hub/sync-plugin-opencode-cli

> `opencode` adapter in **CLI shape**: every operation spawns the `opencode` executable instead of talking to a
> long-running server. Use it when opencode is driven interactively and no `opencode serve` is kept alive; the
> HTTP variant is `sync-plugin-opencode-serve` (kind `opencode`), and both can run side by side because this one
> uses kind **`opencode-cli`**.

```jsonc
"piAgentHub": {
  "kind": "opencode-cli",
  "protocolVersion": "1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": false, "losslessImport": false,
    "exportNative": true, "controlInterface": "cli",
    "readStrategy": ["cli"], "deliveryStrategy": ["cli"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": { "fsRead": [], "spawn": ["opencode"] },
  "timeouts": { "list": 30, "read": 120, "deliver": 900, "import": 1800 },
  "maxConcurrency": 1
}
```

`maxConcurrency: 1` on purpose: each delivery is a blocking `opencode run`, so parallel invocations would only
queue up on the CLI side.

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `openCommand` | `opencode` | Executable name/path |
| `cwd` | `$HOME` | Working directory for every CLI call |
| `timeoutMs` | per-call defaults | Overrides CLI timeouts (list 30 s, export 60 s, deliver 10 min) |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-opencode-cli", "options": { "cwd": "/home/me/projects" } }
```

## Commands used

| Command | Purpose |
|---|---|
| `opencode session list --format json` | Session list (deduplicated by id, newest `updatedAt` wins) |
| `opencode session export <id>` | Full session document (`info` + `messages`) |
| `opencode models` | Plain-text `provider/model` list |
| `opencode run --session <id> --format json --thinking [--model p/m] [--file <path>] -- <message>` | Deliver one prompt |
| `opencode session export <id>` (again) | `export_native` snapshot |

Every call goes through `runCli` with a 64 MiB output cap; a truncated output is treated as a hard failure
(parseable JSON is required for collection).

## Methods

| Method | Behaviour |
|---|---|
| `list_sessions` | Parses `session list --format json`, maps id/title/updatedAt/cwd, sorts by recency |
| `read_session` | `session export` → canonical entries from `user` / `assistant` / `system` / `synthetic` messages (images in `files` become data-URI parts); delta by `since`; full mode `linearize`d |
| `get_model_info` | Parses `opencode models` lines into `{provider, modelId}`; **no reasoning / thinking metadata** (`reasoning: false`, `input: ["text"]`, `thinkingLevels: ["off"]` — ⬜ real-device improvement pending); `currentModel: null` |
| `deliver` | `opencode run --session … --format json --thinking [--model] [--file …] -- <message>`; the message is a single argv after `--`, so newlines/code blocks survive and there is no shell-injection surface. 10-minute timeout |
| `check_idle` | Always `idle: true` (no resident state to inspect in CLI shape) |
| `import_session` | Throws `unsupported` |
| `export_native` | `session export` → `<workDir>/native/<nativeId>.json` with `sha256` + `bytes` |

## Notes and limits

- Each sync round shells out to the CLI, so collection cost is proportional to the number of sessions exported.
  Prefer the serve variant for large archives; prefer this variant when no server may run.
- Thinking levels and current model cannot be discovered from the CLI surface, so the console model selector shows
  the conservative projection for this kind.
- opencode 1.x is not supported (v2 output format only).
