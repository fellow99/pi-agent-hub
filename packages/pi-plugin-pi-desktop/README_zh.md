# @pi-agent-hub/pi-plugin-pi-desktop

> [English](./README.md) | 中文

**Pi Desktop 专用同步插件**（PiDesktop 契约 v1）：把本机 pi 会话同步到 pi-agent-hub 中枢服务。
插件本身只做接线——设置分区「中枢服务」+ 一个被监督的 `@pi-agent-hub/sync-daemon` 子进程；
会话解析/归一/下发全部落在 daemon 家族（`sync-daemon` + `sync-plugin-pi-web`）。

## 它做什么

```
Pi Desktop 设置 → 中枢服务（enabled / hubUrl / hostName / hubToken）
        │
        ▼
本插件（dist/node.js，PiDesktop manifest, runtime: auto）
        │  fork(ELECTRON_RUN_AS_NODE) 子进程监督：崩溃退避重启、退出无残留
        ▼
@pi-agent-hub/sync-daemon（npm 0.1.3）
        │  JSON-RPC 子进程
        ▼
@pi-agent-hub/sync-plugin-pi-web（npm 0.1.3）
        ├─ collect/read：磁盘 ~/.pi/agent/sessions（无需 server）
        └─ deliver/model-info：内嵌 pi-web HTTP（options.server）
```

## 宿主契约（PiDesktop contract 1）

| 项 | 值 |
|---|---|
| Node 入口 | `./dist/node.js`（`export default async function (host)`） |
| UI 模块 | `./dist/ui.js`（面板「中枢服务」，自包含单文件） |
| 设置分区 | 「中枢服务」：`enabled`(boolean) / `hubUrl`(string) / `hostName`(string) / `hubToken`(password→secrets.json) |
| 权限 | `config.own`（恒授予：读写自己的配置；daemon 子进程自行出网，不经宿主网关） |
| 运行模式 | `auto`（desktop → isolated；inprocess 亦可，逐字相同） |

### host API 依赖面

- `host.config.get` / `host.config.secret("hubToken")` / `host.config.set`（单一写路径）；
- `host.events.on("config.changed")`（配置差分 → 启停/重启决策）；
- `host.events.emit("hub.status", {state, detail, restarts, pid})`（面板实时刷新）；
- `host.onShutdown`（优雅停止 daemon，SIGTERM→10s→进程树强杀）；
- `host.piwebBaseUrl`（**防御式读取**：契约 v1 尚未发布该字段，缺失时回退
  `PI_DESKTOP_PIWEB_BASE_URL` 环境变量，再缺省 undefined——采集不受影响，下发按 504 报 `unsupported`）。

反向需求（已落盘 `D:\knowledge-base\pi-workspace\20261211-plugin-platform-需求.md`）：
向 pi-desktop 插件平台请求 `host.piwebBaseUrl` 契约字段 + `ELECTRON_RUN_AS_NODE` spawn 退路真机验证。

## 本地开发与测试

```bash
pnpm install                       # 依赖 @pi-agent-hub/sync-daemon@0.1.3 + sync-plugin-pi-web@0.1.3（npm 固定版）
pnpm --filter @pi-agent-hub/pi-plugin-pi-desktop build
pnpm --filter @pi-agent-hub/pi-plugin-pi-desktop typecheck
pnpm --filter @pi-agent-hub/pi-plugin-pi-desktop test
```

E2E（本机 Docker hub + pi-desktop plugin-host 宿主环境）：见
`specs/507-plugin-pi-desktop/test-cases.md` §2 与 `logs/20261211-1/e2e/`（phase 工件，不入库）。

## 安装到 Pi Desktop

Pi Desktop 设置 → 插件（或 `pi-desktop plugin install npm:@pi-agent-hub/pi-plugin-pi-desktop@0.1.3`）：
安装后启用，在「设置 → 中枢服务」填中枢地址与令牌即可。数据落在
`~/.pi-desktop/plugins/pi-agent-hub__pi-plugin-pi-desktop/`（config / secrets / data/sync-daemon）。

## 边界（不做的事）

- 不解析会话格式、不直连 hub、不修改 agent 存档（架构铁律）；
- 不动 `~/.pi-agent-hub/plugins`（托盘 daemon 的状态根）——daemon 状态钉在插件数据目录；
- 不引入 pi 扩展双清单（本插件没有 agent 平面能力）。
