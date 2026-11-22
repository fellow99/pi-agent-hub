[English](./README.md) | 中文

# @pi-agent-hub/sync-plugin-sdk

> 插件进程框架。定义 `sync-daemon` 与所有 `sync-plugin-*` 之间的 JSON-RPC 2.0 / stdio 传输、
> daemon 侧拉起并监督插件子进程的客户端、错误模型，以及给「调用 agent CLI」类插件用的小型 CLI 执行器。

```bash
pnpm --filter @pi-agent-hub/sync-plugin-sdk build
```

## 组成

| 模块 | 导出 | 作用 |
|---|---|---|
| `jsonrpc.ts` | `JsonRpcRequest`、`JsonRpcSuccess`、`JsonRpcFailure`、`JsonRpcMessage`、`isRequest`、`isResponse`、`encodeLine` | NDJSON 分帧（一行一个 JSON 对象） |
| `server.ts` | `runPluginServer(handlers)`、`sendNotification(method, params)`、`MethodHandler` | 插件侧：按行读 stdin、按方法分发、写回响应 |
| `client.ts` | `RpcClient`、`RpcClientOptions` | daemon 侧：spawn、握手、请求/响应、通知、监督 |
| `errors.ts` | `PluginError`、`toPluginError` | 稳定错误码，置于 `error.data.code` |
| `cli.ts` | `runCli(command, args, options)`、`CliResult`、`RunCliOptions` | 带超时、字节上限与退出码处理的 agent CLI 执行器 |
| `fs.ts` | `expandHome`、`readJsonFile`、`ensureDir`、`ensureParent`、`sha256File` | 共享小工具 |

## 插件侧

```ts
import { runPluginServer } from "@pi-agent-hub/sync-plugin-sdk";

runPluginServer({
  initialize: async (params) => ({ pluginVersion: "0.1.2", protocolVersion: "1.0", capabilities: { /* … */ } }),
  detect: async () => ({ instances: [] }),
  list_sessions: async () => ({ sessions: [] }),
  read_session: async (params) => { /* 返回 SessionChunk */ },
  // deliver / get_model_info / check_idle / import_session / export_native / ping / shutdown …
});
```

行为：

- stdout **只放协议行**；诊断信息必须走 stderr（约定以 `[plugin] …` 前缀）。
- 未知方法 → JSON-RPC `-32601`。
- handler 抛错 → `-32000`，`error.data.code` 取自 `PluginError.code`（或 `error.code`），
  `timeout` 时 `error.data.retryable: true`。
- 响应 `shutdown` 后进程在下一个 tick 退出。
- 不带 `id` 的通知式请求会执行但不回响应。

## daemon 侧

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

以下保证都来自本仓库真实踩过的坑：

- **握手自动重放**：每次（重新）spawn 都会重发握手，重启后的插件不会停留在未初始化状态。
- **死进程清理**：子进程退出或出错时丢弃句柄并拒绝所有在途请求；之后的调用会重启子进程，
  而不是继续往已死的 stdin 写。
- **EPIPE 安全**：向已关闭的 stdin 写入会被吸收；退出路径是唯一的拒绝来源。
- **超时**：每个请求都有显式超时，超时以 `code: "timeout"` 拒绝。
- **通知**：插件通过 `sendNotification` 发出的通知会送到 `onNotification`。

## CLI 执行器

`runCli` 供 CLI 形态插件（`sync-plugin-opencode-cli`）以及任何需要调外部命令的适配器使用：

| 选项 | 默认 | 行为 |
|---|---|---|
| `cwd` | 继承 | 工作目录 |
| `env` | 合并 `process.env` | 追加环境变量 |
| `timeoutMs` | `30_000` | 先 `SIGTERM`，2 s 后 `SIGKILL`；以 `code: "timeout"` 拒绝 |
| `maxBytes` | `16 MiB` | stdout/stderr 上限，结果带 `truncated` 标志 |

结果：`{ exitCode, signal, stdout, stderr, truncated }`。仅凭信号退出、spawn 失败或超时，会以
`code: "agent_error"` / `"timeout"` 拒绝。

## 说明

- 不含业务逻辑：本包不认识 pi、opencode 或 dsh。
- 协议版本（`PLUGIN_PROTOCOL_VERSION`）与插件元数据契约在 `@pi-agent-hub/protocol`；
  编写指南见 `docs/002-插件开发指南.md`。
- 发布到 npm（`publishConfig.access: public`）。
