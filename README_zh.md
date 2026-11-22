[English](./README.md) | 中文

---

# pi-agent-hub

> **多智能体会话汇总、只读查看与受控下发。**
> 每台运行 agent 的机器上常驻一个 `sync-daemon`：它读取本机各 agent 自己的会话存档，把异构格式统一成
> **同一套 canonical 结构（pi session format v3）** 后用 REST 上行到中心 `hub-service`；
> 自研 `hub-console`（Vue 3 + Element Plus）负责会话列表、正文、工程文件树与子 agent 上下文，
> 并能通过 **SSE** 把一条聊天消息回推给指定的「主机 + agent + 会话」。
> **本工程不使用 `pi-web`** —— 会话查看器完全自研。

---

## 这是什么

各 agent（`pi`、`opencode`、`deepseek-harness` …）都把自己产生的会话存在运行它的那台机器上，格式各不相同。
`pi-agent-hub` 把这些散落的存档收敛成一份可浏览、可检索的镜像，**不 fork、不打补丁**：

| 关注点 | 承担者 | 方式 |
|---|---|---|
| 读取 agent 存档 | `sync-plugin-*`（每个 agent 一个子进程） | 直读存档 → agent API → CLI，由插件自行决定优先级 |
| 归一化 | `sync-plugin-*` | 异构存档 → **canonical pi v3 entries** |
| 调度与传输 | `sync-daemon` | `manifest → 时间戳差分 → REST 同步`，SSE 下行 |
| 存储权威 | `hub-service` | 合并进 pi v3 JSONL + SQLite 索引 |
| 查看 | `hub-console` | 只读查看器（列表 / 正文 / 文件 / 子 agent） |
| 对会话动手 | `hub-service` + `sync-daemon` + 插件 | SSE `deliver` → agent 自身的 ACP / 原生 API / CLI |

需要先知道的几条设计决定：

- **统一存储只有一种格式**：pi session **v3**（`JSONL` + pi 的目录布局）。镜像可被 `pi` 自身读取，是事实源；
  SQLite 只是索引，可随时重建。
- **插件是子进程**，用 JSON-RPC 2.0 over stdio（NDJSON）通信；插件崩溃或泄漏不会拖垮 daemon。
- **构造上只读**：console 侧会话内容路由全部是 `GET`；没有「编辑/删除会话」接口；查看路径永不写 native 存档。
- **下行只有 SSE**（hub → daemon）；执行结果走普通 REST（`ack` / `result`）。
- **不做 RBAC**：只有 `admin` / `viewer` 两种用户角色 + 每主机一个 daemon token，全部写在配置里。

---

## 架构

```text
┌──────────────────────── 主机（Windows / macOS / Linux）────────────────────────┐
│                                                                               │
│  pi (agentDir/sessions)   opencode (serve / CLI)   dsh (session.vN.jsonl.zstd) │
│         │ JSONL                  │ HTTP / spawn            │ JSONL + zstd     │
│         ▼                        ▼                         ▼                  │
│  sync-plugin-pi-cli / -pi-web / -opencode-serve / -opencode-cli / -dsh         │
│         ▲  JSON-RPC 2.0 over stdio（NDJSON，每个 agent 一个子进程）             │
│         │                                                                     │
│  sync-daemon ── 本地控制 API（127.0.0.1，token 文件）◄── sync-daemon-tray      │
│         │                                              （Tauri，Win/macOS）    │
└─────────┼──────────────────────────────────────────────▲──────────────────────┘
          │ REST 上行（manifest / sync / uploads / ack / result / fs / model-info）
          │                                              │ SSE 下行（deliver /
          ▼                                              │ import / fs_request /
┌─────────────────────────────────────────────────────┐  │ model_info_request）
│ hub-service（Node + Express 5 + node:sqlite）        │──┘
│  /api/v1/*   daemon 轨（Bearer token）              │
│  /api/hub/*  console 轨（Cookie + CSRF + 角色）     │
│  /hub/*      hub-console 构建产物                   │
│  镜像：<dataDir>/agent/sessions/**/*.jsonl（pi v3） │
│  索引：<dataDir>/hub.db                             │
└───────────────────────┬─────────────────────────────┘
                        │ 同源 XHR
                        ▼
              hub-console（Vue 3 SPA）
```

本工程**不接触 LLM 供应商**：不代理模型请求、不保存 API Key、不做推理托管。

---

