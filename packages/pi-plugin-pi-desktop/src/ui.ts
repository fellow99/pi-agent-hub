/**
 * @pi-agent-hub/pi-plugin-pi-desktop · 面板 UI 模块（PiDesktop 契约 v1 settings/ui）。
 *
 * 自包含单文件（无 React/打包器，宿主 iframe 沙箱直取）。
 * 通道形状与 hello-plugin 对齐：ctx.invoke("hub.restart") → 插件 Node 侧事件 ui:hub.restart。
 */

export interface HubStatusView {
  state: string;
  detail: string;
  restarts: number;
  pid?: number;
}

export interface PluginUiContext {
  invoke(method: string, params?: unknown): Promise<unknown>;
  on(channel: string, callback: (data: unknown) => void): () => void;
  emit(channel: string, data?: unknown): void;
  theme: Record<string, string>;
  locale: string;
  close(): void;
}

const STATE_TEXT: Record<string, string> = {
  disabled: "未启用",
  starting: "启动中",
  running: "已连接",
  restarting: "重启中",
  stopped: "已停止",
  error: "异常",
};

const STATE_CLASS: Record<string, string> = {
  disabled: "muted",
  starting: "warn",
  running: "ok",
  restarting: "warn",
  stopped: "muted",
  error: "err",
};

export default function hubPanelMount(el: HTMLElement, ctx: PluginUiContext): { dispose(): void } {
  el.innerHTML = [
    `<div class="ph">
       <div class="ph-head"><span class="badge" data-state>—</span><h3>中枢服务</h3></div>
       <dl class="ph-rows">
         <div><dt>中枢地址</dt><dd data-k="hubUrl">—</dd></div>
         <div><dt>自动重启</dt><dd data-k="restarts">0 次</dd></div>
         <div><dt>进程</dt><dd data-k="pid">—</dd></div>
         <div class="ph-detail"><dt>状态详情</dt><dd data-k="detail">—</dd></div>
       </dl>
       <div class="ph-actions"><button class="ph-btn" data-action="restart">重启同步服务</button></div>
     </div>`,
  ].join("");

  const root = el.querySelector<HTMLDivElement>(".ph");
  const badge = el.querySelector<HTMLElement>("[data-state]");
  const detail = el.querySelector<HTMLElement>("[data-k='detail']");
  const restarts = el.querySelector<HTMLElement>("[data-k='restarts']");
  const pid = el.querySelector<HTMLElement>("[data-k='pid']");
  const hubUrl = el.querySelector<HTMLElement>("[data-k='hubUrl']");
  const restartButton = el.querySelector<HTMLButtonElement>("[data-action='restart']");
  if (!root || !badge || !detail || !restarts || !pid || !hubUrl || !restartButton) {
    el.textContent = "面板渲染失败（宿主 DOM 结构变更）";
    return { dispose(): void { /* 无订阅 */ } };
  }

  // 闭包内使用捕获后的常量（const 收窄在闭包内保持，避免每处 `!`）
  const badgeEl = badge;
  const detailEl = detail;
  const restartsEl = restarts;
  const pidEl = pid;
  const hubUrlEl = hubUrl;
  const button = restartButton;

  function render(status: HubStatusView | unknown): void {
    const view = (status ?? {}) as Partial<HubStatusView>;
    const state = typeof view.state === "string" ? view.state : "unknown";
    badgeEl.textContent = STATE_TEXT[state] ?? state;
    badgeEl.className = `badge ${STATE_CLASS[state] ?? "muted"}`;
    detailEl.textContent = typeof view.detail === "string" ? view.detail : "—";
    restartsEl.textContent = `${typeof view.restarts === "number" ? view.restarts : 0} 次`;
    pidEl.textContent = typeof view.pid === "number" ? String(view.pid) : "—";
    // hubUrl 从插件配置取（invoke("hub.status") 之外的面板数据点）
    void ctx.invoke("ui:hub.url").then(
      (value) => {
        const url = (value as { hubUrl?: unknown } | undefined)?.hubUrl;
        hubUrlEl.textContent = typeof url === "string" ? url : "—";
      },
      () => {
        hubUrlEl.textContent = "—";
      },
    );
  }

  function onRestartClick(): void {
    button.disabled = true;
    button.textContent = "重启中…";
    void ctx.invoke("hub.restart").then(() => {
      button.disabled = false;
      button.textContent = "重启同步服务";
    });
  }

  button.addEventListener("click", onRestartClick);

  const off = ctx.on("hub.status", render);
  void ctx.invoke("hub.status").then(render);

  return {
    dispose(): void {
      off();
      button.removeEventListener("click", onRestartClick);
    },
  };
}

/** 插件 Node 侧为 ui:hub.url 提供的数据点（merge 进 status 不合适，单独事件） */
export interface HubUrlView {
  hubUrl: string;
}
