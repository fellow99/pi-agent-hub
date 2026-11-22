[English](./README.md) | 中文

# @pi-agent-hub/sync-plugin-opencode-serve

> `opencode` 适配器的 **Server API 形态**：以 HTTP 对接运行中的 `opencode` headless server
> （**v2.x，≥ 2.3.0**）。采集、模型信息与下发全部走 `/api/*`；已不再保留磁盘/SQLite schema 读取路径。

```jsonc
"piAgentHub": {
  "kind": "opencode",
  "protocolVersion": "1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": false, "losslessImport": false,
    "exportNative": true, "controlInterface": "native-api",
    "readStrategy": ["api"], "deliveryStrategy": ["api"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": { "net": ["127.0.0.1:*", "localhost:*"] },
  "timeouts": { "list": 30, "read": 120, "deliver": 600, "import": 1800 },
  "maxConcurrency": 2
}
```

## 配置

| 选项 | 默认 | 含义 |
|---|---|---|
| `server` | — | opencode server 基址，如 `http://127.0.0.1:4096`。除 `detect` 外所有方法必填 |
| `token` | — | Bearer token（优先于 `password`） |
| `password` | — | Basic 认证（`opencode:<password>`） |

```jsonc
{ "package": "@pi-agent-hub/sync-plugin-opencode-serve",
  "options": { "server": "http://127.0.0.1:4096", "password": "<opencode serve 打印的口令>" } }
```

> `opencode serve` 会随机生成口令并打印在启动日志里；必须在这里声明（或改用 token），
> 否则插件会尝试无鉴权调用。

## 用到的 HTTP 接口

| 调用 | 用途 |
|---|---|
| `GET /api/session` | 会话列表（id、title、`location.directory`、`time.updated`、`model`） |
| `GET /api/session/:id` | 会话信息（cwd、title） |
| `GET /api/session/:id/message?limit=200&cursor=…` | 分页取消息（最多 20 页），端侧只保留 `user` / `assistant` / `system` / `synthetic` |
| `GET /api/model` | 模型目录 |
| `GET /api/model/default` | 默认模型兜底 |
| `POST /api/session/:id/model` | 下发前切换模型 |
| `POST /api/session/:id/prompt` | 下发（`text`、`delivery: "steer"`，图片以 data-URI 放入 `files`） |
| `GET /api/experimental/session/:id/export` | `export_native` 的原生快照 |

## 方法实现

| 方法 | 行为 |
|---|---|
| `list_sessions` | `GET /api/session`，字段映射宽容（`info.*`、`time.updated`、`location.directory`），按 `updatedAt` 倒序 |
| `read_session` | 会话 info + 分页消息 → canonical entries（`parentId` 按顺序串联，full 模式 `linearize`）；`since` 差分；大包走 `entriesPath` |
| `get_model_info` | `/api/model` → provider/model/name/reasoning；思考档位是**占位值**（推理模型给 `["off","high"]`），待真机确认 v2 thinking 接口。当前模型优先取会话 `model`，再回退 `/api/model/default` |
| `deliver` | 可选 `POST /session/:id/model`，然后 `POST /session/:id/prompt`（`delivery: "steer"`，图片走 data-URI）。v2 headless 自动执行，插件无需维持事件连接 |
| `check_idle` | 恒为 `idle: true` —— `/api/session/active` ⬜ 未接 |
| `import_session` | 抛 `unsupported` |
| `export_native` | 下载 experimental export 端点 → `<workDir>/native/<nativeId>.json`，返回 `sha256` + `bytes` |

## 说明与限制

- **不再支持 opencode 1.x**：磁盘 schema 读取路径已移除。
- server 必须运行且 daemon 可达（`net: 127.0.0.1:*`、`localhost:*`）。典型部署是用 `pm2` 把
  `opencode serve` 常驻在固定端口。
- opencode 的消息可被编辑/重生成，属于历史改写。当前差分按时间戳过滤，改写可能被漏掉，
  需要请求一次 `mode=full` 重同步才能校正。
- `thinkingLevels` 与 `currentThinkingLevel` 是近似值（⬜ 待真机校准）。
