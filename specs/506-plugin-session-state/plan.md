# 506-plugin-session-state 技术方案（plan.md）

> Corresponding spec: ./spec.md
> Last Updated: 2026-12-09

## 1. 技术上下文

- 五个插件均 `runPluginServer({...})` 装配（main.ts）+ `plugin.ts` 方法实现。
- 既有资产：`sync-plugin-pi-cli/src/pi-rpc.ts`（spawn/握手/命令收发）、
  `sync-plugin-opencode-serve` 的 `request<T>()` fetch 助手、`sync-plugin-dsh` 的 `rpc()` 信封、
  `sync-plugin-pi-web` 的 `timeoutFetch`。

## 2. Constitution 符合性

- ✅ 插件子进程：探针也是子进程（pi），daemon 只发 JSON-RPC。
- ✅ daemon 不解析 agent 格式：探测全在插件。
- ✅ 不改写 native 存档：探针只读 get_state；采集只读文件/API。
- ✅ 能力位如实声明：`watch: true`。

## 3. 实现方案

### 3.1 pi-cli

- 新增 `src/pi-state-probe.ts`：`PiStateProbePool` 类。
  - `probe(nativePath): Promise<boolean>`：池内复用 stdio 子进程（复用 pi-rpc 的 spawn + JSONL 行协议）；
    发送 `{"type":"get_state"}`，解析 response 的 `isStreaming/isCompacting`；child exit → 重建。
  - `listRunningSessions()`：walk 会话目录（与 listSessions 同源，复用 scanCached 元数据）→
    候选（mtime 新鲜或池中）→ probe → active 数组；非 active 计数 ≥2 → dispose。
  - 探针上限 8（软上限）。
- `readSession` delta 分支：先读 tail 窗口（复用 HEAD/TAIL 常量与 scanSessionFile 的窗口读取），
  解析其中 `ts > since` 的 entry 行；无满足 → 返回空 entries（不读全文件）。

### 3.2 opencode-serve

- `listRunningSessions()`：`GET /api/session/active`（20s 超时）→ Set<id>；
  与 `listSessions` 缓存（最近一次 list 的 meta Map）合并 → active 项（title/cwd/updatedAt 取自缓存，
  无缓存则只带 nativeId）。
- `readSession` 过滤：`assistant && data.time?.completed === undefined` 的消息不生成 entry。

### 3.3 dsh

- `listRunningSessions()`：RPC `session/list`（30s）→ items.filter(running===true) →
  映射为 RunningSessionItem（title ⬜ 不从文件取，置 undefined；updatedAt 用文件 mtime——scan() 已算）。

### 3.4 pi-web

- `listRunningSessions()`：`GET /api/sessions`（15s，⬜ 真机校准字段）→ active 判定。
- read 侧与 pi 相同（文件同源），吐字过滤天然满足。

### 3.5 opencode-cli

- `listRunningSessions()` → `{sessions: []}` + warn 注释（已知限制）。

### 3.6 main.ts

- 五个插件的 `runPluginServer({...})` 注册表加入 `list_running_sessions: (params) => plugin.listRunningSessions(params)`。

## 4. 测试

- pi-cli：`__tests__/pi-state-probe.test.ts`（fake child stdout 行序列驱动 get_state 响应；mtime 候选；
  回收计数）。
- opencode-serve：`__tests__/plugin.test.ts` 扩展（active 映射、HTTP 500 → []、completed undefined 过滤）。
- dsh：RPC mock running 过滤。
