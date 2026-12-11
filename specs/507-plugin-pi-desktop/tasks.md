# 507-plugin-pi-desktop 任务清单（Tasks）

> 依赖顺序自上而下；每项完成后勾选。日志目录：`logs/20261211-1/`。

- [x] T1 反向需求文档落盘：`D:\knowledge-base\pi-workspace\20261211-plugin-platform-需求.md`（G1 piwebBaseUrl / G2 spawn 验证）
  - 落地更新（2026-12-11 观察）：G1 已由 pi-desktop 侧实现（plugin-host src+dist，`host.piwebBaseUrl` 注入）；R2 spike 通过（utilityProcess 内 ELECTRON_RUN_AS_NODE fork 可用）→ FR-507-006 优先级一自动生效，本插件无需改码
- [x] T2 规格文档：`specs/507-plugin-pi-desktop/{spec,plan,tasks,test-cases}.md` + 索引更新（specs/README.md、AGENTS.md §2/§七）
- [x] T3 工程骨架：`packages/pi-plugin-pi-desktop/package.json`（PiDesktop manifest + npm 固定依赖 0.1.3）+ tsconfig
- [x] T4 `src/host-api.ts`：契约 v1 host API 接口（piwebBaseUrl 防御式可选）
- [x] T5 `src/config.ts`：设置值 → daemon 配置（纯函数；server 剔除；pluginRoot/agentDir 解析）
- [x] T6 `src/supervisor.ts`：daemon 子进程监督（spawn/退避/优雅停止/状态机）
- [x] T7 `src/node.ts`：插件入口（config.changed 差分、hostName 回填、hub.status 广播、onShutdown）
- [x] T8 `src/ui.ts`：面板 UI 模块（状态展示 + invoke("hub.restart")）
- [x] T9 单测：`__tests__/config.test.ts`、`__tests__/supervisor.test.ts`
- [x] T10 `pnpm typecheck` + `pnpm build`（仓库全绿）+ 新包单测
- [x] T11 Code Review（requesting-code-review 子代理 → REVIEW_REPORT.md → receiving 处置）
- [x] T12 E2E：Docker hub-service 起来 + plugin-host harness 安装插件 + 真 `~/.pi` 数据同步验证
- [x] T13 修 review/test 发现的问题 + 回归
- [x] T14 提交（git-commit 技能：Conventional Commits，逐阶段提交）

## 备注
- `pnpm install` 会从 npm registry 拉 `@pi-agent-hub/sync-daemon@0.1.3` 与 `@pi-agent-hub/sync-plugin-pi-web@0.1.3`（已发布）；
- E2E harness（`logs/20261211-1/e2e/`）为 phase 工件，不入库。
