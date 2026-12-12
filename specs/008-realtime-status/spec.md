# 008-realtime-status 功能规格（执行中会话实时同步）

> Module: 008-realtime-status（执行中的会话实时同步 —— 跨工程主需求）
> 需求编号：008-realtime-status · 需求名称：执行中的会话实时同步
> Status: Planned
> Last Updated: 2026-12-09
> 涉及工程：`packages/sync-daemon`、`packages/hub-service`、`packages/hub-console`、`packages/sync-plugin-*`
> 关联文档：`docs/001-协议规范.md` §4.7/§7.11（008 新增契约）、模块规格 `specs/108-service-realtime/`、`specs/208-console-realtime/`、`specs/408-daemon-realtime/`、`specs/506-plugin-session-state/`

## 1. 模块概述

### 1.1 目的

打通「端侧 agent 执行中会话 → 3 秒实时上行 → hub 状态落库 → console 实时视图」的**执行中会话实时同步**链路：

```text
sync-plugin-*（list_running_sessions：各 agent 原生方式探测执行中会话）
  => sync-daemon（3 秒轮询循环：拉取执行中会话状态 + 增量上下文，推送到 hub）
     => hub-service（POST /api/v1/sessions/realtime：state=active 才视为「执行中的会话」）
  => hub-console（3 秒轮询循环：获取执行中会话最新状态 + 上下文新增内容）
     => 界面：左侧树固定「执行中」节点 / 标题图标 / 状态标签 / 刷新按钮 / 消息折叠 / Ctrl+Enter 发送
```

### 1.2 解决的问题

- 现状：所有插件 `state` 硬编码 `"idle"`，`sessions.state` 仅在建行时写一次；「会话正在执行」这一高价值状态
  从未上送 hub，console 也无法区分/聚焦执行中的会话。
- 用户需要在 agent 长任务（工具调用、批量生成）期间**实时观察**会话进展，而不是等 30 秒一轮的全量同步。

### 1.3 关键设计约束（来自需求原文）

1. daemon ⇒ hub：3 秒间隔请求循环，专门推送执行中会话的最新状态 + 上下文新增内容；
   **无进行中会话时发一次空请求（空数组）后暂停循环**。
2. hub-service：**只有收到「执行中」（active）状态的会话才是执行中的会话**，否则都是普通会话。
3. hub-console ⇒ hub-service：同构 3 秒轮询循环，获取执行中会话的最新状态 + 上下文新增内容；
   同样空请求一次后暂停；console 侧判定规则与 hub 一致。
4. 吐字中的（streaming/partial）消息**不收集**：仅收集已完成边界的上下文内容。

### 1.4 范围

- 包含：五个插件的执行中探测能力（`list_running_sessions`）、daemon 实时循环与推送、
  hub 实时接收端点 + `state` 更新路径 + 执行中会话查询 + transcript `since` 参数、
  console 3 秒轮询 + 左树「执行中」固定节点 + 标题图标/状态标签/刷新按钮 + 消息折叠 + 空 Thinking 隐藏 + 发送键位调整。
- 不包含：SSE 双向改造（仍单向 hub→daemon）、hub→console 推送通道（用 REST 轮询替代）、
  opencode-cli 的执行中探测（无常驻 server，⬜ 待真机，文档化为已知限制）。

## 2. 用户故事

- 作为端侧用户，我在 agent 执行长任务时，console 左树的「执行中」节点实时聚合各 host/agent 下正在执行的会话，
  点击即可观察其上下文实时增长。
- 作为 hub，我只在 daemon 上报 `state:"active"` 时把会话视为执行中的会话，其余（含 idle 上报、空数组）按普通会话处理，
  状态可回退。
- 作为 daemon，我每 3 秒向 hub 推送一次执行中会话的状态与增量 entries；无执行中会话时发一次空请求后暂停，
  不产生周期性空转流量。
- 作为 viewer/console，我在打开的执行中会话正文里看到「执行中」标签与 👁️‍🗨️ 图标，消息可折叠，Enter 换行、
  Ctrl+Enter 发送。
- 作为插件开发者，我按各 agent 原生能力（pi RPC get_state / opencode serve active API / dsh session.list running /
  pi-web sessions active）实现执行中探测，吐字中的消息不进入采集面。

## 3. 功能需求

### 3.1 sync-plugin-*（执行中探测，详见 506）

- FR-008-001: 五个采集插件 MUST 新增 RPC 方法 `list_running_sessions`，返回**当前执行中**的会话数组
  （`{nativeId, state:"active", updatedAt, title?, cwd?}`），无则空数组（806 见 506 规格）。