## 包结构

pnpm workspace，12 个包，单包单职责。

| 包 | 职责 | 说明 |
|---|---|---|
| `@pi-agent-hub/protocol` | 共享契约：配置模型、DTO、状态枚举、能力位、transcript 块 | 纯类型，类型唯一来源 |
| `@pi-agent-hub/pi-session` | pi session v3 的解析 / 校验 / 线性化 / 编码 / 序列化 | 目录与文件名规则与 `pi` 一致 |
| `@pi-agent-hub/sync-plugin-sdk` | 插件进程框架：JSON-RPC/stdio server + client、错误归一、CLI 执行器 | daemon 与所有插件共用 |
| `@pi-agent-hub/sync-plugin-pi-cli` | pi 适配器 —— 直读存档 + `pi --mode rpc` 下发 | kind `pi` |
| `@pi-agent-hub/sync-plugin-pi-web` | pi 适配器 —— pi-web HTTP API 下发，磁盘采集 | kind `pi-web` |
| `@pi-agent-hub/sync-plugin-opencode-serve` | opencode 适配器，对接 `opencode serve` HTTP API（v2，≥ 2.3.0） | kind `opencode` |
| `@pi-agent-hub/sync-plugin-opencode-cli` | opencode 适配器，spawn CLI | kind `opencode-cli` |
| `@pi-agent-hub/sync-plugin-dsh` | deepseek-harness 适配器 —— zstd JSONL 采集 + dsh web RPC | kind `dsh` |
| `@pi-agent-hub/sync-daemon` | 端侧守护：插件监管、差分同步、SSE 事件分派、本地控制 API | `run [--config] [--once]` |
| `@pi-agent-hub/hub-service` | 中心服务：同步 API、SSE、console API、console 静态托管 | Express 5 + `node:sqlite` |
| `@pi-agent-hub/hub-console` | 控制台 SPA：登录、会话树、正文、虚拟文件树、子 agent、聊天框 | Vue 3 + Element Plus |
| `@pi-agent-hub/sync-daemon-tray` | Tauri v2 托盘：daemon 守护 + 配置编辑器 | 仅 Windows / macOS |

每个包都有自己的 `README.md`（英文）与 `README_zh.md`（中文），位于 `packages/<name>/`。

---

## 能力清单

图例：✅ 端到端已实现 · 🔶 部分 / 最小实现 · ⬜ 尚未实现。

| 能力 | 状态 | 位置 |
|---|---|---|
| 多主机接入（预配置 daemon token） | ✅ | `hub-service` 配置 `daemonTokens[]` |
| `manifest → 时间戳差分 → 合并` 会话汇总 | ✅ | `sync-daemon/src/daemon.ts`、`hub-service/src/session-store.ts` |
| 大负载 upload 流（创建 → gzip PUT → `entriesRef`） | ✅ | `/api/v1/uploads`、daemon `syncLarge` |
| pi v3 镜像 + 确定性 `hubSessionId` | ✅ | `hub-service/src/session-store.ts` |
| 只读正文分页 + 块原文读取 | ✅ | `/api/hub/sessions/:id/transcript`、`.../blocks/:seq/raw` |
| 全文搜索 | 🔶 仅 title / cwd 子串匹配（`/api/hub/search`） | `hub-service/src/app.ts` |
| 会话树（项目 → 主机\|agent → 会话） | ✅ | `/api/hub/session-tree` |
| 虚拟工程文件树 + 文件内容（从会话工具活动推导） | ✅ API（`/files`、`/files/content`）；console 当前渲染的是 FS Bridge 的真实目录树 | `hub-service/src/file-tree.ts` |
| 子 agent 调用列表 + 子上下文正文 | ✅ | `/subagents`、`/subagents/:id/transcript` |
| 图片 / 附件落盘（入站 base64 → sha256 寻址 → `url`） | ✅ | `sync-attachment-store.ts` |
| 消息下发（文本 + 图片 + 模型 + 思考深度 + 幂等键） | ✅ | `/api/hub/deliveries`、SSE `deliver` |
| 下发态机 + 取消 | ✅ | `hub-service/src/deliveries.ts` |
| 断线待办补齐 | 🔶 hub 提供 `GET /api/v1/deliveries?state=pending`，但 daemon 尚未轮询它 | `hub-service`、`sync-daemon` |
| 模型目录 / 会话当前模型 | ✅ | `/api/hub/model-info-requests`、SSE `model_info_request` |
| 主机文件系统浏览（FS Bridge，只读，双层白名单） | ✅ | `/api/hub/fs-requests`、SSE `fs_request` |
| 会话导入（在目标 agent 上一次性新建） | ⬜ | `POST /api/hub/imports` 返回 `501`；插件 `import_session` 已存在 |
| 原生快照导出（`export_native`） | 🔶 | 插件与 daemon handler 已实现，hub/console 链路未接线 |
| SSE `Last-Event-ID` 补发 | ⬜ | 客户端会带该头，hub 侧无事件缓冲 |
| 保留期 / GC / pin | ⬜ | 配置键存在，无调度器 |
| daemon 侧脱敏规则 | ⬜ | 配置键存在，无实现 |
| 离线 spool 与重试预算 | ⬜ | 失败仅记日志，下一轮（30 s）再试 |
| 审计日志 / `/api/hub/audit` | ⬜ | — |
| console 界面 i18n | ⬜ | 界面文案当前为中文 |
| 托盘安装包（Windows NSIS / macOS DMG） | 🔶 | Tauri 应用与 CI 流程已有；未签名/未公证 |

