# 规格文档索引

**项目名称：** pi-agent-hub（多智能体会话汇总、只读查看与下发服务）
**版本：** 0.1.0（scaffold）
**技术栈：** pnpm workspace · Node(>=22.19) + TS · Express 5 + node:sqlite · Vue 3 + Element Plus · Tauri v2 · JSON-RPC over stdio
**文档生成时间：** 2026-11-10
**最后更新：** 2026-11-18

---

## 一、文档总览

| 层级 | 分类 | 文档数量 | 说明 |
|------|------|---------|------|
| 整体 | 项目级顶层文档 | 10 | 结构、技术、架构、宪法、整体规格/方案/数据模型/测试、检查清单（含索引 README） |
| 模块 | 公共模块（0XX） | 4 目录 / 8 文件 | protocol、pi-session、plugin-sdk、sync-session(004 需求，含 tasks/test-cases) |
| 模块 | hub-service（1XX） | 4 目录 / 8 文件 | HTTP 边缘、存储同步、引导、实时接收 |
| 模块 | hub-console（2XX） | 2 目录 / 4 文件 | console 前端、实时视图 |
| 模块 | sync-daemon-tray（3XX） | 1 目录 / 2 文件 | Tauri 托盘 |
| 模块 | sync-daemon（4XX） | 2 目录 / 4 文件 | 端侧守护、实时推送 |
| 模块 | sync-plugin-*（5XX） | 7 目录 / 16 文件 | pi-cli(CLI)/ opencode-serve / opencode-cli(CLI) / dsh / pi-web(Server API) / 会话运行态探测 / **pi-desktop 同步插件（PiDesktop 契约 v1）** |
| **合计** | | **21 目录 / 54 文件** | |

> 项目级顶层文档 10 个 + 模块级 21 目录（含 004/005/008/507 需求级 4 文件：spec/plan/tasks/test-cases）= 54 个文档文件。

---

## 二、项目级顶层文档

全局性的架构、技术、宪法等文档，定义项目基线和开发准则。

| 文档 | 路径 | 说明 |
|------|------|------|
| **方案总纲** | [ARCHITECTURE.md](./ARCHITECTURE.md) | 系统整体架构（含规划 vs 落地差异表） |
| **技术选型** | [TECH.md](./TECH.md) | 核心技术栈、依赖版本、选型要点 |
| **宪法原则** | [constitution.md](./constitution.md) | 从源码提取的项目原则与既有约定 |
| **项目结构** | [STRUCTURE.md](./STRUCTURE.md) | 目录/文件地图、路由清单、配置位置 |
| **检查清单** | [SPECS_CHECKLIST.md](./SPECS_CHECKLIST.md) | 规格文档完成度追踪 |

### 整体规格文档

描述跨模块的全局规格、方案与数据模型。

| 文档 | 路径 | 说明 |
|------|------|------|
| **整体规格** | [overall-spec.md](./overall-spec.md) | 系统级功能规格（用户故事 + FR/NFR） |
| **整体方案** | [overall-plan.md](./overall-plan.md) | 系统级技术方案（as-built） |
| **数据模型** | [overall-data-model.md](./overall-data-model.md) | 全局实体、SQLite schema、canonical、状态机、transcript |
| **测试用例索引** | [overall-test-cases.md](./overall-test-cases.md) | 全模块测试用例索引总览 |

---

## 三、公共模块（0XX）

### 001 — 公共协议（protocol）

> 全仓库契约与类型的唯一来源：配置模型、DTO、状态枚举、能力位、transcript 块。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [001-common-protocol/spec.md](./001-common-protocol/spec.md) | 契约范围与需求 |
| 技术方案 | [001-common-protocol/plan.md](./001-common-protocol/plan.md) | 类型组织实现 |

### 002 — pi 会话处理（pi-session）

> pi session format v3 的解析/校验/线性化/编码/序列化基座。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [002-common-pi-session/spec.md](./002-common-pi-session/spec.md) | 校验规则与编码契约 |
| 技术方案 | [002-common-pi-session/plan.md](./002-common-pi-session/plan.md) | 与 pi 上游对齐的实现 |

### 003 — 插件进程框架（sync-plugin-sdk）

