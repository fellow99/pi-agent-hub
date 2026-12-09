import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanonicalEntry, RealtimeSessionItem, SyncRequest } from "@pi-agent-hub/protocol";
import { SessionStore, validateRealtimeBatch } from "../session-store.js";
import { sessionListSql } from "../session-sql.js";
import type { SessionRow, Store } from "../db.js";

/**
 * 008 实时推送存储层单测。createApp 内部 new Store() 依赖 node:sqlite（vite 测试管线无法打包），
 * 故与 sync-attachment-route.test.ts 同风格：MemStore 复刻 db 语义 + 真实 SessionStore 逻辑。
 * db upsert state 语义（FR-108-011）以 MemStore.upsertSession 复刻（与 SQL 分支同构）。
 */
const HOST = "debian-pi";
const AGENT = "pi";
const CWD = "D:/demo";
const T0 = 1_000_000;

class MemStore implements Pick<Store, "getSession" | "getByNative" | "listSessions" | "upsertSession"> {
  private readonly rows = new Map<string, SessionRow>();

  getSession(id: string): SessionRow | undefined {
    return this.rows.get(id);
  }

  getByNative(agentId: string, nativeId: string): SessionRow | undefined {
    return [...this.rows.values()].find((row) => row.agent_id === agentId && row.native_id === nativeId);
  }

  /** 与 db.listSessions 同构：state 提供时仅取该状态，缺省排除 deleted，均按 updated_at 倒序。 */
  listSessions(state?: string): SessionRow[] {
    return [...this.rows.values()]
      .filter((row) => (state ? row.state === state : row.state !== "deleted"))
      .sort((a, b) => b.updated_at - a.updated_at);
  }

  /** 与 db.upsertSession 同构：插入用 row.state；更新分支仅在显式传 state 时覆盖（FR-108-011）。 */
  upsertSession(row: SessionRow, state?: string): void {
    const existing = this.rows.get(row.id);
    if (!existing) {
      this.rows.set(row.id, row);
      return;
    }
    const merged = { ...row };
    merged.state = state === undefined ? existing.state : state;
    this.rows.set(row.id, merged);
  }
}

function entry(id: string, ts: string, parentId: string | null): CanonicalEntry {
  return {
    type: "message",
    id,
    parentId,
    timestamp: ts,
    message: { role: "user", content: [{ type: "text", text: `msg ${id}` }] },
  };
}

function item(overrides: Partial<RealtimeSessionItem> = {}): RealtimeSessionItem {
  return { agentId: AGENT, nativeId: "native-1", state: "active", updatedAt: T0, ...overrides };
}

