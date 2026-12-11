# AGENTS.md — pi-agent-hub（多智能体会话汇总 / 只读查看 / 受控下发）

> 本文件是本工程（`pi-agent-hub`）的 AI Agent 工作规范与导航入口。
> **事实权威**：源码 ＋ `docs/000-工程规划.md`（规划）＋ `docs/001-协议规范.md`（逐字段契约）＋ `specs/`（as-built）。
> **行为权威**：`specs/constitution.md`（从源码提取的宪法原则）。本文档只做收敛与回引，不复制论证。
> 语言：与用户交互 / 文档 / 提交注释用**中文**；代码、变量、标识符、技术名词用**英文**。

---

## 一、项目定位

**pi-agent-hub** —— 多智能体会话的**汇总、只读查看与受控下发**服务：

- 每台运行 agent 的机器上常驻一个 **`sync-daemon`**，读取本机各 agent（`pi` / `opencode` / `deepseek-harness`）的
  会话存档，**归一为 canonical pi v3 entries**，用 REST 上行到中心 **`hub-service`**；
- `hub-service` 按 **pi session format v3** 落盘镜像（JSONL + pi 目录布局），提供只读读取 API、控制面 API、SSE 下行；
- **`hub-console`（自研 Vue 3 SPA）** 是唯一的查看与操作界面：会话列表 / 正文 / 工程文件树 / 子 agent / 聊天下发；
- **不引入 `pi-web`**，不 fork 任何上游；对 agent 的执行一律走其**自身接口**（RPC / HTTP / CLI）。

| 项 | 值 |
|---|---|
| 版本 | `0.1.2`（根 `package.json`） |
| 工作区 | pnpm workspace（`packages/*`，pnpm@11.7.0） |
| 运行时 | Node **≥ 22.19**（`engines`；推荐 Node 24 LTS），ESM + TS（`NodeNext`、`strict`） |
| 形态 | 中心服务（Linux/Docker）+ 每主机常驻 daemon + Win/macOS 托盘 + Linux pm2 |
| 存储格式 | pi session **v3**（JSONL，目录/命名与 pi `agentDir/sessions` 同构） |
| 下行通道 | **SSE 单向**（hub → daemon）；执行结果走 REST 回执 |

---

## 二、关键目录

| 路径 | 作用 |
|---|---|
| `packages/protocol/` | 契约唯一来源：配置模型、DTO、状态枚举、能力位、transcript 块、共享限额常量 |
| `packages/pi-session/` | pi v3 解析/校验/线性化/编码/序列化 |
| `packages/sync-plugin-sdk/` | 插件子进程框架（JSON-RPC/stdio server + client、错误归一、CLI 执行器） |
| `packages/sync-plugin-pi-cli/`、`-pi-web/` | pi 适配器（CLI/RPC 形态、pi-web Server API 形态） |
| `packages/sync-plugin-opencode-serve/`、`-opencode-cli/` | opencode 适配器（HTTP 形态、CLI 形态） |
| `packages/sync-plugin-dsh/` | deepseek-harness 适配器（zstd JSONL + dsh web RPC） |
| `packages/pi-plugin-pi-desktop/` | Pi Desktop 专用同步插件（PiDesktop 契约 v1）：设置分区「中枢服务」+ daemon 子进程监督 |
| `packages/sync-daemon/` | 端侧守护：插件监管、manifest 差分同步、SSE 分派、本地控制 API、FS Bridge 执行 |
| `packages/hub-service/` | 中心服务：Express 5 + `node:sqlite`，同步/SSE/console API/静态托管 |
| `packages/hub-console/` | 控制台 SPA（Vue 3 + Element Plus + md-editor-v3） |
| `packages/sync-daemon-tray/` | Tauri v2 托盘（Win/macOS）+ `sync-daemon-starter.js` + 资源组装脚本 |
| `docs/` | 规划与设计：`000-工程规划`、`001-协议规范`、`002-插件开发指南`、`004~007` 专题 |
| `specs/` | as-built 规格：`ARCHITECTURE/TECH/STRUCTURE/constitution/overall-*` + 各模块 `spec.md`/`plan.md` |
| `deploy/` | Docker Compose（hub-service + hub-console(nginx) + 反代）、参考测试环境说明 |
| `examples/` | 本机联调配置（`hub-service.json` / `sync-daemon.json`） |
| `.github/workflows/` | 托盘安装包流水线（`sync-daemon-tray.yml`） |

