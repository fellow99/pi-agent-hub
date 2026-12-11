/**
 * 插件设置 → sync-daemon 配置（纯函数，可单测）。
 *
 * 设置值来源：宿主 config.json（enabled/hubUrl/hostName）+ secrets.json（hubToken，
 * password 字段，经 `host.config.secret("hubToken")` 读取）。daemon 配置只由插件写入
 * 插件数据目录（0600 原子写），磁盘上不存在第二份真相。
 */
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { mkdir, rename, writeFile } from "node:fs/promises";
import type { PiDesktopHostAPI } from "./host-api.js";
import { readHostPiwebBaseUrl } from "./host-api.js";

/** 插件设置（宿主 config.json + secrets.json 合并视图） */
export interface PluginSettings {
  enabled: boolean;
  hubUrl: string;
  hostName: string;
  hubToken: string | undefined;
}

/** daemon 家族插件包名（npm 固定版，随本插件一起安装） */
export const DAEMON_PLUGIN_PACKAGE = "@pi-agent-hub/sync-plugin-pi-web";

export interface DaemonConfigBuildOptions {
  settings: PluginSettings;
  /** 插件数据目录（daemon 配置与 pluginRoot 的根） */
  dataDir: string;
}

/** daemon 默认调度参数（心跳与 SSE 重连） */
const DAEMON_DEFAULTS = {
  heartbeatSeconds: 30,
  sseRetryMs: 3_000,
} as const;

/** 与 SyncDaemonConfig 形状一致（落盘时字符串化；进程内不落日志） */
export interface DaemonConfigJson {
  hub: { url: string; token: string; heartbeatSeconds: number; sse: { retryMs: number } };
  host: { name: string; labels: string[] };
  plugins: Array<{ package: string; options: Record<string, string | undefined> }>;
  pluginInstall: boolean;
  pluginAllowlist: string[];
  pluginRoot: string;
}

export interface BuiltDaemonConfig {
  config: DaemonConfigJson;
  /** 写入磁盘的配置文件绝对路径 */
  configPath: string;
  /** daemon 进程工作根（日志/.work/幂等表，与托盘 daemon 隔离） */
  pluginRoot: string;
  /** 设置指纹：变更即重启 daemon（仅参与指纹的值，不含日志面敏感值外的内容） */
  fingerprint: string;
}

export type BuiltDaemonConfigResult = BuiltDaemonConfig | undefined;

/**
 * 生成 daemon 配置。返回 undefined 表示「不应启动」：
 * enabled=false，或 hubUrl / hostName / hubToken 缺一（hubUrl 留空视为未配置，不猜默认）。
 */
export function buildDaemonConfig(options: DaemonConfigBuildOptions): BuiltDaemonConfigResult {
  const { settings, dataDir } = options;
  if (!settings.enabled) return undefined;
  const hubUrl = normalizeHubUrl(settings.hubUrl);
  const hostName = settings.hostName.trim();
  const token = settings.hubToken?.trim() ?? "";
  if (hubUrl === undefined || hostName === "" || token === "") return undefined;

  const server = resolvePiwebBaseUrlFromEnv();
  const agentDir = expandHome(resolveAgentDir());
  const pluginRoot = join(dataDir, "sync-daemon");
  const optionsRecord: Record<string, string | undefined> = { agentDir };
  if (server !== undefined) optionsRecord.server = server;
  const piwebPassword = resolvePiwebPasswordFromEnv();
  if (piwebPassword !== undefined) optionsRecord.password = piwebPassword;

  const config: DaemonConfigJson = {
    hub: {
      url: hubUrl,
      token,
      heartbeatSeconds: DAEMON_DEFAULTS.heartbeatSeconds,
      sse: { retryMs: DAEMON_DEFAULTS.sseRetryMs },
    },
    host: { name: hostName, labels: ["pi-desktop"] },
    plugins: [{ package: DAEMON_PLUGIN_PACKAGE, options: optionsRecord }],
    pluginInstall: false,
    pluginAllowlist: ["@pi-agent-hub/*"],
    pluginRoot,
  };
  return {
    config,
    configPath: join(dataDir, "sync-daemon.json"),
    pluginRoot,
    fingerprint: daemonFingerprint({ hubUrl, hostName, token, server, agentDir, password: piwebPassword }),
  };
}

