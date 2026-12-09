# 008-realtime-status 技术方案（plan.md）

> Corresponding spec: ./spec.md
> Last Updated: 2026-12-09

## 1. 技术上下文

- 运行时不变：Node ESM（≥22.19）、Express 5 + node:sqlite、Vue 3 SPA、插件 JSON-RPC over stdio 子进程。
- 既有可复用资产：
  - `sync-daemon/src/daemon.ts`：`ControlState.paused` gate、`syncAll` 串行化范式、manifest 水位缓存。
  - `sync-daemon/src/hub-client.ts`：Bearer REST 客户端（新增 `realtime()` 方法）。
  - `hub-service/src/session-store.ts`：delta 合并（entryId 去重追加）、transcript 分页读取。
  - `hub-service/src/db.ts`：`sessions` 表已有 `state` 列（动态更新路径缺失）。
  - `sync-plugin-pi-cli/src/pi-rpc.ts`：RPC 子进程握手范式（探针池复用其 spawn/handshake）。
  - `hub-console/src/api.ts`：`api<T>()` + sleep/AbortController 轮询范式（FS/模型信息轮询同构）。

## 2. Constitution 符合性

- ✅ 插件子进程边界：daemon 经 JSON-RPC 调 `list_running_sessions`，插件不直连 hub。
- ✅ daemon 不解析 agent 格式：执行中探测全在插件侧（pi RPC / opencode serve API / dsh RPC / pi-web API）。
- ✅ 统一 pi v3 canonical 契约：实时增量 entries 复用 `CanonicalEntry` 与既有 delta 合并规则。
- ✅ 限额常量唯一来源：3 秒间隔、单批上限等进 `@pi-agent-hub/protocol`（`REALTIME_LIMITS`），禁魔法数字。
- ✅ 只读浏览：console 侧全部 GET；「执行中」节点只读聚合，无新增写接口。
- ✅ 鉴权分轨：daemon 端点 Bearer（`/api/v1`），console 端点 Cookie（`/api/hub`）。
- ✅ 严格类型：无 any / ts-ignore；`pnpm typecheck` 全绿。

## 3. 协议设计（packages/protocol/src/index.ts 新增）

```ts
export type SessionRunState = "active" | "idle";

/** 008：插件 list_running_sessions 返回项（daemon 已知 agentId，不重复携带）。 */
export interface RunningSessionItem {
  nativeId: string;
  state: SessionRunState;
  updatedAt: number;
  title?: string;
  cwd?: string;
}

/** 008：daemon -> hub 批量实时推送体单项。 */
export interface RealtimeSessionItem {
  agentId: string;
  nativeId: string;
  state: SessionRunState;
  updatedAt: number;
  title?: string;
  cwd?: string;
  /** delta 增量（仅 active 会话携带；inline，估算超限由 daemon 跳过）。 */
  entries?: CanonicalEntry[];
  since?: number;
  truncated?: boolean;
}

export interface RealtimeRequest {
  requestId?: string;
  sessions: RealtimeSessionItem[];
}

export interface RealtimeSessionResult {
  hubSessionId: string;
  state: SessionRunState;
  merged: number;
  skipped: number;
  lastTimestamp: number;
  lastEntryId: string;
  entryCount: number;
}

export interface RealtimeResponse {
  serverTime: number;
  updated: number;
  sessions: RealtimeSessionResult[];
}

/** 008 全链路时限常量（daemon/console 循环与 hub 批上限唯一来源）。 */
export const REALTIME_LIMITS = {
  /** 实时循环轮询间隔（毫秒）。 */
  intervalMs: 3_000,
  /** daemon 单批推送会话数上限。 */
  maxSessionsPerPush: 100,
  /** 单会话 inline entries 估算上限（超出仅推状态，30 秒全量兜底）。 */
  maxInlineBytes: 8 * 1024 * 1024,
  /** pi-cli 候选会话 mtime 新鲜窗口（毫秒）。 */
  piCandidateWindowMs: 120_000,
} as const;
```

docs/001-协议规范.md 同步新增 §4.7（realtime 推送）与 §7.11（console running 查询 + transcript since）。

## 4. 实现方案

### 4.1 插件侧（specs/506）

| 插件 | active 判据 | 机制 |
|---|---|---|
| pi-cli | `get_state.isStreaming \|\| isCompacting` | 常驻 `pi --mode rpc --session <path>` 探针池（Map nativeId→child）；候选 = mtime 新鲜（`piCandidateWindowMs`）或已在池；idle 连续 2 轮 kill |
| opencode-serve | `/api/session/active` 集合 | 一次 HTTP GET/轮 |
| dsh | `session/list` 的 `running` 字段 | 一次 web RPC/轮（冷安全） |
| pi-web | `/api/sessions` active 字段 | HTTP（⬜ 真机校准） |
| opencode-cli | 无法探测 | 空数组（已知限制） |