- FR-008-002: pi-cli MUST 以常驻 `pi --mode rpc` 探针子进程（每执行中会话一个）读取 `get_state` 的
  `isStreaming || isCompacting` 作为 active 判据；候选会话（文件 mtime 新鲜或已在探测池）由 mtime 窗口触发建池
  （已对照 pi 源码核实：`rpc-mode.ts:466` 处理 get_state，`rpc-types.ts` RpcSessionState 含 isStreaming/isCompacting）。
- FR-008-003: opencode-serve MUST 以 `GET /api/session/active` 的返回集合判定 active；
  解析接受 map（`data` 键集合）与数组双形态（防御版本漂移，⬜ 真机校准；提交见 20261212 审查）。
- FR-008-004: dsh MUST 以 web RPC `session/list` 的 `running` 字段判定 active（冷安全，不激活 Agent）；
  `_request` 包装已真机 E2E 验证（部署文档 §16.3），`running` 字段随真机持续校准。
- FR-008-005: pi-web MUST 以其 HTTP API 的 sessions 响应判定 active——真机取证（2026-12-12）：pi-web `GET /api/sessions` 将执行态放在顶层 `runningSessionIds` 数组（`getRunningRpcSessionIds`，`pi-web/app/api/sessions/route.ts`），会话项不带 active/running 字段；插件按该集合判定（提交 `3329946`）。
- FR-008-006: opencode-cli MUST 返回空数组（无常驻 server 无法探测），文档化为已知限制。
- FR-008-007: 全部插件：吐字中的消息 MUST NOT 进入采集面——pi/dsh 存档只在消息边界落盘（天然满足）；
  opencode 的 assistant `time.completed === undefined` 消息 MUST 被过滤；`read_session` delta MUST 只返回
  已完成边界（`ts > since`）。

### 3.2 sync-daemon（3 秒推送循环，详见 408）

- FR-008-008: daemon MUST 新增实时循环（间隔 `REALTIME_LIMITS.intervalMs = 3000`），
  `ControlState.paused` 时与 `syncAll` 同 gate。
- FR-008-009: 每轮 tick MUST 对每个 agent runtime 调 `list_running_sessions`，聚合 active 会话。
- FR-008-010: 对每个 active 会话 MUST 以缓存水位（manifest 得到的 `lastTimestamp/lastEntryId`）调
  `read_session`（delta）取增量 entries，与状态一起 `POST /api/v1/sessions/realtime` 批量推送。
- FR-008-011: active 集合为空时 MUST 发一次终态推送（此前 active 会话 `state:"idle"`；从未有 active 则空数组），
  然后暂停循环（interval 清除）；出现新 active 会话时 MUST 恢复循环。
- FR-008-012: 实时推送 MUST NOT 复用 30 秒 `syncAll` 的串行化（独立循环，各自 `syncing` 互斥防重叠 tick）。

### 3.3 hub-service（接收与查询，详见 108）

- FR-008-013: MUST 新增 `POST /api/v1/sessions/realtime`（Bearer）：按 `(agentId, nativeId)` 解析
  hubSessionId，批量更新 `state`（`"active"` 视为执行中，其余按普通会话）与标题/目录；有 entries 时走
  delta 合并（按 entryId 去重追加，同现有 sync 路径）；单批上限 `maxSessionsPerPush`。
- FR-008-014: `state` 更新 MUST 仅由实时端点驱动（manifest 建行时仍写 `state ?? "idle"`，sync 的 upsert
  保持既有行为不覆盖 state，实时端点是唯一动态状态来源）。
- FR-008-015: MUST 新增 `GET /api/hub/sessions/running`（Cookie，viewer 只读可访问）：返回
  `state='active'` 的会话摘要列表（执行中的会话集合）。
- FR-008-016: transcript 端点 MUST 支持 `since`（epoch 毫秒，排他）查询参数：仅返回 `ts > since` 的
  items，供 console 增量拉取上下文新增内容。
- FR-008-017: 实时推送 entries MUST inline（单会话估算 ≤ `maxInlineBytes`）；超限会话 MUST 跳过 entries
  仅推状态，由下一轮 30 秒全量同步兜底（`truncated` 标记不回退）。

### 3.4 hub-console（轮询与界面，详见 208）

- FR-008-018: console MUST 以 3 秒间隔循环 `GET /api/hub/sessions/running` 获取执行中会话最新状态；
  并对每个执行中会话以 `since=上次见到的最大 ts` 拉取 transcript 增量（上下文新增内容）；空数组收到一次后暂停循环。
