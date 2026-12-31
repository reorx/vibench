---
created: 2026-10-16
updated: 2026-12-18
tags:
  - claude
  - proxy
  - safety
---

# Claude 安全调用

写给配置 Dispatcher 和排查暂停的人：Claude 的流量如何指定代理，什么时候停机，如何恢复。

## 指定代理

修改代理前先确认目标机器的出站要求。维护者本机的核对步骤见 `kb/confidential/operations-guide.md`，公开快照不含这份指南。

Dispatcher 配置 `claude_proxy`：HTTP(S) 代理地址，或 `none`（直连）；环境变量 `VIBENCH_CLAUDE_PROXY` 优先。**不配置就是 `none`，Claude 直连**（2026-11-14 起；之前缺省是 `http://127.0.0.1:7897`）。需要代理的机器必须显式写上：dev 在 `~/.vibench.dev/dispatcher.toml`，live 用 `vibench config set dispatcher.claude_proxy <代理地址>` 管理（写入 `dispatcher.toml` 的 `claude_proxy`）。换机器后应确认代理端口。空值和非法 URL 会让配置加载失败。

配置文件默认是 `<Vibench 根目录>/dispatcher.toml`：dev 是 `~/.vibench.dev/dispatcher.toml`；2026-11-13 之前配对、还没重跑安装命令的子设备仍是 `~/.config/vibench/dispatcher.toml`，见[多设备](multi-device.md)。

缺省值只在 `config.ts` 的 `loadConfig` 里出现一次（`Config.claudeProxy` 必填，设备身份、hello、设备检查都读它，不再各自兜底；`SdkDriver` 构造函数的默认值同样是 `none`，只给测试用）。设备页显示的是 Dispatcher 实际用的值，`none` 显示「不走代理」，设备检查对它不要求代理连通。安装版主机的 `vibench setup` 在 `dispatcher.toml` 没有这个键时会问（直接回车写 `none`），所以主机的选择总写在文件里；子设备的安装命令（`pair`、`service install`）不写这个键，需要代理就自己加（[多设备](multi-device.md)）。真实 claude 的测试和探测脚本不依赖缺省值：用外层的 `VIBENCH_CLAUDE_PROXY`，没有就读 dev 配置里的 `claude_proxy`（`apps/dispatcher/test/support/claude-proxy.ts`，e2e 和 `pnpm stack` 用 `apps/e2e/src/claude-proxy.ts`），都没有就直连。

