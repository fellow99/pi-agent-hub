[English](./README.md) | 中文

# @pi-agent-hub/hub-console

> 只读会话查看器与控制面。单页 Vue 3 应用，由 `hub-service` 在 `/hub/` 下托管：三栏布局
> （项目 → `host|agent` → 会话树 / 正文 / 工程文件与子 agent），底部聊天框用于受控下发，另带登录页。
> 它只访问 `/api/hub/*`。

```bash
pnpm --filter @pi-agent-hub/hub-console dev       # Vite 5173，/api 代理到 http://127.0.0.1:8443
pnpm --filter @pi-agent-hub/hub-console build     # 产物 dist/，由 hub-service 托管
pnpm --filter @pi-agent-hub/hub-console typecheck # vue-tsc
```

技术栈：Vue 3（`<script setup>`）、Vue Router、Element Plus（含图标）、`md-editor-v3` 渲染 Markdown、Vite 6。
无状态库、无 SSR。

## 路由

| 路由（应用 base 之下） | 组件 | 说明 |
|---|---|---|
| `/login` | `views/Login.vue` | 用户名 + 口令 → Cookie 会话 + CSRF token |
| `/` | `views/Viewer.vue` | 三栏查看器（需登录） |
| 其他 | — | 重定向到 `/`（旧的 `/sessions`、`/agents`、`/hosts` 链接都落到这里） |

导航守卫：未登录跳 `/login`；已登录访问 `/login` 会被送回 `/`。任何 API 返回 `401` 都会清掉本地凭据并回登录页。

## 布局

| 区域 | 组件 | 行为 |
|---|---|---|
| 左栏 | `SessionTreePanel.vue` | `项目 → <host>\|<agent> → 会话` 三级树 + 去抖关键字过滤；重名项目用父目录消歧；窄屏选中会话后自动收起抽屉 |
| 主区 | `TranscriptPane.vue` | 先取最后 100 条，再用 `IntersectionObserver` 以 `before=seq` 游标向上无限加载；每条渲染一个 `BlockCard`；底部挂 `ChatComposer` |
| 主区 | `BlockCard.vue` | 渲染 text / thinking / toolCall / toolResult / bash / summary / image / attachment / meta / 子 agent 标记等块（其余 kind 如 `diff`、`unknown` 只会渲染一个类型标签）；Markdown 用 `MdPreview` 并随主题切换；图片为缩略图 + 点击放大，加载失败显示占位 |
| 右栏 | `FileTreePanel.vue` | 经 FS Bridge 浏览**真实**工程目录树，根为所选会话的 `cwd`：按展开懒加载 `list_dir`，目录 LRU 30（不缓存文件内容），并提供文件查看器（文本与图片/视频/PDF 预览）。服务端那份「由工具活动推导的虚拟树」（`/sessions/{id}/files`）已实现，但本组件尚未使用 |
| 右栏 | `SubagentPanel.vue` | 子 agent 调用列表，可跳转到正文中的 marker |
| 底部 | `ChatComposer.vue` | 文本 + 图片（拖拽/粘贴、预览、移除）+ 模型选择 + 思考深度选择 + 策略（`idle-only` / `force`）+ 下发状态轮询；`viewer` 角色或未选会话时禁用 |
| 页头 | `App.vue` | 品牌、主题下拉（随系统/浅色/深色）、用户菜单（退出登录） |

响应式断点来自 `composables/viewport.ts`：`compact` ≤ 1023 px（侧栏变 overlay 抽屉、聊天框变底部浮层）、
`narrow` ≤ 480 px。这些数字必须与 `styles.css` 的媒体查询保持一致。

## API 客户端

`src/api.ts` 是唯一的网络层：

- `api(path, init)` 会拼接 `currentApiBase()`、带 Cookie（`credentials: "same-origin"`），
  非 `GET` 请求附加 `X-CSRF-Token`。
- 会话树、正文、虚拟文件、文件内容、子 agent 及其上下文。
- FS Bridge：`listDir` / `readFile` 封装「创建 → 1 s 轮询」，按 kind 设超时（30 s / 60 s），
  错误为带 `code` 的 `FsRequestError`。
- 模型信息：`getModelInfo` 封装「创建 → 1 s 轮询」，按会话缓存 30 s。
- 下发：`sendDelivery`、`pollDelivery`、`cancelDelivery`。
- 角色缓存在 `localStorage`（`pi-agent-hub.role`）**仅用于界面门禁** —— 服务端仍然对每个写接口强制
  `admin` + CSRF。

## 运行时 base 路径

同一份产物必须同时适配直连（`/hub/…`）与子路径反代（如 `/hub-service/hub/…`）。
`index.html` 内联脚本（在任何模块加载前）取 `location.pathname` 中最后一个 `/hub` 段，注入 `<base href>`
并暴露 `window.__APP_BASE__`；`base-path.ts` 由此推导应用 base 与 API base（`<前缀>/api/`）。
Vite 用相对 `base: "./"` 构建，不把路径写死。

## 开发代理与构建

```ts
// vite.config.ts
server: { port: 5173, proxy: { "/api": { target: "http://127.0.0.1:8443", changeOrigin: true } } }
build:  { outDir: "dist", manualChunks: { "md-editor": ["md-editor-v3"], "element-plus": [...], vue: [...] } }
```

`dist/` 存在时由 `hub-service` 托管（可用 `HUB_CONSOLE_DIR` 改位置）。

## 说明与限制

- **只读查看器**：界面上没有任何编辑、重命名、删除会话的入口。发消息是独立的、仅 admin 可用的动作，
  走下发 API。
- **不做会话导出 / 分享** —— 刻意不支持（见 `docs/000-工程规划.md` Q8）。
- **暂无 i18n**：界面文案为中文；`vue-i18n` 是计划项，`package.json` 里尚无该依赖。
- 搜索只有会话树关键字过滤（`/api/hub/session-tree` 的 `?q=`）。服务端另有 `/api/hub/search`（title/cwd 子串），
  但 console 尚未调用；也没有正文全文搜索界面。
- 聊天框实际可用性取决于插件是否暴露模型元数据：pi 系最完整，其他 kind 用的是插件的保守投影。
