import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface, type Interface } from "node:readline";
import { dirname } from "node:path";

/** 008：常驻探针软上限（超出淘汰最老的非 active 探针）。 */
const MAX_PROBES = 8;
/** 单次 get_state 探测超时（超时视为 inactive，不抛出）。 */
const PROBE_TIMEOUT_MS = 20_000;

interface PiRpcRecord {
  type?: string;
  command?: string;
  success?: boolean;
  error?: string;
  data?: { isStreaming?: boolean; isCompacting?: boolean };
}

interface Probe {
  child: ChildProcessWithoutNullStreams;
  rl: Interface;
  /** 上一次探测是否为 active（软上限淘汰时优先非 active）。 */
  active: boolean;
  /** 插入序号（淘汰最老）。 */
  seq: number;
  /** 在途 get_state 的 resolver（子进程退出时兜底 resolve，避免悬挂）。 */
  pendingResolve: ((value: boolean) => void) | null;
}

/** pi 命令 spawn：与 pi-rpc.ts 一致（.js 走 node，PI_CODING_AGENT_DIR，windowsHide）。 */
function spawnPiRpc(
  command: string,
  args: string[],
  opts: { cwd: string; agentDir: string },
): ChildProcessWithoutNullStreams {
  const isNodeScript = /\.[cm]?js$/.test(command);
  const file = isNodeScript ? process.execPath : command;
  const spawnArgs = isNodeScript ? [command, ...args] : args;
  return spawn(file, spawnArgs, {
    cwd: opts.cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: opts.agentDir },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

/**
 * 008：pi 会话执行中探测池（FR-506-005）。
 *
 * 单写者安全：探针子进程只发送只读的 `get_state`，从不 prompt / set_model / 写命令；
 * pi 存档仅在执行中的会话 append 时由 pi 自身写入，常驻读进程不产生写抖动。
 * 子进程退出/出错即从池移除，下次探测自动重建。
 */
export class PiStateProbePool {
  private probes = new Map<string, Probe>();
  private seq = 0;

  /** 探测 sessionPath 是否执行中（isStreaming || isCompacting）。失败/超时 → false。 */
  async isActive(sessionPath: string, agentDir: string, command: string): Promise<boolean> {
    let probe = this.probes.get(sessionPath);
    if (!probe) {
      probe = this.open(sessionPath, agentDir, command);
      this.probes.set(sessionPath, probe);
      this.evictOverflow();
    }
    return await this.probeState(probe, sessionPath);
  }

  /** 池内是否已有该会话探针（候选判断用）。 */
  has(sessionPath: string): boolean {
    return this.probes.has(sessionPath);
  }

  /** 主动回收单个探针（连续非 active 达到阈值时调用）；两步回收避免孤儿进程。 */
  dispose(sessionPath: string): void {
    const probe = this.probes.get(sessionPath);
    if (!probe) return;
    this.remove(sessionPath);
    this.killQuietly(probe);
  }

  /** 插件停机钩子：回收全部探针（main.ts shutdown 接线，I3）。 */
  disposeAll(): void {
    for (const path of [...this.probes.keys()]) this.dispose(path);
  }

  private open(sessionPath: string, agentDir: string, command: string): Probe {
    const child = spawnPiRpc(command, ["--mode", "rpc", "--session", sessionPath], {
      cwd: dirname(sessionPath),
      agentDir,
    });
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const probe: Probe = { child, rl, active: false, seq: this.seq++, pendingResolve: null };
    child.on("error", () => {
      this.remove(sessionPath);
      probe.pendingResolve?.(false);
    });
    child.on("exit", () => {
      this.remove(sessionPath);
      probe.pendingResolve?.(false);
    });
    return probe;
  }

  /** 发送 get_state 并等待 response（只读命令，无 prompt）。 */
  private probeState(probe: Probe, sessionPath: string): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (value: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        probe.rl.removeListener("line", onLine);
        probe.pendingResolve = null;
        probe.active = value;
        resolve(value);
      };
      const timer = setTimeout(() => {
        finish(false);
        this.dispose(sessionPath); // 超时：回收探针，下次探测重建
      }, PROBE_TIMEOUT_MS);
      probe.pendingResolve = finish;

      const onLine = (line: string): void => {
        let record: PiRpcRecord;
        try {
          record = JSON.parse(line) as PiRpcRecord;
        } catch {
          return;
        }
        if (record.type !== "response" || record.command !== "get_state") return;
        if (!record.success) {
          finish(false);
          this.dispose(sessionPath);
          return;
        }
        const data = record.data ?? {};
        finish(Boolean(data.isStreaming) || Boolean(data.isCompacting));
      };
      probe.rl.on("line", onLine);
      probe.child.stdin.write('{"type":"get_state"}\n');
    });
  }

  /** 软上限：池满时淘汰最老的非 active（没有非 active 则淘汰最老）。 */
  private evictOverflow(): void {
    if (this.probes.size <= MAX_PROBES) return;
    let victim: Probe | undefined;
    for (const probe of this.probes.values()) {
      if (!probe.active) {
        victim = probe;
        break;
      }
    }
    if (!victim) victim = this.probes.values().next().value;
    if (!victim) return;
    for (const [path, probe] of this.probes) {
      if (probe === victim) {
        this.probes.delete(path);
        break;
      }
    }
    victim.rl.close();
    victim.child.kill();
  }

  private remove(sessionPath: string): void {
    if (this.probes.get(sessionPath)) this.probes.delete(sessionPath);
  }

  /** 两步回收（同 pi-rpc finish 范式）：先 stdin.end() 让子进程自然退出，1s 后强制 kill。 */
  private killQuietly(probe: Probe): void {
    probe.rl.close();
    try { probe.child.stdin.end(); } catch { /* 已关闭 */ }
    setTimeout(() => {
      try { probe.child.kill(); } catch { /* 已退出 */ }
    }, 1_000);
  }
}
