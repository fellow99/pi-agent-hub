[English](./README.md) | 中文

# @pi-agent-hub/sync-plugin-pi-web

> `pi` 适配器的 **Server API 形态**：会话仍从磁盘读取（`~/.pi/agent/sessions`，与 `pi-web` 同源），
> 但消息下发、模型信息与空闲探测都走独立部署的 **pi-web** Next.js 服务。
> 适用于「pi 跑在 pi-web 后面」的场景（参考测试机 `.100` 已验证）。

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

## 配置

| 选项 | 默认 | 含义 |
|---|---|---|
| `server` | — | pi-web 基址，如 `http://127.0.0.1:30142`。`deliver` / `get_model_info` 必填 |
| `agentDir` | 实例的 `agentDir` → `~/.pi/agent` | 会话读取目录 |
| `cwd` | 首个会话 cwd，否则 `$HOME` | 传给 `/api/models` 的项目目录 |
| `password` | — | Basic 认证口令（`pi:<password>`） |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-pi-web",
  "options": { "server": "http://127.0.0.1:30142", "agentDir": "~/.pi/agent" } }
```

## 方法实现

| 方法 | 实现 |
|---|---|
| `initialize` / `detect` | 解析 `agentDir` / `server`，由 agent 目录派生 `instanceId` |
| `list_sessions` | 磁盘扫描 `<agentDir>/sessions/<project>/*.jsonl`（扫描策略与 `sync-plugin-pi-cli` 一致） |
| `read_session` | 读取会话文件，支持 `since` 差分；full 模式返回 `linearize` 后的单链；大包走 `entriesPath` |
| `deliver` | `POST <server>/api/agent/<nativeId>`：按需 `set_model` → 按需 `set_thinking_level` → `prompt`（可带内联 base64 图片）。单次 HTTP 60 s |
| `get_model_info` | `GET <server>/api/models?cwd=…` → `modelList`、`defaultModel`、`thinkingLevels` 映射（`{"provider:modelId": [...]}`） |
| `check_idle` | 当前恒为 `idle: true` —— pi-web 的运行态字段 ⬜ 未接 |
| `import_session` | 抛 `unsupported`（`capabilities.import = false`） |
| `export_native` | 复制会话文件到 `<workDir>/native/<nativeId>.jsonl` 并返回 `sha256` |

## 说明与限制

- **采集完全不走服务端**：只读磁盘，因此 HTTP 服务挂掉也不影响镜像更新。
- 用到的 HTTP 面是 pi-web 的 agent 端点（`/api/agent/[id]`，`type: prompt | set_model | set_thinking_level`）
  与 `/api/models`。`specs/504-plugin-pi-web/` 里标 ⬜ 的字段映射仍需按新的 pi-web 版本做真机校准。
- `import` 有意关闭；一次性导入请用 `sync-plugin-pi-cli`（或将来补上的 pi-web 导入通道）。
- 下发是「发射即返回」：服务端接受 prompt 后插件即返回 `state: "completed"`，后续对话轮次由常规同步循环带回来。