> 插件 = 子进程 + JSON-RPC over stdio 的双侧框架（server/client）与错误归一。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [003-common-plugin-sdk/spec.md](./003-common-plugin-sdk/spec.md) | 进程边界与协议纪律 |
| 技术方案 | [003-common-plugin-sdk/plan.md](./003-common-plugin-sdk/plan.md) | NDJSON/RpcClient 实现 |

### 004 — session 同步全流程（sync-session）

> 跨工程需求：sync-plugin-pi-cli 采集 → sync-daemon manifest/差分同步 → hub-service 合并与查询 → hub-console 浏览（含 agent 登记与 Agents 页）。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [004-sync-session/spec.md](./004-sync-session/spec.md) | 端到端同步闭环需求 |
| 技术方案 | [004-sync-session/plan.md](./004-sync-session/plan.md) | agent 登记/查询与联调方案 |
| 任务清单 | [004-sync-session/tasks.md](./004-sync-session/tasks.md) | 实施任务 |
| 测试用例 | [004-sync-session/test-cases.md](./004-sync-session/test-cases.md) | 后端/UI/集成用例 |

### 005 — 项目目录同步（sync-workspace / FS Bridge）

> 跨工程需求：hub-console 经 hub-service（SSE 下发）、sync-daemon（主机真实 readdir/readFile）只读浏览工程目录；异步轮询、双层白名单。设计源头 docs/005-工程目录同步.md。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格（主设计） | [005-sync-workspace/spec.md](./005-sync-workspace/spec.md) | FS Bridge 链路、双层白名单、态机与错误码总纲 |
| 技术方案（主） | [005-sync-workspace/plan.md](./005-sync-workspace/plan.md) | 跨包实现方案与联调设计 |
| 任务清单 | [005-sync-workspace/tasks.md](./005-sync-workspace/tasks.md) | T001–T025 依赖有序任务 |
| 测试用例 | [005-sync-workspace/test-cases.md](./005-sync-workspace/test-cases.md) | 单测/API/UI/回归 40 例 |
| 模块规格 · hub-service | [105-service-sync-workspace/spec.md](./105-service-sync-workspace/spec.md) / [plan.md](./105-service-sync-workspace/plan.md) | 路由/内存态机/第一道白名单 |
| 模块规格 · hub-console | [201-console-sync-workspace/spec.md](./201-console-sync-workspace/spec.md) / [plan.md](./201-console-sync-workspace/plan.md) | 懒加载真实目录树/查看器/轮询 |
| 模块规格 · sync-daemon | [401-sync-daemon-sync-workspace/spec.md](./401-sync-daemon-sync-workspace/spec.md) / [plan.md](./401-sync-daemon-sync-workspace/plan.md) | fsAllowedDirs 终判/fs-bridge/事件分支 |

### 008 — 执行中会话实时同步（realtime-status）

> 跨工程需求：sync-plugin-* 探测执行中会话 → sync-daemon 3 秒推送状态+增量 → hub-service 状态落库 → hub-console 3 秒轮询与实时视图（固定「执行中」树节点/标题图标/状态标签/刷新按钮/消息折叠/Ctrl+Enter 发送）。设计源头本目录 spec/plan。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [008-realtime-status/spec.md](./008-realtime-status/spec.md) | 跨工程总纲与功能需求 |
| 技术方案 | [008-realtime-status/plan.md](./008-realtime-status/plan.md) | 协议设计与各层实现方案 |
| 任务清单 | [008-realtime-status/tasks.md](./008-realtime-status/tasks.md) | T001–T034 依赖有序任务 |
| 测试用例 | [008-realtime-status/test-cases.md](./008-realtime-status/test-cases.md) | 单测/API/UI/真机 E2E |
| 模块规格 · hub-service | [108-service-realtime/spec.md](./108-service-realtime/spec.md) / [plan.md](./108-service-realtime/plan.md) | realtime 端点/running 查询/transcript since |
| 模块规格 · hub-console | [208-console-realtime/spec.md](./208-console-realtime/spec.md) / [plan.md](./208-console-realtime/plan.md) | 轮询 composable/树节点/正文增强 |
| 模块规格 · sync-daemon | [408-daemon-realtime/spec.md](./408-daemon-realtime/spec.md) / [plan.md](./408-daemon-realtime/plan.md) | RealtimeLoop/暂停恢复/终态推送 |
| 模块规格 · sync-plugin-* | [506-plugin-session-state/spec.md](./506-plugin-session-state/spec.md) / [plan.md](./506-plugin-session-state/plan.md) | 五插件执行中探测（pi 探针池/opencode active/dsh running/pi-web） |
| 模块规格 · pi-desktop 插件 | [507-plugin-pi-desktop/spec.md](./507-plugin-pi-desktop/spec.md) / [plan.md](./507-plugin-pi-desktop/plan.md) / [tasks.md](./507-plugin-pi-desktop/tasks.md) / [test-cases.md](./507-plugin-pi-desktop/test-cases.md) | PiDesktop 契约 v1：设置分区「中枢服务」+ daemon 子进程监督（复用 daemon/pi-web adapter） |

