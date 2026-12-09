# 506-plugin-session-state 功能规格（sync-plugin-* 部分）

> Module: 506-plugin-session-state（执行中会话探测：五个插件）
> 需求编号：008-realtime-status（插件子需求）
> Status: Planned
> Last Updated: 2026-12-09
> 关联：`specs/008-realtime-status/spec.md`（主设计）、docs/002-插件开发指南.md

## 1. 模块概述

### 1.1 目的

五个采集插件各自按 agent 原生能力实现 `list_running_sessions` RPC 方法：找到执行中的会话，
返回 active 数组；`read_session` delta 保证不收集吐字中的消息。

### 1.2 范围

- 包含：五个插件的 `list_running_sessions` + 各自 read 侧优化/过滤。
- 不包含：daemon 循环（408）、hub 接收（108）、UI（208）。

## 2. 功能需求

### 2.1 通用

- FR-506-001: 五个插件 MUST 新增 RPC 方法 `list_running_sessions`（参数 `{}`），返回
  `{sessions: RunningSessionItem[]}`（nativeId/state:"active"/updatedAt/title?/cwd?），无执行中会话返回 `[]`。
- FR-506-002: `state` 语义：仅 `"active"` 表示执行中；插件不得返回 idle 项（idle 集合对 daemon 无意义，
  终态推送由 daemon 侧用历史 active 项生成）。
- FR-506-003: `read_session` delta MUST 只返回已完成边界（`ts > since`）；吐字中（streaming）消息 MUST NOT 进入 entries：
  - pi/pi-web：存档仅消息边界落盘，天然满足；
  - opencode（serve/cli）：assistant 消息 `time.completed === undefined` MUST 过滤；
  - dsh：surface 事件天然完整（assistant/attempt 为 log-only，采集面已排除）。
- FR-506-004: 各插件 MUST 如实声明能力（`capabilities.watch: true`——支持实时探测）。

### 2.2 pi-cli（FR-506-005）

- MUST 以常驻 `pi --mode rpc --session <nativePath>` 探针池判定 active：
  - 候选 = 文件 mtime 新鲜（`REALTIME_LIMITS.piCandidateWindowMs`）或已在池；
  - `get_state` 的 `isStreaming || isCompacting === true` → active；
  - 连续 2 轮非 active → kill 探针、从池中移除；
  - 探针只调 `get_state`（只读），从不 prompt——不写会话存档（单写者安全）。
- `read_session` delta MUST 尾部窗口短路：只解析 tail 窗口内 `ts > since` 的条目；窗口内无满足条目
  → 直接返回空增量（不全量解析大文件）。

### 2.3 opencode-serve（FR-506-006）

- MUST `GET /api/session/active`，返回集合内的会话为 active（updatedAt 从 session list 缓存取或置 0）；
- HTTP 失败/404 → 视为无 active（全部 idle），日志 warn（不抛出）。

### 2.4 dsh（FR-506-007）

- MUST web RPC `session/list`（冷安全），`running === true` 的会话为 active；
- cold（agentAvailable=false）的会话 running 恒 false，天然排除。

### 2.5 pi-web（FR-506-008）

- MUST 以 pi-web HTTP API 的 sessions active 字段判定（接口形状 ⬜ 以真机响应校准；
  无该能力时返回 [] 并 warn）。

### 2.6 opencode-cli（FR-506-009）

- MUST 返回 `[]`（CLI 形态无常驻 server，无法探测执行中）——已知限制，文档化。

## 3. 错误处理

- 探测失败（进程超时/HTTP 失败/网络错误）→ 返回 `[]` + warn 日志（下一轮重试），不得让 daemon tick 崩。
- pi 探针池上限：单 daemon 进程内最多 8 个探针（软上限，超出淘汰最老非 active）。

## 4. 测试要点

- pi-cli：探针池建池/get_state 映射/回收（mock spawn）；delta tail 短路（构造大文件验证不全量读）。
- opencode-serve：active map 映射/HTTP 失败降级。
- dsh：running 过滤。
- pi-web/pi-cli read：吐字中过滤（opencode assistant completed undefined）。
