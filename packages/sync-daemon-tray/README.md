[中文](./README_zh.md) | English

# @pi-agent-hub/sync-daemon-tray

> Tauri v2 system-tray / menu-bar app (Windows + macOS) that supervises `@pi-agent-hub/sync-daemon` and provides a
> configuration editor. It contains **no business logic**: it does not collect, parse or upload anything, and it
> never talks to the hub.

```bash
pnpm install && pnpm build                                  # JS side only; Rust is not built here
node packages/sync-daemon-tray/scripts/assemble-resources.mjs --target win-x64
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:dev      # needs Rust + platform WebView
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:build    # installer
```

## What it does

| Concern | Behaviour |
|---|---|
| Launch chain | Spawns `sync-daemon-starter.js` with the bundled Node (`resources/node`); the starter resolves the daemon entry (env → bundled `node_modules` → global npm) |
| Supervision | Restarts a crashed daemon with exponential backoff (1 s → 60 s); gives up once more than 5 consecutive fast failures are seen and writes a log line |
| Tray menu | 配置 (open window) · 暂停/继续同步 (stop / re-start the daemon process) · 退出 (stop daemon, then quit) |
| Config UI | Full `~/.pi-agent-hub/sync-daemon.json` in a textarea; JSON is validated before saving, then the daemon is restarted |
| Autostart | User-level login item (`tauri-plugin-autostart`) |
| Single instance | `tauri-plugin-single-instance` — a second launch focuses the existing window instead of starting a second tray/daemon |
| Status | Reads the daemon process state and surfaces it as a status light in the window |

## Tauri commands (used by `ui/app.js`)

| Command | Purpose |
|---|---|
| `read_config` | Read and parse `~/.pi-agent-hub/sync-daemon.json` |
| `write_config(value)` | Write the config (JSON validated) |
| `daemon_status` | Current daemon state |
| `start_daemon` / `stop_daemon` / `restart_daemon` | Process-level control |
| `get_autostart` / `set_autostart(enabled)` | Login-item toggle |

Rust side: `src-tauri/src/lib.rs` (tray menu built once and only re-labelled, avoiding the Windows context-menu
detach bug; process-tree kill so orphaned grandchildren die too). Window config uses a strict CSP
(`default-src 'self'`) and a plain static UI under `ui/` (no frontend framework).

## Environment variables (debugging / dev mode)

In `tauri dev` the resource directory has no bundled Node or `node_modules`, so point the tray at the repository:

| Variable | Meaning |
|---|---|
| `PI_AGENT_HUB_NODE` | Node executable (default: bundled node, else system `node`) |
| `PI_AGENT_HUB_DAEMON` | Explicit daemon entry file (e.g. `packages/sync-daemon/dist/main.js`) |
| `PI_AGENT_HUB_STARTER` | Explicit starter script path |

```bash
set PI_AGENT_HUB_NODE=node
set PI_AGENT_HUB_STARTER=D:\pi-workspace\pi-agent-hub\packages\sync-daemon-tray\sync-daemon-starter.js
set PI_AGENT_HUB_DAEMON=D:\pi-workspace\pi-agent-hub\packages\sync-daemon\dist\main.js
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:dev
```

## Packaging

`scripts/assemble-resources.mjs --target <win-x64|darwin-arm64|darwin-x64>`:

1. downloads the pinned Node runtime (`v26.13.0`) and verifies it against `SHASUMS256.txt`;
2. copies the built `@pi-agent-hub/*` runtime packages into `src-tauri/resources/node_modules`;
3. copies `sync-daemon-starter.js`;
4. writes `bundle-manifest.json` (node version/hash, packages, target, timestamp).

`src-tauri/tauri.conf.json` maps those into installer resources. GitHub Actions
(`.github/workflows/sync-daemon-tray.yml`) builds the three-target matrix and produces NSIS `.exe` / `.dmg`
artifacts. **Code signing and notarization are not done** (deferred by design), and Windows requires the WebView2
runtime (present on Windows 11 and recent Windows 10).

## Notes and limits

- Linux/headless hosts get no tray: run the daemon under `pm2` or a user-level systemd unit instead.
- The tray only starts/stops the daemon process; pause/resume of *scheduling* is a daemon concern
  (`POST /local/pause` on the daemon control API).
- The root `pnpm build` intentionally skips Rust, so a machine without Cargo can still build the JS workspace.
