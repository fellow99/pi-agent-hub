# 507-plugin-pi-desktop 实施方案（Plan）

> Module: 507-plugin-pi-desktop · 配套：`specs/507-plugin-pi-desktop/spec.md`
> 状态：Implemented（2026-12-11，以源码为准）· 最后更新：2026-12-11

## 1. 架构与职责边界

```
Pi Desktop（Electron 主进程）
  └─ PluginHost（@fellow99/pi-desktop-plugin-host，契约 v1）
       └─ pi-plugin-pi-desktop（本包，PiDesktop manifest, runtime: auto）
            ├─ settings 分区「中枢服务」（声明式四字段，pi-web 原生渲染）
            ├─ panel 分区「中枢服务」（dist/ui.js，iframe 沙箱，mount(el, ctx)）
            └─ dist/node.js（Node 入口）
                 ├─ host.config.get/secret 读取设置（token 走 secrets.json）
                 ├─ 生成 sync-daemon.json → 插件数据目录（0600 原子写）
                 └─ fork 子进程（process.execPath + ELECTRON_RUN_AS_NODE=1）
                      └─ @pi-agent-hub/sync-daemon（npm 0.1.3）
                           ├─ HubClient：manifest/sync/SSE ↔ hub-service
                           └─ 子进程 @pi-agent-hub/sync-plugin-pi-web（npm 0.1.3）
                                ├─ collect/read：磁盘 ~/.pi/agent/sessions
                                └─ deliver/model-info：内嵌 pi-web HTTP（options.server）
```

**职责边界（不可越）**：
- 插件不解析会话格式、不直连 hub、不修改 agent 存档（架构铁律 2/3）；
- daemon 子进程由插件 spawn，业务全在 daemon/插件家族（本工程既有代码）；
- 插件不直接写 hub，只写自己的配置与数据目录；
- 设置分区纯声明式（无需自绘），面板用宿主提供的 iframe 沙箱（无需自绘 React）。

## 2. 运行时模式适配

PiDesktop 契约 v1 双模式（inprocess/isolated）下插件代码逐字相同，宿主 API 是代理对象。
本插件在两种模式下差异收敛在一处——**spawn 命令**：

| 模式 | 宿主进程 | process.execPath | spawn daemon 的命令 |
|---|---|---|---|
| inprocess | Electron 主进程 | Electron 二进制 | `fork(execPath, [daemonMain, ...], { env: { ELECTRON_RUN_AS_NODE: "1" } })` |
| isolated | utilityProcess 子进程 | Electron 二进制（同） | 同上（⬜ G2 待 pi-desktop 真机验证；若不可用改走宿主 spawn 注入） |

`ELECTRON_RUN_AS_NODE=1` 使 Electron 二进制以纯 Node 运行（sync-daemon tray 的 starter 同款退路）。
依赖解析：daemon 的 PluginManager 按「自身包根 → pluginRoot → cwd」找 `@pi-agent-hub/sync-plugin-pi-web`；
插件把 daemon cwd 设为**插件包根**（其 node_modules 含两个 @pi-agent-hub 依赖），
并设 `pluginInstall: false`（禁用动态 npm install，纯本地解析）。

## 3. 生命周期状态机

```
disabled ──(enabled=true & hubUrl 非空)──▶ starting ──(daemon spawn 成功)──▶ running
   ▲                                          │                              │
   │                                          │ spawn 失败                    │ 异常退出
   │                                          ▼                              ▼
   │                                     error ◀───────────────────── restarting（退避 1s→60s）
   │                                       │  连续 10 次失败 → 停在 error（等 config.changed）
   └──(enabled=false / onShutdown)──────────┘
```

- `config.changed` 差分键：`enabled` / `hubUrl` / `hostName` / `hubToken` / `server` / `agentDir`；
  任何实质变更都走「停止（等 10s 强杀）→ starting」全重启，简单且状态可预测；
- 主动停止（enabled=false/onShutdown/配置变更）置 `stopping` 标志，退出事件不触发退避重启；
- daemon 退出回调读 `stopping` 区分主动/崩溃；
- 状态机每次迁移广播 `hub.status`（state/detail/restarts/配置版本号）。

## 4. 目录结构

