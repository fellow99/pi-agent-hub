# 507-plugin-pi-desktop 功能规格（Specification）

> Module: 507-plugin-pi-desktop
> 需求编号：507-plugin-pi-desktop · 需求名称：pi-desktop 专用的同步插件
> Status: Implemented（2026-12-11，以源码为准）
> Last Updated: 2026-12-11
> 源：`packages/pi-plugin-pi-desktop/src/{node,ui}.ts`
> 宿主契约：pi-desktop `@fellow99/pi-desktop-plugin-host` 契约 v1（PiDesktop manifest）
> 依据：`d:\pi-workspace\docs\014-插件机制.md`、`d:\pi-workspace\pi-desktop\packages\plugin-host\README.md`（✅ 已核实源码）

## 1. 模块概述

### 1.1 目的
**Pi Desktop 专用的同步插件**：把本机的 pi 会话（`~/.pi/agent/sessions`，与 Pi Desktop 内嵌 pi-web 同源）
持续同步到 pi-agent-hub 中心服务。插件本身不解析任何 agent 格式——它只负责
**拉起并监督一个 `@pi-agent-hub/sync-daemon` 子进程**（由 Pi Desktop 的插件宿主控制生命周期），
daemon 装载 `@pi-agent-hub/sync-plugin-pi-web` 完成采集/下发。

- 插件 = PiDesktop 契约 v1 包（`package.json` 顶层 `PiDesktop` 标记），`contract: 1`；
- 同步业务 100% 落在 sync-daemon + sync-plugin-pi-web（本工程既有包），插件只做生命周期与配置接线；
- 设置对话框新增「中枢服务」分区（声明式字段），另提供「中枢服务」面板标签页查看同步状态。

### 1.2 解决的问题
- 让 Pi Desktop 用户无需命令行、无需托盘：在**设置**里填中枢地址与令牌即可开始同步；
- 本机 pi 会话与 console/其它 agent 会话汇入同一 hub 镜像；
- daemon 以**子进程**形式运行（需求：子进程或线程，由 pi-desktop 环境控制）：
  崩溃不拖垮插件宿主，插件宿主退出时 daemon 无残留。

### 1.3 范围
- 包含：PiDesktop manifest（node/ui/settings/slots/permissions）、设置分区四字段、daemon 子进程
  拉起/监督/退避重启、配置差分重启、`hub.status` 状态事件、面板状态 UI、优雅停止。
- 不包含：会话解析（归 sync-plugin-pi-web）、hub 侧任何改动、托盘改动、
  下发/模型信息的真机验证（依赖 pi-web server，⬜ 待 R1 落地后复测）、
  git 分支（本需求不动分支）。

## 2. 用户故事
- 作为 Pi Desktop 用户，我在「设置 → 中枢服务」里打开开关、填中枢地址/本端名称/令牌，
  本机 pi 会话即开始同步到 hub，hub 控制台（console）能看到我的会话。
- 作为 Pi Desktop 用户，我能在「中枢服务」面板看到同步状态（已连接/重启中/异常），
  异常时错误摘要可见，并支持手动重启。
- 作为运维，插件与托盘守护的 daemon 互不干扰：插件把自己的 daemon 状态文件
  （日志/.work/幂等表）钉在插件数据目录，不与 `~/.pi-agent-hub/plugins` 混写。

## 3. 功能需求

### 3.1 插件契约（PiDesktop manifest）
- FR-507-001: `package.json` MUST 声明 `PiDesktop.contract = 1`、`node: ./dist/node.js`、
  `ui: ./dist/ui.js`、`slots: ["settings", "panel"]`、
  `settings.title = "中枢服务"`、`permissions: ["config.own"]`、`runtime: "auto"`。
- FR-507-002: 设置分区字段 MUST 为：`enabled`（boolean，default false）·
  `hubUrl`（string，中枢服务地址）· `hostName`（string，本端名称）·
  `hubToken`（password，本端令牌）。password 值 MUST 只落 `secrets.json`（宿主既有纪律），
  `host.config.get()` 永不回显。
- FR-507-003: `hostName` 缺省时插件 MUST 以 `os.hostname()` 回填（经 `host.config.set` 单一写路径），
  避免 hub 侧主机名为空。

### 3.2 daemon 配置与拉起
- FR-507-004: 插件 MUST 生成 daemon 配置并写入插件数据目录（`<configRoot>/plugins/<id>/data/`）：
  `hub.url/hub.token`、`host.name`、`plugins: [{ package: "@pi-agent-hub/sync-plugin-pi-web",
  options: { server, agentDir } }]`、`pluginInstall: false`、`pluginAllowlist: ["@pi-agent-hub/*"]`、
  `pluginRoot` 钉在插件数据目录子树（隔离托盘 daemon 状态文件）。
- FR-507-005: daemon MUST 以子进程拉起：`fork(process.execPath, [daemonMain, "run", "--config", cfg])`，
  env 注入 `ELECTRON_RUN_AS_NODE: "1"`（desktop isolated 插件进程的 process.execPath 为 Electron
  二进制），cwd = 插件包根（daemon 从 cwd 向上解析 `@pi-agent-hub/sync-plugin-pi-web` 的 node_modules），
  stdio pipe，stdout/stderr 行透传至 `host.log`。
