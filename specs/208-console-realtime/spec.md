# 208-console-realtime 功能规格（hub-console 部分）

> Module: 208-console-realtime（执行中会话实时视图：控制台部分）
> 需求编号：008-realtime-status（hub-console 子需求）
> Status: Planned
> Last Updated: 2026-12-09
> 关联：`specs/008-realtime-status/spec.md`（主设计）、docs/001 §7.11

## 1. 模块概述

### 1.1 目的

console 侧 3 秒轮询获取执行中会话的最新状态与上下文新增内容，并以「执行中」固定树节点、
标题图标、状态标签、刷新按钮、消息折叠、空 Thinking 隐藏、Ctrl+Enter 发送键位呈现实时视图。

### 1.2 范围

- 包含：轮询 composable、左树「执行中」节点、TranscriptPane 增强（图标/标签/刷新/折叠）、
  BlockCard 空 Thinking、ChatComposer 键位。
- 不包含：hub 侧实现、发送链路（deliver）变更（仅键位）。

## 2. 功能需求

### 2.1 3 秒轮询（composables/useRunningSessions.ts）

- FR-208-001: MUST 以 `REALTIME_LIMITS.intervalMs`（3000ms）间隔循环
  `GET /api/hub/sessions/running`；首次即拉；空数组收到一次后停止轮询（`paused=true`），
  非空则继续；出现非空后恢复。
- FR-208-002: 对每个执行中会话 MUST 记录其 `lastTimestamp`；当某会话水位前进时 MUST 以
  `GET /api/hub/sessions/:id/transcript?since=<旧 lastTimestamp>` 拉取增量 items 并缓存
  （`liveEntries: Map<sessionId, TranscriptItem[]>`），供正文增量刷新使用。
- FR-208-003: console 判定规则：仅 `state:"active"`（running 接口返回）视为执行中的会话；
  其余一律普通会话。轮询 MUST 覆盖登录态：401 时按既有 `handleUnauthorized` 跳登录并清状态。
- FR-208-004: 生命周期：模块单例（仿 useViewport），AbortController 取消在途请求；登出/卸载清理定时器。

### 2.2 左树「执行中」节点（SessionTreePanel.vue）

- FR-208-005: 树 MUST 在最前固定渲染「执行中」节点（level `"running"`，不可删除/不参与搜索过滤结果合并）：
  二级 node 为 `<host>|<agent>`（hostId|agentId），三级 node 为会话；会话图标 👁️‍🗨️；
  点击 emit select（与普通会话节点一致），选中高亮沿用 `s:<id>`。
- FR-208-006: 「执行中」节点数据源 = useRunningSessions 的 items（按 hostId → agentId 分组）；
  会话 label = title || id 前 10 位；时间为 lastTimestamp。

### 2.3 正文（TranscriptPane.vue / BlockCard.vue）

- FR-208-007: `.transcript-title` 前缀图标：执行中 👁️‍🗨️ / 普通 💬（数据来自 selectedSession.state，
  state 来自 running 轮询合并到 session 摘要）。
- FR-208-008: `.transcript-meta` 左侧 MUST 在执行中会话时插入 `<el-tag type="primary" size="small">执行中</el-tag>`。
- FR-208-009: 正文顶部右侧 MUST 有「刷新」按钮：手动重新拉取当前会话正文（refetch tail）。
- FR-208-010: 选中会话为执行中且 liveEntries 有新增时 MUST 自动刷新正文（refetch tail，滚动位置保持）。
- FR-208-011: 每条 `.turn` MUST 可折叠：点击 `.turn-meta` 切换；`role/tool`（工具调用、工具结果）
  消息默认收起，其余默认展开；折叠态仅显示 `.turn-meta` 行。

### 2.4 块渲染（BlockCard.vue）

- FR-208-012: thinking 块内容为空（trim 后）时 MUST 不渲染该区域。

### 2.5 输入区（ChatComposer.vue）

- FR-208-013: 发送键位 MUST 为 Ctrl+Enter（`keydown.enter.ctrl`），Enter 仅换行；
  placeholder MUST 为「输入消息，Enter 换行 / Ctrl+Enter 发送」。

## 3. 测试要点

- 单测：useRunningSessions（轮询节奏/暂停恢复/增量缓存/401 清理）——composable 纯逻辑可抽测。
- 手动 UI 走查：TC-018~023（test-cases.md）。
