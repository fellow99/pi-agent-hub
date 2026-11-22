[English](./README.md) | 中文

# @pi-agent-hub/hub-service

> 中心服务。它鉴权 daemon 与控制台用户，把 canonical entries 合并进 **pi v3 JSONL 镜像**，维护 SQLite 索引，
> 提供只读会话 API，经 SSE 转发下行事件，执行下发态机，并托管已构建的 console。

```bash
# 生产入口（bin: pi-agent-hub-service）
node dist/main.js [config-path]

# 开发态
HUB_CONFIG_FILE=./examples/hub-service.json pnpm --filter @pi-agent-hub/hub-service dev
```

`main.ts` 的启动顺序：加载配置 → 打开 `hub.db` → 构建 Express 应用 → 监听。默认 `127.0.0.1:8443`。

## 配置

解析顺序：命令行参数 → `HUB_CONFIG_FILE` → `~/.pi-agent-hub/hub-service.json`。支持 `.json`、`.yml`、`.yaml`
（YAML 用 `yaml` 解析）。数据目录：`dataDir` → `PI_AGENT_HUB_HOME` → `~/.pi-agent-hub`。

```jsonc
{
  "server": { "port": 8443, "hostname": "127.0.0.1" },
  "users": [
    { "username": "admin",  "password": "change-me", "role": "admin" },
    { "username": "viewer", "passwordHash": "scrypt$<salt>$<hex>", "role": "viewer" }
  ],
  "daemonTokens": [
    { "name": "laptop-win", "token": "phk_dev_laptop_win", "hostName": "laptop-win", "labels": ["dev"] }
  ]
}
```

- 至少一个 user 是强制要求；`daemonTokens` 可整体省略（纯控制台部署 —— 此时所有 daemon 请求返回 `401 token_unknown`）。
- `passwordHash` 支持 `scrypt$<salt>$<hex>`；`tokenHash` 支持 `sha256:<hex>`。明文值仅供开发；
  文件权限设 `0600`，并在前面终止 TLS。
- `daemonTokens[].name` **就是** `hostId`（会话、SSE 路由、投递归属都用它）。

## 鉴权（两条互不相干的轨）

| 轨 | 凭据 | 说明 |
|---|---|---|
| `/api/v1/*`（daemon） | `Authorization: Bearer <token>` | 用所呈 token 的 sha256 匹配；命中项提供主机身份 |
| `/api/hub/*`（console） | `hub_session` Cookie（HttpOnly，SameSite=Lax） | 由 `POST /api/hub/auth/login` 登录；非 `GET` 请求还需 `X-CSRF-Token` **且** 角色为 `admin` |

console 会话与 CSRF token 都在内存里，重启后需要重新登录。口令与 token 比较均使用恒定时间比较。

## 存储

```text
<dataDir>/agent/sessions/<编码 cwd>/<ts>_<hs_id>.jsonl   # 镜像，事实源（pi v3）
<dataDir>/hub.db                                        # node:sqlite 索引
<dataDir>/sync/<host>/<agent>/<hubSessionId>/<sha256>   # 入站图片/附件存储
<dataDir>/uploads/<uploadId>                            # 在途大负载
<dataDir>/deliveries/<deliveryId>/images/<index>         # 下发图片
```

`hubSessionId` = `hs_` + `base64url(sha256(hostId \0 agentId \0 nativeId))[0..26]`（小写，确定性）。
镜像文件名与 pi 自己的命名规则完全一致，因此可被 `pi` 直接读取。

SQLite（`node:sqlite` 的 `DatabaseSync`）表：`sessions`（水位、计数、状态、`UNIQUE(agent_id, native_id)`）、
`agents`（kind/version/capabilities/最后活跃）、`deliveries`（态机、载荷引用，以及一个 `idempotency_key` 列，
服务在新建投递前会先按它查找）。启动时通过 `PRAGMA table_info` 做惰性列迁移。

## 合并语义（`POST /api/v1/sync/sessions/{hubSessionId}`）

1. **先处理附件**：入站 `image` / `attachment` part 的内联 base64 会先校验（mime 前缀白名单、单项/总量限额），
   以 sha256 内容寻址落盘，并改写为 `{ mimeType, url }` —— 镜像永不存 base64。任一步失败则整批拒收（`422`）。
2. **`mode=full`**：`validateEntries`（id 唯一、单链、时间戳可解析）→ 写 `<file>.tmp-<pid>` → `rename`（原子替换）。
3. **`mode=delta`**：早于 `since` 的 entry 被拒（`422 entry_before_since`）；已存在的 `entryId` 跳过（幂等）；
   其余追加。`since` 的排他性与同毫秒 tie-break 由 daemon/插件负责。
4. 更新水位：`last_timestamp` = 末条 entry 时间戳、`last_entry_id` = 末条 id、`entry_count`、`bytes`、
   `updated_at` 取请求元数据。

大负载：`POST /api/v1/uploads` 创建 upload（上限 128 MiB，1 h 过期），`PUT /api/v1/uploads/{id}` 流式接收
gzip NDJSON（边收边 gunzip，可选 `Digest: sha-256=<base64>` 校验），随后同步请求带 `entriesRef: { uploadId }`。

## 端点

