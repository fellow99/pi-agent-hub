import type {
  CanonicalEntry,
  ManifestSessionResult,
  RealtimeResponse,
  RealtimeSessionItem,
  RunningSessionItem,
} from "@pi-agent-hub/protocol";
import { REALTIME_LIMITS } from "@pi-agent-hub/protocol";
import type { HubClient } from "./hub-client.js";
import type { PluginManager } from "./plugin-manager.js";
import type { Logger } from "./logger.js";

/** `${agentId}:${nativeId}` 水位缓存（与 manifest 缓存同源同结构）。 */
interface SessionWatermark {
  hubSessionId: string;
  lastTimestamp: number | null;
  lastEntryId: string | null;
}

/** 上轮 active 会话快照：空轮时以此推 `{state:"idle"}` 终态项。 */
interface ActiveSnapshot {
  agentId: string;
  nativeId: string;
  title?: string;
  cwd?: string;
  updatedAt: number;
}

/** 插件 list_running_sessions 返回形态：裸数组或 { sessions: [...] }（两种都接受）。 */
type RunningSessionsResult = RunningSessionItem[] | { sessions?: RunningSessionItem[] };

/**
 * 008-realtime-status：端侧实时循环。
 *
 * 每 3 秒向各插件探测执行中会话，拉取其增量上下文并批量推送 hub（状态 + delta entries）；
 * 无执行中会话时发一次空请求（或 idle 终态）后暂停循环，再次探测到 active 时由
 * start() 幂等重建（FR-408-001..009）。失败只记日志，不中断循环。
 */
export class RealtimeLoop {
  private timer?: ReturnType<typeof setInterval>;
  /** 暂停后的低频看门狗（周期 = intervalMs × 10，派生自协议常量）：发现 active 即重建快循环（C2/FR-408-008）。 */
  private watchdog?: ReturnType<typeof setInterval>;
  /** tick 互斥：上一轮未结束则跳过本轮（FR-408-003）。 */
  private ticking = false;
  /** 上一轮探测到 active 会话：用于空轮时推 idle 终态而非空请求（FR-408-007）。 */
  private hadActive = false;
  private watermarks = new Map<string, SessionWatermark>();
  /** hubSessionId -> `${agentId}:${nativeId}` 反向映射（回执刷新水位用）。 */
  private hubSessionOf = new Map<string, string>();
  private activeBefore = new Map<string, ActiveSnapshot>();

  constructor(private readonly deps: {
    manager: PluginManager;
    hub: HubClient;
    isPaused: () => boolean;
    log: Logger;
  }) {}

  /** 启动 3s 循环；已有 interval 时直接返回（幂等，FR-408-008 恢复即调它）。 */
  start(): void {
    if (this.timer) return;
    this.disarmWatchdog();
    this.timer = setInterval(() => void this.tick(), REALTIME_LIMITS.intervalMs);
  }

