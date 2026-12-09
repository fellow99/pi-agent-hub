import { ref } from "vue";
import { REALTIME_LIMITS } from "@pi-agent-hub/protocol";
import {
  getRunningSessions,
  getTranscript,
  type RunningSessionSummary,
  type TranscriptItem,
} from "../api.js";

/**
 * 208：执行中会话实时状态（模块级单例，仿 useViewport）。
 * - FR-208-001：以 REALTIME_LIMITS.intervalMs 循环 GET /api/hub/sessions/running；
 *   首次即拉；空数组收到一次后停止轮询（paused=true），非空则继续，出现非空后恢复。
 * - FR-208-002：每会话记录 lastTimestamp 水位，水位前进时以 since 拉增量并缓存 liveEntries。
 * - FR-208-003：仅 state:"active" 视为执行中（服务端已过滤，console 侧不再二次判定）。
 * - FR-208-004：模块单例；refresh 中断在途请求（AbortController）；页面卸载清理定时器。
 *
 * liveEntries 为纯数据 Map（非响应式）——响应性由 items / liveVersion 提供，
 * 使用方各自 watch（TranscriptPane 增量刷新、SessionTreePanel 树节点）。
 */
/** liveEntries 每会话软上限：超出丢弃最老（plan.md §4 风险）。 */
const LIVE_CAP = 500;
/** 暂停后的看门狗周期（intervalMs × 10，派生自协议常量）：发现执行中会话即恢复快轮询。 */
const WATCHDOG_MS = REALTIME_LIMITS.intervalMs * 10;

const items = ref<RunningSessionSummary[]>([]);
const paused = ref(false);
/** liveEntries 每次追加递增，watch 触发方据此感知 Map 内容变化。 */
const liveVersion = ref(0);
/** 纯数据缓存：sessionId → 增量 TranscriptItem（按 seq 排序去重）。 */
const liveEntries = new Map<string, TranscriptItem[]>();
/** sessionId → 已见 lastTimestamp 水位（undefined ⇒ 尚未见过）。 */
const lastSeen = new Map<string, number | null>();

let timer: ReturnType<typeof setInterval> | undefined;
let watchdog: ReturnType<typeof setInterval> | undefined;
let inFlight = false;
let controller: AbortController | null = null;

function start(): void {
  if (timer !== undefined) return;
  if (watchdog) {
    clearInterval(watchdog);
    watchdog = undefined;
  }
  timer = setInterval(() => void tick(), REALTIME_LIMITS.intervalMs);
}

/** 暂停：清快轮询，起看门狗——执行中会话再次出现时自动恢复（FR-208-001）。 */
function stop(): void {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
  paused.value = true;
  if (watchdog === undefined) {
    watchdog = setInterval(() => void tick(), WATCHDOG_MS);
  }
}

/** 卸载/登出：清全部定时器（不起看门狗）。 */
function shutdown(): void {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
  if (watchdog !== undefined) {
    clearInterval(watchdog);
    watchdog = undefined;
  }
  paused.value = true;
}

function appendLive(sessionId: string, entries: TranscriptItem[]): void {
  if (entries.length === 0) return;
  const merged = new Map<number, TranscriptItem>();
  for (const entry of liveEntries.get(sessionId) ?? []) merged.set(entry.seq, entry);
  for (const entry of entries) merged.set(entry.seq, entry);
  const sorted = [...merged.values()].sort((a, b) => a.seq - b.seq);
  if (sorted.length > LIVE_CAP) sorted.splice(0, sorted.length - LIVE_CAP);
  liveEntries.set(sessionId, sorted);
  liveVersion.value += 1;
}

/** FR-208-002：逐会话比对水位，只对前进的会话发起 since 增量拉取（首次出现不拉，避免全量）。 */
async function fetchIncremental(running: RunningSessionSummary[]): Promise<void> {
  await Promise.all(
    running.map(async (item) => {
      const previous = lastSeen.get(item.id) ?? null;
      lastSeen.set(item.id, item.lastTimestamp);
      if (previous === null || item.lastTimestamp === null || item.lastTimestamp <= previous) return;
      const page = await getTranscript(item.id, undefined, 100, previous);
      appendLive(item.id, page.items);
    }),
  );
}

async function tick(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  controller?.abort();
  controller = new AbortController();
  try {
    const data = await getRunningSessions();
    items.value = data.items;
    if (data.items.length === 0) {
      // 本次 GET 即「发过一次无进行中的请求」：暂停循环，等下次 refresh/非空恢复。
      stop();
    } else {
      paused.value = false;
      start();
      await fetchIncremental(data.items);
    }
  } catch {
    // 401 已由 api.ts handleUnauthorized 处理；其余错误（含 abort）静默等下一轮重试。
  } finally {
    controller = null;
    inFlight = false;
  }
}

export function useRunningSessions(): {
  items: typeof items;
  paused: typeof paused;
  liveEntries: typeof liveEntries;
  liveVersion: typeof liveVersion;
  refresh: () => Promise<void>;
  shutdown: () => void;
} {
  return { items, paused, liveEntries, liveVersion, refresh: () => tick(), shutdown };
}

// FR-208-001：首次即拉（模块加载即发起首轮 tick）。
void tick();
// FR-208-004：卸载/登出（页面跳转）清理全部定时器，避免泄漏（无 window 环境单测跳注册）。
if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", shutdown);
}
