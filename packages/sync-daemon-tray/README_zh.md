[English](./README.md) | 中文

# @pi-agent-hub/sync-daemon-tray

> Tauri v2 系统托盘 / 菜单栏程序（Windows + macOS），负责守护 `@pi-agent-hub/sync-daemon` 并提供配置编辑器。
> 它**不含业务逻辑**：不采集、不解析、不上传，也从不直接连 hub。

```bash
pnpm install && pnpm build                                  # 仅 JS 侧；这里不构建 Rust
node packages/sync-daemon-tray/scripts/assemble-resources.mjs --target win-x64
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:dev      # 需 Rust 与平台 WebView
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:build    # 安装包
```

## 做什么

| 关注点 | 行为 |
|---|---|
| 启动链 | 用内置 Node（`resources/node`）执行 `sync-daemon-starter.js`；starter 负责解析 daemon 入口（环境变量 → 内置 `node_modules` → 全局 npm） |
| 监督 | daemon 崩溃后按指数退避重拉（1 s → 60 s）；连续「启动即退出」超过 5 次后放弃并写日志 |
| 托盘菜单 | 配置（打开窗口）· 暂停/继续同步（停/启 daemon 进程）· 退出（先停 daemon 再退出） |
| 配置界面 | textarea 编辑整份 `~/.pi-agent-hub/sync-daemon.json`；保存前做 JSON 校验，合法才落盘并重启 daemon |
| 开机自启 | 用户级登录项（`tauri-plugin-autostart`） |
| 单实例 | `tauri-plugin-single-instance` —— 重复启动只聚焦已有窗口，不会出现双托盘/双 daemon |
| 状态 | 读取 daemon 进程状态，在窗口里以状态灯展示 |

## Tauri 命令（`ui/app.js` 调用）

| 命令 | 作用 |
|---|---|
| `read_config` | 读取并解析 `~/.pi-agent-hub/sync-daemon.json` |
| `write_config(value)` | 写配置（已做 JSON 校验） |
| `daemon_status` | 当前 daemon 状态 |
| `start_daemon` / `stop_daemon` / `restart_daemon` | 进程级控制 |
| `get_autostart` / `set_autostart(enabled)` | 登录项开关 |

Rust 侧：`src-tauri/src/lib.rs`（菜单只构建一次、之后仅改文案，规避 Windows 右键菜单丢失的问题；
杀进程用进程树方式，避免孙进程变孤儿）。窗口配置使用严格 CSP（`default-src 'self'`），
`ui/` 下是无框架的静态界面。

## 环境变量（调试 / dev 模式）

`tauri dev` 下资源目录里没有内置 Node 与 `node_modules`，需要把托盘指向本仓库：

| 变量 | 含义 |
|---|---|
| `PI_AGENT_HUB_NODE` | Node 可执行文件（默认内置 node，否则系统 `node`） |
| `PI_AGENT_HUB_DAEMON` | 显式指定 daemon 入口（如 `packages/sync-daemon/dist/main.js`） |
| `PI_AGENT_HUB_STARTER` | 显式指定 starter 脚本路径 |

```bash
set PI_AGENT_HUB_NODE=node
set PI_AGENT_HUB_STARTER=D:\pi-workspace\pi-agent-hub\packages\sync-daemon-tray\sync-daemon-starter.js
set PI_AGENT_HUB_DAEMON=D:\pi-workspace\pi-agent-hub\packages\sync-daemon\dist\main.js
pnpm --filter @pi-agent-hub/sync-daemon-tray tauri:dev
```

## 打包

`scripts/assemble-resources.mjs --target <win-x64|darwin-arm64|darwin-x64>`：

1. 下载固定版本 Node 运行时（`v26.13.0`），并用 `SHASUMS256.txt` 校验；
2. 把构建好的 `@pi-agent-hub/*` 运行时包复制到 `src-tauri/resources/node_modules`；
3. 复制 `sync-daemon-starter.js`；
4. 生成 `bundle-manifest.json`（node 版本/哈希、包列表、target、时间戳）。

`src-tauri/tauri.conf.json` 把这些声明为安装包资源。GitHub Actions
（`.github/workflows/sync-daemon-tray.yml`）跑三目标矩阵，产出 NSIS `.exe` 与 `.dmg`。
**不做代码签名与公证**（设计上暂缓）；Windows 需要 WebView2 运行时（Win11 与较新的 Win10 自带）。

## 说明与限制

- Linux / headless 不提供托盘：用 `pm2` 或用户级 systemd 跑 daemon。
- 托盘只负责启停 daemon **进程**；「暂停同步调度」属于 daemon 的能力（控制 API 的 `POST /local/pause`）。
- 根 `pnpm build` 刻意跳过 Rust，因此没有 Cargo 的机器也能构建整个 JS workspace。
