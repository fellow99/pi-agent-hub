# 408-daemon-realtime 功能规格（sync-daemon 部分）

> Module: 408-daemon-realtime（3 秒实时推送循环：端侧守护部分）
> 需求编号：008-realtime-status（sync-daemon 子需求）
> Status: Planned
> Last Updated: 2026-12-09
> 关联：`specs/008-realtime-status/spec.md`（主设计）、docs/001 §4.7

## 1. 模块概述

### 1.1 目的

在 sync-daemon 内新增 3 秒间隔的实时循环：向各插件探测执行中会话，拉取其增量上下文，
批量推送 hub（状态 + 新增内容）；无执行中会话时发一次空请求后暂停，出现执行中会话时恢复。

### 1.2 范围

- 包含：`realtime.ts`（RealtimeLoop）、daemon 启动接线、hub-client `realtime()`、水位缓存复用。
- 不包含：插件探测实现（506）、hub 接收（108）、manifest 30 秒轮询改动。

## 2. 功能需求

### 2.1 循环生命周期

- FR-408-001: `Daemon.start()` MUST 启动实时循环（与 SSE、30 秒 syncAll 并行），
  `ControlState.paused` 时 tick 直接跳过（与 syncAll 同 gate），pause/resume 无需重启循环。
- FR-408-002: 循环间隔 MUST 取 `REALTIME_LIMITS.intervalMs`（3000ms），常量来自 protocol。
- FR-408-003: tick MUST 互斥（`ticking` flag）：上一 tick 未结束则跳过本轮；不await SSE/不阻塞 stop()。

### 2.2 每轮行为

- FR-408-004: tick MUST 对每个 agent runtime 调插件 `list_running_sessions`（超时 60s），
  聚合 `state:"active"` 会话。
- FR-408-005: 对每个 active 会话 MUST 以 manifest 缓存水位（`lastTimestamp/lastEntryId`）调
  `read_session`（delta，超时 120s），把增量 entries（inline）与状态组装为
  `RealtimeSessionItem`；entries 估算 > `REALTIME_LIMITS.maxInlineBytes` 时省略 entries 并置
  `truncated:true`（30 秒全量同步兜底）。
- FR-408-006: tick MUST `POST /api/v1/sessions/realtime`（超时 30s）批量推送；推送后按响应
  刷新本地水位缓存（与 manifest 缓存同源同结构）。
- FR-408-007: active 集合为空时 MUST：此前无 active → 推送一次 `sessions:[]`（空请求）；
  此前有 active → 推送这些会话的 `{state:"idle"}` 终态项；两者之后 MUST 清除 interval（暂停循环）。
- FR-408-008: 暂停后若再次探测到 active 会话 MUST 重建 interval（恢复循环）。
- FR-408-009: 插件调用/hub 推送失败 MUST 仅记日志（stability），不中断循环；下轮重试。

## 3. 错误处理

- 插件超时/异常：该 agent 本轮跳过（其余 agent 继续）；日志含 agentId 与错误摘要。
- hub 非 2xx：整批不重试（状态以下一轮 manifest 为准），日志记状态码。
- 推送体超 `maxSessionsPerPush`：不会发生（active 会话数天然受限）；防御性截断并告警。

## 4. 测试要点

- 单测（realtime.test.ts，mock PluginManager/HubClient）：
  - 首轮空集合 → 一次空请求 → interval 清除（TC-007）
  - active→idle 终态推送后暂停（TC-008）；新 active 恢复（TC-009）
  - paused gate（TC-010）；tick 互斥（并发 tick 跳过）
  - 推送组装：entries/since/truncated（TC-011）
