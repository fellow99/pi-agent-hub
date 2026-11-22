[English](./README.md) | 中文

# @pi-agent-hub/pi-session

> pi session **format v3** 工具库：解析与校验 `JSONL` 会话文件、把树状会话线性化成 hub 镜像所需的单链，
> 并复刻 pi 自己的目录/文件命名规则，使镜像可被 `pi` 本体直接读取。

```bash
pnpm --filter @pi-agent-hub/pi-session build
```

```ts
import { readSessionFile, serializeSession, sessionFilePath, validateEntries } from "@pi-agent-hub/pi-session";
```

## API

| 导出 | 说明 |
|---|---|
| `isRecord(value)` | 收窄为非数组对象 |
| `isSessionHeader(value)` | 校验 `{ type: "session", id, timestamp, cwd }` |
| `isSessionEntry(value)` | 校验 `{ type, id, parentId, timestamp }` |
| `parseJsonLines(text)` | 解析 NDJSON，跳过空行与损坏的末行 |
| `readSessionFile(path)` | 返回 `{ header, entries }`；header 缺失/非法时抛错 |
| `validateEntries(entries)` | 链校验 → 错误字符串数组（见下） |
| `linearize(entries)` | 重写 `parentId` 为单链（首条 `null`，其后为前一条 id） |
| `timestampMs(entry)` | `Date.parse(entry.timestamp)`（非法时为 NaN） |
| `encodeSessionDir(cwd)` | `--` + 去掉首分隔符并把 `/ \ :` 换成 `-` 的 cwd + `--` |
| `sessionFileName(timestamp, id)` | `<ISO 时间戳，[:.]→-> _<id>.jsonl` |
| `sessionFilePath(agentDir, cwd, timestamp, id)` | `<agentDir>/sessions/<编码目录>/<文件名>` |
| `createSessionHeader(cwd, id, timestamp?)` | `{ type: "session", version: 3, id, timestamp, cwd }` |
| `serializeSession(header, entries)` | header 行 + entry 行，末尾换行 |
| `metaFromHeader(header)` | 由 header 派生 `SessionMeta` |
| `sha256(data)` | 十六进制摘要工具 |

类型：`SessionHeader`、`ParsedSession`。

## 校验规则

`validateEntries` 只返回错误、不抛异常：

1. `id` 重复；
2. 首条 entry 必须 `parentId: null`；
3. 后续每条必须链到前一条的 `id`（否则报 broken chain）；
4. 每条 `timestamp` 必须可解析为日期。

`readSessionFile` 对输入故意宽容（损坏的末行会跳过，例如读取正在追加的会话文件），但对 header 严格。

## 这里复刻的格式事实

- 会话目录：`--<cwd，/ \ : 换成 -->`，例如 `/home/dev/proj` → `--home-dev-proj--`、
  `D:\work\app` → `--D--work-app--`。
- 会话文件：`<header.timestamp，: 与 . 换成 ->_<header.id>.jsonl`。
- header 是首行，带 `{ type: "session", version: 3, id, timestamp, cwd }`；上游可能有
  `parentSession` 字段，`isSessionHeader` 会容忍（本包中它是可选的）。
- entry 基础形状 `{ type, id, parentId, timestamp }`；hub 只写 **v3**。

## 仓库内使用方

| 使用方 | 用到的能力 |
|---|---|
| `sync-plugin-*` | `readSessionFile`、`linearize`、`validateEntries` 生成 canonical 片段 |
| `sync-daemon` | 间接（经插件） |
| `hub-service` | `readSessionFile`、`serializeSession`、`validateEntries`、`sessionFilePath`/`encodeSessionDir` 写镜像 |
| `hub-service` 单测 | 链校验 fixture |

## 说明

- 本包是**格式工具**，不是 agent 客户端：从不 spawn `pi`、不碰 RPC，除了传入的路径参数外不感知 `~/.pi/agent`。
- 版本升级（v1/v2 → v3）在此**未实现**；hub 只写 v3，暂不读旧版本。
- 发布到 npm（`publishConfig.access: public`、`files: ["dist"]`），仅依赖
  `@pi-agent-hub/protocol` 与 Node 内置模块（`node:crypto`、`node:fs/promises`、`node:path`）。
