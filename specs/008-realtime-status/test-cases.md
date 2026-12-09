# Test Cases: 008-realtime-status（执行中会话实时同步）

> 覆盖：协议契约、插件探测、daemon 循环、hub 接收/查询、console UI、端到端真机。

## 协议契约（protocol）

### TC-001: Realtime DTO 结构完整
- **Priority**: P1 · **Type**: Structural
- **Steps**: 类型检查编译通过；`REALTIME_LIMITS.intervalMs === 3000`
- **Expected**: 全部新 DTO 无 any；常量唯一来源在 protocol

## 插件探测（506）

### TC-002: pi-cli 探针池判定执行中
- **Priority**: P1 · **Type**: Functional（单测 mock RPC 子进程）
- **Precondition**: pi 会话文件 mtime 新鲜；模拟 get_state isStreaming=true
- **Steps**: `list_running_sessions`
- **Expected**: 返回 `{nativeId, state:"active", updatedAt}`；isStreaming=false 连续 2 轮后探针回收、不再返回

### TC-003: opencode-serve active 集合映射
- **Priority**: P1 · **Type**: Functional
- **Steps**: mock `GET /api/session/active` → `{data:{ses_x:{type:"running"}}}`；`list_running_sessions`
- **Expected**: 仅 ses_x 为 active；session/active 404/失败 → 空数组（视为全部 idle）

### TC-004: dsh running 字段过滤
- **Priority**: P1 · **Type**: Functional
- **Steps**: mock `session/list` 返回两会话（running true/false）；`list_running_sessions`
- **Expected**: 仅 running=true 会话返回

### TC-005: 吐字中消息不收集（opencode）
- **Priority**: P1 · **Type**: Edge Case
- **Steps**: read_session delta，消息含 assistant time.completed=undefined
- **Expected**: 该消息不出现在 entries

### TC-006: opencode-cli 返回空数组
- **Priority**: P2 · **Type**: Functional
- **Steps**: `list_running_sessions`
- **Expected**: `[]`（已知限制）

## daemon 循环（408）

### TC-007: 空集合发一次空请求后暂停
- **Priority**: P1 · **Type**: Functional
- **Steps**: 首轮 tick 插件返回 `[]`；观察 hub 收到的请求
- **Expected**: 恰好一次 `POST /api/v1/sessions/realtime` body sessions=[]；此后无请求（interval 清除）

### TC-008: active → idle 终态推送后暂停
- **Priority**: P1 · **Type**: Functional
- **Steps**: 第 1 轮返回 active 会话 A；第 2 轮返回 []
- **Expected**: 第 2 轮推送 A 的 `{state:"idle"}` 终态项；之后暂停

### TC-009: 循环恢复
- **Priority**: P1 · **Type**: Functional
- **Steps**: 暂停后插件再次返回 active
- **Expected**: 循环恢复推送（interval 重建）

### TC-010: paused gate
- **Priority**: P2 · **Type**: Functional
- **Steps**: POST /local/pause 后观察 tick
- **Expected**: tick 直接跳过，无 hub 请求；resume 恢复

### TC-011: 推送携带增量 entries
- **Priority**: P1 · **Type**: Functional
- **Steps**: active 会话 A 水位 since=T，read_session 返回 2 条新 entries
- **Expected**: 推送体含 A 的 state:active + 2 entries + since=T

## hub 接收与查询（108）

### TC-012: realtime 端点更新 state
- **Priority**: P1 · **Type**: Functional
- **Steps**: `POST /api/v1/sessions/realtime` 单项 `{agentId, nativeId, state:"active", updatedAt}`
- **Expected**: sessions 行 state=active；`GET /api/hub/sessions/running` 包含该会话

### TC-013: state 回退为普通会话
- **Priority**: P1 · **Type**: Functional
- **Steps**: 同上推送 `{state:"idle"}`
- **Expected**: state=idle；`/api/hub/sessions/running` 不再包含

### TC-014: 批量 delta 合并幂等
- **Priority**: P1 · **Type**: Edge Case
- **Steps**: 同一批 entries 推送两次
- **Expected**: 第二次 merged=0 skipped=全部；entryCount 不变

### TC-015: 批超限
- **Priority**: P2 · **Type**: Edge Case
- **Steps**: sessions 长度 > maxSessionsPerPush
- **Expected**: 422 `too_many_sessions`

### TC-016: transcript since 过滤
- **Priority**: P1 · **Type**: Functional
- **Steps**: `GET /api/hub/sessions/:id/transcript?since=<T>`（3 条 ts>T、2 条 ts<=T）
- **Expected**: 仅返回 3 条；since 排他

## console（208）

### TC-017: 3 秒循环与暂停
- **Priority**: P1 · **Type**: Functional
- **Steps**: hub 返回 running 列表非空；连续轮询；随后 hub 返回空
- **Expected**: 每 3s 一次请求；空数组一次后请求停止（paused）

### TC-018: 左树「执行中」固定节点
- **Priority**: P1 · **Type**: UI（手动/截图）
- **Steps**: 打开 console，有执行中会话
- **Expected**: 树首节点「执行中」；二级 `<host>|<agent>`；三级会话图标 👁️‍🗨️；点击打开详情

### TC-019: 标题图标与状态标签
- **Priority**: P1 · **Type**: UI
- **Steps**: 打开执行中会话 vs 普通会话
- **Expected**: 执行中标题 👁️‍🗨️ + meta 左起 `<el-tag type="primary">执行中</el-tag>`；普通 💬 无标签

### TC-020: 消息折叠
- **Priority**: P1 · **Type**: UI
- **Steps**: 点击 .turn-meta；查看工具调用消息
- **Expected**: 点击收放；工具调用/结果默认收起，其余默认展开

### TC-021: 空 Thinking 隐藏
- **Priority**: P2 · **Type**: UI
- **Steps**: 打开含空 thinking 块的会话
- **Expected**: Thinking 区域不渲染

### TC-022: 刷新按钮
- **Priority**: P2 · **Type**: UI
- **Steps**: 执行中会话新增内容后点击「刷新」
- **Expected**: 正文立即更新

### TC-023: Ctrl+Enter 发送 / Enter 换行
- **Priority**: P1 · **Type**: UI
- **Steps**: 输入多行文本；分别按 Enter / Ctrl+Enter
- **Expected**: Enter 换行不发送；Ctrl+Enter 发送；placeholder 文案正确

## 端到端（真机：三台 debian）

### TC-024: debian-pi 实时同步
- **Priority**: P1 · **Type**: E2E
- **Steps**: debian-pi（192.168.0.100）pi 会话执行长工具任务；console 观察
- **Expected**: 「执行中」节点出现该会话；正文实时增长；结束后回退普通会话

### TC-025: debian-opencode 实时同步
- **Priority**: P1 · **Type**: E2E
- **Steps**: 192.168.0.109 opencode serve 会话执行中
- **Expected**: 同 TC-024（active 来自 /api/session/active）

### TC-026: debian-dsh 实时同步
- **Priority**: P1 · **Type**: E2E
- **Steps**: 192.168.0.112 dsh 会话执行中
- **Expected**: 同 TC-024（active 来自 session/list running）

### TC-027: 三机连通配置
- **Priority**: P1 · **Type**: Config
- **Steps**: 检查 deploy/data/hub-service.json daemonTokens
- **Expected**: 仅 debian-pi / debian-opencode / debian-dsh 三条；win-pi-desktop 已移除；
      三机 daemon host.name 与 token hostName 一致且连通（manifest 30s 轮询可见三 host online）
