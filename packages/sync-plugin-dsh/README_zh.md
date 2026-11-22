[English](./README.md) | 中文

# @pi-agent-hub/sync-plugin-dsh

> `deepseek-harness`（`dsh`）适配器：读取 harness 自己的会话存档
> （`<sessionRoot>/<project>/<sessionId>/session.vN.jsonl[.zstd]`，zstd 在进程内解码、无原生依赖），
> 并通过 dsh web RPC（`POST /api/<method>`）下发消息。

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

## 配置

| 选项 | 默认 | 含义 |
|---|---|---|
| `sessionRoot` | 实例的 `sessionRoot` → `~/.dsh/sessions` | harness 会话存档根 |
| `host` | — | dsh web 基址，如 `http://127.0.0.1:8080`。`deliver` / `get_model_info` 必填 |
| `token` | — | web 访问令牌：插件用 `GET /?token=…` 换取会话 Cookie |
| `attachmentRoot` | `~/.dsh/attachments/v1/objects` | 内容寻址的附件对象库，用于把图片内联 |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-dsh",
  "options": { "host": "http://127.0.0.1:8080", "token": "<dsh web token>",
               "sessionRoot": "~/.dsh/sessions" } }
```

## 采集

| 步骤 | 行为 |
|---|---|
| 扫描 | `<root>/<project>/<session>/session.v*.jsonl[.zstd]`，每个会话取最新版本文件；`updatedAt` 取文件 mtime；`cwd` 由 `--<path>--` 项目目录名解码 |
| 解码 | `.zstd` 用 `node:zlib` 的 `zstdDecompressSync`，其余直接读 |
| 归一 | 只保留消息事件（`user/message`、`assistant/message`、`system/message`、`developer/message`）；permission/turn/step/job/request/session-log 等噪音事件被过滤。content blocks 映射为 `text` / `thinking` / `image` part |
| 图片 | `attachment.attachmentId`（`sha256:<hash>`）从对象库（`<hash[0..2]>/<hash>`）读取并转成内联 base64；对象缺失时降级为仅 mimeType 占位，不阻断同步 |
| 差分 | 按 `since`（排他）过滤；full 模式做校验并 `linearize` |

## 下发与模型信息（dsh web RPC）

传输：`POST <host>/api/<method>`，体为
`{ "type": "client-request", "rpcId": <uuid>, "method": …, "payload": { "args": … } }`；
鉴权 Cookie 由 `GET /?token=<token>` 换取。

| 方法 | dsh RPC | 说明 |
|---|---|---|
| `deliver` | `session/selectModel`（仅在设置了 `model`/`thinkingLevel` 时）→ `session/prompt` | `mode: "queue"`，content = 文本块 + 图片块（内联 base64）。单次 30 s；需要 `options.host` |
| `get_model_info` | `session/modelCatalog` | 分组 → `provider`，模型 → `modelId`/`name`；`reasoning.efforts[].id` 作为 `thinkingLevels`。当前模型/档位回退到目录 default（⬜ 会话级当前选择端点未确认） |
| `check_idle` | — | 恒为 `idle: true`；`session/active` 状态 ⬜ 未接 |

## 其他方法

| 方法 | 行为 |
|---|---|
| `list_sessions` | 为扫描到的每个会话返回 `{ nativeId, nativePath, updatedAt, cwd, state: "idle" }` |
| `import_session` | 抛 `unsupported`（`capabilities.import = false`；dsh 当前没有导入通道） |
| `export_native` | 复制会话文件（`.jsonl` 或 `.zstd`）到 `<workDir>/native/`，返回 `sha256` + `bytes` |

## 说明与限制

- 按原样读取格式版本（`session.vN`），取最新版本文件；插件从不升级或改写源文件。
- `deliver` 要求 dsh web 服务可达；未配置 `host` 时以 `unsupported` 失败。
- 模型的 `input` 一律上报为 `["text", "image"]`；各模型的实际视觉能力差异是已记录的真机注意事项
  （见 `deploy/README.md`）。
- 本期 dsh 不做导入。
