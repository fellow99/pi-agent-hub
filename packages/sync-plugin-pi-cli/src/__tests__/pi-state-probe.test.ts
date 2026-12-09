import { describe, expect, it, vi, beforeEach } from "vitest";
import { PassThrough, EventEmitter } from "node:stream";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 008 单测：pi-cli 执行中探测（探针池 / list_running_sessions / delta 尾部窗口短路）。
 * 探针子进程经 vi.mock("node:child_process") 伪造；delta 快路径用真实临时大文件验证。
 */

const getStateResponse = (streaming: boolean, compacting = false): string =>
  JSON.stringify({ type: "response", command: "get_state", success: true, data: { isStreaming: streaming, isCompacting: compacting } });

function fakeChild(lines: string[]): any {
  const stdout = new PassThrough();
  const child: any = {
    stdout,
    stdin: new EventEmitter(),
    kill: vi.fn(),
    on: vi.fn(),
  };
  child.stdin.write = vi.fn((chunk: string) => {
    queueMicrotask(() => {
      for (const line of lines) stdout.write(line + "\n");
    });
    return true;
  });
  return child;
}

vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:child_process")>();
  return { ...actual, spawn: vi.fn() };
});

import { spawn } from "node:child_process";
import { PiStateProbePool } from "../pi-state-probe.js";
import { PiPlugin } from "../plugin.js";

const mockedSpawn = vi.mocked(spawn);

/** 返回 {agentDir, sessionsDir}；会话文件写在 sessionsDir/--proj--/ 下。 */
async function makeSessionsDir(): Promise<{ agentDir: string; sessionsDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "pi-cli-008-"));
  const agentDir = join(root, "agent");
  const sessionsDir = join(agentDir, "sessions");
  await mkdir(sessionsDir, { recursive: true });
  return { agentDir, sessionsDir };
}

async function writeSessionFile(
  sessionsDir: string,
  name: string,
  entries: unknown[],
  opts: { createdAt?: string; cwd?: string; append?: string } = {},
): Promise<string> {
  const file = join(sessionsDir, "--proj--", name);
  const header = JSON.stringify({
    type: "session",
    version: 3,
    id: `id-${name}`,
    timestamp: opts.createdAt ?? "2026-12-01T00:00:00.000Z",
    cwd: opts.cwd ?? "/tmp/proj",
  });
  await mkdir(join(sessionsDir, "--proj--"), { recursive: true });
  await writeFile(file, [header, ...entries.map((e) => JSON.stringify(e))].join("\n") + "\n", "utf8");
  if (opts.append) await writeFile(file, opts.append, { flag: "a" });
  return file;
}

function wirePlugin(plugin: PiPlugin, agentDir: string): PiPlugin {
  (plugin as any).options = { piCommand: "pi" };
  (plugin as any).instance = { instanceId: "pi-x", displayName: "default", homeDir: agentDir };
  return plugin;
}

describe("PiStateProbePool", () => {
  beforeEach(() => {
    mockedSpawn.mockClear();
  });

  it("isStreaming → active", async () => {
    mockedSpawn.mockReturnValue(fakeChild([getStateResponse(true)]) as any);
    const pool = new PiStateProbePool();
    expect(await pool.isActive("/tmp/s.jsonl", "/home/.pi/agent", "pi")).toBe(true);
  });

  it("连续 idle 探测复用同一子进程；dispose 回收", async () => {
    const child = fakeChild([getStateResponse(false)]);
    mockedSpawn.mockReturnValue(child as any);
    const pool = new PiStateProbePool();
    expect(await pool.isActive("/tmp/s.jsonl", "/home/.pi/agent", "pi")).toBe(false);
    expect(await pool.isActive("/tmp/s.jsonl", "/home/.pi/agent", "pi")).toBe(false);
    expect(mockedSpawn).toHaveBeenCalledTimes(1); // 池内复用，不重复 spawn
    expect(pool.has("/tmp/s.jsonl")).toBe(true);
    pool.dispose("/tmp/s.jsonl");
    // 两步回收：1s 后强制 kill
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    expect(child.kill).toHaveBeenCalled();
    expect(pool.has("/tmp/s.jsonl")).toBe(false);
  });

  it("失败命令 → inactive 且回收探针", async () => {
    mockedSpawn.mockReturnValue(fakeChild([JSON.stringify({ type: "response", command: "get_state", success: false, error: "boom" })]) as any);
    const pool = new PiStateProbePool();
    expect(await pool.isActive("/tmp/s.jsonl", "/home/.pi/agent", "pi")).toBe(false);
    expect(pool.has("/tmp/s.jsonl")).toBe(false);
  });
});

