/**
 * @pi-agent-hub/pi-plugin-pi-desktop · Node 入口（PiDesktop 契约 v1）。
 *
 * 职责（只做接线，不做业务）：
 *   1. 读取插件设置（config.json + secrets.json，token 走 host.config.secret）；
 *   2. 生成 sync-daemon 配置并 0600 原子写（插件数据目录）；
 *   3. 拉起/监督/重启 daemon 子进程（ELECTRON_RUN_AS_NODE fork），
 *      daemon 装载 @pi-agent-hub/sync-plugin-pi-web 对接 Pi Desktop 内嵌 pi-web；
 *   4. config.changed 差分 → 启停/重启；onShutdown 优雅停止；
 *   5. 广播 hub.status 事件（面板消费）。
 */
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LogLevel } from "./host-api.js";
import type { PiDesktopHostAPI } from "./host-api.js";
import { buildDaemonConfig, normalizeHubUrl, pluginDataDir, writeDaemonConfig, type PluginSettings } from "./config.js";
import { DaemonSupervisor, spawnDaemonChild, type DaemonStatus } from "./supervisor.js";
import { redactSecrets } from "./redact.js";

/** 包根（dist 的上一级）：daemon cwd——从包根向上解析 daemon 家族插件的 node_modules */
function packageRoot(): string {
  return dirname(dirname(fileURLToPath(import.meta.url)));
}

export default async function piDesktopHubPlugin(host: PiDesktopHostAPI): Promise<void> {
  const pluginId = host.manifest.id;
  const dataDir = pluginDataDir(pluginId);
  host.log("info", "pi-plugin-pi-desktop 加载", {
    pluginId,
    runtime: host.manifest.runtime,
    dataDir,
  });

  let supervisor: DaemonSupervisor | undefined;
  let fingerprint = "";
  let lastStatus: DaemonStatus = { state: "disabled", detail: "未启用", restarts: 0 };
  let applying = false;
  /** applying 期间到达的 config.changed：排队补一次应用（不丢弃，I5） */
  let queued = false;
  /** 面板 ui:hub.url 数据点（最近一次生效配置） */
  let currentHubUrl = "";

  function emitStatus(status: DaemonStatus): void {
    lastStatus = status;
    host.events.emit("hub.status", status);
  }

  async function readSettings(): Promise<PluginSettings> {
    const values = await host.config.get();
    const token = await host.config.secret("hubToken");
    return {
      enabled: values.enabled === true,
      hubUrl: typeof values.hubUrl === "string" ? values.hubUrl : "",
      hostName: typeof values.hostName === "string" ? values.hostName : "",
      hubToken: typeof token === "string" && token !== "" ? token : undefined,
    };
  }

  /** 启停/重启决策：设置不完整或关闭 → 停；否则指纹变化 → 重启（FR-507-008） */
  async function apply(): Promise<void> {
    if (applying) {
      queued = true;
      return;
    }
    applying = true;
    try {
      let settings = await readSettings();
      if (settings.enabled && settings.hostName.trim() === "") {
        // FR-507-003：本端名称缺省回填电脑名（经 host.config.set 单一写路径）
        settings = { ...settings, hostName: hostname() };
        await host.config.set({ hostName: settings.hostName });
        host.log("info", "本端名称缺省，已回填电脑名", { hostName: settings.hostName });
      }
      const built = buildDaemonConfig({ settings, dataDir });
      currentHubUrl = normalizeHubUrl(settings.hubUrl) ?? "";
      if (!built) {
        if (supervisor) {
          await supervisor.stop();
          supervisor = undefined;
        }
        fingerprint = "";
        emitStatus({ state: "disabled", detail: settings.enabled ? "配置不完整（地址/令牌）" : "未启用", restarts: 0 });
        return;
      }
      if (supervisor && fingerprint === built.fingerprint) return; // 无实质变更
      if (supervisor) await supervisor.stop();
      await writeDaemonConfig(built.configPath, built.config);
      supervisor = new DaemonSupervisor({
        spawn: (configPath) => spawnDaemonChild(configPath, packageRoot()),
        onLog: (level, line) => {
          // daemon 自带级别前缀（warn/error/info）：透传行按其语义归一，避免「warn 行被标 ERROR」噪音
          const match = /^(\w+)\s/.exec(line);
          const known: readonly LogLevel[] = ["debug", "info", "warn", "error"];
          const daemonLevel: LogLevel = match && known.includes(match[1] as LogLevel) ? (match[1] as LogLevel) : level;
          host.log(daemonLevel, `daemon: ${redactSecrets(line, [settings.hubToken].filter((item) => item !== undefined))}`);
        },
        onStatus: emitStatus,
      });
      await supervisor.start(built.configPath);
      fingerprint = built.fingerprint;
    } finally {
      applying = false;
      if (queued) {
        queued = false;
        void apply();
      }
    }
  }

  host.events.on("config.changed", () => {
    void apply();
  });

  // 面板 invoke 目标（hello-plugin 同款通道形状）
  host.events.on("ui:hub.status", () => lastStatus);
  host.events.on("ui:hub.url", () => ({ hubUrl: currentHubUrl }));
  host.events.on("ui:hub.restart", async () => {
    if (!supervisor) return lastStatus;
    try {
      await supervisor.restart();
    } catch (error) {
      host.log("error", `手动重启失败：${error instanceof Error ? error.message : String(error)}`);
    }
    return lastStatus;
  });

  host.onShutdown(async () => {
    // FR-507-010：同步等待 daemon 优雅停止完成（宿主退出链不等 handler 时保证无残留）
    await supervisor?.stop();
  });

  await apply();
  host.log("info", "pi-plugin-pi-desktop 就绪", { state: lastStatus.state });
}
