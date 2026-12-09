# 408-daemon-realtime 技术方案（plan.md）

> Corresponding spec: ./spec.md
> Last Updated: 2026-12-09

## 1. 技术上下文

- 既有：`daemon.ts`（start 编排 / syncAll 30s / ControlState.paused / handleEvent）、
  `hub-client.ts`（Bearer REST + fetchWithTimeout）、manifest 水位（ManifestSessionResult 缓存于内存）。

## 2. Constitution 符合性

- ✅ 插件子进程：实时探测经 `runtime.client.request("list_running_sessions")`，daemon 不解析 agent 格式。
- ✅ ack/result 走 REST：本需求全部 daemon→hub 为 REST 推送（不新增 SSE）。
- ✅ 限额常量唯一来源：`REALTIME_LIMITS`（protocol）。
- ✅ 可观测：tick 摘要落 `logs/sync-daemon.log`（active 数/推送结果/错误码）。

## 3. 实现方案

### 3.1 realtime.ts

```ts
export class RealtimeLoop {
  private timer?: ReturnType<typeof setInterval>;
  private ticking = false;
  private hadActive = false;
  private lastSeen = new Map<string, { lastTimestamp: number|null; lastEntryId: string|null }>();

  constructor(private readonly deps: {
    manager: PluginManager;
    hub: HubClient;
    isPaused: () => boolean;
    log: Logger;
  }) {}

  start(): void { if (!this.timer) this.timer = setInterval(() => void this.tick(), REALTIME_LIMITS.intervalMs); }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (this.deps.isPaused()) return;
      const items = await this.collectActive();        // per runtime list_running_sessions
      if (items.length === 0) {
        const payload = this.hadActive
          ? this.idleTransitions()                       // 此前 active 会话 {state:"idle"}
          : [];                                          // 空请求
        await this.deps.hub.realtime({ sessions: payload });
        this.hadActive = false;
        this.stop();                                     // 暂停
        return;
      }
      this.hadActive = true;
      const withEntries = await this.attachEntries(items);  // read_session delta per item
      await this.deps.hub.realtime({ sessions: withEntries });
      this.applyWatermarks(withEntries);
    } catch (error) { this.deps.log.warn("realtime tick failed", summarize(error)); }
    finally { this.ticking = false; }
  }
}
```

- `collectActive`：per runtime `request("list_running_sessions", {}, 60_000)`，过滤 `state==="active"`，
  agentId 注入项；单项 agent 失败跳过该 agent（错误日志）。
- `attachEntries`：per item `read_session({agentId, nativeId, since: 水位, lastEntryId, workDir}, 120_000)`；
  空 entries（水位未前进）→ 项仍带状态（无 entries 字段）；估算超限 → 省略 entries + truncated。
- `applyWatermarks`：按响应 RealtimeSessionResult 更新 lastSeen（内存 Map，键 hubSessionId）。
- `stop()` clearInterval + timer=undefined；`start()` 幂等重建（FR-408-008 恢复）。

### 3.2 daemon.ts 接线

- `start()`：`this.realtime = new RealtimeLoop({manager: this.manager, hub: this.hub,
  isPaused: () => this.controlState?.paused ?? false, log: this.log}); this.realtime.start();`
- `stop()`：`this.realtime?.stop()`（清 interval，不 await 在途 tick）。
- `--once` 模式：同步跑一轮 tick 后随 daemon 退出（不启动 interval）。

### 3.3 hub-client.ts

- `realtime(body: RealtimeRequest): Promise<RealtimeResponse>` → `POST /api/v1/sessions/realtime`，
  `fetchWithTimeout(..., 30_000)`，Bearer + X-Daemon-Version 同既有。

### 3.4 测试

- `src/__tests__/realtime.test.ts`：fake manager（runtime.client.request 返回 controllable 结果）、
  fake hub（记录调用）。场景同 spec §4（TC-007~011）。
