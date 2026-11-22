[中文](./README_zh.md) | English

# @pi-agent-hub/sync-plugin-sdk

> The plugin process framework. It defines the JSON-RPC 2.0 / stdio transport used between `sync-daemon` and every
> `sync-plugin-*`, the daemon-side client that spawns and supervises a plugin child process, the error model, and a
> small CLI runner for plugins that shell out to an agent.

```bash
pnpm --filter @pi-agent-hub/sync-plugin-sdk build
```

## Pieces

| Module | Exports | Purpose |
|---|---|---|
| `jsonrpc.ts` | `JsonRpcRequest`, `JsonRpcSuccess`, `JsonRpcFailure`, `JsonRpcMessage`, `isRequest`, `isResponse`, `encodeLine` | NDJSON framing (one JSON object per line) |
| `server.ts` | `runPluginServer(handlers)`, `sendNotification(method, params)`, `MethodHandler` | Plugin side: read stdin lines, dispatch by method, write responses |
| `client.ts` | `RpcClient`, `RpcClientOptions` | Daemon side: spawn, handshake, request/response, notification, supervision |
| `errors.ts` | `PluginError`, `toPluginError` | Stable error codes carried in `error.data.code` |
| `cli.ts` | `runCli(command, args, options)`, `CliResult`, `RunCliOptions` | Spawn an agent CLI with timeout, byte cap and exit-code handling |
| `fs.ts` | `expandHome`, `readJsonFile`, `ensureDir`, `ensureParent`, `sha256File` | Small shared helpers |

## Plugin side

```ts
import { runPluginServer } from "@pi-agent-hub/sync-plugin-sdk";

runPluginServer({
  initialize: async (params) => ({ pluginVersion: "0.1.2", protocolVersion: "1.0", capabilities: { /* … */ } }),
  detect: async () => ({ instances: [] }),
  list_sessions: async () => ({ sessions: [] }),
  read_session: async (params) => { /* returns SessionChunk */ },
  // deliver / get_model_info / check_idle / import_session / export_native / ping / shutdown …
});
```

Behaviour:

- stdout carries **protocol lines only**; diagnostics must go to stderr (`[plugin] …` prefix is conventional).
- Unknown method → JSON-RPC `-32601`.
- A thrown handler error becomes `-32000` with `error.data.code` taken from `PluginError.code` (or `error.code`),
  and `error.data.retryable: true` for `timeout`.
- Responding to `shutdown` exits the process on the next tick.
- Notification-style requests (no `id`) execute but produce no response.

## Daemon side

```ts
const client = new RpcClient({
  command: process.execPath,
  args: [binPath],
  handshake: { method: "initialize", params: initParams, timeoutMs: 20_000 },
  onLog: (line) => logger.info(line),
});
await client.request("list_sessions", {}, 60_000);
await client.close();
```

Key guarantees (each one exists because of a real incident in this repo):

- **Handshake replay**: the handshake is re-sent on every (re)spawn, so a restarted plugin is not left
  uninitialized.
- **Dead-process cleanup**: when the child exits or errors, the client drops its handle and rejects all in-flight
  requests; later calls restart the child instead of writing into a dead stdin.
- **EPIPE safety**: writes to a closed stdin are absorbed; the exit path is the single rejection source.
- **Timeouts**: every request has an explicit timeout and rejects with `code: "timeout"`.
- **Notifications** from the plugin (`sendNotification`) are delivered to `onNotification`.

## CLI runner

`runCli` is used by CLI-shaped plugins (`sync-plugin-opencode-cli`) and by any adapter that shells out:

| Option | Default | Behaviour |
|---|---|---|
| `cwd` | inherited | working directory |
| `env` | `process.env` merged | extra env |
| `timeoutMs` | `30_000` | `SIGTERM`, then `SIGKILL` after 2 s; rejects with `code: "timeout"` |
| `maxBytes` | `16 MiB` | stdout/stderr cap; `truncated` flag on the result |

Result: `{ exitCode, signal, stdout, stderr, truncated }`. A signal-only exit, spawn failure or timeout rejects with
`code: "agent_error"` / `"timeout"`.

## Notes

- No business logic: this package knows nothing about pi, opencode or dsh.
- The protocol version (`PLUGIN_PROTOCOL_VERSION`) and the plugin metadata contract live in
  `@pi-agent-hub/protocol`; the authoring guide is `docs/002-插件开发指南.md`.
- Published to npm (`publishConfig.access: public`).