Claude Code 支持 HTTP 和 HTTPS 代理，不原生支持 SOCKS5。混合端口同时接受 HTTP/SOCKS 时用它的 HTTP 入口；只有 SOCKS 入口时需先提供 HTTP 转接，不能把 socks5 URL 填入配置。[Claude 官方网络配置](https://code.claude.com/docs/en/network-config)

代理通过 Agent SDK 的 `options.env` 传入，并在 CLI settings 的 env 层固定；HTTP_PROXY、HTTPS_PROXY 及小写变体保持一致，NO_PROXY 和 ALL_PROXY 的大小写变体清空，避免继承值绕过。启动、恢复、能力探测、版本查询和更新（`claude update`，以及向 `downloads.claude.ai` 问最新版本的 curl）共用同一配置。`none` 时所有上述代理变量均设为空串，避免继承代理；同样覆盖 CLI settings 的 env。代理连接失败时由 Claude 报错，不由 Dispatcher 切换直连。代理凭据不写入启动参数日志。

**带 MCP 服务的会话**（协议 v23 的 `mcpServers`）是唯一的例外：NO_PROXY（大小写两个）不清空，而是正好放这条会话的 MCP 服务的主机（去掉端口，逗号连起来），否则 claude 会把到本机 MCP 服务的请求也发给代理，连不上（[Claude 行为](claude-code-behavior.md) N5）。三处都放：SDK 的 `options.env`、CLI settings 的 env 层（漏了它，claude 会用空值把进程环境的盖掉）、自己 `spawn` 时的进程环境；能力探测和版本查询不放。主机只能是回环（`127.0.0.1`、`::1`、`localhost`）或 Dispatcher 连 Server 用的主机（`server_url` 的），别的 Dispatcher 拒绝启动会话：在代理上开口子开给谁，不由 Server 说了算。别的会话的 NO_PROXY 照旧清空。实测（2026-12-01，代理前面套了只记录去向的中继）：MCP 请求直连，模型的请求照旧只经代理。协议 v28 起，Dispatcher 交给 Agent 的是 MCP 中继在 `127.0.0.1` 上的地址（`dispatcher-internals.md`「MCP 中继」），所以这类会话的 NO_PROXY 只有 `127.0.0.1`；主机检查仍然对 Server 给的原地址做。中继只转 Server 的 MCP 请求，不碰模型的流量，代理和暂停都不经过它。中继到 Server 的请求用 Dispatcher 进程自己的环境：那里带着 `HTTP_PROXY` 时会经过那个代理（Dispatcher 别的 HTTP 请求也是这样；live 的 launchd 环境里没有这些变量），判断 Server 在不在用不经代理的 TCP 探测。

**别的流量借用它**：检查和下载 Vibench 自己的更新时，直连、`server.push_proxy` 和系统设置里的代理都不通，才借用 `dispatcher.toml` 的 `claude_proxy`（[方案](../plans/2026-12-24-update-proxy/index.md)）。Linux 和 Intel Mac 设备自己升级时，只有直连 GitHub 失败且在设备页允许过，才会借用该设备的代理下载程序。许可按设备保存，随时可以取消，见[自动升级](multi-device.md#自动升级)。Claude 自己的流量不变。设成 `none` 就不借。

这不是系统防火墙：不遵守环境变量的工具、第三方子进程或其他应用不由此强制约束；代理自身的分流和出口仍由代理软件管理。

安装版 live 停服务时，launchd 把信号交给 `vibench service-run dispatcher`，值守进程只转发给 Dispatcher；各个 Claude 进程组由 Dispatcher 登记并结束。dev 的 process-compose 则使用 `shutdown.parent_only: true`。

### Server 到 Anthropic

Claude API 凭证的连接测试由 Server 请求 `https://api.anthropic.com/v1/messages`。代理按 `VIBENCH_ANTHROPIC_PROXY`、`VIBENCH_PUSH_PROXY` 的顺序取首个配置，两项皆为空时直连。安装版的 `server.push_proxy` 提供回退项。走查或部署前须核对 Server 的出站代理。代理在连接测试时初始化。代理故障（含认证字段无法解码）返回网络错误，Server 可以照常启动。与 Web Push 一样，配置用户名或密码任一项就发送 Basic 认证，认证头只随代理的 CONNECT 发送。请求禁止跳转，上游原文和代理凭据不会进入响应或日志。

这条请求用 `node:https` 加 `https-proxy-agent`（`domain/anthropic-http.ts`），**不要换成 `fetch`**：Bun 忽略 `undici` 的 `dispatcher`；Bun 自己的 `fetch` 即使显式给了 `proxy`，环境里的 `NO_PROXY` 命中目标时也会直连（1.4.2 实测）。两种写法都会让 Key 绕过代理发给 Anthropic。代理的认证绝不能放进请求本身的头，那样它会经隧道发给 Anthropic。代理对 `CONNECT` 回的任何非 200 都按网络错误处理，它的内容不当成上游的回复。

## Dispatcher 的认证覆盖与临时凭证

缺省和显式订阅共用一套配置。Dispatcher 在启动 Claude 前移除 `auth.ts` 所列的认证、上游及云 Provider 环境变量，再通过 CLI flag settings 的空值覆盖用户、项目和本地设置中的同名变量。`apiKeyHelper` 设为空字符串，覆盖下层的 helper。API 模式使用相同覆盖，并为本次启动设置自己的 helper。两种模式保留 `CLAUDE_CONFIG_DIR`、常规 Claude 设置及 Dispatcher 的代理规则。托管策略还可能影响原生凭证选择，应以 Claude 报告的来源核对。[Claude 认证优先级](https://code.claude.com/docs/en/authentication#authentication-precedence)

API Key 写入 `<state_dir>/claude-auth/launch-XXXXXX/key`，文件权限 0600，目录权限 0700。每次启动、恢复和能力探测各用一个目录。CLI 参数的 helper 只含引用规范化绝对路径的 `/bin/cat` 命令，实际 Key 从该文件读取。进程退出、启动失败、取消探测会清理各自的文件，探测回答时就清理，不等它的进程退出，打断当前回合会保留活着的会话所需的文件。Dispatcher 被强杀时可能留下文件，下次启动先清理自己登记的孤儿进程，再回收残留的凭证目录，之后才连 Server。

启动回收失败时，Dispatcher 记录诊断并照常联机。API 模式的启动、恢复和能力探测会明确返回 `capability_unavailable`，直到下次启动成功回收。订阅与 Codex 可以继续工作。停机遇到会话凭证清理错误时，Dispatcher 等其他会话停止并上报，再等待结束事件的确认，最后以错误退出。

会话中的 Bash 和 Claude 同属一个系统用户，主动读取文件或重跑 helper 仍能取得 Key。普通进程环境和参数中没有 Key，参数可见 helper 路径。API 模式不保留 SDK 子进程的原始 stderr，避免分块输出泄漏。Dispatcher 转发事件和探测结果或记录错误前，过滤内容里的 Key 明文及 JSON 转义。SDK 的已知结构字段、固定枚举和关联 ID 即使与短 Key 重叠也用于正常解析。工具消息和权限回调保留提问、plan 审批、工具摘要及文件归因所用的固定工具名与参数字段。自由内容、未知工具名和自定义字段照常过滤。解析失败及握手前的帧只记诊断元数据。Claude 在自己目录写的原生记录和工具主动转换后的值超出 Dispatcher 的出口过滤范围。

### 设备上的会话怎么拿 Claude API 凭证

Coordinator 的会话（`as_` 开头）跑在设备上（第 5 期起），但用 Claude API 凭证的会话，Key 仍然只在 Server 上，不落设备的盘。流程（`kb/plans/2026-12-07-runtime-layering/sessions-on-device.md` D19、D28）：

- **按会话要，设备只在一条会话马上要启动时才要**：设备发 `sessions.claude_api.request`（带会话 ID），在跑的会话送输入、停止都不会去要。要不到（没配 Key、连接不受保护）就按启动失败走，和以前一样。
- **Server 核对了才给**：Server 用自己记的归属（`as_replica_sync`，设备推来的行盖不到）核对：这条会话是 Server 开在发请求的这台设备上、用的是 API 凭证、没被记成丢了或死了，再按**自己记的用户**取 Key。不过就回 `not_allowed`、不带 Key，日志写一行设备和会话 ID。所以一台连着的设备（或被攻破的子设备）不能靠报一个用户 ID 拿到别人的 Key，也不能靠改自己推上来的会话行让 Server 多给。
- **只走受保护的连接**：网关发带 Key 的 `sessions.claude_api` 之前再核对一次（`connection.protectedClaudeApi`），不受保护就不发，回不带 Key 的 `claude_api_transport_unprotected` 并记一条 `security:` 警告。这种帧不进日志：Server 的网关是发送方，`sendClaudeApiKey` 不记帧；Dispatcher 收到畸形的下行帧时，`onInvalid` 认顶层的 `claudeAuth.apiKey`，只记 kind 和遮过的 `requestId`。
- **设备上只放内存、用完即丢**：拿到的 Key 放内存，这次启动取走即删；30 秒没取走、会话不再等启动、连接断了，都丢。上一次启动的凭证目录没回收成功（`claudeAuthReapFailed`）时，带 Key 的本地启动回 `capability_unavailable`。

## 暂停与恢复

Dispatcher 遵循停机文件 `~/.halt.claude` 的 v1 约定：只有 lstat 返回 ENOENT 才放行；空文件、目录、断链、权限或 I/O 错误均暂停。原因原文仅作展示。读取只接受普通文件且不跟随链接，异常或超过 1 MiB 显示“无法读取”，但仍暂停。

启动进程、发起 SDK query、发送输入及回答前重新检查；运行时每秒轮询，Home 目录监听用于提前发现变化。停止意图先落盘，然后关闭 SDK 会话并对拥有的整个进程组发送 SIGTERM；3 秒后仍存在则 SIGKILL，再等待确认。初始化中的会话、idle 会话、探测进程和正在运行的 `claude update` 也在范围内。仅发送 interrupt 或模拟 Ctrl+C 会留下进程、遥测与 MCP 活动，因此不能作为最终停止动作。

Server 显示“正在停止 Claude”或“Claude 已暂停”，离线显示最后已知状态。Codex、阅读和草稿编辑继续可用。停止失败保持阻断并显示诊断。

Dispatcher 不修改暂停文件。写入方解除文件后，Server 解除调用门禁；受影响会话、提问和 Plan 等待用户手动恢复，不自动 Continue 或重发。Coordinator 的会话（`@vibench/sessions`，`as_` 开头）不一样：暂停只是门，停的时候在工作、开了自动送话的会话，解除之后自己回来接着做，排着的输入照常送出，不等人手动恢复（`kb/plans/coordinator/sessions-recovery.md`「Claude 被暂停」）。第 5 期起这些在设备上做：Dispatcher 自己看 `ClaudeGuard`，暂停时先在设备库的 `as_runs` 把这些会话的进程标成 `halted`（停止意图先落盘）再结束进程，所以暂停途中 Dispatcher 崩溃，重启后补报的结束是 `halted` 不是 `lost`，门没开（文件还在）之前不会启动；`~/.halt.claude` 文件本身跨重启。Server 不在线时暂停和解除照常（门在设备上，不看 Server）。Server 只在保护快照变化时作废 Claude 的能力目录和在途探测，正在预检的启动、恢复因此失败；Dispatcher 每次连上后重发的同一份快照不算变化，Dispatcher 重启后的自动恢复照常进行。进行中的工具可能已经产生副作用，恢复前可检查其输出。

## 开发入口

- Dispatcher 的代理、文件门禁、进程组和凭证覆盖分别在 `apps/dispatcher/src/agents/claude/{proxy,guard,process,auth}.ts`。
- `apps/dispatcher/test/claude-guard.test.ts`：路径类型、停止屏障、代理优先级（含带 MCP 的会话三处的 NO_PROXY）与进程组。
- `apps/dispatcher/test/session-manager.test.ts`「MCP 服务的主机（v23）」：不是回环也不是 Server 的主机时拒绝启动。
- `apps/server/test/claude-halt.test.ts`：调用阻断、手动恢复、Codex 隔离及待答请求。
- `apps/server/test/anthropic-proxy.test.ts`：Server 的连接测试经代理（假代理加假上游；含 `NO_PROXY`、代理认证、拒绝跳转和中止）。在 `bun test` 下跑时要断掉外网：实现一旦绕过代理就会真的连 Anthropic。
- `packages/sessions/test/proxy-credentials.test.ts`：凭证按会话要、Server 核对（另一台设备来要、要不存在的、要用订阅的、要被记成丢了的，都得到 `not_allowed`；设备改自己推上来的行不影响给不给）；`test/device-sync.test.ts` 里的凭证表（取走即删、30 秒、断线）；`apps/server/test/device-sessions.test.ts`（网关的出口检查）。
- `packages/sessions/test/halt.test.ts`：Coordinator 的会话，暂停期间不发启动和输入、解除后自己回来，和旧模块有意不同。
- `apps/server/test/restart.test.ts`「恢复的预检途中收到 claude.guard」、`agent-directory.test.ts`：重发的快照不打断自动恢复，新快照作废 Claude 探测而不影响 Codex。
- [Dispatcher 协议](dispatcher-protocol.md)、[Server API](server-api.md)。