---

## 三、常用命令

```bash
pnpm install                 # 安装 workspace
pnpm build                   # 各包 tsc + console vite build（不含 Rust）
pnpm typecheck               # 递归类型检查（console 走 vue-tsc）
pnpm test                    # 递归 vitest

pnpm dev:hub                 # hub-service（tsx 直跑，默认读 ~/.pi-agent-hub/hub-service.json）
HUB_CONFIG_FILE=./examples/hub-service.json pnpm dev:hub
pnpm dev:console             # Vite 5173，/api 代理到 127.0.0.1:8443
pnpm dev:daemon -- --config ./examples/sync-daemon.json
pnpm --filter @pi-agent-hub/sync-daemon dev -- run --config ./examples/sync-daemon.json --once   # 单轮冒烟

docker compose -f deploy/docker-compose.yml up --build -d   # 触发构建前先改 deploy/data/hub-service.json
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:build    # 需 Rust/Cargo + 平台 WebView
```

提交前至少跑 **`pnpm typecheck`**；改动涉及运行时行为时跑 `pnpm build` 与相关包的 `pnpm test`。

---

## 四、架构铁律（不可违反）

1. **插件必须在子进程中运行**（`node <bin>` + JSON-RPC 2.0 over stdio / NDJSON）。
   禁止在 daemon 进程内 `import()` 执行插件代码；插件崩溃/泄漏不得拖垮 daemon。
   插件重启后**必须重放 `initialize` 握手**（`RpcClient` 已内建，勿绕过）。
2. **插件不直连 hub**，只与 daemon 通信；**daemon 不解析任何 agent 格式**，解析/归一全部归插件。
3. **禁止改写 agent 的 native 存档**。唯一例外：`import_session` **新建**会话文件（永不覆盖已有会话）。
   下发必须走 agent 自身接口（pi RPC / pi-web API / opencode HTTP 或 CLI / dsh RPC），**不得直改存档**。
4. **查看路径只读**：console 侧会话内容路由全部是 `GET`；禁止新增编辑/删除/重命名会话的接口或入口。
   hub 只写自己的 `<dataDir>`（`hub.db` + `agent/sessions/**` + 附件/图片/上传目录）。
5. **统一数据契约 = pi session format v3 单链**：entry 必须 `{type, id, parentId, timestamp}`，首条 `parentId: null`，
   后续逐条链接；`full` 模式写前必须过 `validateEntries`；分支只在插件侧处理（取主分支 / 线性化）。
6. **SSE 只做推送**：`deliver` / `import` / `export_native` / `fs_request` / `model_info_request` / `reset`；
   ack/result 一律走 REST。**每主机只保留一条活跃 SSE**，新连接顶替旧连接。
7. **鉴权分轨**：`/api/v1/*` 用 Bearer daemon token（主机身份来自 token 配置项）；
   `/api/hub/*` 用 Cookie 会话，非 `GET` 还需 `X-CSRF-Token` **且** 角色为 `admin`。不得混用。
8. **限额与错误码以 `@pi-agent-hub/protocol` 为唯一来源**（`FS_LIMITS`、`DELIVERY_IMAGE_LIMITS`、
   `SYNC_ATTACHMENT_LIMITS`、`MODEL_INFO_LIMITS`），禁止在服务/daemon/console 里另写魔法数字。
