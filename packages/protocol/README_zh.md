[English](./README.md) | 中文

# @pi-agent-hub/protocol

> `pi-agent-hub` 的共享契约：配置模型、线上 DTO、状态枚举、能力位与 transcript 块。
> **纯类型、零依赖** —— 本包是 `hub-service`、`hub-console`、`sync-daemon` 与所有 `sync-plugin-*`
> 共同编译依赖的唯一事实来源。

```bash
pnpm --filter @pi-agent-hub/protocol build
pnpm --filter @pi-agent-hub/protocol typecheck
```

```ts
import { PROTOCOL_VERSION, FS_LIMITS, type SyncRequest, type TranscriptBlock } from "@pi-agent-hub/protocol";
```

## 内容一览

| 分组 | 导出 |
|---|---|
| 版本常量 | `PROTOCOL_VERSION`（`"1.0"`）、`PLUGIN_PROTOCOL_VERSION`（`"1.0"`） |
| 枚举/联合 | `AgentKind`、`UserRole`（`admin \| viewer`）、`SessionState`、`DeliveryState`、`ImportState` |
| hub 配置 | `HubConfig`、`HubServerConfig`、`HubUserConfig`（`password` / `passwordHash`、`role`、`disabled`）、`DaemonTokenConfig`（`token` / `tokenHash`、`hostName`、`labels`） |
| daemon 配置 | `SyncDaemonConfig`（`hub`、`host`、`plugins`、`pluginInstall`、`pluginAllowlist`、`pluginRoot`、`agents`、`redaction`、`limits`、`fsAllowedDirs`）、`PluginSpec`、`AgentConfig`、`AgentInstanceConfig` |
| manifest / 同步 | `NativeSessionMeta`、`ManifestAgent`、`ManifestRequest`、`ManifestResponse`、`ManifestSessionResult`、`ManifestStatus`（`new \| ok \| skipped \| full \| quota \| error`）、`SessionMeta`、`SyncRequest`、`SyncResponse` |
| canonical 数据 | `CanonicalEntry`、`CanonicalImagePart`、`CanonicalAttachmentPart` |
| 插件协议 | `PluginCapabilities`、`PluginMetadata`、`PluginInitializeParams`、`PluginInitializeResult`、`PluginInstance`、`SessionChunk`、`DeliverRequest`、`DeliverResult`、`ImportRequest`、`ImportResult`、`ExportNativeRequest`、`ExportNativeResult` |
| transcript | `TranscriptBlock`（text / thinking / toolCall / toolResult / image / attachment / bash / summary / diff / meta / subagentMarker / unknown）、`TranscriptItem` |
| console 视图 DTO（202） | `SessionTreeResponse` / `SessionTreeProjectNode` / `SessionTreeSessionNode`、`SessionSummaryLike`、`VirtualFileNode`、`SessionFilesResponse`、`FileContentResponse`、`SubagentSummary`、`SubagentListResponse`、`SubagentTranscriptResponse` |
| FS Bridge（005） | `FS_REQUEST_EVENT`、`FsRequestKind`、`FsRequestState`、`FS_LIMITS`、`FsErrorCode`、`CreateFsRequest`、`FsError`、`DirEntry`、`DirListingResult`、`TextFileContent`、`BinaryFileContent`、`FileContentResult`、`FsResultData`、`FsRequestRecord`、`FsRequestEvent`、`FsResultPayload` |
| 模型信息（006） | `MODEL_INFO_REQUEST_EVENT`、`THINKING_LEVELS`、`ModelInfoEntry`、`ModelInfoResult`、`ModelInfoErrorCode`、`ModelInfoRequestState`、`ModelInfoRequestRecord`、`ModelInfoRequestEvent`、`ModelInfoResultPayload`、`MODEL_INFO_LIMITS` |
| 下发（007） | `DeliveryPolicy`（`idle-only \| force`）、`DeliverImageUrl`、`DELIVERY_IMAGE_LIMITS`、`DeliveryErrorCode` |
| 同步附件（004） | `SYNC_ATTACHMENT_LIMITS`、`SyncAttachmentErrorCode` |

## 共享限额（唯一来源）

服务端、daemon 与单测都导入这些常量，避免限额漂移：

| 常量 | 取值 |
|---|---|
| `FS_LIMITS` | 文本 1 MiB · 二进制 10 MB · 单目录 2 000 项 · 请求 TTL 60 s · 结果保留 5 min |
| `DELIVERY_IMAGE_LIMITS` | 单张 10 MB · 10 张 · 总计 32 MB · mime 白名单（png/jpeg/gif/webp/bmp） |
| `SYNC_ATTACHMENT_LIMITS` | 单个 10 MB · 单消息 10 个 · 单批 100 MB · `image/*`、`video/*`、`audio/*`、`application/pdf` |
| `MODEL_INFO_LIMITS` | 请求 TTL 60 s · 结果保留 5 min · 打开态记录上限 10 000 |

## 约定

- `CanonicalEntry` 就是 pi session **v3 entry**（`type`、`id`、`parentId`、`timestamp` 加各自字段）。
  canonical 里**不含** session header，header 由镜像侧补齐。
- 时间：entry 内部是 ISO 8601 字符串，其余字段（`updatedAt`、`lastTimestamp`、TTL）统一 **epoch 毫秒**。
- `hubSessionId` = `hs_` + `base64url(sha256(hostId \0 agentId \0 nativeId))` 的前 26 字符，小写。
- 错误面一律使用稳定字符串枚举，不只靠自由文本。

## 说明

- 除限额与事件名常量外没有运行时代码；引入本包不会拖入任何 Node API。
- 本包**不是** `private`：与 `pi-session`、`sync-plugin-sdk` 一起发布到 npm
  （`publishConfig.access: public`、`files: ["dist"]`）。
- 改动这里的字段属于破坏性协议变更 —— 必须同时升 `PROTOCOL_VERSION` / `PLUGIN_PROTOCOL_VERSION`
  并更新 `docs/001-协议规范.md`。
