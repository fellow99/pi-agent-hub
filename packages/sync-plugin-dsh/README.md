[中文](./README_zh.md) | English

# @pi-agent-hub/sync-plugin-dsh

> `deepseek-harness` (`dsh`) adapter: reads the harness' own session store
> (`<sessionRoot>/<project>/<sessionId>/session.vN.jsonl[.zstd]`, zstd decoded in-process, no native
> dependency) and delivers prompts through the dsh web RPC surface (`POST /api/<method>`).

```jsonc
"piAgentHub": {
  "kind": "dsh",
  "protocolVersion": "1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": false, "losslessImport": false,
    "exportNative": true, "controlInterface": "native-api",
    "readStrategy": ["storage", "api"], "deliveryStrategy": ["api"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": { "fsRead": ["~/.dsh/**"], "net": ["127.0.0.1:*"] },
  "timeouts": { "list": 30, "read": 120, "deliver": 600, "import": 1800 },
  "maxConcurrency": 2
}
```

## Configuration

| Option | Default | Meaning |
|---|---|---|
| `sessionRoot` | instance `sessionRoot` → `~/.dsh/sessions` | Harness session store root |
| `host` | — | dsh web base URL, e.g. `http://127.0.0.1:8080`. Required for `deliver` / `get_model_info` |
| `token` | — | Web access token: the plugin exchanges `GET /?token=…` for a session cookie |
| `attachmentRoot` | `~/.dsh/attachments/v1/objects` | Content-addressed attachment object store used to inline images |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-dsh",
  "options": { "host": "http://127.0.0.1:8080", "token": "<dsh web token>",
               "sessionRoot": "~/.dsh/sessions" } }
```

## Collection

| Step | Behaviour |
|---|---|
| Scan | `<root>/<project>/<session>/session.v*.jsonl[.zstd]`, newest version file per session; `updatedAt` from file mtime; `cwd` decoded from the `--<path>--` project directory name |
| Decode | `node:zlib` `zstdDecompressSync` for `.zstd`, plain read otherwise |
| Normalize | Only message events are kept (`user/message`, `assistant/message`, `system/message`, `developer/message`); permission/turn/step/job/request/session-log noise is filtered. Content blocks map to `text` / `thinking` / `image` parts |
| Images | `attachment.attachmentId` (`sha256:<hash>`) is resolved from the object store (`<hash[0..2]>/<hash>`) into inline base64; if the object is missing the part degrades to a mime-only placeholder instead of failing the sync |
| Delta | Entries filtered by `since` (exclusive); full mode is validated and `linearize`d |

## Delivery and model info (dsh web RPC)

Transport: `POST <host>/api/<method>` with
`{ "type": "client-request", "rpcId": <uuid>, "method": …, "payload": { "args": … } }`;
auth is a cookie obtained from `GET /?token=<token>`.

| Method | dsh RPC | Notes |
|---|---|---|
| `deliver` | `session/selectModel` (only when `model`/`thinkingLevel` is set) → `session/prompt` | `mode: "queue"`, content = text block + image blocks (inline base64). 30 s per call; requires `options.host` |
| `get_model_info` | `session/modelCatalog` | Groups → `provider`, models → `modelId`/`name`; `reasoning.efforts[].id` become `thinkingLevels`. Current model/level fall back to the catalog default (⬜ per-session current selection endpoint not confirmed) |
| `check_idle` | — | Always `idle: true`; `session/active` state is ⬜ not wired |

## Other methods

| Method | Behaviour |
|---|---|
| `list_sessions` | `{ nativeId, nativePath, updatedAt, cwd, state: "idle" }` for every scanned session |
| `import_session` | Throws `unsupported` (`capabilities.import = false`; dsh has no import channel today) |
| `export_native` | Copies the session file (`.jsonl` or `.zstd`) to `<workDir>/native/` with `sha256` + `bytes` |

## Notes and limits

- Format versions are read as-is (`session.vN`); the newest version file wins. The plugin never upgrades or
  rewrites source files.
- `deliver` requires the dsh web server to be reachable; without `host` the call fails with `unsupported`.
- Model `input` is reported as `["text", "image"]` unconditionally; per-model vision limits are a
  documented real-device caveat (`deploy/README.md`).
- Import is out of scope for dsh in this iteration.