9. **hub 单实例**：SSE 注册表、upload/FS/模型信息内存态、SQLite 写者都是进程内的；不要引入需要多副本共享的状态。
10. **console 的 base 路径运行时推导**（`index.html` 内联脚本 + `base-path.ts`）：同一份产物必须同时支持
    `/hub/` 直连与 `<前缀>/hub/` 子路径反代，禁止把路径写死进构建产物。

---

## 五、数据面契约速查

| 契约 | 规则 |
|---|---|
| `hubSessionId` | `hs_` + `base64url(sha256(hostId \0 agentId \0 nativeId))[0..26]`，小写；**确定性**，重复采集不产生新会话 |
| `agentId`（daemon） | `a_` + `sha256(hostId \0 kind \0 instanceName)[0..26]`，小写 |
| manifest 状态 | `new` / `ok` / `skipped`（`updatedAt` 未变）/ `full` / `quota` / `error`；`lastTimestamp: null` ⇒ 完整同步 |
| 差分边界 | `since` 为**排他**上界；同毫秒由插件用 `lastEntryId` tie-break；源历史被改写 ⇒ `mode=full` |
| 内联 vs upload | daemon 估算 > **8 MiB** 走 upload 流（create → PUT gzip NDJSON + `Digest: sha-256` → `entriesRef`） |
| 合并 | `full`：校验 → 写 `*.tmp` → `rename`；`delta`：按 `entryId` 去重后追加；`since` 之前的 entry ⇒ `422 entry_before_since` |
| 附件 | 入站 `image`/`attachment` 的内联 base64 先落盘（sha256 寻址）并改写为 `{mimeType, url}`；**镜像不存 base64** |
| 下发 | 同 `(agentId, nativeId)` **串行**；本地幂等表 7 天；`idle-only` 默认 + `force` 跳过空闲检查；ack 60 s / result 10 min / 最多 5 次 |
| FS Bridge | 两道白名单：hub 侧「落在该主机已知会话 cwd 内」+ daemon 侧 `realpath` 与 `fsAllowedDirs` 终判；只读 |
| 模型信息 | hub 侧对回传结果做白名单脱敏（不含 headers/baseUrl/cost/api 等），未知错误码归一为 `agent_error` |
| 时间 | entry 内是 ISO 8601 字符串；`updatedAt`/`lastTimestamp`/TTL 一律 epoch 毫秒（UTC） |

---

## 六、配置与运行时路径

| 项 | 位置 / 覆盖方式 |
|---|---|
| hub 配置 | `~/.pi-agent-hub/hub-service.json`（也支持 `.yml`/`.yaml`）← 命令行参数 → `HUB_CONFIG_FILE` |
| hub 数据目录 | `dataDir` → `PI_AGENT_HUB_HOME` → `~/.pi-agent-hub`（`hub.db`、`agent/sessions`、`sync/`、`uploads/`、`deliveries/`） |
| hub 监听 | `server.port` → `PORT` → 8443；`server.hostname` → `127.0.0.1` |
| console 产物 | `HUB_CONSOLE_DIR` → `<hub-service>/../../hub-console/dist` |
| daemon 配置 | `run --config <path>` → `~/.pi-agent-hub/sync-daemon.json` |
| daemon 工作根 | `pluginRoot`（默认 `~/.pi-agent-hub/plugins`）：`node_modules/`、`.work/`、`logs/sync-daemon.log`、`daemon-control.json`（0600）、`deliveries-done.json` |
| FS 白名单 | `fsAllowedDirs`：`null` ⇒ 回退会话 cwd 集合；数组 ⇒ 仅这些目录（realpath 归一，盘根/不存在即配置错误）；`[]` ⇒ 全禁 |
| 托盘 | `PI_AGENT_HUB_NODE` / `PI_AGENT_HUB_DAEMON` / `PI_AGENT_HUB_STARTER` |

**禁止**把真实 token / 口令写进仓库文件；`examples/`、`deploy/data/` 里的都是占位值，可改但只放开发用占位符。

