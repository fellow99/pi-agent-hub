import { describe, expect, it, vi } from "vitest";
import { DshPlugin, extractListItems } from "../plugin.js";

/**
 * 008 真机 E2E 发现的回归：dsh 网关（0.2.2-rc.3）要求 session/list 的 args 带
 * `_request` 包装（传 {} 会被网关拒绝 → 探测恒空）。此测锁定参数形态与 running 过滤。
 */

function makePlugin(): { plugin: DshPlugin; rpc: ReturnType<typeof vi.fn> } {
  const rpc = vi.fn();
  class TestPlugin extends DshPlugin {
    constructor() {
      super();
      (this as unknown as { options: Record<string, unknown> }).options = { host: "http://127.0.0.1:8080" };
    }
  }
  const plugin = new TestPlugin() as DshPlugin & { rpc: ReturnType<typeof vi.fn> };
  plugin.rpc = rpc;
  return { plugin, rpc };
}

describe("extractListItems 解析健壮性", () => {
  it("裸数组直通", () => {
    expect(extractListItems([{ id: "a" }])).toEqual([{ id: "a" }]);
  });

  it("{ items: [...] } 形态", () => {
    expect(extractListItems({ items: [{ id: "a" }] })).toEqual([{ id: "a" }]);
  });

  it("{ value: { items: [...] } } 嵌套形态", () => {
    expect(extractListItems({ value: { items: [{ id: "a" }] } })).toEqual([{ id: "a" }]);
  });

  it("无法识别的形态 → undefined（调用方告警降级）", () => {
    expect(extractListItems({ error: "x" })).toBeUndefined();
  });
});

describe("dsh list_running_sessions 参数形态（真机 E2E 回归）", () => {
  it("session/list args 必须带 _request 包装，且仅 running===true 进入结果", async () => {
    const { plugin, rpc } = makePlugin();
    // rpc() 已解包 result.value，mock 直接返回解包后的形态
    rpc.mockResolvedValue({
      items: [
        { sessionId: "s-runtime", running: true, agentAvailable: true },
        { sessionId: "s-idle", running: false, agentAvailable: true },
      ],
    });
    const result = await plugin.listRunningSessions();
    expect(rpc).toHaveBeenCalledWith("session/list", { _request: {} }, 30_000);
    expect(result.sessions).toEqual([
      { nativeId: "s-runtime", state: "active", updatedAt: expect.any(Number) },
    ]);
  });

  it("网关拒绝（rpc 抛错）→ warn + 空数组，绝不抛出", async () => {
    const { plugin, rpc } = makePlugin();
    rpc.mockRejectedValue(new Error("gateway/arguments-invalid"));
    const result = await plugin.listRunningSessions();
    expect(result.sessions).toEqual([]);
  });
});