---

## 四条链路

### 1. 会话汇总（上行，持续）

```text
plugin.list_sessions()  ──►  daemon  ──►  POST /api/v1/sync/manifest
                                            └─► 每个会话：status(new|ok|skipped)、lastTimestamp、lastEntryId
status != skipped  ──►  plugin.read_session({since, lastEntryId})
                        └─► canonical pi v3 entries（内联，或大包走 entriesPath）
                       ──►  POST /api/v1/sync/sessions/{hubSessionId}  {mode: delta|full}
                            └─► 合并：按 entryId 去重，追加（delta）或原子替换（full）
```

- `lastTimestamp: null` 表示「从未同步」→ 全量同步。
- `since` 为排他上界；同毫秒由插件侧用 `lastEntryId` 定位 tie-break。
- 估算超过 **8 MiB** 的负载改走 upload 流，不塞进 JSON body。
- pi 会话是树，镜像永远是**单链**：增量片段若不再续接已知 leaf，pi 插件回退 `mode=full` 重新线性化。

### 2. 消息下发（下行，SSE）

```text
console POST /api/hub/deliveries {sessionId, text, images?, model?, thinkingLevel?, policy}
  → hub：校验会话/主机 → 落库 delivery(queued) → SSE 事件 `deliver`
  → daemon：幂等表 → 空闲检查（native-api 插件）→ 下载图片
  → plugin.deliver() → agent 自身接口（pi RPC / pi-web API / opencode HTTP / opencode CLI / dsh RPC）
  → POST /api/v1/deliveries/{id}/ack → POST /api/v1/deliveries/{id}/result
  → daemon 触发该会话一次同步，让新一轮对话尽快出现在镜像里
```

hub 侧负责：同会话串行（单写者现实）、`policy: idle-only | force`、`idempotencyKey`、
图片限额（10 张 × 10 MB，总计 32 MB）与 10 分钟投递 TTL。

### 3. 工程目录浏览（FS Bridge，只读）

```text
console POST /api/hub/fs-requests {hostId, kind: list_dir|read_file, path}
  → hub：path 必须落在该主机已知会话 cwd 之内（字符串级判定，不访问真实文件系统）
  → SSE `fs_request` → daemon：ack → realpath + fsAllowedDirs 终判 → readdir/readFile
  → POST /api/v1/fs-requests/{id}/result → console 每 1 s 轮询 GET /api/hub/fs-requests/{id}
```

限额：文本 1 MiB、图片/视频/PDF 10 MB（base64 data URL）、单目录 2 000 项、请求 TTL 60 s。

### 4. 模型信息

```text
console POST /api/hub/model-info-requests {sessionId}
  → SSE `model_info_request` → daemon → plugin.get_model_info()
  → 脱敏投影（provider/modelId/name/reasoning/input/thinkingLevels）→ console 缓存 30 s
```

---

## 快速开始

### 环境要求

- **Node.js ≥ 22.19**（engine 要求，推荐 Node 24 LTS）—— 直接使用 `node:sqlite`、`node:zlib` 的 zstd
  与全局 `fetch`。
- **pnpm 11.7**（`packageManager` 字段）。
- 仅当需要构建托盘时，才需要 Rust/Cargo 与平台 WebView 依赖。
- Docker（可选），用于 compose 部署。

