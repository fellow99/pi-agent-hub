# 108-service-realtime 功能规格（hub-service 部分）

> Module: 108-service-realtime（执行中状态接收与查询：服务部分）
> 需求编号：008-realtime-status（hub-service 子需求）
> Status: Planned
> Last Updated: 2026-12-09
> 关联：`specs/008-realtime-status/spec.md`（主设计）、docs/001 §4.7/§7.11

## 1. 模块概述

### 1.1 目的

在 hub-service 内实现实时同步的**中心接收与查询**：接受 daemon 3 秒批量推送（状态 + 增量 entries）、
按「只有收到 active 才是执行中」的规则更新 `sessions.state`、向 console 提供执行中会话查询与
transcript 增量读取。

### 1.2 范围

- 包含：`POST /api/v1/sessions/realtime`、`GET /api/hub/sessions/running`、transcript `since` 参数、
  db upsert 可选 state 更新、vitest 单测。
- 不包含：推送通道改造（REST 拉模式，无 SSE 新增）、console 渲染、daemon 侧实现。

## 2. 功能需求

### 2.1 实时推送接收（app.ts）

- FR-108-001: `POST /api/v1/sessions/realtime`（Bearer）MUST 校验：`sessions` 为数组且
  `1 <= len <= REALTIME_LIMITS.maxSessionsPerPush`，超限 → 422 `too_many_sessions`；
  每项 `agentId/nativeId` 非空字符串、`state ∈ {"active","idle"}`、`updatedAt` 为数 → 否则 400 `invalid_request`。
- FR-108-002: MUST 按 `(agentId, nativeId)`（host 来自 Bearer token 解析的 daemon）派生 hubSessionId；
  会话行不存在时 MUST 以推送项元数据建行（同 manifest new 语义：`created_at=updatedAt, state=推送 state`）。
- FR-108-003: state 更新规则：**仅本端点驱动动态 state**——`"active"` → 执行中的会话；`"idle"` 或缺失 →
  普通会话。更新 `updated_at = max(现有, 推送 updatedAt)`；`title/cwd` 存在时同项更新。
- FR-108-004: 携带 `entries` 的项 MUST 走 delta 合并（entryId 去重追加，同 §4.3 规则；`since` 校验 /
  `entry_before_since` / `invalid_chain` 语义不变）；合并水位以合并后实际文件重算。
- FR-108-005: 响应 `RealtimeResponse {serverTime, updated, sessions: RealtimeSessionResult[]}`，
  每项回 `hubSessionId/state/merged/skipped/lastTimestamp/lastEntryId/entryCount`。
- FR-108-006: 单会话 entries 估算 > `maxInlineBytes` 的责任在 daemon（省略 entries）；hub 侧不做字节
  截断，但 body 超 express limit 时 413 由既有中间件处理。

### 2.2 执行中会话查询（app.ts）

- FR-108-007: `GET /api/hub/sessions/running`（Cookie 登录即可，viewer 只读）MUST 返回
  `state='active'` 会话的 `SessionSummary` 列表（`{items, nextCursor:null}`，按 updatedAt desc）。
- FR-108-008: 空集合返回 `{items: [], nextCursor: null}`（console 以此作为暂停信号之一）。

### 2.3 transcript 增量（session-store.ts）

- FR-108-009: `GET /api/hub/sessions/:id/transcript` MUST 支持 `since`（epoch 毫秒，排他）：
  仅返回 `ts > since` 的 items；`since` 与 `tail/before` 同传时 since 作用于全集后再分页。
- FR-108-010: 响应不变（items/hasMore/oldestSeq/newestSeq/lastTimestamp），`oldestSeq` 为过滤后最小 seq。

### 2.4 存储（db.ts）

- FR-108-011: `upsertSession` 的更新分支 MUST 支持可选 `state`（显式传入才更新，缺省保持现值），
  供实时端点使用；`sync()` 的既有 upsert 调用 MUST NOT 传 state（不覆盖动态状态）。

## 3. 错误码

`invalid_request` / `too_many_sessions` / `not_found`（会话不存在且无元数据建行条件不满足时）/
`entry_before_since` / `invalid_entry` / `invalid_chain`（复用 §8）。

## 4. 测试要点

- 单测：realtime handler（建行/状态更新/回退/批量上限/delta 幂等合并）、running 查询（active 过滤/空集合）、
  transcript since（排他过滤/与 tail 组合）、db upsert state 不覆盖语义。
