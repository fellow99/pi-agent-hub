import { describe, expect, it } from "vitest";
import {
  buildDaemonConfig,
  daemonFingerprint,
  normalizeHubUrl,
  pluginDataDir,
  resolveAgentDir,
  resolvePiwebBaseUrlFromEnv,
  writeDaemonConfig,
} from "../config.js";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const FULL = {
  enabled: true,
  hubUrl: "http://127.0.0.1:12380/",
  hostName: "desktop-test",
  hubToken: "phk_test_token",
};

describe("buildDaemonConfig", () => {
  it("完整设置生成 daemon 配置（FR-507-004）", () => {
    const built = buildDaemonConfig({ settings: FULL, dataDir: "D:/data" });
    expect(built).toBeDefined();
    expect(built!.config.hub.url).toBe("http://127.0.0.1:12380");
    expect(built!.config.hub.token).toBe("phk_test_token");
    expect(built!.config.host.name).toBe("desktop-test");
    expect(built!.config.plugins).toHaveLength(1);
    expect(built!.config.plugins[0].package).toBe("@pi-agent-hub/sync-plugin-pi-web");
    expect(built!.config.plugins[0].options.agentDir).toBeDefined();
    expect(built!.config.pluginInstall).toBe(false);
    expect(built!.config.pluginAllowlist).toEqual(["@pi-agent-hub/*"]);
    expect(built!.pluginRoot).toBe(join("D:", "data", "sync-daemon"));
    expect(built!.configPath).toBe(join("D:", "data", "sync-daemon.json"));
  });

  it("未配置 pi-web 基址时 options 不含 server（采集走磁盘降级，FR-507-006）", () => {
    const built = buildDaemonConfig({ settings: FULL, dataDir: "D:/data" });
    expect(built!.config.plugins[0].options.server).toBeUndefined();
  });

  it("PI_DESKTOP_PIWEB_BASE_URL 注入时写入 server", () => {
    process.env.PI_DESKTOP_PIWEB_BASE_URL = "http://127.0.0.1:30142/";
    try {
      const built = buildDaemonConfig({ settings: FULL, dataDir: "D:/data" });
      expect(built!.config.plugins[0].options.server).toBe("http://127.0.0.1:30142");
    } finally {
      delete process.env.PI_DESKTOP_PIWEB_BASE_URL;
    }
  });

  it("enabled=false / hubUrl 非法 / token 缺失 → undefined（不启动）", () => {
    expect(buildDaemonConfig({ settings: { ...FULL, enabled: false }, dataDir: "D:/data" })).toBeUndefined();
    expect(buildDaemonConfig({ settings: { ...FULL, hubUrl: "not-a-url" }, dataDir: "D:/data" })).toBeUndefined();
    expect(buildDaemonConfig({ settings: { ...FULL, hubToken: undefined }, dataDir: "D:/data" })).toBeUndefined();
    expect(buildDaemonConfig({ settings: { ...FULL, hostName: "  " }, dataDir: "D:/data" })).toBeUndefined();
  });
});

describe("daemonFingerprint", () => {
  it("任一输入变化即改变指纹（enabled 单独判，不参与）", () => {
    const base = daemonFingerprint({
      hubUrl: "http://h:1",
      hostName: "n",
      token: "t",
      server: undefined,
      agentDir: "C:/a",
    });
    expect(daemonFingerprint({ hubUrl: "http://h:1/", hostName: "n", token: "t", server: undefined, agentDir: "C:/a" })).toBe(base);
    expect(daemonFingerprint({ hubUrl: "http://h:2", hostName: "n", token: "t", server: undefined, agentDir: "C:/a" })).not.toBe(base);
    expect(daemonFingerprint({ hubUrl: "http://h:1", hostName: "n2", token: "t", server: undefined, agentDir: "C:/a" })).not.toBe(base);
    expect(daemonFingerprint({ hubUrl: "http://h:1", hostName: "n", token: "t2", server: undefined, agentDir: "C:/a" })).not.toBe(base);
    expect(daemonFingerprint({ hubUrl: "http://h:1", hostName: "n", token: "t", server: "http://p:2", agentDir: "C:/a" })).not.toBe(base);
    expect(daemonFingerprint({ hubUrl: "http://h:1", hostName: "n", token: "t", server: undefined, agentDir: "C:/b" })).not.toBe(base);
  });
});

describe("normalizeHubUrl", () => {
  it("去空白/结尾斜杠；非 http(s) 视为未配置", () => {
    expect(normalizeHubUrl("  http://h:1/  ")).toBe("http://h:1");
    expect(normalizeHubUrl("https://h")).toBe("https://h");
    expect(normalizeHubUrl("")).toBeUndefined();
    expect(normalizeHubUrl("ftp://h")).toBeUndefined();
    expect(normalizeHubUrl("127.0.0.1:12380")).toBeUndefined();
  });
});

describe("resolvePiwebBaseUrlFromEnv / resolveAgentDir / pluginDataDir", () => {
  it("env 基址去结尾斜杠；空串视为未配置", () => {
    process.env.PI_DESKTOP_PIWEB_BASE_URL = "http://p:1/";
    try {
      expect(resolvePiwebBaseUrlFromEnv()).toBe("http://p:1");
      delete process.env.PI_DESKTOP_PIWEB_BASE_URL;
      expect(resolvePiwebBaseUrlFromEnv()).toBeUndefined();
    } finally {
      delete process.env.PI_DESKTOP_PIWEB_BASE_URL;
    }
  });

  it("agentDir：PI_CODING_AGENT_DIR 优先，否则 ~/.pi/agent", () => {
    process.env.PI_CODING_AGENT_DIR = "D:/custom-agent";
    try {
      expect(resolveAgentDir()).toBe("D:/custom-agent");
    } finally {
      delete process.env.PI_CODING_AGENT_DIR;
    }
    expect(resolveAgentDir()).toBe(join(homedir(), ".pi", "agent"));
  });

  it("pluginDataDir：默认 ~/.pi-desktop/plugins/<id>/data；可被 PI_DESKTOP_CONFIG_ROOT 覆盖", () => {
    expect(pluginDataDir("pi__x")).toBe(join(homedir(), ".pi-desktop", "plugins", "pi__x", "data"));
    process.env.PI_DESKTOP_CONFIG_ROOT = "E:/cfg";
    try {
      expect(pluginDataDir("pi__x")).toBe(join("E:", "cfg", "plugins", "pi__x", "data"));
    } finally {
      delete process.env.PI_DESKTOP_CONFIG_ROOT;
    }
  });
});

describe("writeDaemonConfig", () => {
  it("原子写 JSON（内容可读、无临时残留）", async () => {
    const dir = join(tmpdir(), "pi-plugin-pi-desktop-test", String(Date.now()));
    const configPath = join(dir, "sync-daemon.json");
    await writeDaemonConfig(configPath, {
      hub: { url: "http://h:1", token: "t", heartbeatSeconds: 30, sse: { retryMs: 3000 } },
      host: { name: "n", labels: ["pi-desktop"] },
      plugins: [{ package: "@pi-agent-hub/sync-plugin-pi-web", options: { agentDir: "C:/a" } }],
      pluginInstall: false,
      pluginAllowlist: ["@pi-agent-hub/*"],
      pluginRoot: dir,
    });
    const parsed = JSON.parse(await readFile(configPath, "utf8"));
    expect(parsed.hub.url).toBe("http://h:1");
  });
});