---

## 四、hub-service（1XX）

### 101 — HTTP 边缘与 API（http）

> Express 应用、daemon/console 鉴权、SSE 下行、静态托管。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [101-service-http/spec.md](./101-service-http/spec.md) | 路由、鉴权、SSE 需求 |
| 技术方案 | [101-service-http/plan.md](./101-service-http/plan.md) | 分轨鉴权与 SseHub 实现 |

### 102 — 存储与同步（storage）

> SQLite 会话索引、hubSessionId 派生、同步合并（JSONL 镜像）、transcript、搜索过滤。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [102-service-storage/spec.md](./102-service-storage/spec.md) | 合并语义与读取契约 |
| 技术方案 | [102-service-storage/plan.md](./102-service-storage/plan.md) | 事实源 + 索引实现 |

### 103 — 配置与引导（bootstrap）

> 配置加载（JSON/YAML）、校验、数据目录派生与监听启动。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [103-service-bootstrap/spec.md](./103-service-bootstrap/spec.md) | 配置优先序与校验 |
| 技术方案 | [103-service-bootstrap/plan.md](./103-service-bootstrap/plan.md) | 引导实现 |

---

## 五、hub-console（2XX）

### 201 — 前端壳（console-shell）

> Vue3 SPA：登录、会话列表、会话正文只读查看、主机列表、API 客户端。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [201-console-shell/spec.md](./201-console-shell/spec.md) | 页面与渲染安全需求 |
| 技术方案 | [201-console-shell/plan.md](./201-console-shell/plan.md) | Vite/Vue3 组装与净化实现 |

### 202 — session 上下文查看器（console-session-viewer）

> 单页三栏只读查看器：左栏项目→`<host>|<agent>`→会话三级树，主区会话上下文滚动动态加载（md-editor-v3 渲染），右栏虚拟文件树+文件查看器+子 agent 上下文。取代 201 的 Sessions/Agents/Hosts 多页结构。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [202-console-session-viewer/spec.md](./202-console-session-viewer/spec.md) | FR-202-001~032、验收场景与 NFR |
| 技术方案 | [202-console-session-viewer/plan.md](./202-console-session-viewer/plan.md) | 5 个只读 GET 接口、组件分解、LRU 缓存 |
| 任务清单 | [202-console-session-viewer/tasks.md](./202-console-session-viewer/tasks.md) | T001–T025 依赖有序任务 |
| 测试用例 | [202-console-session-viewer/test-cases.md](./202-console-session-viewer/test-cases.md) | 后端 19 + UI 13 + 构建回归 2 例 |

---

## 六、sync-daemon-tray（3XX）

### 301 — 托盘守护与打包（sync-daemon-tray）

> Tauri v2 托盘 + 配置界面：starter 启动链（内置/系统 node + npx 兜底）、进程级启停、textarea 配置编辑与校验、登录自启、单实例、Win/macOS 安装包 GitHub Actions（含 Node v26.13.0）。
> 原 301-tray-supervisor 已更名合并为本模块（spec 附录 A 保留旧 FR 映射）。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [301-sync-daemon-tray/spec.md](./301-sync-daemon-tray/spec.md) | 托盘守护/启动链/配置/自启/打包需求 |
| 技术方案 | [301-sync-daemon-tray/plan.md](./301-sync-daemon-tray/plan.md) | Tauri/Rust + starter + 组装脚本 + CI 方案 |
| 任务清单 | [301-sync-daemon-tray/tasks.md](./301-sync-daemon-tray/tasks.md) | 依赖有序任务 T001–T023 |
| 测试用例 | [301-sync-daemon-tray/test-cases.md](./301-sync-daemon-tray/test-cases.md) | starter/启动链/菜单/配置/打包/E2E 共 29 例 |