---

## 七、规格文档体系（specs / docs）

- **编号规则**：`0XX` 公共模块（protocol / pi-session / plugin-sdk / 跨工程需求 004~007）·
  `1XX` hub-service · `2XX` hub-console · `3XX` 托盘 · `4XX` sync-daemon · `5XX` sync-plugin-*（507 为 pi-desktop 插件，非 daemon 插件）。
- 每个模块目录成对提供 `spec.md`（需求/验收）＋ `plan.md`（方案）；复杂模块再加 `tasks.md` / `test-cases.md`。
- `docs/0XX` 是**设计输入**（规划、逐字段协议、插件指南、专题设计）；`specs/` 是**as-built**（以源码为准）。
  两者冲突时**以源码为准**，并修正文档，不要反向臆测。
- **证据纪律**：`✅ 已核实`（读过源码）· `🔶 沿用`（承接他工程结论，不得当本工程实测）· `⬜ 待验证`（未拿证据不得写成结论）· `⚠️ 风险`。
- 新增/改协议字段必须同步：`packages/protocol/src/index.ts` → `docs/001-协议规范.md` → 相关模块 `spec.md`/`plan.md`。

---

## 八、技能与工作流（继承全局 AGENTS.md）

> 全局规范位于 `D:\AppData\.agents\AGENTS.md`（`~/.agents`），本工程在其之下补充项目级约束。
> 任务开始前先做技能自检；缺失时按全局规范的安装脚本补齐，不要用「没有技能」作为跳过流程的理由。

| 任务类型 | 必须使用的技能 | 本工程落地要点 |
|---|---|---|
| 需求 / 方案探索 | `brainstorming` | 模糊想法先澄清再落方案；**设计未获用户批准前禁止进入实现** |
| 功能规格 / 方案 / 任务拆解 | `speckit-specify` → `speckit-plan` → `speckit-tasks`（可选 `clarify`/`analyze`/`checklist`） | 产物落到 `specs/NNN-<module>/`，编号遵循第七节 |
| 规范文档编写 / 逆向文档 | `specs-as-built` | 源码即真理；不确定处标 `⬜ 待验证`，禁止臆测 |
| 开发实施 | `specs-based-devflow` | 分阶段产出报告；阶段工件放 `logs/<YYYYMMDD>-<序号>/` |
| 代码审查 | `requesting-code-review` / `receiving-code-review` | Critical 未解决前不得进入测试阶段；禁止表演性赞同 |
| Bug / 测试失败 / 异常行为 | `systematic-debugging` | 四阶段调试；**未查明根因前禁止提修复方案**；连续 3 次失败即停下重估 |
| Git 提交 | `git-commit`（或本工程同等的 Conventional Commits 规范） | 见第十三节 |
| 代码库探索 | `codegraph-cli` | 见第九节（本工程索引现状） |
| 鸿蒙相关 | `harmonyos-app-dev` / `harmonyos-app-testing` | 仅当本工程需要与鸿蒙端联调时 |

任务管理：多步骤任务（≥2 步）先列 Todo，同一时间只保持一个 in_progress，完成一步即标记一步。
临时文件放系统临时目录，**不要**在工程内留调试产物。

---

## 九、CodeGraph 代码地图

- **现状（务必先确认再引用）**：本工程目录下**尚无 `.codegraph/` 索引**，父工程 `pi-workspace` 的索引也未建立；
  没有配置 `post-commit` 钩子。**不要假设索引存在**。
- 若已建立索引：探索优先用 `codegraph context/query/callers/callees/impact/affected`，
  grep + Read 仅用于索引未覆盖的细节；查询不到先 `codegraph sync`。
- 需要建立索引时（在 `pi-agent-hub/` 根执行）：`codegraph init -i`；`.codegraph/` 已在本工程 `.gitignore` 中，
  不得入库。钩子必须**非阻塞**（`codegraph` 缺失或失败不影响提交，退出码恒为 0）。