- FR-507-006: 内嵌 pi-web 基址解析优先级 MUST 为：`host.piwebBaseUrl`（pi-desktop 契约扩展，
  防御式读取，⬜ R1 落地前不存在）→ 环境变量 `PI_DESKTOP_PIWEB_BASE_URL` → undefined。
  undefined 时 sync-plugin-pi-web 无 `server`：采集（磁盘）照常，下发/模型信息按 504 既有语义报
  `unsupported`（FR-504-009/010）。
- FR-507-007: agentDir MUST 按 `PI_CODING_AGENT_DIR` → `~/.pi/agent` 解析并作为
  sync-plugin-pi-web `options.agentDir`。

### 3.3 生命周期与监督
- FR-507-008: `config.changed` MUST 差分判断：`enabled` false→true 拉起 daemon；true→false 优雅停止；
  `hubUrl/hostName/hubToken/server/agentDir` 变更 → 停止旧进程并用新配置重启。
- FR-507-009: daemon 异常退出（非主动停止）MUST 指数退避重启：1s→2s→4s→…→60s 封顶；
  连续 10 次失败放弃重启，状态置 `error` 并广播，**不崩溃插件宿主**。
- FR-507-010: `host.onShutdown` MUST 同步等待 daemon 优雅停止（SIGTERM 后最多 10s 强杀进程树），
  退出 Pi Desktop 无 daemon 残留进程。Windows 语义降级如实说明：win32 下 SIGTERM 即
  TerminateProcess（立即强杀，优雅链不触发），POSIX 走完整「SIGTERM → 10s → 强杀」链。
- FR-507-011: 插件 MUST 广播 `hub.status` 事件（state: disabled/starting/running/restarting/error +
  detail + restarts 计数），面板与 SSE 消费。

### 3.4 日志与安全
- FR-507-012: `host.log` 写入 MUST NOT 包含 hubToken 明文（daemon 日志不含 token，透传行不做
  token 原文记录；插件自身日志只记 id/状态/错误摘要）。
- FR-507-013: daemon 配置文件（含 token）MUST 0600 原子写（临时文件 + rename）。

### 3.5 单元测试
- FR-507-014: 配置生成（字段映射/缺省降级）、状态机（启停/重启判定）、退避序列 MUST 有单测。

## 4. 关键实体
| 实体 | 说明 |
|---|---|
| PiDesktopManifest | `PiDesktop` 标记：contract/node/ui/settings/slots/permissions/runtime |
| PluginSettings | enabled / hubUrl / hostName / hubToken（password → secrets.json） |
| DaemonRuntime | 子进程句柄 + 状态机（disabled/starting/running/restarting/error） |
| hub.status 事件 | `{ state, detail, restarts, pid?, configVersion }` |

## 5. 验收场景
### 场景：设置页接线（真机 Pi Desktop）
前置：Pi Desktop ≥ 插件平台版（plugin-host 契约 v1），hub-service 运行。
1. 设置 → 中枢服务：四字段可见，保存后 `~/.pi-desktop/plugins/<id>/config.json` 与 `secrets.json` 落盘；
2. enabled=false 时无 daemon 进程；
3. enabled=true 后 daemon 进程出现，`~/.pi/agent/sessions` 会话出现在 hub 控制台；
4. 面板「中枢服务」标签显示 running；强杀 daemon → 数秒内 restarting → running。

### 场景：Docker 端到端（本机）
前置：`docker compose -f deploy/docker-compose.yml up`（hub-service/nginx:12380）。
用 `@fellow99/pi-desktop-plugin-host` 直接创建宿主 + 本地安装本插件：
1. `host.install(./packages/pi-plugin-pi-desktop)`；
2. `host.config.set(id, { enabled: true, hubUrl: "http://127.0.0.1:12380", hostName: "desktop-test", hubToken: "<daemonToken>" })`；
3. 等待 ≤45s（实时 tick 3s + 首轮 syncAll）→ hub 会话列表出现 `desktop-test` 的 pi 会话；
4. `host.config.set(id, { hubUrl: "http://127.0.0.1:12380/v2" })` → 旧 daemon 退出、新 daemon 起来（无重复进程）。

### 场景：密钥卫生
- secrets.json 0600；config.json 无 token；插件日志 grep 无 token 明文。

## 6. 关联
- 反向需求（pi-workspace 侧）：`D:\knowledge-base\pi-workspace\20261211-plugin-platform-需求.md`
  （G1: `host.piwebBaseUrl`；G2: ELECTRON_RUN_AS_NODE spawn 验证）
- 上游依赖：`@pi-agent-hub/sync-daemon@0.1.3`、`@pi-agent-hub/sync-plugin-pi-web@0.1.3`（npm 固定版）
- 契约源：`docs/002-插件开发指南.md`（daemon↔插件）、`docs/001-协议规范.md`（daemon↔hub）
