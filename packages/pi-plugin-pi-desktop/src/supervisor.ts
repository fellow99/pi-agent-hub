/**
 * sync-daemon 子进程监督：spawn / 崩溃退避重启 / 优雅停止。
 *
 * spawn 命令（FR-507-005）：`fork(process.execPath, [daemonCli, "run", "--config", path])` +
 * `ELECTRON_RUN_AS_NODE: "1"`（Pi Desktop 插件进程的 process.execPath 是 Electron 二进制，
 * 注入该变量即以纯 Node 运行；纯 Node 环境下该变量无害）。cwd = 插件包根，由调用方决定。
 */
import { execFile, fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Readable } from "node:stream";

export type DaemonState = "disabled" | "starting" | "running" | "restarting" | "stopped" | "error";

export interface DaemonStatus {
  state: DaemonState;
  detail: string;
  /** 累计自动重启次数 */
  restarts: number;
  /** daemon 进程 pid（running 时存在） */
  pid?: number;
}

export interface DaemonSupervisorHooks {
  /** 拉起 daemon 子进程（测试可注入假进程） */
  spawn(configPath: string): ChildProcess;
  /** daemon stdout/stderr 行（已过密钥脱敏，调用方 host.log） */
  onLog(level: "info" | "error", line: string): void;
  /** 状态迁移广播（调用方 host.events.emit("hub.status", ...)） */
  onStatus(status: DaemonStatus): void;
}

/** 崩溃后等待重启的退避序列（封顶 60s；连续失败超限放弃） */
export const RESTART_BACKOFF_CAP_MS = 60_000;
export const MAX_CONSECUTIVE_FAILURES = 10;
/** 优雅停止：SIGTERM 后最多等 10s，超时强杀进程树 */
export const STOP_GRACE_MS = 10_000;

function describeExit(code: number | null, signal: NodeJS.Signals | null): string {
  return `code=${code ?? "n/a"} signal=${signal ?? "n/a"}`;
}

export class DaemonSupervisor {
  private child: ChildProcess | undefined;
  private state: DaemonState = "disabled";
  private restarts = 0;
  private consecutiveFailures = 0;
  private stopping = false;
  /** 主动 restart() 的终止窗口：期间到达的 exit 不计入失败（防幽灵定时器重复拉起） */
  private terminatingForRestart = false;
  private restartTimer: NodeJS.Timeout | undefined;

  constructor(private readonly hooks: DaemonSupervisorHooks) {}

  get status(): DaemonStatus {
    return { state: this.state, detail: this.detail, restarts: this.restarts, pid: this.child?.pid };
  }

  private detail = "";

  private setState(state: DaemonState, detail = ""): void {
    this.state = state;
    this.detail = detail;
    this.hooks.onStatus({ state, detail, restarts: this.restarts, pid: this.child?.pid });
  }

  /** 拉起 daemon；spawn 失败进入失败路径（退避重试） */
  async start(configPath: string): Promise<void> {
    this.stopping = false;
    this.consecutiveFailures = 0;
    await this.launch(configPath);
  }

  private async launch(configPath: string): Promise<void> {
    this.lastConfigPath = configPath;
    // 新进程接管：解除终止窗口标记（旧进程的晚到 exit 已被标记抑制）
    this.terminatingForRestart = false;
    this.setState("starting");
    let child: ChildProcess;
    try {
      child = this.hooks.spawn(configPath);
    } catch (error) {
      this.handleFailure(error instanceof Error ? error.message : String(error));
      return;
    }
    this.child = child;
    child.stdout?.on("data", (chunk: Buffer | string) => this.emitLines("info", chunk));
    child.stderr?.on("data", (chunk: Buffer | string) => this.emitLines("error", chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      if (child !== this.child) return;
      this.handleFailure(`spawn error: ${error.message}`);
    });
    child.on("exit", (code: number | null, signal: NodeJS.Signals | null) => {
      this.handleExit(child, code, signal);
    });
    this.setState("running");
  }