```bash
pnpm install
pnpm build        # 各包 tsc + console 的 vite build
pnpm typecheck
pnpm test         # vitest（hub-service / sync-daemon / sdk / 插件有真实单测）
```

### 本机跑通一套栈

```bash
# 1) hub-service 监听 127.0.0.1:8443，读取示例配置，并在 /hub/ 托管已构建的 console
HUB_CONFIG_FILE=./examples/hub-service.json pnpm dev:hub

# 2) console 开发服务器（Vite，/api 代理到 127.0.0.1:8443）—— 可选，与上一条二选一
pnpm dev:console

# 3) daemon：采集 ~/.pi/agent/sessions，连上面的 hub
pnpm dev:daemon -- --config ./examples/sync-daemon.json
#    追加 --once 可只跑一轮 manifest → sync 后退出
```

用 `examples/hub-service.json` 里的示例账号登录（`admin` / `change-me`、`viewer` / `change-me-too`），
**任何真实部署前必须改掉**。由 hub 托管时控制台在 `http://127.0.0.1:8443/hub/`，
Vite 下在 `http://127.0.0.1:5173/hub/`。

详见 [`examples/README.md`](./examples/README.md)。

### Docker 部署

```bash
# 先编辑 deploy/data/hub-service.json（替换占位口令与 daemon token）
docker compose -f deploy/docker-compose.yml up --build -d
# 控制台：http://<host>:12380/hub/     （nginx 是唯一对外暴露的端口）
```

三个服务：`hub-service`（`node:24-alpine`，内网 8000）、`hub-console`（nginx 静态，内网 80）、
`nginx`（反向代理，`12380:80`）。反代已关闭 SSE 缓冲。完整说明见 [`deploy/README.md`](./deploy/README.md)。

---

## 配置

### `hub-service` —— `~/.pi-agent-hub/hub-service.json`（也支持 `.yml` / `.yaml`）

解析顺序：命令行参数 → `HUB_CONFIG_FILE` → `~/.pi-agent-hub/hub-service.json`。
数据目录：`dataDir` → `PI_AGENT_HUB_HOME` → `~/.pi-agent-hub`。

```jsonc
{
  "server": { "port": 8443, "hostname": "127.0.0.1" },
  "dataDir": "~/.pi-agent-hub",
  "users": [
    { "username": "admin",  "password": "change-me",      "role": "admin"  },
    { "username": "viewer", "passwordHash": "scrypt$<salt>$<hex>", "role": "viewer" }
  ],
  "daemonTokens": [
    { "name": "laptop-win", "token": "phk_dev_laptop_win", "hostName": "laptop-win", "labels": ["dev"] }
  ]
}
```

- 至少要有一个 user；`daemonTokens` 允许为空（纯控制台部署）。
- `passwordHash` 支持 `scrypt$<salt>$<hex>`；`tokenHash` 支持 `sha256:<hex>`。明文值仅供开发，
  文件权限设 `0600`，并在服务前终止 TLS。
- **主机身份就是 token**：`daemonTokens[].name` 是全局 `hostId`（会话 ID、SSE 路由、投递归属都用它），
  `hostName` 只是展示名。

### `sync-daemon` —— `~/.pi-agent-hub/sync-daemon.json`

解析顺序：`run --config <path>` → `~/.pi-agent-hub/sync-daemon.json`。

```jsonc
{
  "hub": { "url": "http://127.0.0.1:8443", "token": "phk_dev_laptop_win",
           "heartbeatSeconds": 30, "sse": { "retryMs": 3000 } },
  "host": { "name": "laptop-win", "labels": ["dev"] },
  "plugins": [
    "./packages/sync-plugin-pi-cli",
    "@pi-agent-hub/sync-plugin-opencode-serve",
    { "package": "@pi-agent-hub/sync-plugin-dsh", "options": { "host": "http://127.0.0.1:8080" } }
  ],
  "pluginInstall": true,
  "pluginAllowlist": ["@pi-agent-hub/*"],
  "pluginRoot": "~/.pi-agent-hub/plugins",
  "fsAllowedDirs": ["D:\\pi-workspace"],

  "agents": {
    "pi": { "instances": [{ "name": "default", "agentDir": "~/.pi/agent" }],
            "deliver": { "enabled": true, "policy": "idle-only", "idleSeconds": 120 },
            "import": { "enabled": true, "allowedRoots": ["D:\\work"] } }
  }
}
```

