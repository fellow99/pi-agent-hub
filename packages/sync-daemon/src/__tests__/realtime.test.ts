import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RealtimeRequest, RealtimeResponse } from "@pi-agent-hub/protocol";
import { RealtimeLoop } from "../realtime.js";
import type { HubClient } from "../hub-client.js";
import type { Logger } from "../logger.js";
import type { PluginManager } from "../plugin-manager.js";

type FakeHub = Pick<HubClient, "realtime">;

interface FakeRuntime {
  agentId: string;
  kind: string;
  client: { request: ReturnType<typeof vi.fn> };
}

/** HubClient 构造依赖（含 host/kind 等 display 字段），realtime 之外的调用不涉及。 */
interface FakeManager {
  list: () => FakeRuntime[];
}

function makeRuntime(agentId: string, kind = "pi"): FakeRuntime {
  return { agentId, kind, client: { request: vi.fn() } };
}

function makeLog(): Logger {
  return {
    warn: vi.fn(async () => {}),
    info: vi.fn(async () => {}),
    error: vi.fn(async () => {}),
  } as unknown as Logger;
}

function makeHub(): { hub: FakeHub; calls: RealtimeRequest[] } {
  const calls: RealtimeRequest[] = [];
  const hub = {
    realtime: vi.fn<(body: RealtimeRequest) => Promise<RealtimeResponse>>(async (body) => {
      calls.push(body);
      return {
        serverTime: 0,
        updated: body.sessions.length,
        sessions: body.sessions.map((session) => ({
          hubSessionId: `hs_${session.agentId}_${session.nativeId}`,
          state: session.state,
          merged: 0,
          skipped: 0,
          lastTimestamp: session.since ?? 0,
          lastEntryId: "e0",
          entryCount: session.entries?.length ?? 0,
        })),
      };
    }),
  };
  return { hub, calls };
}