  private emitLines(level: "info" | "error", chunk: Buffer | string): void {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : chunk;
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() !== "") this.hooks.onLog(level, line);
    }
  }

  private handleExit(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (child !== this.child) return; // 晚到的旧进程 exit：已被替换，忽略
    this.child = undefined;
    if (this.stopping) {
      this.setState("stopped");
      return;
    }
    if (this.terminatingForRestart) {
      // 主动 restart() 的终止：launch 接管，不排退避定时器
      return;
    }
    this.handleFailure(`daemon exited (${describeExit(code, signal)})`);
  }

  private handleFailure(detail: string): void {
    if (this.stopping) return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures > MAX_CONSECUTIVE_FAILURES) {
      this.restarts += 1;
      this.setState("error", `${detail}（连续失败超过 ${MAX_CONSECUTIVE_FAILURES} 次，已停止自动重启）`);
      return;
    }
    this.restarts += 1;
    const delayMs = Math.min(1_000 * 2 ** (this.consecutiveFailures - 1), RESTART_BACKOFF_CAP_MS);
    this.setState("restarting", `${detail}（${delayMs}ms 后第 ${this.restarts} 次重启）`);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = undefined;
      if (!this.stopping && this.lastConfigPath !== undefined) void this.launch(this.lastConfigPath);
    }, delayMs);
    this.restartTimer.unref?.();
  }

  private lastConfigPath: string | undefined;

  /** 手动重启（面板按钮 / 配置变更）：立即终止旧进程并重拉 */
  async restart(configPath?: string): Promise<void> {
    this.cancelRestartTimer();
    if (configPath !== undefined) this.lastConfigPath = configPath;
    this.terminatingForRestart = true;
    this.setState("restarting", "重启中");
    await this.terminate();
    // 标记复位交给 launch()：覆盖「强杀后晚到 exit」的竞态窗口
    if (!this.stopping && this.lastConfigPath !== undefined) await this.launch(this.lastConfigPath);
  }

  /**
   * 优雅停止：SIGTERM → 等 exit（封顶 STOP_GRACE_MS）→ 强杀进程树。
   * 主动停止不触发退避重启。
   * Windows 语义降级（FR-507-010 如实说明）：win32 下 child.kill("SIGTERM") 即
   * TerminateProcess，daemon 的 SIGTERM 优雅链不会触发——实际为立即强杀；
   * POSIX 才走「SIGTERM → 10s → 强杀」链。
   */
  async stop(): Promise<void> {
    this.stopping = true;
    this.cancelRestartTimer();
    await this.terminate();
    this.setState("stopped", "已停止");
  }

  private cancelRestartTimer(): void {
    if (this.restartTimer !== undefined) {
      clearTimeout(this.restartTimer);
      this.restartTimer = undefined;
    }
  }

  private terminate(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      child.once("exit", finish);
      // Windows: child.kill() 为 TerminateProcess（立即）；POSIX: SIGTERM 由 daemon 优雅退出链处理。
      const killed = child.kill("SIGTERM");
      if (!killed) forceKillTree(child);
      setTimeout(() => {
        forceKillTree(child);
        finish();
      }, STOP_GRACE_MS).unref?.();
    });
  }
}

/**
 * daemon CLI 入口解析（ESM 解析，尊重 exports 的 import 条件）：
 * 1. `import.meta.resolve`（Node ≥ 20.6；本包 engines ≥ 22.19）；
 * 2. 包依赖布局直算：dist/node.js → 包根/node_modules/@pi-agent-hub/sync-daemon/dist/main.js
 *    （daemon 声明为本包 direct dependency；pnpm 符号链接可直接穿透）。
 * 不用 createRequire：daemon 的 package.json exports 只声明 import 条件，
 * CJS 语义解析会误抛「No exports main defined」。
 */
export function resolveDaemonCliPath(): string {
  try {
    const resolved = import.meta.resolve("@pi-agent-hub/sync-daemon");
    const mainPath = fileURLToPath(resolved);
    const cliPath = join(dirname(mainPath), "main.js");
    if (existsSync(cliPath)) return cliPath;
  } catch {
    /* 落到包依赖布局直算 */
  }
  const here = dirname(fileURLToPath(import.meta.url));
  const candidate = join(here, "..", "..", "node_modules", "@pi-agent-hub", "sync-daemon", "dist", "main.js");
  if (existsSync(candidate)) return candidate;
  throw new Error(`daemon_cli_not_found: @pi-agent-hub/sync-daemon dist/main.js 不可解析（依赖缺失或布局异常）`);
}

/** daemon 子进程拉起（cwd = 插件包根：从包根向上解析 daemon 家族插件的 node_modules） */
export function spawnDaemonChild(configPath: string, packageRoot: string): ChildProcess {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  // fork() 要求 stdio 含 'ipc' 通道（child_process.fork 的硬约束）
  return fork(resolveDaemonCliPath(), ["run", "--config", configPath], {
    cwd: packageRoot,
    env,
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
}

/** 进程树强杀（Windows taskkill /T；POSIX kill(-pgid)） */
export function forceKillTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/F", "/T", "/PID", String(pid)], () => {
      /* 强杀尽力而为：结果不回传（daemon 的 SIGTERM 退出链为主路径） */
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* 进程已退出 */
    }
  }
}

/** Readable 兼容声明（child.stdout/stderr 为 Readable | null） */
export type DaemonStream = Readable | null;