```
packages/pi-plugin-pi-desktop/
├─ package.json          PiDesktop manifest + npm 固定依赖 0.1.3
├─ tsconfig.json         extends 根 base（strict/NodeNext）
├─ README.md             使用/安装/契约说明
└─ src/
   ├─ node.ts            插件 Node 入口（配置读取/daemon 配置生成/子进程监督/事件）
   ├─ ui.ts              面板 UI 模块（mount(el, ctx)：状态展示 + invoke 重启）
   ├─ host-api.ts        PluginHostAPI 本地接口定义（契约 v1 + piwebBaseUrl 防御扩展）
   ├─ config.ts          设置值 → daemon 配置（纯函数，可单测）
   ├─ supervisor.ts      daemon 子进程监督（spawn/退避/优雅停止，可单测退避序列）
   └─ __tests__/         vitest：config.test.ts / supervisor.test.ts（纯函数/序列）
```

产物：`dist/{node,ui,config,supervisor,host-api}.js`（tsc）。`ui.js` 单一自包含文件
（宿主 iframe 沙箱直取，无 React/打包器——面板 DOM 原生 JS，与托盘同为无框架风格）。

## 5. 与既有工程的接口适配点

| 依赖 | 用法 | 版本 |
|---|---|---|
| `@pi-agent-hub/sync-daemon` | 子进程 CLI（`run --config`） | 0.1.3（npm 固定） |
| `@pi-agent-hub/sync-plugin-pi-web` | daemon 的 plugins[0]（cwd 解析） | 0.1.3（npm 固定） |
| `@fellow99/pi-desktop-plugin-host` | 运行时宿主（**不**进 dependencies——宿主提供，仅本地类型对齐手工维护） | 契约 v1 |

sync-daemon / sync-daemon-tray **无代码改动**（本需求为纯新增包 + 集成验证；
若真机暴露 spawn/配置问题，回到对应 4XX/3XX spec 补需求）。

## 6. 配置形状

插件设置（宿主 config.json / secrets.json）：
```jsonc
{ "enabled": false, "hubUrl": "", "hostName": "" }        // config.json
{ "hubToken": "phk_..." }                                   // secrets.json（password 字段）
```

生成的 daemon 配置（`<configRoot>/plugins/<id>/data/sync-daemon.json`，0600）：
```jsonc
{
  "hub": { "url": "http://127.0.0.1:12380", "token": "phk_…", "heartbeatSeconds": 30, "sse": { "retryMs": 3000 } },
  "host": { "name": "desktop-test", "labels": ["pi-desktop"] },
  "plugins": [{ "package": "@pi-agent-hub/sync-plugin-pi-web",
                "options": { "server": "http://127.0.0.1:<port>", "agentDir": "C:\\Users\\fello\\.pi\\agent" } }],
  "pluginInstall": false,
  "pluginAllowlist": ["@pi-agent-hub/*"],
  "pluginRoot": "<configRoot>/plugins/<id>/data/sync-daemon"
}
```

`server` 缺省（未拿到基址）时**不写该键**（插件传 undefined 剔除），504 插件按无 server 降级。

## 7. 测试策略

| 层 | 手段 | 覆盖 |
|---|---|---|
| 单测 | vitest（config 生成/状态迁移/退避序列/密钥剔除） | FR-507-004~014 纯逻辑面 |
| E2E（本机） | Docker hub（compose）+ plugin-host 宿主 harness（本地安装本插件，真 `~/.pi` 数据） | spec §5 两场景 |
| 真机 | Pi Desktop 设置页/面板手工（⬜ 待用户在真机确认；本机 E2E 替代验证数据链路） | TC-507-01/02/09/10 |

## 8. 风险

| 风险 | 对策 |
|---|---|
| G2 spawn 退路在 utilityProcess 不可用 | 降级链已设计（反向需求 R2）；E2E 在 inprocess 模式先验证，isolated 留真机 |
| 插件与托盘 daemon 同时跑 | pluginRoot 钉插件数据目录，状态文件隔离；hubSessionId 确定性，重复采集幂等 |
| token 泄漏 | password 走 secrets.json；daemon 日志纪律不含 token；插件 host.log 前过滤 |
| npm 固定版与 workspace 源码漂移 | 仓库内开发/测试用同一 registry 版（0.1.3 刚发布，与源码一致）；升级走 chore(release) |