function makeLoop(options: {
  runtimes?: FakeRuntime[];
  hub?: FakeHub;
  isPaused?: () => boolean;
  log?: Logger;
}): RealtimeLoop {
  const runtimes = options.runtimes ?? [];
  const manager: FakeManager = { list: () => runtimes };
  return new RealtimeLoop({
    manager: manager as unknown as PluginManager,
    hub: options.hub ?? makeHub().hub,
    isPaused: options.isPaused ?? (() => false),
    log: options.log ?? makeLog(),
  });
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("RealtimeLoop", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("首轮空集合 → 一次空请求 → interval 清除（TC-007）", async () => {
    const { hub, calls } = makeHub();
    const loop = makeLoop({ hub });
    loop.start();
    expect(loop).toBeDefined();

    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toHaveLength(1);
    expect(calls[0].sessions).toEqual([]);

    // 空推送后循环已暂停：再过两个周期也不产生第二轮。
    await vi.advanceTimersByTimeAsync(6_000);
    expect(calls).toHaveLength(1);
  });

  it("空轮暂停后，看门狗在 10×interval 发现 active → 自动恢复 3s 快循环（C2/FR-408-008）", async () => {
    let active = false;
    const runtime = makeRuntime("a_pi");
    runtime.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return active ? [{ nativeId: "n1", state: "active", updatedAt: 99 }] : [];
      throw new Error(`unexpected method ${method}`);
    });
    const { hub, calls } = makeHub();
    const loop = makeLoop({ runtimes: [runtime], hub });

    loop.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toHaveLength(1); // 空请求

    active = true;
    await vi.advanceTimersByTimeAsync(30_000); // 看门狗周期：发现 active → 恢复快循环
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toHaveLength(2);
    expect(calls[1].sessions).toEqual([{ agentId: "a_pi", nativeId: "n1", state: "active", updatedAt: 99 }]);

    // 恢复后回到 3 秒节奏（而非看门狗节奏）
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toHaveLength(3);
  });

  it("active 会话 → 推送 state:active；无水位时不带 entries（TC-011 前半）", async () => {
    const runtime = makeRuntime("a_pi");
    runtime.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return [{ nativeId: "n1", state: "active", updatedAt: 1234 }];
      throw new Error(`unexpected method ${method}`);
    });
    const { hub, calls } = makeHub();
    const loop = makeLoop({ runtimes: [runtime], hub });

    loop.start();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(calls).toHaveLength(1);
    expect(calls[0].sessions).toEqual([
      { agentId: "a_pi", nativeId: "n1", state: "active", updatedAt: 1234 },
    ]);
    expect(runtime.client.request).not.toHaveBeenCalledWith("read_session", expect.anything(), expect.anything());
  });

  it("水位存在时推 delta entries（since + entries），超 inline 上限置 truncated（TC-011 后半）", async () => {
    const runtime = makeRuntime("a_pi");
    const bigEntry = {
      type: "message",
      id: "e2",
      parentId: "e1",
      timestamp: "2026-01-01T00:00:00Z",
      text: "x".repeat(8 * 1024 * 1024),
    };
    runtime.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return [{ nativeId: "n1", state: "active", updatedAt: 2000 }];
      if (method === "read_session") return { entries: [{ type: "message", id: "e2", parentId: "e1", timestamp: "2026-01-01T00:00:00Z" }] };
      throw new Error(`unexpected method ${method}`);
    });
    const { hub, calls } = makeHub();
    const loop = makeLoop({ runtimes: [runtime], hub });
    loop.noteWatermarks([
      { agentId: "a_pi", nativeId: "n1", hubSessionId: "hs_a_pi_n1", lastTimestamp: 1000, lastEntryId: "e1", status: "ok" },
    ]);

    loop.start();
    await vi.advanceTimersByTimeAsync(3_000);
    const first = calls[0].sessions[0];
    expect(first.since).toBe(1000);
    expect(first.entries).toHaveLength(1);
    expect(first.entries?.[0].id).toBe("e2");
    expect(first.truncated).toBeUndefined();
    // read_session 以缓存水位做 delta 起点。
    expect(runtime.client.request).toHaveBeenCalledWith("read_session", {
      agentId: "a_pi",
      nativeId: "n1",
      since: 1000,
      lastEntryId: "e1",
    }, 120_000);

    // 水位刷新后第二次探测：entries 超 maxInlineBytes → 省略 entries 并置 truncated。
    runtime.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return [{ nativeId: "n1", state: "active", updatedAt: 3000 }];
      if (method === "read_session") return { entries: [bigEntry] };
      throw new Error(`unexpected method ${method}`);
    });
    loop.noteWatermarks([
      { agentId: "a_pi", nativeId: "n1", hubSessionId: "hs_a_pi_n1", lastTimestamp: 2000, lastEntryId: "e2", status: "ok" },
    ]);
    await vi.advanceTimersByTimeAsync(3_000);
    const second = calls[1].sessions[0];
    expect(second.truncated).toBe(true);
    expect(second.entries).toBeUndefined();
  });

  it("active → idle 终态推送后暂停（TC-008）；新 active 再 start() 恢复（TC-009）", async () => {
    const runtime = makeRuntime("a_pi");
    let running: Array<{ nativeId: string; state: "active"; updatedAt: number }> = [
      { nativeId: "n1", state: "active", updatedAt: 42 },
    ];
    runtime.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return running;
      throw new Error(`unexpected method ${method}`);
    });
    const { hub, calls } = makeHub();
    const loop = makeLoop({ runtimes: [runtime], hub });

    loop.start();
    await vi.advanceTimersByTimeAsync(3_000); // active 推送
    expect(calls[0].sessions[0].state).toBe("active");

    running = [];
    await vi.advanceTimersByTimeAsync(3_000); // idle 终态 + 暂停
    expect(calls[1].sessions).toEqual([
      { agentId: "a_pi", nativeId: "n1", state: "idle", updatedAt: 42 },
    ]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(calls).toHaveLength(2);

    // 暂停后再次探测到 active：start() 幂等重建 interval（FR-408-008）。
    running = [{ nativeId: "n1", state: "active", updatedAt: 84 }];
    loop.start();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls[2].sessions[0]).toMatchObject({ agentId: "a_pi", nativeId: "n1", state: "active", updatedAt: 84 });
  });

  it("paused → tick 跳过（TC-010）", async () => {
    const runtime = makeRuntime("a_pi");
    runtime.client.request.mockResolvedValue([{ nativeId: "n1", state: "active", updatedAt: 1 }]);
    const { hub, calls } = makeHub();
    let paused = true;
    const loop = makeLoop({ runtimes: [runtime], hub, isPaused: () => paused });

    loop.start();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(calls).toHaveLength(0);
    expect(runtime.client.request).not.toHaveBeenCalled();

    // 取消暂停后恢复探测（无需重启循环即恢复 tick 行为本身由 interval 保持）。
    paused = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(calls).toHaveLength(1);
    expect(calls[0].sessions[0].state).toBe("active");
  });

  it("tick 互斥：上一轮未结束时并发 tick 跳过（FR-408-003）", async () => {
    const runtime = makeRuntime("a_pi");
    runtime.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return [{ nativeId: "n1", state: "active", updatedAt: 7 }];
      throw new Error(`unexpected method ${method}`);
    });
    const { hub, calls } = makeHub();
    const gate = deferred();
    hub.realtime.mockImplementation(async (body: RealtimeRequest) => {
      calls.push(body);
      await gate.promise;
      return { serverTime: 0, updated: 1, sessions: [] };
    });
    const loop = makeLoop({ runtimes: [runtime], hub });

    const first = loop.tickOnce();
    const second = loop.tickOnce();
    // 让首轮推进到 hub.realtime 的 gate 处（await 链有多层微任务）。
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    expect(calls).toHaveLength(1);

    gate.resolve();
    await Promise.all([first, second]);
    expect(calls).toHaveLength(1); // 并发第二轮被互斥跳过
    expect(second).resolves.toBeUndefined();
  });

  it("插件 list_running_sessions 失败 → 该 agent 跳过，其余 agent 继续（FR-408-009）", async () => {
    const broken = makeRuntime("a_broken");
    broken.client.request.mockRejectedValue(new Error("plugin down"));
    const healthy = makeRuntime("a_healthy");
    healthy.client.request.mockImplementation(async (method: string) => {
      if (method === "list_running_sessions") return [{ nativeId: "n9", state: "active", updatedAt: 5 }];
      throw new Error(`unexpected method ${method}`);
    });
    const { hub, calls } = makeHub();
    const log = makeLog();
    const loop = makeLoop({ runtimes: [broken, healthy], hub, log });

    loop.start();
    await vi.advanceTimersByTimeAsync(3_000);

    expect(calls[0].sessions).toEqual([
      { agentId: "a_healthy", nativeId: "n9", state: "active", updatedAt: 5 },
    ]);
    expect(log.warn).toHaveBeenCalledWith(
      "realtime list_running_sessions failed, agent skipped",
      expect.objectContaining({ agentId: "a_broken" }),
    );
  });
});