/**
 * daemon 相关设置的稳定指纹：任一输入变化即重启 daemon。
 * 参与指纹：hubUrl / hostName / token / server / agentDir（enabled 单独判）。
 */
export function daemonFingerprint(input: {
  hubUrl: string;
  hostName: string;
  token: string;
  server: string | undefined;
  agentDir: string;
  password?: string;
}): string {
  return JSON.stringify({
    hubUrl: normalizeHubUrl(input.hubUrl),
    hostName: input.hostName.trim(),
    token: input.token,
    server: input.server ?? null,
    agentDir: input.agentDir,
    password: input.password ?? null,
  });
}

/** 去空白、去结尾斜杠；非 http(s) 视为未配置 */
export function normalizeHubUrl(value: string): string | undefined {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (trimmed === "") return undefined;
  if (!/^https?:\/\//i.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * 内嵌 pi-web 基址解析优先级（FR-507-006）：
 * 1. host.piwebBaseUrl（反向需求 G1，防御式读取）；
 * 2. 环境变量 PI_DESKTOP_PIWEB_BASE_URL；
 * 3. undefined → sync-plugin-pi-web 无 server：采集走磁盘照常，下发按 504 报 unsupported。
 */
export function resolvePiwebBaseUrl(host: PiDesktopHostAPI): string | undefined {
  return readHostPiwebBaseUrl(host) ?? resolvePiwebBaseUrlFromEnv();
}

export function resolvePiwebBaseUrlFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.PI_DESKTOP_PIWEB_BASE_URL;
  return typeof value === "string" && value.trim() !== "" ? value.trim().replace(/\/+$/, "") : undefined;
}

/**
 * pi-web HTTP Basic 口令（调试通道：真实桌面以页面会话 cookie 鉴权，daemon HTTP 调用
 * 需要 Basic 凭据；Pi Desktop 生产注入方式 ⬜ 真机确认，当前经 env 覆盖）。
 */
export function resolvePiwebPasswordFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.PI_DESKTOP_PIWEB_PASSWORD;
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * 展开 `~` / `~user` 前缀为家目录（sync-plugin-sdk 同款语义的最小本地实现；
 * 本插件按需求只依赖 sync-daemon 与 sync-plugin-pi-web，不引入 sdk 包）。
 */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

/** agentDir：PI_CODING_AGENT_DIR（Pi Desktop boot 注入）→ ~/.pi/agent */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.PI_CODING_AGENT_DIR;
  return typeof value === "string" && value.trim() !== "" ? value : join(homedir(), ".pi", "agent");
}

/**
 * 插件数据目录（PiDesktop 契约 v1 §5.8 / plugin-host README §5）：
 * desktop/hos = ~/.pi-desktop/plugins/<id>/data；PI_DESKTOP_CONFIG_ROOT 可覆盖
 * （ark/android 的 filesDir 由宿主注入该变量）。
 */
export function pluginDataDir(pluginId: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PI_DESKTOP_CONFIG_ROOT;
  const configRoot = typeof override === "string" && override.trim() !== ""
    ? override.trim().replace(/\/+$/, "")
    : join(homedir(), ".pi-desktop");
  return join(configRoot, "plugins", pluginId, "data");
}

/** daemon 配置文件写盘：0600 + 临时文件 rename 原子写（FR-507-013） */
export async function writeDaemonConfig(configPath: string, config: DaemonConfigJson): Promise<void> {
  const text = `${JSON.stringify(config, null, 2)}\n`;
  await mkdir(dirname(configPath), { recursive: true });
  const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tempPath, text, { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, configPath);
}