describe("listRunningSessions（探针池注入）", () => {
  function makePlugin(pool: PiStateProbePool, agentDir: string): PiPlugin {
    class TestPlugin extends PiPlugin {
      constructor() {
        super();
        (this as any).probePool = pool; // protected 字段注入替身
      }
    }
    return wirePlugin(new TestPlugin(), agentDir);
  }

  it("候选（mtime 新鲜）+ active → 返回 active 数组", async () => {
    const { agentDir, sessionsDir } = await makeSessionsDir();
    await writeSessionFile(sessionsDir, "s.jsonl", [
      { type: "message", id: "e1", parentId: null, timestamp: new Date().toISOString(), message: { role: "user", content: "hi" } },
    ]);
    const pool = new PiStateProbePool();
    const probe = vi.spyOn(pool, "isActive").mockResolvedValue(true);
    const plugin = makePlugin(pool, agentDir);
    const result = await plugin.listRunningSessions();
    expect(result.sessions).toHaveLength(1);
    expect(result.sessions[0]).toMatchObject({ nativeId: "id-s.jsonl", state: "active", cwd: "/tmp/proj" });
    expect(probe).toHaveBeenCalled();
  });

  it("连续 2 轮非 active → 第二轮后探针回收", async () => {
    const { agentDir, sessionsDir } = await makeSessionsDir();
    await writeSessionFile(sessionsDir, "s.jsonl", [
      { type: "message", id: "e1", parentId: null, timestamp: new Date().toISOString(), message: { role: "user", content: "hi" } },
    ]);
    const pool = new PiStateProbePool();
    const probe = vi.spyOn(pool, "isActive").mockResolvedValue(false);
    const plugin = makePlugin(pool, agentDir);
    await plugin.listRunningSessions();
    await plugin.listRunningSessions();
    expect(probe).toHaveBeenCalledTimes(2); // 第二轮探测后达到阈值并回收
    expect(pool.has(join(sessionsDir, "--proj--", "s.jsonl"))).toBe(false);
  });

  it("探测失败 → 视为 inactive，不抛出", async () => {
    const { agentDir, sessionsDir } = await makeSessionsDir();
    await writeSessionFile(sessionsDir, "s.jsonl", []);
    const pool = new PiStateProbePool();
    const probe = vi.spyOn(pool, "isActive").mockRejectedValue(new Error("spawn failed"));
    const plugin = makePlugin(pool, agentDir);
    const result = await plugin.listRunningSessions();
    expect(result.sessions).toEqual([]);
    expect(probe).toHaveBeenCalled();
  });
});

describe("read_session delta 尾部窗口短路", () => {
  it("窗口内无 ts > since 的条目 → 返回空 delta", async () => {
    const { agentDir, sessionsDir } = await makeSessionsDir();
    const old = new Date(Date.now() - 3600_000).toISOString();
    const entries = Array.from({ length: 3000 }, (_, i) => ({
      type: "message",
      id: `e${i}`,
      parentId: i === 0 ? null : `e${i - 1}`,
      timestamp: old,
      message: { role: "assistant", content: "x".repeat(200) },
    }));
    await writeSessionFile(sessionsDir, "big.jsonl", entries);
    const plugin = wirePlugin(new PiPlugin(), agentDir);
    const chunk = await plugin.readSession({ nativeId: "id-big.jsonl", since: Date.now() });
    expect(chunk.mode).toBe("delta");
    expect(chunk.entries ?? []).toEqual([]);
    expect(chunk.meta.state).toBe("idle");
  });

  it("尾部新增条目 → delta 返回该条目", async () => {
    const { agentDir, sessionsDir } = await makeSessionsDir();
    const base = new Date(Date.now() - 60_000).toISOString();
    await writeSessionFile(
      sessionsDir,
      "s.jsonl",
      [{ type: "message", id: "e1", parentId: null, timestamp: base, message: { role: "user", content: "hi" } }],
    );
    const newer = new Date().toISOString();
    await writeFile(
      join(sessionsDir, "--proj--", "s.jsonl"),
      JSON.stringify({ type: "message", id: "e2", parentId: "e1", timestamp: newer, message: { role: "assistant", content: "hello" } }) + "\n",
      { flag: "a" },
    );
    const plugin = wirePlugin(new PiPlugin(), agentDir);
    const chunk = await plugin.readSession({ nativeId: "id-s.jsonl", since: Date.now() - 30_000 });
    expect(chunk.mode).toBe("delta");
    expect(chunk.entries ?? []).toHaveLength(1);
    expect(chunk.entries?.[0]).toMatchObject({ id: "e2" });
  });

  it("分支续写（lastEntryId 后继 parentId 断链）→ 回退全量路径，行为与改动前一致（I1）", async () => {
    const { agentDir, sessionsDir } = await makeSessionsDir();
    const base = new Date(Date.now() - 60_000).toISOString();
    // e0 为旧父节点；e1 为已知 leaf；b1 挂在 e0（分支续写）且 ts > since
    await writeSessionFile(
      sessionsDir,
      "s.jsonl",
      [
        { type: "message", id: "e0", parentId: null, timestamp: base, message: { role: "user", content: "old" } },
        { type: "message", id: "e1", parentId: "e0", timestamp: new Date(Date.now() - 59_000).toISOString(), message: { role: "user", content: "leaf" } },
      ],
    );
    const newer = new Date().toISOString();
    await writeFile(
      join(sessionsDir, "--proj--", "s.jsonl"),
      JSON.stringify({ type: "message", id: "b1", parentId: "e0", timestamp: newer, message: { role: "assistant", content: "branch" } }) + "\n",
      { flag: "a" },
    );
    const plugin = wirePlugin(new PiPlugin(), agentDir);
    const since = Date.now() - 30_000;
    const chunk = await plugin.readSession({ nativeId: "id-s.jsonl", since, lastEntryId: "e1" });
    // 快路径断链检测应回退全量路径：全量路径对分支续写置 mode=full 并线性化（改动前既有语义）。
    expect(chunk.mode).toBe("full");
    expect(chunk.entries ?? []).toHaveLength(1);
    expect(chunk.entries?.[0]).toMatchObject({ id: "b1" });
  });
});
