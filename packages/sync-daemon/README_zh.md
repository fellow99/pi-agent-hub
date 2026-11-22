[English](./README.md) | 中文

# @pi-agent-hub/sync-daemon

> 端侧守护进程。它为每个 agent 插件监管一个子进程，跑 `manifest → 时间戳差分 → 同步` 循环，
> 维持 SSE 下行，执行 `deliver` / `import` / `export_native` / `fs_request` / `model_info_request` 事件，
> 并对外（托盘）暴露一个回环控制 API。

```bash
pi-agent-hub-sync-daemon run [--config <path>] [--once]
# 开发态
pnpm --filter @pi-agent-hub/sync-daemon dev -- run --config ./examples/sync-daemon.json
```

`--once` 只跑一轮同步后退出（调试与 CI 冒烟用）。

## 职责

| 领域 | 模块 | 行为 |
|---|---|---|
| 配置 | `config.ts` | 加载 `<path>` → `~/.pi-agent-hub/sync-daemon.json`；校验 `hub.url`、`hub.token`、`host.name`、非空 `plugins`，并归一 `fsAllowedDirs` |
| 插件监管 | `plugin-manager.ts` | 解析 →（可选）`npm install` → 读 `piAgentHub` 元数据 → spawn `node <bin>` → `initialize` 握手 → `detect` |
| 同步循环 | `daemon.ts` | 每 30 s 一轮（串行；单轮超时则跳过下一拍）：逐插件 `list_sessions` → manifest → 逐会话 `read_session` → 同步 |
| 传输 | `hub-client.ts` | REST 带显式超时（请求 60 s / 同步 120 s / 传输 600 s）+ SSE 客户端（`Last-Event-ID`，3 s 重连） |
| 事件分派 | `daemon.ts`、`deliver-executor.ts` | `deliver`、`import`、`export_native`、`fs_request`、`model_info_request`、`reset` |
| 下发 | `deliver-executor.ts` | 同会话串行、本地幂等表、空闲检查、图片下载、ack/result、发后触发同步 |
| 主机文件系统 | `fs-bridge.ts` | 只读 `list_dir` / `read_file`，双层白名单 |
| 控制 API | `control.ts` | 回环 HTTP + 随机 Bearer token |
| 日志 | `logger.ts` | 结构化行写 stderr + `<pluginRoot>/logs/sync-daemon.log`；崩溃处理同步落盘 |

## 同步一轮

```text
每个 runtime：list_sessions()  →  ManifestAgent{sessions[]}
POST /api/v1/sync/manifest
对每个非 {skipped, quota, error} 的结果：
    read_session({agentId, nativeId, since: lastTimestamp, lastEntryId, workDir})
    entries = chunk.entries ?? read(entriesPath)
    若估算字节数 > 8 MiB：
        POST /api/v1/uploads → PUT gzip NDJSON（Digest: sha-256=…）→ 用 entriesRef 提交同步
    否则：
        POST /api/v1/sync/sessions/{hubSessionId} {mode, since, session, entries}
```

值得知道的细节：

- `agentId` 是派生的，不是配置的：`a_` + `sha256(hostId \0 kind \0 instanceName)[0..26]`（小写）——
  跨重启稳定、跨主机不撞车。
- SSE 连接在首轮同步**之前**启动且不 await，因此首轮很长的同步不会饿死事件流
  （否则 hub 侧会对 FS/模型信息请求报 `host_offline`）。
- 超过 30 s 的一轮直接跳过下一拍而不叠加；RSS 超过 1 GiB 会记一条告警。
- 单个插件 `list_sessions` 失败只记日志并跳过该插件（单点容错）。

## 处理的 SSE 事件

| 事件 | 动作 |
|---|---|
| `deliver` | `DeliverExecutor.execute` → 插件 `deliver` → `ack` / `result` → 该会话再同步一次 |
| `import` | 用 bundle 路径调插件 `import_session` → `POST /api/v1/imports/{id}/result` |
| `export_native` | 插件 `export_native` → `POST /api/v1/exports/{id}/result` |
| `fs_request` | `ack` → `FsBridge` → `POST /api/v1/fs-requests/{id}/result` |
| `model_info_request` | `ack` → 插件 `get_model_info` → `POST /api/v1/model-info-requests/{id}/result` |
| `reset` | 仅记日志。hub 侧提供了 REST `pending` 路由，但 daemon 尚未调用 —— 丢失的事件不会自动补拉 |

## 插件解析顺序

1. 本地路径（`/…`、`./…`、`../…`、`D:\…`）→ 直接加载，不安装。
2. 包名 → 依次从「daemon 自身包目录、`pluginRoot`、`process.cwd()`」向上找 `node_modules`。
3. 找不到且 `pluginInstall: true` 且命中 allowlist →
   `npm install --prefix <pluginRoot> --save-exact --ignore-scripts --no-audit --no-fund <spec>`。
4. 校验 `package.json`：`name`、`version`、`piAgentHub` 与 `bin`，缺一即 `plugin_invalid`。
5. spawn；之后任何重启都会重放 `initialize` 握手。

`pluginAllowlist` 支持精确名与 `@scope/*` 通配，默认 `["@pi-agent-hub/*"]`。

## 控制 API（回环）

daemon 监听 `127.0.0.1:<随机端口>`，并把 `{ port, token }` 写入 `<pluginRoot>/daemon-control.json`（`0600`）。
每个请求都需要 `Authorization: Bearer <token>`。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/local/status` | `{ paused, host, plugins[] }` |
| POST | `/local/pause` · `/local/resume` | 暂停/恢复定时同步（进程仍驻留） |
| POST | `/local/sync-now` | 立即跑一轮 |
| GET | `/local/logs?tail=200` | 读取 `logs/sync-daemon.log` 尾部 |
| POST | `/local/quit` | 优雅退出 |

## 下发安全

- **单写者**：同一 `(agentId, nativeSessionId)` 的下发串行排队，永不并发。
- **幂等**：已完成的 delivery id 落盘到 `<pluginRoot>/deliveries-done.json`（保留 7 天），重复事件直接回放结果。
- **空闲策略**：`idle-only`（默认）对 `native-api` 插件调用 `check_idle`，忙碌时报 `conflict` 而不写入；
  `force` 跳过检查。
- **图片**：下发图片按 sha256 校验后下载到 `<pluginRoot>/.work/deliveries/<id>/images/`，用后清理。

## 文件与目录

```text
~/.pi-agent-hub/sync-daemon.json        配置
~/.pi-agent-hub/plugins/                pluginRoot（默认）
├── node_modules/                       动态安装的插件
├── .work/<kind>/                       插件工作区（entries 导出、原生快照）
├── logs/sync-daemon.log                daemon 与 starter 日志
├── daemon-control.json                 控制 API 端口 + token（0600）
└── deliveries-done.json                本地下发幂等表
```

## 说明与限制

- **尚无脱敏**：`redaction.enabled` / `patternsFile` 会被接受但未实现。
- **无离线 spool**：失败的同步只记日志、下一轮重试；没有带容量上限与水位重放的磁盘队列。
- **无指标端点**：可观测性靠日志文件与控制 API 状态。
- `fsAllowedDirs: null` 会回退到上一轮发现的会话 `cwd` 集合；`[]` 表示全禁。
- daemon 刻意不做 Windows 服务：Windows/macOS 由托盘掌握其生命周期，Linux 用 pm2 或用户级 systemd。
