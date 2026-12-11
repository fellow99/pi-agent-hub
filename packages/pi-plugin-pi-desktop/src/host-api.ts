/**
 * PiDesktop 插件宿主 API 的本地接口定义（契约 v1）。
 *
 * 与 `@fellow99/pi-desktop-plugin-host`（`packages/plugin-host/src/gateway.ts` 的
 * `PluginHostAPI`）保持逐字段对齐；宿主由 Pi Desktop 提供，**不**作为本包依赖
 * （插件以 npm 包安装进 Pi Desktop，宿主运行时注入）。
 *
 * 防御式扩展：`piwebBaseUrl` 来自对 pi-workspace 的反向需求
 * （`D:\knowledge-base\pi-workspace\20261211-plugin-platform-需求.md` G1）——
 * 契约 v1 尚未发布，读取必须容忍缺字段。
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface PluginManifestLike {
  readonly contract: number;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly runtime: "auto" | "inprocess" | "isolated";
  readonly permissions: readonly string[];
}

export interface PluginConfigApi {
  /** 不含 password 值的配置（仅非密钥字段） */
  get(): Promise<Record<string, unknown>>;
  /** 合并写入（partial update；password 字段由宿主路由进 secrets.json） */
  set(values: Record<string, unknown>): Promise<void>;
  /** 读取自己的密钥（secrets.json） */
  secret(key: string): Promise<string | undefined>;
}

export interface PluginEventsApi {
  on(channel: string, handler: (data: unknown) => unknown | Promise<unknown>): () => void;
  emit(channel: string, data?: unknown): void;
}

export interface PluginNativeApi {
  showOpenDialog?(options?: unknown): Promise<unknown>;
  notify?(title: string, body: string): void | Promise<void>;
  writeClipboard?(text: string): void | Promise<void>;
  openExternal?(url: string): void | Promise<void>;
  openPath?(path: string): void | Promise<void>;
}

export interface PluginPiwebApi {
  fetch(path: string, init?: RequestInit): Promise<Response>;
}

export interface PiDesktopHostAPI {
  readonly manifest: PluginManifestLike;
  log(level: LogLevel, message: string, data?: unknown): void;
  readonly config: PluginConfigApi;
  readonly events: PluginEventsApi;
  readonly native: PluginNativeApi;
  readonly piweb: PluginPiwebApi;
  onShutdown(handler: () => void | Promise<void>): void;
}

/** 反向需求 G1 落地后的宿主 API（契约 v1 向后兼容补丁：纯新增字段） */
export interface PiDesktopHostAPIExtended extends PiDesktopHostAPI {
  readonly piwebBaseUrl?: string;
}

/**
 * 防御式读取内嵌 pi-web 基址：属性缺失/非字符串按「无基址」降级，不抛错。
 * 解析优先级见 config.ts 的 `resolvePiwebBaseUrl`（host → env → undefined）。
 */
export function readHostPiwebBaseUrl(host: PiDesktopHostAPI): string | undefined {
  const value = (host as PiDesktopHostAPIExtended).piwebBaseUrl;
  return typeof value === "string" && value.trim() !== "" ? value.trim().replace(/\/+$/, "") : undefined;
}