必填：`hub.url`、`hub.token`、`host.name`，以及非空 `plugins` 数组（启动时校验）。

`fsAllowedDirs`（FS Bridge 白名单）：

| 取值 | 含义 |
|---|---|
| `null` / 省略 | 回退为已知会话 `cwd` 集合（每轮同步刷新） |
| `["/abs/path", …]` | 仅这些目录（条目做 `realpath` 归一；盘根或不存在的路径视为配置错误） |
| `[]` | 全禁 |

### 环境变量

| 变量 | 使用者 | 含义 |
|---|---|---|
| `HUB_CONFIG_FILE` | `hub-service` | 配置文件路径覆盖 |
| `PI_AGENT_HUB_HOME` | `hub-service` | 数据目录覆盖 |
| `PORT` | `hub-service` | 无 `server.port` 时的端口（默认 `8443`） |
| `HUB_CONSOLE_DIR` | `hub-service` | console 构建目录（默认 `../hub-console/dist`） |
| `PI_AGENT_HUB_NODE` | 托盘 | 启动 daemon 链路所用的 node 可执行文件 |
| `PI_AGENT_HUB_DAEMON` | 托盘 / starter | 显式指定 daemon 入口 |
| `PI_AGENT_HUB_STARTER` | 托盘 | 显式指定 starter 脚本 |
| `PI_CODING_AGENT_DIR` | pi 插件 | 传给 spawn 的 `pi` 进程（agent 目录） |

---

## HTTP API 总览

两条互不相干的鉴权轨：`/api/v1/*` 用 `Authorization: Bearer <daemon token>`；
`/api/hub/*` 用 console Cookie，非 `GET` 请求还需 `X-CSRF-Token` 且要求 `admin` 角色。