- FR-008-019: console 判定规则与 hub 一致：仅 `state:"active"` 的会话为执行中的会话，其余为普通会话。
- FR-008-020: 左树 MUST 新增固定第一节点「执行中」：二级 node 为 `<host>|<agent>`，三级 node 为会话，
  图标 👁️‍🗨️，点击逻辑与普通会话节点一致（emit select）。
- FR-008-021: 正文顶部标题（`.transcript-title`）MUST 按状态加图标：普通 💬 / 执行中 👁️‍🗨️。
- FR-008-022: 正文顶部元数据（`.transcript-meta`）MUST 在执行中会话时左侧追加
  `<el-tag type="primary">执行中</el-tag>`。
- FR-008-023: 正文顶部右侧 MUST 新增「刷新」按钮：手动重新拉取当前会话内容。
- FR-008-024: 每条消息（`.turn`）MUST 可折叠：点击 `.turn-meta` 收放；工具调用/工具结果消息默认收起。
- FR-008-025: Thinking 区域内容为空时 MUST 不渲染该区域。
- FR-008-026: 输入区键位 MUST 改为 `Enter 换行 / Ctrl+Enter 发送`（原 Enter 发送 / Shift+Enter 换行）。

## 4. 关键实体

| 实体 | 说明 |
|---|---|
| `RunningSessionItem` | 插件返回的执行中会话项（nativeId/state/updatedAt/title?/cwd?） |
| `RealtimeRequest/RealtimeSessionItem` | daemon→hub 批量推送体（状态 + 可选 delta entries） |
| `RealtimeResponse` | hub 回执（updated + 每会话合并水位） |
| 执行中的会话 | hub/console 侧统一定义：`state === "active"`（由实时端点上报） |
| 实时循环水位 | daemon 侧每会话缓存 `lastTimestamp/lastEntryId`（来自 manifest），推送后按回执刷新 |

## 5. 验收场景

### 场景：会话执行中实时可见
- Given debian-pi 上 pi 会话正在执行工具调用
- When 3 秒循环运行
- Then console 左树「执行中」节点出现该会话（👁️‍🗨️），打开后标题带 👁️‍🗨️、meta 带「执行中」标签，
  上下文随工具结果落盘实时增长（吐字中的部分不出现）。

### 场景：会话结束后状态回退
- Given 上述会话执行结束
- When daemon 下一轮探测不到 active
- Then hub 收到 `state:"idle"` 终态推送，会话从「执行中」节点消失，`state` 回退普通会话，
  daemon 循环暂停（发一次空请求后）。

### 场景：无执行中会话时空转控制
- Given 全部 host 无执行中会话
- When daemon/console 循环各发送一次空请求
- Then 双方循环暂停，不产生周期性空流量；新会话开始执行时循环恢复。

## 6. 非功能需求

- NFR-008-001: 实时循环 tick 必须有界：单 tick 超时（插件调用 60s / hub 推送 30s）不阻塞下一 tick（互斥跳过）。
- NFR-008-002: pi-cli delta 读取 MUST 尾部窗口短路（tail window），避免每 3 秒全量解析大文件。
- NFR-008-003: opencode-serve delta 读取沿用分页（≤20 页），性能已知限制（⬜ 待真机评估）。
- NFR-008-004: 全部状态/错误可观测：daemon 日志记 tick 摘要（active 数/推送结果），hub 错误码稳定。
- NFR-008-005: console 轮询卸载/登出 MUST 清理（AbortController），无内存泄漏。

## 7. 依赖与风险

- 依赖：protocol 新增 DTO/常量（`REALTIME_LIMITS`、`SessionRunState` 等）→ docs/001 §4.7/§7.11 → 各模块规格。
- 风险 1：pi RPC 探针子进程与 TUI 单写者并发打开同一会话文件——仅调用只读 `get_state`，从不 prompt；
  pi 存档仅在 append 时写，探针不写（⬜ 真机验证不产生写抖动）。
- 风险 2：opencode-cli 无法探测执行中（已知限制，FR-008-006）。
- 风险 3：hub `state` 回退依赖 daemon 终态推送；daemon 崩溃时会话可能滞留 active——
  缓解：manifest 30 秒轮询不覆盖 state（状态只由实时端点驱动），滞留期间 console 显示执行中，
  下次 daemon 启动后第一轮 tick 纠正（⬜ 可接受，需用户确认）。
