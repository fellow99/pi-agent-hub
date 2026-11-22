[中文](./README_zh.md) | English

# @pi-agent-hub/protocol

> Shared contracts for `pi-agent-hub`: configuration models, wire DTOs, state enums, capability bits and
> transcript blocks. **Type-only and dependency-free** — this package is the single source of truth that
> `hub-service`, `hub-console`, `sync-daemon` and every `sync-plugin-*` compile against.

```bash
pnpm --filter @pi-agent-hub/protocol build
pnpm --filter @pi-agent-hub/protocol typecheck
```

```ts
import { PROTOCOL_VERSION, FS_LIMITS, type SyncRequest, type TranscriptBlock } from "@pi-agent-hub/protocol";
```

## What lives here

| Group | Exports |
|---|---|
| Version constants | `PROTOCOL_VERSION` (`"1.0"`), `PLUGIN_PROTOCOL_VERSION` (`"1.0"`) |
| Enums / unions | `AgentKind`, `UserRole` (`admin \| viewer`), `SessionState`, `DeliveryState`, `ImportState` |
| Hub config | `HubConfig`, `HubServerConfig`, `HubUserConfig` (`password` / `passwordHash`, `role`, `disabled`), `DaemonTokenConfig` (`token` / `tokenHash`, `hostName`, `labels`) |
| Daemon config | `SyncDaemonConfig` (`hub`, `host`, `plugins`, `pluginInstall`, `pluginAllowlist`, `pluginRoot`, `agents`, `redaction`, `limits`, `fsAllowedDirs`), `PluginSpec`, `AgentConfig`, `AgentInstanceConfig` |
| Manifest / sync | `NativeSessionMeta`, `ManifestAgent`, `ManifestRequest`, `ManifestResponse`, `ManifestSessionResult`, `ManifestStatus` (`new \| ok \| skipped \| full \| quota \| error`), `SessionMeta`, `SyncRequest`, `SyncResponse` |
| Canonical data | `CanonicalEntry`, `CanonicalImagePart`, `CanonicalAttachmentPart` |
| Plugin protocol | `PluginCapabilities`, `PluginMetadata`, `PluginInitializeParams`, `PluginInitializeResult`, `PluginInstance`, `SessionChunk`, `DeliverRequest`, `DeliverResult`, `ImportRequest`, `ImportResult`, `ExportNativeRequest`, `ExportNativeResult` |
| Transcript | `TranscriptBlock` (text, thinking, toolCall, toolResult, image, attachment, bash, summary, diff, meta, subagentMarker, unknown), `TranscriptItem` |
| Console view DTOs (202) | `SessionTreeResponse` / `SessionTreeProjectNode` / `SessionTreeSessionNode`, `SessionSummaryLike`, `VirtualFileNode`, `SessionFilesResponse`, `FileContentResponse`, `SubagentSummary`, `SubagentListResponse`, `SubagentTranscriptResponse` |
| FS Bridge (005) | `FS_REQUEST_EVENT`, `FsRequestKind`, `FsRequestState`, `FS_LIMITS`, `FsErrorCode`, `CreateFsRequest`, `FsError`, `DirEntry`, `DirListingResult`, `TextFileContent`, `BinaryFileContent`, `FileContentResult`, `FsResultData`, `FsRequestRecord`, `FsRequestEvent`, `FsResultPayload` |
| Model info (006) | `MODEL_INFO_REQUEST_EVENT`, `THINKING_LEVELS`, `ModelInfoEntry`, `ModelInfoResult`, `ModelInfoErrorCode`, `ModelInfoRequestState`, `ModelInfoRequestRecord`, `ModelInfoRequestEvent`, `ModelInfoResultPayload`, `MODEL_INFO_LIMITS` |
| Delivery (007) | `DeliveryPolicy` (`idle-only \| force`), `DeliverImageUrl`, `DELIVERY_IMAGE_LIMITS`, `DeliveryErrorCode` |
| Sync attachments (004) | `SYNC_ATTACHMENT_LIMITS`, `SyncAttachmentErrorCode` |

## Shared limits (single source)

These constants are imported by the service, the daemon and the tests, so limits cannot drift:

| Constant | Values |
|---|---|
| `FS_LIMITS` | text 1 MiB · binary 10 MB · 2 000 dir entries · request TTL 60 s · result retention 5 min |
| `DELIVERY_IMAGE_LIMITS` | 10 MB per image · 10 images · 32 MB total · mime allowlist (png/jpeg/gif/webp/bmp) |
| `SYNC_ATTACHMENT_LIMITS` | 10 MB per attachment · 10 per message · 100 MB per sync batch · `image/*`, `video/*`, `audio/*`, `application/pdf` |
| `MODEL_INFO_LIMITS` | request TTL 60 s · result retention 5 min · 10 000 open records |

## Conventions

- `CanonicalEntry` is a pi session **v3 entry** (`type`, `id`, `parentId`, `timestamp`, plus type-specific fields).
  Canonical entries never contain the session header; the mirror adds it.
- Timestamps on the wire are ISO 8601 strings inside entries, and **epoch milliseconds** everywhere else
  (`updatedAt`, `lastTimestamp`, TTLs).
- `hubSessionId` = `hs_` + 26 chars of `base64url(sha256(hostId \0 agentId \0 nativeId))`, lowercase.
- Error surfaces use stable string enums, never free-form messages alone.

## Notes

- No runtime code except limit constants and event-name constants; importing this package never pulls in Node APIs.
- `private` is **not** set: the package is published to npm together with `pi-session` and `sync-plugin-sdk`
  (`publishConfig.access: public`, `files: ["dist"]`).
- Changing a field here is a breaking protocol change — bump `PROTOCOL_VERSION` / `PLUGIN_PROTOCOL_VERSION`
  and update `docs/001-协议规范.md` at the same time.
