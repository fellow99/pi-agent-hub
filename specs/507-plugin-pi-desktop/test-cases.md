# 507-plugin-pi-desktop 测试用例（Test Cases）

> 配套：`specs/507-plugin-pi-desktop/{spec,plan}.md` · 执行记录：`logs/20261211-1/TEST_REPORT.md`

## 1. 单元测试（vitest，`packages/pi-plugin-pi-desktop/src/__tests__/`）

| 用例 | 步骤 | 预期 |
|---|---|---|
| TC-507-U01 配置生成 | `buildDaemonConfig({enabled:true, hubUrl:"http://h:1", hostName:"n", hubToken:"t", server:"http://p:2", agentDir:"C:\\a\\.pi\\agent"})` | hub.url/token、host.name、plugins[0].package=@pi-agent-hub/sync-plugin-pi-web、options.server/agentDir、pluginInstall=false、pluginRoot 绝对路径 |
| TC-507-U02 server 剔除 | 同上但 server=undefined | 生成的 options 不含 server 键（不是 `server: undefined` 序列化残留） |
| TC-507-U03 默认值 | enabled=false → 不生成配置路径 | 返回 undefined / 不写文件 |
| TC-507-U04 退避序列 | 连续触发 N 次崩溃 | 间隔 1000/2000/4000/8000/16000/30000/60000ms 封顶；第 10 次后不再重启，状态 error |
| TC-507-U05 主动停止区分 | stopping=true 时进程退出 | 不触发退避重启 |
| TC-507-U06 密钥脱敏 | 日志文本含 "phk_" | host.log 入口对行内 token 片段打码（仅 id/状态/错误摘要外泄面） |
| TC-507-U07 hostName 回填 | config.hostName 为空且 enabled=true | 回填 os.hostname() 并经 set 写回 |

## 2. 端到端（本机 Docker + plugin-host harness）

前置：`docker compose -f deploy/docker-compose.yml up -d --build`（nginx:12380）；
harness：`logs/20261211-1/e2e/harness.cjs`（require pi-desktop plugin-host dist，inprocess 模式）。

| 用例 | 步骤 | 预期 |
|---|---|---|
| TC-507-E01 安装与设置 | `host.install(localDir)` → `list()` | 插件出现，settings 四字段声明，permissions=[config.own]，mode=inprocess |
| TC-507-E02 密钥落盘 | set config 含 hubToken | `~/.pi-desktop/plugins/pi-agent-hub__pi-plugin-pi-desktop/secrets.json` 有值 0600；config.json 无 token |
| TC-507-E03 关开关 | enabled=true 等待 running → enabled=false | daemon 进程退出；hub 会话不再增长 |
| TC-507-E04 开开关 + 真数据同步 | enabled=true，hubUrl=http://127.0.0.1:12380，hostName=desktop-test，token=phk_change_me；等 45s | hub console/`/api/hub/sessions` 出现 desktop-test 的 pi 会话（来自 ~/.pi/agent/sessions） |
| TC-507-E05 配置变更重启 | running 中 set hubUrl 改端口 → 修正 | 旧 daemon 退出、新 daemon 起来，单实例，无进程堆积 |
| TC-507-E06 崩溃恢复 | `kill -9` daemon | 1s 内 restarting → running（退避生效） |
| TC-507-E07 错误状态 | hubToken 错误 token | hub.status error（401），退避继续，面板可见 detail |
| TC-507-E08 手动重启 | invoke("hub.restart") | daemon 重启，状态 running |
| TC-507-E09 优雅退出 | harness stop | 无残留 daemon 进程 |
| TC-507-E10 日志脱敏 | 全链路跑一轮后 grep 插件日志与 daemon 日志 | 无 hubToken 明文 |

## 3. 真机（Pi Desktop，⬜ 待用户环境执行）

| 用例 | 步骤 | 预期 |
|---|---|---|
| TC-507-M01 设置页 | 设置 → 中枢服务 | 四字段渲染（switch/输入框/密码框），保存生效 |
| TC-507-M02 面板 | 打开「中枢服务」面板标签 | 状态实时刷新（running/error），手动重启可用 |
| TC-507-M03 生命周期 | 退出 Pi Desktop | daemon 无残留（任务管理器确认） |
| TC-507-M04 isolated 模式 | 真机 Pi Desktop（isolated spawn） | daemon 正常拉起（G2 验证点；依赖反向需求 R2 结论） |
