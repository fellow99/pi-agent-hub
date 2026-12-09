# 208-console-realtime 技术方案（plan.md）

> Corresponding spec: ./spec.md
> Last Updated: 2026-12-09

## 1. 技术上下文

- 既有：`api.ts`（`api<T>()` + sleep/AbortController 范式）、`SessionTreePanel.vue`（el-tree
  project→agent→session 三段插槽）、`TranscriptPane.vue`（tail 分页 + IntersectionObserver）、
  `BlockCard.vue`（thinking el-collapse）、`ChatComposer.vue`（`@keydown.enter.exact.prevent`）、
  无 Pinia（组件本地 ref + props）。

## 2. Constitution 符合性

- ✅ base 运行时推导：新增接口走 `currentApiBase()`，无写死路径。
- ✅ 只读：全部新增请求为 GET；写操作仍只有 deliver（键位变更不改链路）。
- ✅ 限额常量来自 protocol（intervalMs）。
- ✅ 卸载清理：无泄漏定时器。

## 3. 实现方案

### 3.1 api.ts

- `getRunningSessions(): Promise<{items: RunningSessionSummary[]; nextCursor: null}>`
- `getTranscript(id, opts?: {tail?: number; before?: number; since?: number})`：since 透传 query。

### 3.2 composables/useRunningSessions.ts（模块单例）

```ts
const items = ref<RunningSessionSummary[]>([]);
const paused = ref(false);
const liveEntries = new Map<string, TranscriptItem[]>();
let timer: number | undefined;      // setInterval id
let inFlight = false;
let emptySeen = false;

async function tick(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const data = await getRunningSessions();        // 401 → handleUnauthorized 既有
    items.value = data.items;
    if (data.items.length === 0) {
      // 本次 GET 即「发一次无进行中的请求」（空数组），随后暂停循环
      emptySeen = true;
      stop();                                                    // paused = true
    } else {
      emptySeen = false;
      start();                                                   // 确保 interval 存在
      await fetchIncremental(data.items);                         // since 增量
    }
  } finally { inFlight = false; }
}
```

- `fetchIncremental`：per item，比对缓存 lastTs，水位前进 → `getTranscript(id, {since})` →
  追加 liveEntries（按 seq 排序去重）。
- 导出 `useRunningSessions()` 返回 `{items, paused, liveEntries, refresh()}`（refresh 手动触发一轮）。

### 3.3 SessionTreePanel.vue

- `treeData` computed：首项固定 `{id:"running", level:"running", label:"执行中", children: host 分组}`；
  分组 children = agent 分组 → 会话（icon 👁️‍🗨️，emit select）。
- 搜索关键字仍作用于既有 projects 树（「执行中」节点不参与搜索过滤，避免重复）。
- 数据 watch useRunningSessions.items。

### 3.4 TranscriptPane.vue

- props.session 增加推断 `isRunning = session.state === "active"`（state 由 Viewer 合并：
  selectedSession 与 running items 按 id 合并——Viewer 层做合并，TranscriptPane 只读 props）。
- title 前缀 emoji；meta 前缀 el-tag；右上角 el-button「刷新」→ loadTail()。
- watch：isRunning && liveEntries.get(id) 新增 → loadTail()（保持滚动：记录 scrollEl.scrollTop，
  刷新后恢复）。
- 折叠：`collapsed = reactive(new Set<number>())`；turn 渲染 `v-show="!collapsed.has(seq)"` 包裹 BlockCard；
  `.turn-meta` `@click="toggle(seq)"`；初始折叠 = role 为 tool 或 type 为工具类（toolCall/toolResult 块存在）。

### 3.5 BlockCard.vue

- thinking 分支：`v-if="block.text.trim()"`（保留 el-collapse 交互）。

### 3.6 ChatComposer.vue

- `@keydown.enter.exact.ctrl.prevent="void send()"`；placeholder 文案替换。

## 4. 风险

- IntersectionObserver 哨兵与折叠高度：折叠只影响 BlockCard 区，翻页哨兵在底部，互扰小；如出现
  以「折叠态不触发 loadOlder」规避（root margin 保持）。
- liveEntries 无限增长：按会话保留上限 500 条（软上限，超出丢弃最老）。