describe("008 实时推送存储层", () => {
  let dir: string;
  let db: MemStore;
  let sessions: SessionStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hub-realtime-"));
    db = new MemStore();
    sessions = new SessionStore(db as unknown as Store, dir);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("推送 active 建行并出现在执行中集合（FR-108-002/007）", async () => {
    const result = await sessions.syncFromRealtimeItem(item({ title: "T1", cwd: CWD }), HOST);
    expect(result.state).toBe("active");
    expect(result.error).toBeUndefined();
    expect(result.hubSessionId).toMatch(/^hs_[0-9a-z_]{26}$/);
    const row = db.getByNative(AGENT, "native-1");
    expect(row?.state).toBe("active");
    expect(row?.created_at).toBe(T0);
    expect(row?.title).toBe("T1");
    // 执行中查询只含 active，且按 updated_at 倒序
    expect(db.listSessions("active").map((row) => row.id)).toEqual([result.hubSessionId]);
    expect(db.listSessions("idle")).toEqual([]);
  });

  it("idle 推送回退状态并移出执行中集合（FR-008-013/108-003）", async () => {
    await sessions.syncFromRealtimeItem(item(), HOST);
    const result = await sessions.syncFromRealtimeItem(item({ state: "idle", updatedAt: T0 + 1000 }), HOST);
    expect(result.state).toBe("idle");
    expect(db.getByNative(AGENT, "native-1")?.state).toBe("idle");
    expect(db.listSessions("active")).toEqual([]);
    expect(db.listSessions()).toHaveLength(1);
  });

  it("已有行更新 title/cwd 与 updated_at 水位不回退", async () => {
    await sessions.syncFromRealtimeItem(item({ updatedAt: T0 }), HOST);
    await sessions.syncFromRealtimeItem(item({ title: "T2", cwd: "/tmp/x", updatedAt: T0 + 500 }), HOST);
    const row = db.getByNative(AGENT, "native-1");
    expect(row?.title).toBe("T2");
    expect(row?.cwd).toBe("/tmp/x");
    expect(row?.updated_at).toBe(T0 + 500);
    // updatedAt 更旧的水位不覆盖（max 语义）
    await sessions.syncFromRealtimeItem(item({ title: "T3", updatedAt: T0 + 100 }), HOST);
    expect(db.getByNative(AGENT, "native-1")?.updated_at).toBe(T0 + 500);
    expect(db.getByNative(AGENT, "native-1")?.title).toBe("T3");
  });

  it("delta entries 合并且重复推送幂等（merged=0）（FR-108-004）", async () => {
    const entries = [
      entry("e1", new Date(T0).toISOString(), null),
      entry("e2", new Date(T0 + 1000).toISOString(), "e1"),
    ];
    const first = await sessions.syncFromRealtimeItem(item({ entries, since: T0 }), HOST);
    expect(first.merged).toBe(2);
    expect(first.skipped).toBe(0);
    expect(first.entryCount).toBe(2);
    expect(first.lastEntryId).toBe("e2");
    const second = await sessions.syncFromRealtimeItem(item({ entries, since: T0 }), HOST);
    expect(second.merged).toBe(0);
    expect(second.skipped).toBe(2);
    expect(second.entryCount).toBe(2);
    const row = db.getByNative(AGENT, "native-1");
    expect(row?.entry_count).toBe(2);
    expect(row?.last_entry_id).toBe("e2");
  });

  it("entries 非法不落盘但 state 仍更新（单项失败不阻塞整批）", async () => {
    const broken = entry("bad", "not-a-timestamp", null);
    const result = await sessions.syncFromRealtimeItem(item({ entries: [broken] }), HOST);
    expect(result.error?.code).toBe("invalid_entry");
    const row = db.getByNative(AGENT, "native-1");
    expect(row?.state).toBe("active");
    expect(row?.entry_count).toBe(0);
    expect(row?.last_entry_id).toBeNull();
  });

  it("批量校验：空数组合法；超限 422 too_many_sessions；结构非法 400 invalid_request", () => {
    expect(validateRealtimeBatch({ sessions: [] }).ok).toBe(true);
    const overLimit = validateRealtimeBatch({ sessions: Array.from({ length: 101 }, () => item()) });
    expect(overLimit.ok).toBe(false);
    if (!overLimit.ok) expect(overLimit.error.code).toBe("too_many_sessions");
    for (const bad of [
      { sessions: [{ agentId: "", nativeId: "n", state: "active", updatedAt: T0 }] }, // agentId 空
      { sessions: [{ agentId: "a", nativeId: "n", state: "busy", updatedAt: T0 }] }, // state 非法
      { sessions: [{ agentId: "a", nativeId: "n", state: "active", updatedAt: "x" }] }, // updatedAt 非数
      { sessions: "nope" },
    ]) {
      const invalid = validateRealtimeBatch(bad);
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) expect(invalid.error.code).toBe("invalid_request");
    }
  });

  it("transcript since 排他过滤，并在分页前作用于全集（FR-108-009/010）", async () => {
    const entries = [
      entry("e1", new Date(T0).toISOString(), null),
      entry("e2", new Date(T0 + 1000).toISOString(), "e1"),
      entry("e3", new Date(T0 + 2000).toISOString(), "e2"),
    ];
    await sessions.syncFromRealtimeItem(item({ entries }), HOST);
    const hubSessionId = db.getByNative(AGENT, "native-1")!.id;

    // since=T0+1000 → 仅 e3（排他），seq 保持全量序号
    const incremental = await sessions.transcript(hubSessionId, 100, undefined, T0 + 1000);
    expect(incremental.unavailable).toBe(false);
    expect(incremental.items.map((view) => (view as { entryId: string }).entryId)).toEqual(["e3"]);
    expect(incremental.oldestSeq).toBe(3);
    expect(incremental.newestSeq).toBe(3);
    expect(incremental.hasMore).toBe(false);

    // since 与 tail 组合：先全集过滤再分页
    const tailLimited = await sessions.transcript(hubSessionId, 1, undefined, T0);
    expect(tailLimited.items.map((view) => (view as { entryId: string }).entryId)).toEqual(["e3"]);
    expect(tailLimited.hasMore).toBe(true);
    expect(tailLimited.oldestSeq).toBe(3);

    // 无 since 保持既有行为
    const all = await sessions.transcript(hubSessionId, 100);
    expect(all.items).toHaveLength(3);
    expect(all.oldestSeq).toBe(1);
  });

  it("db upsertSession state 语义：不显式传 state 时更新分支保持现值（FR-108-011）", () => {
    const row: SessionRow = {
      id: "hs_state_semantics", host_id: HOST, agent_id: AGENT, native_id: "native-1",
      native_path: null, cwd: CWD, title: null, created_at: T0, updated_at: T0,
      last_timestamp: null, last_entry_id: null, entry_count: 0, bytes: 0,
      state: "active", imported_from: null,
    };
    db.upsertSession(row);
    expect(db.getSession(row.id)?.state).toBe("active");
    // sync/manifest 式调用（不传 state）：state 保持现值
    db.upsertSession({ ...row, title: "sync updated", updated_at: T0 + 10 });
    expect(db.getSession(row.id)?.state).toBe("active");
    expect(db.getSession(row.id)?.title).toBe("sync updated");
    // 实时端点式调用（显式传 state）：覆盖
    db.upsertSession({ ...row, title: "realtime updated", updated_at: T0 + 20 }, "idle");
    expect(db.getSession(row.id)?.state).toBe("idle");
    expect(db.getSession(row.id)?.title).toBe("realtime updated");
  });
});

describe("sessionListSql（C1 修复：生产 SQL 必须真正按 state 过滤）", () => {
  it("缺省排除 deleted", () => {
    const sql = sessionListSql();
    expect(sql).toContain("state != 'deleted'");
    expect(sql).not.toContain("AND state = ?");
  });

  it("state 提供时条件过滤且值走参数绑定", () => {
    const sql = sessionListSql("active");
    expect(sql).toContain("AND state = ?");
    expect(sql).not.toMatch(/AND state = 'active'/); // 不拼字面量，防注入
  });
});