  /** 自停（空轮后）：清快循环并武装看门狗，等再次出现 active 时自动恢复（FR-408-008）。 */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.armWatchdog();
  }

  /** 停机（daemon stop）：清快循环与看门狗，不等在途 tick。 */
  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.disarmWatchdog();
  }

  private armWatchdog(): void {
    if (this.watchdog) return;
    this.watchdog = setInterval(() => void this.watchdogTick(), WATCHDOG_MS);
  }

  private disarmWatchdog(): void {
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = undefined;
  }

  /** C2：看门狗轮询——发现 active 会话即武装快循环（FR-408-008 生产接线）。 */
  private async watchdogTick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.deps.isPaused()) return;
      const items = await this.collectActive();
      if (items.length > 0) {
        this.disarmWatchdog();
        this.start();
      }
    } catch (error) {
      await this.deps.log.warn("realtime watchdog tick failed", { error: String(error) });
    } finally {
      this.ticking = false;
    }
  }

  /** --once 模式：同步跑一轮后随 daemon 退出（不启动 interval）。 */
  async tickOnce(): Promise<void> {
    await this.tick();
  }

  /**
   * manifest 水位种子：manifest 回执的 lastTimestamp/lastEntryId 与实时水位同源，
   * 作为 read_session delta 的 since 起点；hubSessionId 反向映射供回执刷新。
   */
  noteWatermarks(manifestSessions: readonly ManifestSessionResult[]): void {
    for (const item of manifestSessions) {
      const key = sessionKey(item.agentId, item.nativeId);
      this.watermarks.set(key, {
        hubSessionId: item.hubSessionId,
        lastTimestamp: item.lastTimestamp,
        lastEntryId: item.lastEntryId,
      });
      this.hubSessionOf.set(item.hubSessionId, key);
    }
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.deps.isPaused()) return;
      const items = await this.collectActive();
      if (items.length === 0) {
        const payload = this.hadActive ? this.idleTransitions() : [];
        await this.deps.hub.realtime({ sessions: payload });
        this.hadActive = false;
        this.activeBefore.clear();
        this.stop();
        return;
      }
      this.hadActive = true;
      const itemsWithEntries = await this.attachEntries(items);
      // 防御性截断：active 会话数天然受限，超限截断并告警（spec §3）。
      if (itemsWithEntries.length > REALTIME_LIMITS.maxSessionsPerPush) {
        await this.deps.log.warn("realtime push truncated", {
          total: itemsWithEntries.length,
          sent: REALTIME_LIMITS.maxSessionsPerPush,
        });
      }
      const response = await this.deps.hub.realtime({
        sessions: itemsWithEntries.slice(0, REALTIME_LIMITS.maxSessionsPerPush),
      });
      this.applyWatermarks(response);
      this.activeBefore = new Map(items.map((item) => [sessionKey(item.agentId, item.nativeId), {
        agentId: item.agentId,
        nativeId: item.nativeId,
        title: item.title,
        cwd: item.cwd,
        updatedAt: item.updatedAt,
      }]));
    } catch (error) {
      await this.deps.log.warn("realtime tick failed", { error: String(error) });
    } finally {
      this.ticking = false;
    }
  }

  /** FR-408-004：per runtime 探测执行中会话；单项 agent 失败跳过该 agent，其余继续。 */
  private async collectActive(): Promise<RealtimeSessionItem[]> {
    const items: RealtimeSessionItem[] = [];
    for (const runtime of this.deps.manager.list()) {
      let result: RunningSessionsResult;
      try {
        result = await runtime.client.request("list_running_sessions", {}, 60_000) as RunningSessionsResult;
      } catch (error) {
        await this.deps.log.warn("realtime list_running_sessions failed, agent skipped", {
          agentId: runtime.agentId,
          kind: runtime.kind,
          error: String(error),
        });
        continue;
      }
      for (const raw of normalizeSessions(result)) {
        if (raw.state !== "active") continue;
        const item: RealtimeSessionItem = {
          agentId: runtime.agentId,
          nativeId: raw.nativeId,
          state: "active",
          updatedAt: raw.updatedAt,
        };
        if (raw.title !== undefined) item.title = raw.title;
        if (raw.cwd !== undefined) item.cwd = raw.cwd;
        items.push(item);
      }
    }
    return items;
  }

  /**
   * FR-408-005：per active 会话以缓存水位调 read_session（delta）挂 entries；
   * 无水位（manifest 尚未覆盖）→ 只推状态（水位由 30s 全量同步兜底）；
   * 估算超 inline 上限 → 省略 entries 并置 truncated。
   */
  private async attachEntries(items: RealtimeSessionItem[]): Promise<RealtimeSessionItem[]> {
    const result: RealtimeSessionItem[] = [];
    for (const item of items) {
      const withEntries: RealtimeSessionItem = { ...item };
      const runtime = this.deps.manager.list().find((candidate) => candidate.agentId === item.agentId);
      const watermark = this.watermarks.get(sessionKey(item.agentId, item.nativeId));
      if (!runtime || !watermark) {
        result.push(withEntries);
        continue;
      }
      try {
        const chunk = await runtime.client.request<{ entries?: CanonicalEntry[] }>("read_session", {
          agentId: item.agentId,
          nativeId: item.nativeId,
          since: watermark.lastTimestamp ?? undefined,
          lastEntryId: watermark.lastEntryId ?? undefined,
        }, 120_000);
        if (chunk.entries && chunk.entries.length > 0) {
          const estBytes = JSON.stringify(chunk.entries).length;
          if (estBytes > REALTIME_LIMITS.maxInlineBytes) {
            withEntries.truncated = true;
          } else {
            withEntries.entries = chunk.entries;
            withEntries.since = watermark.lastTimestamp ?? undefined;
          }
        }
      } catch (error) {
        await this.deps.log.warn("realtime read_session failed, status-only push", {
          agentId: item.agentId,
          nativeId: item.nativeId,
          error: String(error),
        });
      }
      result.push(withEntries);
    }
    return result;
  }

  /** FR-408-007：此前 active 的会话补 `{state:"idle"}` 终态项（同 agentId/nativeId/updatedAt）。 */
  private idleTransitions(): RealtimeSessionItem[] {
    return [...this.activeBefore.values()].map((snapshot) => {
      const item: RealtimeSessionItem = {
        agentId: snapshot.agentId,
        nativeId: snapshot.nativeId,
        state: "idle",
        updatedAt: snapshot.updatedAt,
      };
      if (snapshot.title !== undefined) item.title = snapshot.title;
      if (snapshot.cwd !== undefined) item.cwd = snapshot.cwd;
      return item;
    });
  }

  /** FR-408-006：推送回执刷新本地水位缓存（与 manifest 水位同源）。 */
  private applyWatermarks(response: RealtimeResponse): void {
    for (const result of response.sessions) {
      const key = this.hubSessionOf.get(result.hubSessionId);
      if (!key) continue;
      this.watermarks.set(key, {
        hubSessionId: result.hubSessionId,
        lastTimestamp: result.lastTimestamp,
        lastEntryId: result.lastEntryId,
      });
    }
  }
}

function sessionKey(agentId: string, nativeId: string): string {
  return `${agentId}:${nativeId}`;
}

/** C2 修复：暂停期间看门狗周期（intervalMs × 10，派生自 REALTIME_LIMITS）。 */
const WATCHDOG_MS = REALTIME_LIMITS.intervalMs * 10;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeSessions(result: RunningSessionsResult): RunningSessionItem[] {
  if (Array.isArray(result)) return result;
  if (isRecord(result) && Array.isArray(result.sessions)) return result.sessions;
  return [];
}