`read_session` 侧：pi-cli delta 走尾部窗口短路（复用 HEAD/TAIL 窗口常量思路，不全量解析）；
opencode 过滤 `assistant && time.completed === undefined`（吐字中不收集）。

### 4.2 daemon 侧（specs/408）

- 新模块 `packages/sync-daemon/src/realtime.ts`：`RealtimeLoop` 类。
  - `start()`：`setInterval(tick, REALTIME_LIMITS.intervalMs)`；`paused` gate 与 syncAll 一致。
  - tick：per runtime → `list_running_sessions`（60s 超时）→ active 集合；
    per active 会话 → `read_session(since=manifest 水位, lastEntryId)` delta（120s）→ 组装
    `RealtimeSessionItem`（entries inline，估算 > maxInlineBytes 则省略 entries + truncated）；
    `POST /api/v1/sessions/realtime`（30s 超时）。
  - 空集合：首 tick 从未有 active → 推一次空数组 → `stopInterval()`；曾有 active → 推 idle 终态 → stop。
  - tick 互斥（`ticking` flag）；异常仅日志（下一轮重试）。

### 4.3 hub 侧（specs/108）

- `POST /api/v1/sessions/realtime`（app.ts，Bearer）：逐项解析 hubSessionId（复用 session-store 派生）；
  `state:"active"` → 执行中；其余（含 idle）→ 普通会话。state 写入 sessions 表（upsert 扩展可选 state）；
  title/cwd 同项可更新。带 entries 的 active 项走 `SessionStore.sync` delta 路径（entryId 去重追加）。
  批 > maxSessionsPerPush → 422 `too_many_sessions`。
- `GET /api/hub/sessions/running`（app.ts，Cookie）：`SELECT ... WHERE state='active'` → summary 列表。
- transcript `since`：`session-store` 读取处加 `ts > since` 过滤（排他），与 tail/before 组合时 since 优先全集。

### 4.4 console 侧（specs/208）

- `api.ts`：`getRunningSessions()`、`getTranscript(id, {since})`。
- 新 composable `composables/useRunningSessions.ts`（模块单例，AbortController）：
  - 3s 循环 `GET /api/hub/sessions/running`；空数组一次后暂停（`paused` ref）。
  - 每 running 会话记 `lastTs`；`lastTs` 前进则 `getTranscript(id, {since})` 增量拉取并缓存到
    `liveEntries: Map<sessionId, TranscriptItem[]>`（供正文增量刷新）。
- `SessionTreePanel.vue`：数据源 = running 列表（按 hostId → agentId 分组）；`el-tree` 最前插
  固定节点 level `"running"`「执行中」；会话节点图标 👁️‍🗨️；点击 emit select 一致。
- `TranscriptPane.vue`：标题 emoji 按 state；meta 前缀 `<el-tag type="primary">执行中</el-tag>`；
  右上角刷新按钮（refetch tail）；watch useRunningSessions：选中会话为 running 且有新条目 → refetch tail。
- `.turn` 折叠：per-seq `collapsed: Set<number>`；`.turn-meta` 点击切换；toolCall/toolResult 默认收起。
- `BlockCard.vue`：thinking 分支 `v-if="block.text.trim()"`。
- `ChatComposer.vue`：`@keydown.enter.ctrl.prevent`（Ctrl+Enter 发送），placeholder 改「Enter 换行 / Ctrl+Enter 发送」。

## 5. 验证策略

- 单测：protocol 无；hub（realtime handler/db state 更新/transcript since 过滤）、daemon（realtime loop
  pause/resume/终态推送）、plugins（pi-cli 探针池 mock、opencode-serve active map、dsh running 过滤、pi-web）。
- 冒烟：本机 hub-service + sync-daemon（examples）对真实 `~/.pi` 会话执行一轮实时推送。
- 真机：deploy Docker hub-service + 三台 debian（pi/opencode/dsh）部署 daemon+插件，
  真实执行中会话端到端验证（见 test-cases.md）。

## 6. 风险与回退

- pi 探针子进程并发打开会话文件 → 只读 get_state 不写；真机验证无写抖动（风险 1/spec §7）。
- opencode-serve 3 秒分页成本 → 已知限制，接受（30 秒全量兜底）。
- daemon 崩溃 → 会话滞留 active → 下次启动首 tick 纠正（manifest 不回退 state）。