---

## 七、sync-daemon（4XX）

### 401 — 端侧守护进程（sync-daemon）

> 插件管理、manifest→差分→同步、SSE 事件分派、本地控制 API。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [401-sync-daemon/spec.md](./401-sync-daemon/spec.md) | 同步/下行/控制需求 |
| 技术方案 | [401-sync-daemon/plan.md](./401-sync-daemon/plan.md) | 插件/spawn 与事件循环实现 |

---

## 八、sync-plugin-*（5XX）

### 501 — pi 插件（plugin-pi-cli / CLI 调用）

> pi 会话读取（原生即 canonical）、spawn `pi --mode rpc` 下发、导入与原生导出。**基于 CLI 调用形态**（`pi run`）。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [501-plugin-pi-cli/spec.md](./501-plugin-pi-cli/spec.md) | 读取/下发/导入需求（CLI 形态） |
| 技术方案 | [501-plugin-pi-cli/plan.md](./501-plugin-pi-cli/plan.md) | 差异读取与 RPC 实现 |

### 502 — opencode 插件（plugin-opencode-serve / Server API）

> 以 HTTP 对接 opencode v2 server（`opencode serve` 常驻）读取/下发/模型；**基于服务 API 形态**。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [502-plugin-opencode-serve/spec.md](./502-plugin-opencode-serve/spec.md) | Server API 对接与读取需求 |
| 技术方案 | [502-plugin-opencode-serve/plan.md](./502-plugin-opencode-serve/plan.md) | HTTP v2 组装实现 |

### 503 — dsh 插件（plugin-dsh）

> 直读 dsh session.vN.jsonl[.zstd]，归一 canonical（custom 占位）；deliver/import 不支持。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [503-plugin-dsh/spec.md](./503-plugin-dsh/spec.md) | zstd 读取与归一需求 |
| 技术方案 | [503-plugin-dsh/plan.md](./503-plugin-dsh/plan.md) | 扫描/解码实现 |

### 504 — pi-web 插件（plugin-pi-web / Server API）

> **pi 适配器的 Server API 形态**：以 HTTP 对接独立部署的 pi-web（Next server，进程内 agent），
> 供 006 模型信息同步与 007 消息下发（文本/模型/思维/图片内联 base64）；采集走磁盘（与 pi-web 同源 `~/.pi/agent`）。
> 与 501（CLI 形态）形成 pi 宿主的两套接入实现；真机（.100）已验证通过。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [504-plugin-pi-web/spec.md](./504-plugin-pi-web/spec.md) | 模型/下发/图片/能力降级需求 |
| 技术方案 | [504-plugin-pi-web/plan.md](./504-plugin-pi-web/plan.md) | Server API 对接与真机结论 |

### 505 — opencode CLI 插件（plugin-opencode-cli / CLI 调用）

> opencode 适配器的 **CLI 形态**：逐次 spawn `opencode` CLI（`session list/export/run/models`）读取/下发/模型；
> 与 502（Server API 形态）形成 opencode 宿主的两套接入实现。kind=`opencode-cli`。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [505-plugin-opencode-cli/spec.md](./505-plugin-opencode-cli/spec.md) | CLI 采集/下发/模型需求 |
| 技术方案 | [505-plugin-opencode-cli/plan.md](./505-plugin-opencode-cli/plan.md) | spawn CLI 实现 |

### 507 — Pi Desktop 同步插件（plugin-pi-desktop / PiDesktop 契约 v1）