---

## 十、代码规范与质量门禁

- **TypeScript 严格模式**（`tsconfig.base.json`：`strict`、`NodeNext`、ES2022）；禁止 `as any` /
  `@ts-ignore` / `@ts-expect-error` 压制类型错误；禁止空的 `catch(e) {}`。
- 各包只发 `dist/`（`files: ["dist"]`），跨包依赖统一用 `workspace:^` / `workspace:*`，
  新增外部依赖须评估体积与「纯 JS、无原生模块」的要求。
- **修复 Bug 只做最小改动**，禁止顺手重构；禁止臆测未读过的代码。
- **共享逻辑放对层**：契约进 `protocol`，格式规则进 `pi-session`，进程/协议框架进 `sync-plugin-sdk`；
  不要在 `hub-service` 里重新实现一份派生规则（如 `hubSessionId`、目录编码）。
- **错误必须可观测**：daemon 侧失败要落日志（`logs/sync-daemon.log`），hub 侧要有稳定错误码；
  不要用 `throw new Error("x")` 代替协议里的枚举错误码。
- console 改动：`sessions/attachments`/`files`/`subagents` 等视图只读；写操作只能走下发 API，且界面须按角色 gating
  （服务端强制 admin + CSRF，前端 gating 只是体验）。

---

## 十一、安全红线

- 严禁提交密钥 / Token / 口令 / 私钥（`hub-service.json` 真实内容、`daemon-control.json`、`*.local.json`、
  `signing.*`、`keystore*`、`.env` 等）；示例配置只放占位值。
- 生产必须换掉 `examples/`、`deploy/data/` 的占位口令与 token；优先 `passwordHash`（`scrypt$…`）/
  `tokenHash`（`sha256:…`），TLS 在反代终止。
- **路径安全**：FS Bridge 两道白名单都要保留；hub 侧禁止访问真实文件系统（只做字符串归一，Windows 路径
  不能被 `node:path` 的 posix 语义误判）；daemon 侧必须 `realpath` 终判并拒绝盘根/NUL/穿越段。
- **不引入评估/执行面**：不得在服务端拼接 shell 命令；外部命令一律 `spawn/execFile` + 参数数组
  （参考 `runCli`），消息正文作为单个 argv 传递。
- 上传/请求体限额三层必须同步：反代 `client_max_body_size`、`express.json({limit:"160mb"})`、
  协议限额常量。任一处下调都可能让另一处变成「HTML 413」这类不可诊断错误。
- 日志不得记录 token、口令或会话正文；只记 id、状态与错误摘要。

---

## 十二、测试与验证

- 单测位置：`packages/*/src/__tests__/`（hub-service：config / deliveries / file-tree / fs-paths / fs-payload /
  fs-request-store / image-store / model-info / subagent / sync-attachment*；sync-daemon：daemon-startup / fs-bridge；
  sdk：cli；插件：`sync-plugin-opencode-cli` / `sync-plugin-pi-web` / `sync-plugin-dsh`）。
- 冒烟路径（不依赖真机）：`pnpm build` → `HUB_CONFIG_FILE=./examples/hub-service.json pnpm dev:hub`
  → `pnpm --filter @pi-agent-hub/sync-daemon dev -- run --config ./examples/sync-daemon.json --once`
  → 打开 `http://127.0.0.1:8443/hub/` 用示例账号登录。
- 端到端验证环境：`deploy/README.md`（本机 Docker Compose + 三台 debian 真机：pi/pi-web、opencode serve+cli、dsh web）。
  涉及模型/思考深度/图片下发、FS Bridge、附件的改动必须在真机链路复测并在对应 `specs/` 中记录证据。
- 复位流程：`docker compose down` → `rm -f data/hub.db && rm -rf data/agent data/uploads` → `up -d`。

---

## 十三、提交纪律

