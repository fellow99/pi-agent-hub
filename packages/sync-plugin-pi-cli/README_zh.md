[English](./README.md) | 中文

# @pi-agent-hub/sync-plugin-pi-cli

> `pi` 的 `sync-daemon` 适配器，**CLI/RPC 形态**：会话直接从 `<agentDir>/sessions/**/*.jsonl` 读取，
> 下发则 spawn `pi --mode rpc --session <path>`。它是目前唯一 `import: true` + `losslessImport: true` 的插件。

```jsonc
// package.json
"bin": { "pi-agent-hub-sync-plugin-pi-cli": "./dist/main.js" },
"piAgentHub": {
  "kind": "pi",
  "protocolVersion": "1.0",
  "minDaemonVersion": "0.1.0",
  "capabilities": {
    "collect": true, "deliver": true, "import": true, "losslessImport": true,
    "exportNative": true, "controlInterface": "native-api",
    "readStrategy": ["storage"], "deliveryStrategy": ["api"],
    "largeReadMode": "temp-file", "watch": false
  },
  "permissions": {
    "fsRead": ["~/.pi/agent/**"], "fsWrite": ["~/.pi/agent/sessions/**"], "spawn": ["pi"]
  },
  "timeouts": { "list": 30, "read": 120, "deliver": 600, "import": 1800 },
  "maxConcurrency": 2
}
```

## 配置

| 选项 | 默认 | 含义 |
|---|---|---|
| `agentDir` | 实例的 `agentDir` → `~/.pi/agent` | pi agent 目录；会话在 `<agentDir>/sessions` |
| `piCommand` | `pi` | 下发/模型信息所用的可执行文件。`.js`/`.mjs`/`.cjs` 结尾时经 `node` 启动 |

```jsonc
// sync-daemon.json
{ "plugins": ["@pi-agent-hub/sync-plugin-pi-cli"],
  "agents": { "pi": { "instances": [{ "name": "default", "agentDir": "~/.pi/agent" }],
                      "options": { "piCommand": "pi" } } } }
```

同一主机多份 pi 安装：声明多个 instance（各自的 `agentDir` 会成为独立 agent id）。

## 方法实现

| 方法 | 实现 |
|---|---|
| `initialize` | 解析 `agentDir` / `piCommand`，由 agent 目录派生 `instanceId`，返回能力位 |
| `detect` | 返回唯一配置实例 |
| `list_sessions` | 扫描 `<agentDir>/sessions/<project>/*.jsonl`；只读 **128 KiB 头** + **64 KiB 尾**（找不到 entry 时窗口 ×4），不整文件解析，并按 `(size, mtime)` 缓存。标题 = 最后的 `session_info.name`，否则首条 `user` 消息前 80 字符。`updatedAt` = 末条 entry 时间戳，否则 mtime |
| `read_session` | 无 `since` → `mode=full`，否则 `delta`。检测分支续写（下一条不接已知 leaf）则回退全量 + `linearize`。超过 2 000 条或 4 MiB 时写入 `<workDir>/native/<nativeId>.ndjson`，返回 `entriesPath` + `sha256` + `count` |
| `deliver` | spawn `pi --mode rpc --session <path>`（带 `PI_CODING_AGENT_DIR`）：`get_state` → 必要时 `set_model` → 必要时 `set_thinking_level` → `prompt`（文本 + 内联 base64 图片）→ 等 `agent_settled`。10 分钟超时 |
| `get_model_info` | `get_available_models` → `get_available_thinking_levels` → `get_state`；每模型 `thinkingLevels` 由 `thinkingLevelMap` 投影（与 pi 的 `getSupportedThinkingLevels` 同语义） |
| `check_idle` | 会话文件 `mtime` 与「本插件上次 prompt 完成时刻」比较（从未写过则基线 `now − 120 s`）→ 判定为 busy 表示有外部写入 |
| `import_session` | 读取 bundle `{ canonical: { entries } }`，校验链后用 `randomUUID` 新 id、新时间戳在 `<agentDir>/sessions/<编码后的 targetCwd>/` 下**新建**会话 |
| `export_native` | 复制会话文件到 `<workDir>/native/<nativeId>.jsonl`，返回 `sha256` + `bytes` |
| `ping` / `shutdown` | 运行时长 / 优雅退出 |

## 说明与限制

- 对 native 存档**只读**，唯一例外是 `import_session`：它新建文件，永不覆盖已有会话。
- `deliver` 依赖 pi 的 RPC 能力（`prompt`、`get_state`、`set_model`、`set_thinking_level`、`agent_settled`）；
  若某个 pi 版本不提供，调用以 `agent_error` 失败，而不会退化成直接写 JSONL。
- 单写者现实：agent 可能正在写同一会话。daemon 的 `idle-only` 策略加 `check_idle` 用于缓解；
  `force` 会跳过检查。
- pi 会话是树，镜像是单链；分支场景通过「全量重同步 + 线性化」处理，被丢弃的分支不进入镜像。
- 这里**不**迁移 v1/v2 会话文件，只读 v3。
