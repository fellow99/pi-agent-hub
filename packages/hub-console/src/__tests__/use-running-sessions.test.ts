import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunningSessionSummary } from "../api.js";
import type { TranscriptItem } from "../api.js";

/**
 * 208 FR-208-001~004：轮询节奏（intervalMs/首次即拉/空数组暂停）、since 增量缓存、liveEntries 软上限。
 * composable 为模块单例：每个用例 vi.resetModules 后动态重导入，保证状态隔离。
 */

const mocks = vi.hoisted(() => ({
  running: vi.fn(),
  transcript: vi.fn(),
}));

vi.mock("../api.js", () => ({
  getRunningSessions: mocks.running,
  getTranscript: mocks.transcript,
}));

function session(overrides: Partial<RunningSessionSummary> = {}): RunningSessionSummary {
  return {
    id: "hs_run1",
    hostId: "host1",
    agentId: "agent1",
    nativeId: "native1",
    cwd: "/tmp/proj",
    title: "执行中的会话",
    createdAt: 1,
    updatedAt: 2,
    lastTimestamp: 1_000,
    entryCount: 3,
    state: "active",
    ...overrides,
  };
}

function entry(seq: number): TranscriptItem {
  return { seq, entryId: `e${seq}`, type: "message", ts: 1_500, role: "assistant", blocks: [] };
}

async function loadModule(): Promise<typeof import("../composables/useRunningSessions.js")> {
  return await import("../composables/useRunningSessions.js");
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.clearAllTimers(); // 上一用例遗留的 interval 不跨用例存活
  mocks.running.mockReset();
  mocks.transcript.mockReset();
});

describe("useRunningSessions", () => {
  it("首次即拉；非空时按 REALTIME_LIMITS.intervalMs 持续轮询", async () => {
    mocks.running.mockResolvedValue({ items: [session()], nextCursor: null });
    const mod = await loadModule();
    const { items, paused } = mod.useRunningSessions();

    await vi.advanceTimersByTimeAsync(10); // 冲刷首轮 tick
    expect(mocks.running).toHaveBeenCalledTimes(1); // 模块加载即首轮
    expect(items.value).toHaveLength(1);
    expect(paused.value).toBe(false);

    await vi.advanceTimersByTimeAsync(3_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(mocks.running).toHaveBeenCalledTimes(3);
    expect(paused.value).toBe(false);
  });

  it("空数组收到一次后停止轮询（paused=true）", async () => {
    mocks.running.mockResolvedValue({ items: [], nextCursor: null });
    const mod = await loadModule();
    const { paused } = mod.useRunningSessions();

    await vi.advanceTimersByTimeAsync(10); // 冲刷首轮 tick（空数组 ⇒ stop）
    expect(mocks.running).toHaveBeenCalledTimes(1);
    expect(paused.value).toBe(true);

    await vi.advanceTimersByTimeAsync(9_000);
    expect(mocks.running).toHaveBeenCalledTimes(1); // 不再发起请求
  });

  it("暂停后看门狗发现执行中会话 → 自动恢复快轮询（I2/FR-208-001）", async () => {
    mocks.running.mockResolvedValueOnce({ items: [], nextCursor: null });
    const mod = await loadModule();
    const { paused } = mod.useRunningSessions();
    await vi.advanceTimersByTimeAsync(10);
    expect(paused.value).toBe(true);

    mocks.running.mockResolvedValue({ items: [session()], nextCursor: null });
    await vi.advanceTimersByTimeAsync(30_000); // 看门狗周期
    expect(mocks.running).toHaveBeenCalledTimes(2);
    expect(paused.value).toBe(false);

    await vi.advanceTimersByTimeAsync(3_000); // 回到 3 秒节奏
    expect(mocks.running).toHaveBeenCalledTimes(3);
  });

  it("水位前进时以 since=<旧 lastTimestamp> 拉增量并缓存（首次出现不拉）", async () => {
    mocks.running
      .mockResolvedValueOnce({ items: [session()], nextCursor: null })
      .mockResolvedValueOnce({ items: [session({ lastTimestamp: 2_000 })], nextCursor: null });
    mocks.transcript.mockResolvedValue({
      items: [entry(5)],
      hasMore: false,
      oldestSeq: 5,
      newestSeq: 5,
    });
    const mod = await loadModule();
    const { liveEntries, refresh } = mod.useRunningSessions();

    await vi.advanceTimersByTimeAsync(10); // 冲刷模块加载即发起的首轮 tick
    expect(liveEntries.size).toBe(0); // 首次出现：水位 undefined，不拉增量
    await refresh(); // 第二轮：水位 1000 → 2000 前进
    expect(mocks.transcript).toHaveBeenCalledWith("hs_run1", undefined, 100, 1_000);
    expect(liveEntries.get("hs_run1")).toHaveLength(1);
    expect(liveEntries.get("hs_run1")?.[0]?.seq).toBe(5);

    await vi.advanceTimersByTimeAsync(3_000); // 水位未前进：不再重复拉
    expect(mocks.transcript).toHaveBeenCalledTimes(1);
  });

  it("liveEntries 软上限 500：超出丢弃最老", async () => {
    mocks.running.mockResolvedValue({ items: [session()], nextCursor: null });
    mocks.transcript.mockReset();
    mocks.transcript.mockResolvedValue({
      items: [entry(6)],
      hasMore: false,
      oldestSeq: 6,
      newestSeq: 6,
    });
    const mod = await loadModule();
    const { liveEntries, refresh } = mod.useRunningSessions();

    await vi.advanceTimersByTimeAsync(10); // 冲刷首轮 tick
    for (let seq = 1; seq <= 500; seq += 1) {
      // 前 500 条已在首次增量后进入缓存；此后每轮只追加 seq 501+
      mocks.transcript.mockResolvedValueOnce({ items: [entry(seq + 500)], hasMore: false, oldestSeq: seq + 500, newestSeq: seq + 500 });
      // 水位持续前进驱动下一轮增量
      mocks.running.mockResolvedValueOnce({ items: [session({ lastTimestamp: 2_000 + seq })], nextCursor: null });
      await refresh();
    }
    const cached = liveEntries.get("hs_run1") ?? [];
    expect(cached).toHaveLength(500);
    expect(cached[0]?.seq).toBe(501); // 最老 1..500 被丢弃
    expect(cached[499]?.seq).toBe(1000);
  });
});