- 提交信息用 **Conventional Commits**：`feat` / `fix` / `docs` / `style` / `refactor` / `perf` / `test` / `build` /
  `ci` / `chore` / `revert`；description 现在时祈使句、≤72 字符；破坏性变更加 `!` 或 `BREAKING CHANGE:`。
- **严禁 `git add -A` / `git add .`**：只暂存本会话改动的文件（父子工程可能有并发 pi 会话）；
  提交前 `git status` 核对。
- 严禁 `--no-verify` 跳过 Git Hooks；本工程是 `pi-workspace` 的子模块，提交在其 gitdir
  （`pi-workspace/.git/modules/pi-agent-hub/`）内进行，父工程另行提交子模块指针。
- 版本号升级（`package.json` 各包 + tray `tauri.conf.json`）另开 `chore(release)` 提交，不要混在功能提交里。

---

## 十四、已知未实现项（不要假设其存在）

| 未实现 | 现状 |
|---|---|
| 会话导入 | `POST /api/hub/imports` 返回 `501`；插件 `import_session` 与 daemon 转发已存在，hub 侧未接线 |
| 原生快照中转 | `export_native` 在插件/daemon 可用，hub 的 exports 结果接口只回 ok，无临时存储与下发链路 |
| SSE 补发 | hub 无事件缓冲；daemon 会带 `Last-Event-ID`，但服务端不重放（靠 REST `pending` 兜底） |
| 全文搜索 | `/api/hub/search` 仅 `title` / `cwd` 子串；无 FTS5 |
| 保留期 / GC / pin / 审计 | 配置键或文档存在，代码未实现 |
| daemon 脱敏、离线 spool、重试预算 | 配置键存在，未实现；失败只记日志并在下一轮重试 |
| 配置热加载 | `/api/hub/reload` 只回提示；改 users/tokens 需重启 |
| console i18n | 界面文案为中文；`vue-i18n` 未引入 |
| 托盘签名/公证 | 未做；Windows 需 WebView2 |

改动这些区域时：先在 `specs/`（必要时 `docs/`）补需求与方案，再实现，并在提交信息里说明范围。

---

## 十五、新增 agent 适配器清单

按 `docs/002-插件开发指南.md`：新建 `packages/sync-plugin-<kind>/`，包含 `src/main.ts`（`runPluginServer` 装配）、
`src/plugin.ts`（方法实现）、`tsconfig.json`（extends 根 base），并在 `package.json` 里声明
`bin` + `piAgentHub`（`kind`、`protocolVersion`、`capabilities`、`permissions`、`timeouts`、`maxConcurrency`）。

自检点：

1. `list_sessions` 覆盖所有可见会话（含已结束），大目录下**不得整文件解析**（参考 pi 插件的头尾窗口 + mtime 缓存）；
2. `read_session` 对同一 `(since, lastEntryId)` 幂等，无法提供稳定顺序时回退 `mode=full`；
3. 大负载走 `entriesPath` + `sha256` + `count`，不塞 stdio；
4. `deliver` 只能走 agent 自身接口，忙碌/不可用要返回明确错误码，不得硬写存档；
5. `import_session` 必须新建 id，永不覆盖；
6. 能力位如实声明（`readStrategy` / `deliveryStrategy` / `controlInterface` / `import` / `exportNative`），
   未实现的路径抛 `unsupported` 而不是静默降级；
7. 补 `specs/5XX-<kind>/spec.md` + `plan.md`，更新 `specs/README.md` 索引与 `packages/<name>/README*.md`。

---

## 十六、维护

- 维护者：fellow99
- 上游参照：`pi`（会话格式 / RPC / SDK 只读 API）、`opencode`（HTTP API / CLI）、`deepseek-harness`（会话持久化 / web API）——
  均为**只读参照**，不 fork、不打补丁。
- 规范随仓库演变持续维护；与源码冲突时以源码为准，先修文档再谈其它。
