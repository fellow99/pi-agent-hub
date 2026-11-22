[English](./README.md) | 中文

# @pi-agent-hub/sync-plugin-opencode-cli

> `opencode` 适配器的 **CLI 形态**：每个操作都 spawn `opencode` 可执行文件，而不是对接常驻服务器。
> 适用场景是「交互式使用 opencode、不常驻 `opencode serve`」；HTTP 形态是
> `sync-plugin-opencode-serve`（kind `opencode`），两者可以并存，因为本插件使用 kind **`opencode-cli`**。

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

`maxConcurrency: 1` 是刻意的：每次下发都是一次阻塞的 `opencode run`，并发只会在 CLI 侧排队。

## 配置

| 选项 | 默认 | 含义 |
|---|---|---|
| `openCommand` | `opencode` | 可执行文件名/路径 |
| `cwd` | `$HOME` | 所有 CLI 调用的工作目录 |
| `timeoutMs` | 各调用默认值 | 覆盖 CLI 超时（list 30 s、export 60 s、deliver 10 min） |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-opencode-cli", "options": { "cwd": "/home/me/projects" } }
```

## 用到的命令

| 命令 | 用途 |
|---|---|
| `opencode session list --format json` | 会话列表（按 id 去重，保留最新 `updatedAt`） |
| `opencode session export <id>` | 完整会话文档（`info` + `messages`） |
| `opencode models` | 纯文本 `provider/model` 列表 |
| `opencode run --session <id> --format json --thinking [--model p/m] [--file <path>] -- <message>` | 下发一条消息 |
| `opencode session export <id>`（再次） | `export_native` 快照 |

所有调用都经 `runCli`，输出上限 64 MiB；一旦被截断即视为硬失败（采集需要可解析的完整 JSON）。

## 方法实现

| 方法 | 行为 |
|---|---|
| `list_sessions` | 解析 `session list --format json`，映射 id/title/updatedAt/cwd，按时间倒序 |
| `read_session` | `session export` → 从 `user` / `assistant` / `system` / `synthetic` 消息生成 canonical entries（`files` 里的图片变成 data-URI part）；按 `since` 差分；full 模式 `linearize` |
| `get_model_info` | 把 `opencode models` 的行解析成 `{provider, modelId}`；**没有 reasoning / 思考元数据**（`reasoning: false`、`input: ["text"]`、`thinkingLevels: ["off"]` —— ⬜ 待真机改进）；`currentModel: null` |
| `deliver` | `opencode run --session … --format json --thinking [--model] [--file …] -- <message>`；消息是 `--` 之后的单个 argv，换行/代码块原样保留且没有 shell 注入面。10 分钟超时 |
| `check_idle` | 恒为 `idle: true`（CLI 形态无驻留状态可查） |
| `import_session` | 抛 `unsupported` |
| `export_native` | `session export` → `<workDir>/native/<nativeId>.json`，返回 `sha256` + `bytes` |

## 说明与限制

- 每轮同步都要 shell 出去执行 CLI，采集成本与会话数量成正比。存档很大时优先选 serve 形态；
  不允许常驻服务器时选本插件。
- 思考档位与当前模型无法从 CLI 面获得，因此控制台的模型选择器对本 kind 展示的是保守投影。
- 不支持 opencode 1.x（只针对 v2 输出格式）。