### daemon 轨 `/api/v1/*`

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/meta` | API 版本、服务器时间、限额 |
| POST | `/sync/manifest` | 上报会话清单，取回每会话水位 |
| POST | `/sync/sessions/{hubSessionId}` | 提交 canonical entries（`delta` / `full`，内联或 `entriesRef`） |
| POST | `/uploads` · PUT `/uploads/{uploadId}` | 大负载流（gzip NDJSON，`Digest: sha-256=…`） |
| GET | `/events` | SSE 下行（`deliver`、`import`、`export_native`、`fs_request`、`model_info_request`、`reset`） |
| GET | `/deliveries?state=pending` | 待办下发（可供补齐；daemon 尚未轮询） |
| POST | `/deliveries/{id}/ack` · `/deliveries/{id}/result` | 下发进度 / 终态 |
| GET | `/deliveries/{id}/images/{index}` | 下发图片下载（Bearer，按主机归属校验） |
| POST | `/imports/{id}/result` · `/exports/{id}/result` | 导入 / 原生导出结果（当前仅接受） |
| POST | `/fs-requests/{id}/ack` · `/fs-requests/{id}/result` | FS Bridge 回调 |
| POST | `/model-info-requests/{id}/ack` · `/model-info-requests/{id}/result` | 模型目录回调 |

### console 轨 `/api/hub/*`

| 区域 | 端点 |
|---|---|
| 认证 | `POST /auth/login`、`POST /auth/logout` |
| 主机 / agent | `GET /hosts`、`GET /tokens`（脱敏）、`GET /agents` |
| 会话 | `GET /sessions`、`GET /session-tree`、`GET /sessions/{id}`、`GET /sessions/{id}/transcript`、`GET /sessions/{id}/blocks/{seq}/raw`、`GET /search` |
| 附件 | `GET /sessions/{id}/attachments/{sha256}` |
| 派生视图 | `GET /sessions/{id}/files`、`GET /sessions/{id}/files/content`、`GET /sessions/{id}/subagents`、`GET /sessions/{id}/subagents/{subagentId}/transcript` |
| 下发 | `POST /deliveries`、`GET /deliveries/{id}`、`POST /deliveries/{id}/cancel` |
| 模型信息 | `POST /model-info-requests`、`GET /model-info-requests/{requestId}` |
| FS Bridge | `POST /fs-requests`、`GET /fs-requests/{requestId}` |
| 运维 | `GET /health` |
| 未接线 | `POST /imports` → `501`；`POST /reload` → 仅返回提示 |

正文路由单页最多 500 条（`tail`，`before` 为排他 `seq` 游标）；下发图片下载响应带 `Cache-Control: no-store`。

---

## 插件模型

插件就是一个 npm 包，`package.json` 里带 `bin` 与 `piAgentHub` 元数据。daemon spawn `node <bin>`，
在 stdio 上说 JSON-RPC 2.0 NDJSON（stdout 只放协议，stderr 走日志）。

| 方法 | 作用 |
|---|---|
| `initialize` | 握手：协议版本、daemon 版本、主机 id、agent id、工作目录、agent 配置 → 插件版本 + 能力位 |
| `detect` | 枚举本机 agent 实例 |
| `list_sessions` | 所有可见会话（`updatedAt`、标题、cwd） |
| `read_session` | 按 `since` / `lastEntryId` 返回 canonical entries，内联或 `entriesPath` + `sha256` + `count` |
| `deliver` | 通过 agent 自身接口把一条消息送进原生会话 |
| `get_model_info` | 模型目录 + 当前模型 / 思考深度 |
| `check_idle` | 下发前可选的空闲检查（单写者保护） |
| `import_session` | 从 bundle 新建原生会话 |
| `export_native` | 为同 kind 导入生成原生快照 |
| `ping` / `shutdown` | 健康检查 / 优雅退出 |

能力声明（`initialize` 结果与 `package.json` 一致）：

```jsonc
{ "collect": true, "deliver": true, "import": true, "losslessImport": true,
  "exportNative": true, "controlInterface": "acp | native-api | cli | null",
  "readStrategy": ["storage", "api", "acp", "cli"],
  "deliveryStrategy": ["acp", "api", "cli"],
  "largeReadMode": "temp-file | inline", "watch": false }
```

插件 spec 的解析顺序：本地路径 → daemon 自身 `node_modules` → `pluginRoot` → `process.cwd()`。
若解析失败且 `pluginInstall: true` 并命中 allowlist，则执行
`npm install --prefix <pluginRoot> --save-exact --ignore-scripts --no-audit --no-fund <spec>`。
插件进程崩溃后会被重新拉起，并自动重放 `initialize` 握手。

---

## 存储布局

```text
~/.pi-agent-hub/                                  # dataDir（PI_AGENT_HUB_HOME）
├── hub-service.json                              # hub 配置（也支持 .yml/.yaml）
├── hub.db                                        # node:sqlite 索引（可重建）
├── agent/sessions/<encoded-cwd>/<ts>_<hs_id>.jsonl   # pi v3 镜像，事实源
├── sync/<host>/<agent>/<hubSessionId>/<sha256>   # 入站图片/附件存储
├── uploads/<uploadId>                            # 在途大负载（TTL 1 h）
├── deliveries/<deliveryId>/images/<index>        # 下发图片
├── sync-daemon.json                              # daemon 配置
└── plugins/                                      # pluginRoot（默认）
    ├── node_modules/                             # 动态安装的插件
    ├── .work/<kind>/                             # 插件工作区（entries 导出、原生快照）
    ├── logs/sync-daemon.log                      # daemon 与 starter 日志
    ├── daemon-control.json                       # 控制 API 端口 + token（0600）
    └── deliveries-done.json                      # 本地下发幂等表（7 天）
```

镜像文件命名沿用 pi 自己的规则：目录 = `--` + cwd（`/ \ :` 映射为 `-`）+ `--`，
文件 = `<ISO 时间戳，[:.]→-> _<sessionId>.jsonl`。`hubSessionId` 确定性派生为
`hs_ + base64url(sha256(hostId \0 agentId \0 nativeId))[0..26]`，因此同一 native 会话被重复采集也不会产生第二份镜像。

---

## 端侧形态：托盘与 Linux 守护

| 平台 | daemon 守护 | 说明 |
|---|---|---|
| Windows / macOS | `sync-daemon-tray`（Tauri v2） | 托盘菜单：配置 / 暂停-继续 / 退出；`sync-daemon.json` 编辑器；开机自启；单实例；starter 按退避重拉 |
| Linux / headless | `pm2` 或 `systemd`（用户级） | `pm2 start "<npm root -g>/@pi-agent-hub/sync-daemon/dist/main.js" --name pi-agent-hub-sync -- run --config ~/.pi-agent-hub/sync-daemon.json` |

托盘不碰业务：它 spawn starter（`sync-daemon-starter.js`），starter 负责解析 daemon 入口
（环境变量覆盖 → 内置 `node_modules` → 全局 npm）、透传信号，并以指数退避重拉崩溃的 daemon
（连续 5 次启动即退出则放弃）。

daemon 还暴露一个回环控制 API（随机端口，token 写入 `plugins/daemon-control.json`，权限 `0600`）：

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/local/status` | 暂停标志、主机、插件列表 |
| POST | `/local/pause` · `/local/resume` | 暂停 / 恢复定时同步 |
| POST | `/local/sync-now` | 立即跑一轮同步 |
| GET | `/local/logs?tail=200` | 读取 daemon 日志尾部 |
| POST | `/local/quit` | 优雅退出 |

---

## 命令与脚本

| 命令 | 作用 |
|---|---|
| `pnpm install` | 安装 workspace |
| `pnpm build` | 全包 `tsc` + console `vite build`（不含 Rust） |
| `pnpm typecheck` | 递归类型检查（console 用 `vue-tsc`） |
| `pnpm test` | 递归 vitest |
| `pnpm dev:hub` | 用 TypeScript 直接跑 `hub-service`（`tsx`） |
| `pnpm dev:console` | Vite 开发服务器 5173，`/api` → 8443 |
| `pnpm dev:daemon` | 启动 daemon（`dev:daemon -- --config <path>`） |
| `pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:build` | 构建托盘安装包（需 Rust） |

对外发布的包内部依赖统一用 `workspace:^`，只发 `dist/`；console 与托盘为 `private`。

---

## 文档地图

| 路径 | 内容 |
|---|---|
| [`docs/000-工程规划.md`](./docs/000-工程规划.md) | 工程规划：模块分工、三条流程、协议概要、里程碑、风险、开放问题 |
| [`docs/001-协议规范.md`](./docs/001-协议规范.md) | 逐字段协议规范：同步 REST、SSE、控制台 API、错误码、限额 |
| [`docs/002-插件开发指南.md`](./docs/002-插件开发指南.md) | 插件开发指南：元数据、JSON-RPC 契约、canonical 规则、监督与发布 |
| [`docs/004-会话同步-附属文件.md`](./docs/004-会话同步-附属文件.md) | 图片/附件落盘设计 |
| [`docs/005-工程目录同步.md`](./docs/005-工程目录同步.md) | FS Bridge（只读主机目录浏览）设计 |
| [`docs/006-模型信息同步.md`](./docs/006-模型信息同步.md) | 模型信息同步设计 |
| [`docs/007-下发聊天消息.md`](./docs/007-下发聊天消息.md) | 消息下发设计（文本、图片、模型、思考深度） |
| [`specs/`](./specs/README.md) | as-built 规格：架构、技术栈、结构、数据模型、各模块 `spec.md` / `plan.md` |
| [`deploy/README.md`](./deploy/README.md) | Docker Compose 部署与参考测试环境 |
| [`examples/README.md`](./examples/README.md) | 本机端到端联调 |

文档使用中文；代码、标识符与技术名词用英文。
文档证据标注口径：`✅ 源码核实`、`🔶 沿用他工程`、`⬜ 待验证`、`⚠️ 风险`。

---

## 已知限制

- **导入未接线**：插件实现了 `import_session` / `export_native`，daemon 也会转发事件，
  但 hub 端点返回 `501`，因此还无法从控制台发起。
- **搜索不是全文**：`/api/hub/search` 只在内存里过滤 `title` / `cwd`；无 FTS5 索引、无片段定位。
- **无 SSE 补发**：hub 不保留事件缓冲，重连的 daemon 依赖 REST `pending` 路由而不是 `Last-Event-ID`。
- **无保留期 GC、无审计、无 daemon 侧脱敏**：配置键为占位。
- **下发是尽力而为**：终态失败后不自动重试（`conflict` 只上报不重试）；10 分钟 TTL 与 5 次尝试计数
  在轮询时惰性判定。
- **单 hub 实例**：SSE 注册表、upload/FS/模型信息的内存态与 SQLite 写者都是进程内的；多副本 / HA 不在本期。
- **托盘安装包**未签名、未公证；Windows 需要 WebView2 运行时。

---

## 许可

MIT，见 [`LICENSE`](./LICENSE)。`pi`、`pi-web`、`opencode`、`deepseek-harness` 均为独立上游项目，
各自遵循自己的许可；本仓库只做外部集成。
