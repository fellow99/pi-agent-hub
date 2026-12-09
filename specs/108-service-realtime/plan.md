# 108-service-realtime 技术方案（plan.md）

> Corresponding spec: ./spec.md
> Last Updated: 2026-12-09

## 1. 技术上下文

- 既有：`app.ts` 全部路由内联（Bearer/Cookie 双轨中间件已就绪）；`session-store.ts` 的
  `sync()` delta 合并与 `readTranscript()` 分页；`db.ts` `sessions` 表含 `state` 列。

## 2. Constitution 符合性

- ✅ 鉴权分轨：推送 Bearer / 查询 Cookie；viewer 只读。
- ✅ state 派生/合并复用 session-store，不重复实现。
- ✅ 限额常量来自 protocol（`REALTIME_LIMITS`）。
- ✅ 只读查看：新增查询全 GET。

## 3. 实现方案

### 3.1 app.ts 路由

- `POST /api/v1/sessions/realtime`：
  - 校验（FR-108-001）→ 逐项：`sessions.hubSessionId(daemon.name, agentId, nativeId)` 派生；
    行存在 → 更新（state/title/cwd/updated_at）；不存在 → 以推送项建行（同 manifest new 分支）。
  - 带 entries 的项：`sessionStore.sync(row, {...request, session:{...}})`——为复用，写一个
    轻量适配（`syncRowFromRealtimeItem`），不新写合并逻辑。
  - 批内逐项独立成败：单项失败计入响应 error（不整批回滚；entries 失败该项 state 仍更新）。
- `GET /api/hub/sessions/running`：`store.listSessions({state:"active"})` → summary。

### 3.2 session-store.ts

- `readTranscript` 增加 `since?: number` 参数：items 过滤 `ts > since`（在分页前作用于全集）。
- 新增 `syncFromRealtimeItem(row, item)`：复用 `sync()` 的 delta 分支（entryId 去重追加 + 水位重算），
  state 更新交给 db 层。

### 3.3 db.ts

- `upsertSession` 参数 `state?: string | null`：更新分支 `state !== undefined ? state : 现有`。
- `sync()` 调用点不传 state（保持现值）。

### 3.4 响应与错误

- 单批上限 422 `too_many_sessions`（新增错误码，docs/001 §8 同步）。
- entries 校验失败 → 该项 `state` 更新照常，entries 记 `invalid_entry` 进结果（不落盘）。

## 4. 测试要点

- vitest：handler 六类场景（建行/active/idle 回退/title 更新/批量上限/delta 幂等）、
  running 查询、transcript since、db state 语义。