### daemon 轨

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/v1/meta` | API 版本、最低 daemon 版本、限额 |
| POST | `/api/v1/sync/manifest` | upsert agent/会话，返回每会话 `{ status, lastTimestamp, lastEntryId }` |
| POST | `/api/v1/sync/sessions/{id}` | 合并 delta/full entries 或 `entriesRef` |
| POST | `/api/v1/uploads` · PUT `/api/v1/uploads/{id}` | 大负载流 |
| GET | `/api/v1/events` | SSE 下行（15 s 心跳、`retry: 3000`、`X-Accel-Buffering: no`） |
| GET | `/api/v1/deliveries?state=pending` | 重连补齐待办下发 |
| POST | `/api/v1/deliveries/{id}/ack` · `/result` | 下发生命周期（按主机归属校验） |
| GET | `/api/v1/deliveries/{id}/images/{index}` | 下发图片下载（GC 后返回 `410 image_expired`） |
| POST | `/api/v1/imports/{id}/result` · `/api/v1/exports/{id}/result` | 仅接受并回 ok（不保留状态） |
| POST | `/api/v1/fs-requests/{id}/ack` · `/result` | FS Bridge 回调 |
| POST | `/api/v1/model-info-requests/{id}/ack` · `/result` | 模型信息回调（结果先脱敏再入库） |

SSE 规则：**每主机一条活跃连接**；新连接顶替旧连接，旧流收到 `event: reset` 后被关闭。
服务端不保留事件缓冲，因此暂不支持 `Last-Event-ID` 补发。

### console 轨

| 方法 | 路径 | 作用 |
|---|---|---|
| POST | `/api/hub/auth/login` · `/api/hub/auth/logout` | Cookie 会话 + CSRF token |
| GET | `/api/hub/health` | `{ db, mirror, sse, console, version }`（需登录） |
| GET | `/api/hub/hosts` · `/api/hub/tokens` · `/api/hub/agents` | 配置中的主机、脱敏 token、DB 中的 agent |
| GET | `/api/hub/sessions` · `/api/hub/session-tree` | 平铺列表 / 项目 → 主机\|agent → 会话树（`?q=` 过滤） |
| GET | `/api/hub/sessions/{id}` | 会话摘要 |
| GET | `/api/hub/sessions/{id}/transcript?tail=&before=` | 分页正文（`tail` ≤ 500，`before` 为排他 `seq`） |
| GET | `/api/hub/sessions/{id}/blocks/{seq}/raw` | entry 原文 JSON |
| GET | `/api/hub/sessions/{id}/attachments/{sha256}` | 附件字节（必须命中镜像中已存在的 `url`） |
| GET | `/api/hub/sessions/{id}/files` · `/files/content?path=` | 由工具调用推导的虚拟文件树与文件内容（写输入 → 读结果）。console 当前无组件使用这两个接口（右栏走 FS Bridge） |
| GET | `/api/hub/sessions/{id}/subagents` · `/subagents/{id}/transcript` | 子 agent 调用列表与子上下文正文 |
| GET | `/api/hub/search?q=` | 会话 `title` / `cwd` 子串匹配（非全文） |
| POST | `/api/hub/deliveries` · GET `/deliveries/{id}` · POST `/deliveries/{id}/cancel` | 消息下发 |
| POST | `/api/hub/model-info-requests` · GET `/model-info-requests/{id}` | 模型目录请求 / 轮询 |
| POST | `/api/hub/fs-requests` · GET `/fs-requests/{id}` | FS Bridge 请求 / 轮询 |
| POST | `/api/hub/imports` | 返回 `501 not_implemented` |
| POST | `/api/hub/reload` | 只返回提示；改配置请重启服务 |

console 内容路由构造上只读：所有会话内容端点都是 `GET`，且没有编辑/删除/重命名会话的接口。

## 下发态机

`queued → dispatched → accepted → completed | failed | expired | canceled`

- `POST /api/hub/deliveries` 校验会话、主机与载荷（文本或至少 1 张图片；`model` 为 `{provider, modelId}`；
  `thinkingLevel`；`policy` `idle-only|force`；可选 `idempotencyKey` ≤ 128 字符），落盘图片、写行并推送 SSE 事件。
  若该主机没有活跃 SSE 连接，投递保持 `queued`；可用 `GET /api/v1/deliveries?state=pending` 列出，
  但 daemon 尚未轮询该路由（目前不会自动补回丢失的事件）。
- TTL 在读取时惰性判定：60 s 内 ack、10 min 内 result、最多 5 次尝试后 `expired`。
- `cancel` 只在 `queued` / `dispatched` 状态被接受。

## console 静态托管

存在 console 目录时（`HUB_CONSOLE_DIR` 或 `<service>/../../hub-console/dist`）：

| 路由 | 行为 |
|---|---|
| `/` | `302 → /hub/` |
| `/hub/assets/*` | `express.static` |
| `/hub`、`/hub/` | `index.html` |
| 其他 | `index.html`（SPA 兜底） |

console 在运行时推导自己的 base 路径，因此同一份产物既能直连（`/hub/`）也能跑在子路径反代之后
（如 `/hub-service/hub/`）。

## 限额

| 项 | 值 |
|---|---|
| JSON body | `160mb`（`express.json`） |
| 内联同步请求 / upload | 128 MiB |
| 单条 entry / 单次 manifest 会话数 | 8 MiB / 5 000（在 `/api/v1/meta` 中公布） |
| 下发图片 | 10 张、单张 10 MB、总计 32 MB、mime 白名单 |
| 同步附件 | 单个 10 MB、单消息 10 个、单批 100 MB |

## 说明与限制

- **只支持单实例**：SSE 注册表、upload/FS/模型信息的内存态与 SQLite 写者都是进程内的。
- **搜索是最小实现**：内存里做 `title`/`cwd` 子串匹配，无 FTS5 索引。
- **导入未接线**：`POST /api/hub/imports` 返回 `501`；`/api/v1/imports/{id}/result` 与
  `/api/v1/exports/{id}/result` 仅回 ok。
- **无保留期 GC / 审计**：`retentionDays`、`maxSessionBytes` 会被接受但未使用；没有 `/api/hub/audit`。
- **配置热加载即重启**：`/api/hub/reload` 不会重建 users/tokens。
