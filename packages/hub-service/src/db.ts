import { DatabaseSync } from "node:sqlite";
import { sessionListSql } from "./session-sql.js";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export interface AgentRow {
  host_id: string;
  agent_id: string;
  kind: string;
  version: string | null;
  display_name: string | null;
  home_dir: string | null;
  capabilities: string | null;
  status: string;
  last_seen_at: number | null;
}

export interface SessionRow {
  id: string;
  host_id: string;
  agent_id: string;
  native_id: string;
  native_path: string | null;
  cwd: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  last_timestamp: number | null;
  last_entry_id: string | null;
  entry_count: number;
  bytes: number;
  state: string;
  imported_from: string | null;
}

export class Store {
  readonly db: DatabaseSync;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(join(dataDir, "hub.db"));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        native_id TEXT NOT NULL,
        native_path TEXT,
        cwd TEXT NOT NULL,
        title TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_timestamp INTEGER,
        last_entry_id TEXT,
        entry_count INTEGER NOT NULL DEFAULT 0,
        bytes INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'idle',
        imported_from TEXT,
        UNIQUE (agent_id, native_id)
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY,
        host_id TEXT NOT NULL,
        agent_id TEXT,
        session_id TEXT NOT NULL,
        native_session_id TEXT,
        text TEXT,
        images_json TEXT,
        model_provider TEXT,
        model_id TEXT,
        thinking_level TEXT,
        policy TEXT,
        force INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        dispatched_at INTEGER,
        accepted_at INTEGER,
        settled_at INTEGER,
        native_message_id TEXT,
        error TEXT,
        idempotency_key TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_deliveries_session ON deliveries(session_id, state);
      CREATE INDEX IF NOT EXISTS idx_deliveries_state ON deliveries(state, created_at);
      CREATE TABLE IF NOT EXISTS agents (
        host_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        version TEXT,
        display_name TEXT,
        home_dir TEXT,
        capabilities TEXT DEFAULT '{}',
        status TEXT DEFAULT 'online',
        last_seen_at INTEGER,
        PRIMARY KEY (host_id, agent_id)
      );
    `);
    this.migrateDeliveries();
  }

  /**
   * 007 迁移：为既有库的 deliveries 表补充新列（幂等：按 PRAGMA 判断已存在列则跳过）。
   * 新库在 CREATE TABLE 已含全部列，以下 ALTER 全部被跳过。
   */
  private migrateDeliveries(): void {
    const columns = new Set<string>();
    const rows = this.db.prepare("PRAGMA table_info(deliveries)").all() as Array<{ name: string }>;
    for (const row of rows) columns.add(row.name);
    const additions: Array<{ name: string; ddl: string }> = [
      { name: "agent_id", ddl: "ALTER TABLE deliveries ADD COLUMN agent_id TEXT" },
      { name: "native_session_id", ddl: "ALTER TABLE deliveries ADD COLUMN native_session_id TEXT" },
      { name: "text", ddl: "ALTER TABLE deliveries ADD COLUMN text TEXT" },
      { name: "images_json", ddl: "ALTER TABLE deliveries ADD COLUMN images_json TEXT" },
      { name: "model_provider", ddl: "ALTER TABLE deliveries ADD COLUMN model_provider TEXT" },
      { name: "model_id", ddl: "ALTER TABLE deliveries ADD COLUMN model_id TEXT" },
      { name: "thinking_level", ddl: "ALTER TABLE deliveries ADD COLUMN thinking_level TEXT" },
      { name: "policy", ddl: "ALTER TABLE deliveries ADD COLUMN policy TEXT" },
      { name: "force", ddl: "ALTER TABLE deliveries ADD COLUMN force INTEGER NOT NULL DEFAULT 0" },
      { name: "attempts", ddl: "ALTER TABLE deliveries ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0" },
      { name: "dispatched_at", ddl: "ALTER TABLE deliveries ADD COLUMN dispatched_at INTEGER" },
      { name: "accepted_at", ddl: "ALTER TABLE deliveries ADD COLUMN accepted_at INTEGER" },
      { name: "settled_at", ddl: "ALTER TABLE deliveries ADD COLUMN settled_at INTEGER" },
      { name: "native_message_id", ddl: "ALTER TABLE deliveries ADD COLUMN native_message_id TEXT" },
      { name: "idempotency_key", ddl: "ALTER TABLE deliveries ADD COLUMN idempotency_key TEXT" },
    ];
    for (const addition of additions) {
      if (!columns.has(addition.name)) this.db.exec(addition.ddl);
    }
    if (!columns.has("idempotency_key")) {
      this.db.exec("CREATE UNIQUE INDEX IF NOT EXISTS uq_deliveries_idem ON deliveries(idempotency_key) WHERE idempotency_key IS NOT NULL");
    }
  }

  getSession(id: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  }

  getByNative(agentId: string, nativeId: string): SessionRow | undefined {
    return this.db.prepare("SELECT * FROM sessions WHERE agent_id = ? AND native_id = ?").get(agentId, nativeId) as SessionRow | undefined;
  }

  /**
   * 会话列表。state 提供时仅返回该状态的行（008：执行中查询 state='active'）；
   * 缺省保持既有行为（排除 deleted，按 updated_at 倒序）。
   */
  listSessions(state?: string): SessionRow[] {
    const sql = sessionListSql(state);
    const rows = state === undefined
      ? this.db.prepare(sql).all()
      : this.db.prepare(sql).all(state);
    return rows as unknown as SessionRow[];
  }

  upsertAgent(row: AgentRow): void {
    this.db.prepare(`
      INSERT INTO agents (host_id, agent_id, kind, version, display_name, home_dir, capabilities, status, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(host_id, agent_id) DO UPDATE SET
        kind = excluded.kind,
        version = COALESCE(excluded.version, agents.version),
        display_name = COALESCE(excluded.display_name, agents.display_name),
        home_dir = COALESCE(excluded.home_dir, agents.home_dir),
        capabilities = COALESCE(excluded.capabilities, agents.capabilities),
        status = excluded.status,
        last_seen_at = excluded.last_seen_at
    `).run(
      row.host_id, row.agent_id, row.kind, row.version, row.display_name,
      row.home_dir, row.capabilities, row.status, row.last_seen_at,
    );
  }

  listAgents(hostId?: string): AgentRow[] {
    if (hostId) {
      return this.db.prepare("SELECT * FROM agents WHERE host_id = ? ORDER BY kind, agent_id").all(hostId) as unknown as AgentRow[];
    }
    return this.db.prepare("SELECT * FROM agents ORDER BY kind, agent_id").all() as unknown as AgentRow[];
  }

  /**
   * 008 FR-108-011：更新分支仅在显式传入 state 时覆盖（缺省保持现值）；
   * sync/manifest 调用点不传 state——state 的动态变更只由实时端点驱动。
   */
  upsertSession(row: SessionRow, state?: string): void {
    this.db.prepare(`
      INSERT INTO sessions (id, host_id, agent_id, native_id, native_path, cwd, title, created_at, updated_at,
        last_timestamp, last_entry_id, entry_count, bytes, state, imported_from)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        native_path = excluded.native_path,
        cwd = excluded.cwd,
        title = excluded.title,
        updated_at = excluded.updated_at,
        last_timestamp = excluded.last_timestamp,
        last_entry_id = excluded.last_entry_id,
        entry_count = excluded.entry_count,
        bytes = excluded.bytes,
        ${state !== undefined ? "state = excluded.state" : "state = sessions.state"}
    `).run(
      row.id, row.host_id, row.agent_id, row.native_id, row.native_path, row.cwd, row.title,
      row.created_at, row.updated_at, row.last_timestamp, row.last_entry_id, row.entry_count,
      row.bytes, row.state, row.imported_from,
    );
  }
}
