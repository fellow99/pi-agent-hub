# 008-realtime-status — 任务清单（tasks.md）

> 依赖有序；分层 Setup → Foundation → Story → Polish。
> 阶段：Specification → Development → Code Review → Testing → Bug Fix → Regression。

## Setup
- [ ] T001 规整开发日志目录 `logs/20261209-1/` + DEV_CHECKLIST.md
- [ ] T002 构建基线确认：`pnpm build && pnpm typecheck` 全绿（Step 0 已完成 install）

## Foundation（协议契约）
- [ ] T003 `packages/protocol/src/index.ts`：新增 `SessionRunState` / `RunningSessionItem` /
      `RealtimeSessionItem` / `RealtimeRequest` / `RealtimeResponse` / `RealtimeSessionResult` / `REALTIME_LIMITS`
- [ ] T004 `docs/001-协议规范.md`：新增 §4.7 实时推送端点、§7.11 执行中会话查询 + transcript since、
      §8 错误码、§9 限额、附录 D 变更记录
- [ ] T005 模块规格四件套：`specs/108-service-realtime/`、`specs/208-console-realtime/`、
      `specs/408-daemon-realtime/`、`specs/506-plugin-session-state/`（spec + plan）
- [ ] T006 `specs/README.md` 索引更新（008 + 四个模块目录）

## User Story 1 — 插件执行中探测（506）
- [ ] T007 `sync-plugin-pi-cli`：`list_running_sessions` + RPC 探针池 + delta 尾部窗口短路
- [ ] T008 `sync-plugin-opencode-serve`：`list_running_sessions`（/api/session/active）+ 吐字中过滤
- [ ] T009 `sync-plugin-dsh`：`list_running_sessions`（session/list running 字段）
- [ ] T010 `sync-plugin-pi-web`：`list_running_sessions`（HTTP active 字段，⬜ 真机校准）
- [ ] T011 `sync-plugin-opencode-cli`：`list_running_sessions` 返回空数组（已知限制）
- [ ] T012 各插件单测（探针池 / active 映射 / running 过滤）

## User Story 2 — daemon 3 秒推送循环（408）
- [ ] T013 `packages/sync-daemon/src/realtime.ts`：RealtimeLoop（tick / 互斥 / 暂停恢复 / 终态推送）
- [ ] T014 `packages/sync-daemon/src/daemon.ts`：start() 启动 realtime loop，pause gate 联动
- [ ] T015 `packages/sync-daemon/src/hub-client.ts`：`realtime()` POST /api/v1/sessions/realtime
- [ ] T016 daemon 单测：空集合终态推送后暂停、恢复、paused gate、超时不阻塞

## User Story 3 — hub 接收与查询（108）
- [ ] T017 `hub-service/src/app.ts`：`POST /api/v1/sessions/realtime`（Bearer，批量 state 更新 + delta 合并）
- [ ] T018 `hub-service/src/app.ts`：`GET /api/hub/sessions/running`（Cookie，state='active' 列表）
- [ ] T019 `hub-service/src/session-store.ts`：transcript `since` 参数过滤；sync 支持可选 state 更新
- [ ] T020 `hub-service/src/db.ts`：upsertSession 可选 state 更新（仅实时端点驱动）
- [ ] T021 hub 单测：realtime handler / running 查询 / transcript since / state 回退

## User Story 4 — console 轮询与界面（208）
- [ ] T022 `hub-console/src/api.ts`：`getRunningSessions()` + `getTranscript(id, {since})`
- [ ] T023 `hub-console/src/composables/useRunningSessions.ts`：3 秒循环 + 增量缓存 + 暂停语义
- [ ] T024 `SessionTreePanel.vue`：固定「执行中」首节点（host|agent → 会话 👁️‍🗨️）
- [ ] T025 `TranscriptPane.vue`：标题图标 / meta 状态标签 / 刷新按钮 / running 增量自动刷新
- [ ] T026 `.turn` 折叠（turn-meta 点击收放；工具调用/结果默认收起）+ BlockCard 空 Thinking 隐藏
- [ ] T027 `ChatComposer.vue`：Ctrl+Enter 发送 / Enter 换行 + placeholder
- [ ] T028 console 侧验证：`pnpm --filter @pi-agent-hub/hub-console typecheck` + 手动页面走查

## Polish（联调与交付）
- [ ] T029 `pnpm build && pnpm typecheck && pnpm test` 全绿
- [ ] T030 本机冒烟：hub-service + sync-daemon 真实 `~/.pi` 实时推送一轮（curl 验证）
- [ ] T031 deploy 配置：`D:/docker-workspace/pi-agent-hub/deploy/data/hub-service.json` daemonTokens
      收敛为三台 debian 测试机（debian-pi/opencode/dsh），移除 win-pi-desktop
- [ ] T032 三台 debian 真机部署 sync-daemon + 插件（SSH），连通 hub 服务端
- [ ] T033 真机端到端：三台各产生执行中会话，console 实时可见（截图/日志证据）
- [ ] T034 阶段工件：DEV_CHECKLIST / REVIEW_REPORT / TEST_REPORT 归档 `logs/20261209-1/`
