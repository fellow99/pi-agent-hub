import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpencodePlugin } from "../plugin.js";

// opencode-serve 走全局 fetch：测试里按调用序 mock，不发起真实网络请求。
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const SESSION_LIST = {
  items: [
    { id: "ses_aaa", title: "会话A", time: { updated: 1750000000000 }, location: { directory: "/work/a" } },
    { id: "ses_bbb", title: "会话B", time: { updated: 1750001000000 }, location: { directory: "/work/b" } },
  ],
};

// GET /api/session/active 的响应形状：data 键集合即 active 会话集合。
const ACTIVE_MAP = {
  data: {
    ses_aaa: { type: "running" },
    ses_unknown: { type: "running" },
  },
};

const MESSAGES = {
  items: [
    { id: "msg_1", type: "user", text: "hello", time: { created: 1750000000000, completed: 1750000000100 } },
    {
      id: "msg_2",
      type: "assistant",
      time: { created: 1750000001000 }, // completed 未落盘：吐字中，FR-506-003 必须过滤
      content: [{ type: "text", text: "half-streamed..." }],
    },
    {
      id: "msg_3",
      type: "assistant",
      time: { created: 1750000002000, completed: 1750000002100 }, // 已完成：正常采集
      content: [{ type: "text", text: "done" }],
    },
  ],
};

async function makePlugin(): Promise<OpencodePlugin> {
  const plugin = new OpencodePlugin();
  await plugin.initialize({
    protocolVersion: "1.0",
    daemonVersion: "0.1.0",
    hostId: "h",
    agentId: "a",
    kind: "opencode",
    workDir: "/tmp/work",
    config: { options: { server: "http://127.0.0.1:4096" }, instance: { name: "default" } },
  });
  return plugin;
}

describe("OpencodePlugin Server API 形态", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("listSessions 解析会话列表并缓存 meta（供实时探测补全）", async () => {
    fetchMock.mockResolvedValue(jsonResponse(SESSION_LIST));
    const plugin = await makePlugin();
    const { sessions } = await plugin.listSessions();
    expect(sessions.map((s) => s.nativeId)).toEqual(["ses_bbb", "ses_aaa"]);
    expect(sessions[0]?.title).toBe("会话B");
  });

  it("listRunningSessions 映射 active 集合（updatedAt/title/cwd 取自 listSessions 缓存）", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(SESSION_LIST))
      .mockResolvedValueOnce(jsonResponse(ACTIVE_MAP));
    const plugin = await makePlugin();
    await plugin.listSessions();
    const { sessions } = await plugin.listRunningSessions();

    const byId = new Map(sessions.map((s) => [s.nativeId, s]));
    expect(byId.get("ses_aaa")).toMatchObject({
      nativeId: "ses_aaa",
      state: "active",
      updatedAt: 1750000000000,
      title: "会话A",
      cwd: "/work/a",
    });
    // 缓存未命中的 active 会话：updatedAt 以 Date.now() 兜底，title/cwd 省略。
    const unknown = byId.get("ses_unknown")!;
    expect(unknown.state).toBe("active");
    expect(unknown.updatedAt).toBeGreaterThan(0);
    expect(unknown.title).toBeUndefined();
    expect(unknown.cwd).toBeUndefined();
  });

  it("listRunningSessions HTTP 失败降级为空数组（不抛出，spec §3）", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(SESSION_LIST))
      .mockRejectedValueOnce(new Error("connect ECONNREFUSED"));
    const plugin = await makePlugin();
    await plugin.listSessions();
    const { sessions } = await plugin.listRunningSessions();
    expect(sessions).toEqual([]);
    expect(console.warn).toHaveBeenCalled();
  });

  it("listRunningSessions 非 2xx 降级为空数组（404 视为无 active）", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: "not found" }, 404));
    const plugin = await makePlugin();
    const { sessions } = await plugin.listRunningSessions();
    expect(sessions).toEqual([]);
  });

  it("readSession 过滤吐字中的 assistant 消息（FR-506-003：time.completed 未落盘不采集）", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ info: { title: "会话A", directory: "/work/a" } }))
      .mockResolvedValueOnce(jsonResponse(MESSAGES));
    const plugin = await makePlugin();
    const chunk = await plugin.readSession({ nativeId: "ses_aaa" });
    const roles = (chunk.entries ?? []).map((entry) =>
      (entry.message as { role: string }).role,
    );
    expect(roles).toEqual(["user", "assistant"]); // msg_2（completed 未落盘）被跳过
    const assistant = (chunk.entries ?? []).find(
      (entry) => (entry.message as { role: string }).role === "assistant",
    );
    expect((assistant?.message as { content: Array<{ type: string }> }).content[0]).toEqual({ type: "text", text: "done" });
  });

  it("initialize 声明 watch 能力（FR-506-004）", async () => {
    const plugin = await makePlugin();
    const result = await plugin.initialize({
      protocolVersion: "1.0",
      daemonVersion: "0.1.0",
      hostId: "h",
      agentId: "a",
      kind: "opencode",
      workDir: "/tmp/work",
      config: { options: { server: "http://127.0.0.1:4096" } },
    });
    expect(result.capabilities.watch).toBe(true);
  });
});

describe("parseActiveSessionIds（008 防御双形态）", () => {
  it("map 形态：data 键集合", async () => {
    const { parseActiveSessionIds } = await import("../plugin.js");
    expect(parseActiveSessionIds(ACTIVE_MAP)).toEqual(["ses_aaa", "ses_unknown"]);
    expect(parseActiveSessionIds({ data: { x: 1 } })).toEqual(["x"]);
  });

  it("数组形态：data 数组 / 顶层数组", async () => {
    const { parseActiveSessionIds } = await import("../plugin.js");
    expect(parseActiveSessionIds({ data: ["ses_1", "ses_2"] })).toEqual(["ses_1", "ses_2"]);
    expect(parseActiveSessionIds(["ses_1"])).toEqual(["ses_1"]);
    expect(parseActiveSessionIds({ data: [] })).toBeUndefined();
    expect(parseActiveSessionIds({})).toBeUndefined();
    expect(parseActiveSessionIds(null)).toBeUndefined();
    expect(parseActiveSessionIds("oops")).toBeUndefined();
  });
});