> **Pi Desktop 专用的同步插件**（PiDesktop manifest `contract: 1`，不是 daemon 的 sync-plugin）：
> 设置分区「中枢服务」（enabled/hubUrl/hostName/hubToken）+ 面板状态页；Node 入口拉起并监督
> `@pi-agent-hub/sync-daemon` 子进程（`ELECTRON_RUN_AS_NODE` fork），daemon 装载
> `@pi-agent-hub/sync-plugin-pi-web` 对接 Pi Desktop 内嵌 pi-web（磁盘采集 + HTTP 下发）。
> 反向需求：`host.piwebBaseUrl` 暴露与 spawn 退路验证（落盘 knowledge-base）。

| 文档 | 链接 | 说明 |
|------|------|------|
| 功能规格 | [507-plugin-pi-desktop/spec.md](./507-plugin-pi-desktop/spec.md) | manifest/设置字段/daemon 监督/降级链 |
| 技术方案 | [507-plugin-pi-desktop/plan.md](./507-plugin-pi-desktop/plan.md) | 状态机/配置生成/E2E |
| 任务清单 | [507-plugin-pi-desktop/tasks.md](./507-plugin-pi-desktop/tasks.md) | T1–T14 |
| 测试用例 | [507-plugin-pi-desktop/test-cases.md](./507-plugin-pi-desktop/test-cases.md) | 单测/E2E/真机三组 |

---

## 九、模块编号一览

| 编号 | 模块名 | 英文名 | 分类 |
|------|--------|--------|------|
| 001 | 公共协议 | protocol | 公共（0XX） |
| 002 | pi 会话处理 | pi-session | 公共（0XX） |
| 003 | 插件进程框架 | sync-plugin-sdk | 公共（0XX） |
| 004 | session 同步全流程 | sync-session | 跨工程需求 |
| 101 | HTTP 边缘与 API | service-http | hub-service（1XX） |
| 102 | 存储与同步 | service-storage | hub-service（1XX） |
| 103 | 配置与引导 | service-bootstrap | hub-service（1XX） |
| 201 | 前端壳 | console-shell | hub-console（2XX） |
| 301 | 托盘守护 | tray-supervisor | sync-daemon-tray（3XX） |
| 401 | 端侧守护进程 | sync-daemon | sync-daemon（4XX） |
| 501 | pi 插件（CLI 调用） | plugin-pi-cli | sync-plugin（5XX） |
| 502 | opencode 插件（Server API） | plugin-opencode-serve | sync-plugin（5XX） |
| 503 | dsh 插件 | plugin-dsh | sync-plugin（5XX） |
| 504 | pi-web 插件（Server API） | plugin-pi-web | sync-plugin（5XX） |
| 505 | opencode CLI 插件（CLI 调用） | plugin-opencode-cli | sync-plugin（5XX） |
| 507 | Pi Desktop 同步插件（PiDesktop 契约 v1） | plugin-pi-desktop | pi-desktop 插件（5XX，非 daemon 插件） |

> 注：编号连续无跳号。004 为跨工程需求索引（含 spec/plan/tasks/test-cases）。

---

## 十、模块文档结构规范

每个模块目录 `NNN-name/` 下包含以下标准文档：

| 文件 | 命名 | 说明 |
|------|------|------|
| 功能规格 | `spec.md` | 定义模块的功能需求、用户故事、验收标准 |
| 技术方案 | `plan.md` | 模块的技术实现方案（as-built）、文件清单 |

> 如项目需要，模块目录还可扩展：`tasks.md`、`api.md`、`data-model.md`、`pages.md`、`test-cases.md`
> （本阶段未覆盖，overall-test-cases.md 已有索引预留）。

---

## 十一、快速导航

| 目标读者 | 推荐阅读顺序 |
|---------|-------------|
| **新加入开发者** | constitution.md → STRUCTURE.md → overall-spec.md → 对应模块 spec.md |
| **架构师 / Tech Lead** | ARCHITECTURE.md → TECH.md → overall-plan.md |
| **后端开发** | overall-data-model.md → 101/102/103 模块 |
| **前端开发** | STRUCTURE.md → 201-console-shell |
| **端侧/插件开发** | 401-sync-daemon → 501/502/503 插件 |
| **测试 / QA** | overall-test-cases.md → SPECS_CHECKLIST.md |
| **产品经理** | overall-spec.md → 模块 spec.md |

---

**文档维护者：** pi-agent-hub 开发团队
