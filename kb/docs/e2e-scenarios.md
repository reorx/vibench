---
created: 2026-10-03
updated: 2026-12-29
tags:
  - e2e
  - testing
---

# 联调检查的场景

每个场景一行：守什么、在哪个文件、要什么环境。查某个行为有没有场景守着时读；细节以测试代码为准。

## 怎么跑

在 `apps/e2e` 里，前提和日志见 `apps/e2e/AGENTS.md`：

- `pnpm e2e`（`VIBENCH_E2E=1`）：全部场景，包括真实 Agent 的和托管的。`pnpm e2e -t "S12"` 只跑名字里带 S12 的。
- `pnpm test:hosted`（根目录也有）：只跑托管 Web 和隧道的浏览器检查，不要 Agent。只跑一个文件：`pnpm test:hosted test/<文件>`。根目录的 `pnpm test:hosted --changed [<基准>]` 按改动挑文件（基准默认 `HEAD`，含未提交、未跟踪的文件），规则在 `apps/e2e/src/hosted-changes.ts`：只有托管专属的代码挑检查。发布前（`deploy_all.sh`）默认跑全部，可按组跳过，见[部署文档](deployment.md#一次发布全部)。
- Codex 的场景要 `VIBENCH_CODEX_E2E=1`。没有 Claude 额度时加 `VIBENCH_SKIP_CLAUDE_E2E=1`，跳过所有用到 Claude 的场景；这样通过不代表 Claude 的路径通过。
- `pnpm test` 不带这些开关，只跑不用 Agent 的单元测试（`check-transcripts`、Agent 选择、产物、PNG、中继等，看文件名）。
- `test/ui-renders.test.ts` 用无头 Chromium 跑小页面，核对重画计数和原因，随 `pnpm test` 一起跑。拿真实数据查页面用 [ui-bench](ui-bench.md)，单独约时间。
- 全程用 Sonnet 时运行 `VIBENCH_E2E_REPORTER_MODEL=claude-sonnet-5 pnpm e2e`。主场景和托管检查的做事会话都用 Sonnet。这个变量只覆盖 `configureReporter` 的默认模型，S19 仍单独指定 Sonnet 5.5。

「要」一列：Claude、Codex 是真实 Agent；托管是 `pnpm test:hosted` 就能跑；两者都写的要 `pnpm e2e`。

## 真实 Agent 的主场景（`test/m1.e2e.test.ts`）

全部要 Claude，共用一套 Server 和 Dispatcher。约定：普通场景建 Issue 时关验证和 Code Review、初始会话 `default`、不开 plan mode，执行配置固定 Claude / claude-sonnet-5 / high（`Api.createIssue`），需要的场景显式改；harness 的 Reporter 是 Haiku 加直接交 unfinished/none 的短提示词。claude 收到了什么以它自己的会话记录为准。S19–S22 在 `test/support/reporter-scenarios.ts`，由主文件注册。

| 名称 | 守什么 |
|---|---|
| S1 | 第一条消息与 description 逐字相同（首尾空白、空行、中文、特殊字符）。 |
| S2 | plan mode 启动：消息同 S1，权限模式 `plan`。 |
| S2a | 额外验收要求只进系统说明；第一条消息和预览仍是 description 原文。 |
| 补充 1 | 回合结束后追加消息，按返回的条目 ID 等时间线确认送达，在同一个 claude 会话里回答。 |
| 补充 2 | 回合进行中打断：`interrupted`，工具调用 `unfinished`，Issue 不出错。用 `sleep 20`，不用 `sleep 30`（Claude Code 会拒绝）。 |
| 补充 3 | 空闲时打断立即成功，下一回合照常 `completed`。 |
| 补充 6 | 工具运行中追加消息，按条目 ID 确认送达。同一回合回应，`queued_command` 只计一次，`check-transcripts` 另列中途收到的。 |
| S13（SIGTERM） | 等提问时 Dispatcher 正常退出：提问带 `detached` 不作废，重启后会话 `paused`、不起 claude；回答带着恢复同一个 claude 会话，消息 `origin: question_answer`、全文等于模板。 |
| S13（SIGKILL） | 空闲时 Dispatcher 被杀：claude 不残留，副本报告 `lost`，发消息时恢复同一个会话。 |
| S15 | 工作中 Dispatcher 被杀，最后一段事件只在它的磁盘上：重启后序号连续不丢，自动恢复并发 `Continue.`（`auto_resume`），同一会话做完，没人点任何东西。 |
| S14 | 工作中 Server 被杀再起：Dispatcher 重连补齐时间线上已有的 Bash 和后到的提问，无中断或重复条目，原生记录能找到对应的回答。 |
| 补充 5 | 断线 15 秒：断线期间的事件补上，没有重复。 |
| S12 | claude 未登录：启动返回 `agent_not_authenticated`，Issue 仍是草稿、不建会话；恢复登录后同一草稿按原选择和原文启动。 |
| S3（同意） | 提问只答一部分（自填带空白、多选）：工具结果与模板逐字相同；再提交 409 `request_not_pending`。 |
| S3（驳回） | 回答带整体想法：工具结果是出错的、全文等于模板，claude 同一回合回应。 |
| S5 | plan 两版：批注和整体意见发回，claude 改出 V2；执行 V2 停掉规划会话（仍能恢复），新会话 `bypassPermissions`，首条是 V2 全文加规划会话的记录路径。 |
| S16 | plan 待审阅时 Dispatcher 重启：草稿在、会话 `paused`；发回时带批注以 plan mode 恢复（`origin: plan_review`）；执行同 S5。 |
| S24 | plan 待审阅过了空闲时限：Server 停掉进程（场景里把 Server 换成 1 分钟的时限重启一次，做完换回），会话 `paused`、`endReason: stopped`，中断条目带 `pausedBy: idle`、`idleMinutes: 1`，claude 进程没了，plan 和草稿都在；发回批注以 plan mode 恢复同一个 claude 会话，交出 V2。不执行（执行同 S16）。 |
| S17 | Workbench 关注：提问、搁置、回答、回合结束、确认通过、重开、原会话继续。默认跳过，用 `-t 'S17 Workbench'` 跑。 |
| S18 | 主会话忙时新建会话要带 `interrupt`，首条和会话说明逐字相同。旧会话带消息恢复后再次直接追加，按条目 ID 确认送达。主会话不受影响，本轮回报成功。 |
| S19 | 默认 Reporter 找总结、补标题，只用 Read/Grep/Glob/Bash。纯回复等到 `turn_end` 关注后核对没有新 Reporter。另一个项目只交付 ZIP，不触发自动验证。工作会话的 CLI 只读，`issues --json` 的关注和更新时间对照工作时推送的版本，旧写接口 410 `command_retired`。 |
| S20 | 自动验证接力从 done/none 到 needs_user，验证提交带报告文件，只推送一次。待确认时仍持有主分支，另建项目检查整理中追加消息使已启动的 Reporter 作废。 |
| S21 | 关自动验证时自我验证 pass 直接进 In Review。按 `report.turnItemId` 等本轮回报生效，再检查各次提交的独立证据和 mockup 按内容增版。纯回复等到关注后核对无新 Reporter 和提交。 |
| S22 | default → Code Review → 验证 → pass，每轮各一次，序号按整个 Issue 数；改 Issue 配置不动旧会话的快照。 |
| S23 | 附件按字节写到设备；首条消息里占位符换成路径、图片是 image 块、没引用的列在末尾；`vibench issue` 列出附件。 |
| 补充 4 | 密钥错误：Dispatcher 报错退出，只连一次。 |
| 清理 | 结束后临时目录里没有残留进程。 |

## Codex（`test/codex.e2e.test.ts`、`test/codex-stack.e2e.test.ts`）

| 名称 | 守什么 | 要 |
|---|---|---|
| C1 | Codex 提问、自填原文、plan 两版；V1 待审阅时重启，发回带批注恢复原 thread；新 thread 执行指定版本；同 Issue 改由 Claude 执行 | Codex、Claude |
| C2 | 工作中强杀 Dispatcher，原 thread 自动继续；强杀 Server，补齐的时间线条目只出现一次 | Codex |
| C3 | 提问中强杀 Dispatcher，回答 detached 提问恢复同一个 thread | Codex |
| C4 | Claude 规划的指定版本逐字交给 Codex 执行 | Claude、Codex |
| C5 | 同 Agent 换 effort 执行，Issue 默认不变 | Codex |
| Codex stack | 隔离 `CODEX_HOME`、预检、草稿显式启动、拒绝改已有快照、记录归档、没有残留 | Codex |

执行类场景都核对：版本原文、`previousSessionId`/`executionSessionId`、规划会话停下仍能恢复、配置快照与原生模型、产物执行前不存在执行后存在。场景描述里不写「等要求再实现」这类话：规划方会把它抄进 plan，执行方就照着不写。

## `pnpm stack` 本身

| 文件 | 守什么 | 要 |
|---|---|---|
| `test/stack.e2e.test.ts` | `up` 与拒绝重复启动、CLI 编译到临时目录并由 Server 发出、`new-repo`/`new-dir`、Dispatcher 停启、`server`/`tunnel pause`、`server kill`/`start`、`check-transcripts`、`down` 的清理、进程被杀后守护进程的清理。用自己的状态文件，不碰正在用的环境 | Claude（一个很短的回合） |
| `test/stack-hosted.e2e.test.ts` | `up --hosted` 的 `status`、静态站的 CSP、配对链接、`relay kill`/`start`、`wrong-key`、`encrypted-version`、`down` 没有残留 | `VIBENCH_E2E=1`，不要 Agent |
| `test/stack-herdr.test.ts` | `--herdr-session` 在首次启动和重启时都传给 Dispatcher | 无（`pnpm test`） |
| `test/stack-agent.test.ts` | `agent kill` 拒绝未登记的会话和不匹配的启动时间，不发信号；真实 `ps` 核对通过后只向登记的替身进程组发送 SIGKILL | 无（`pnpm test`） |
| `test/coordinator-bench.test.ts` | 试验台的 HTTP 路径、参数、回执和拒绝原因，`show` 的换会话和故障观测字段，Thread 的分页和尝试记录 | 无（`pnpm test`） |
| `test/dispatcher-selection.test.ts`（KI-105 几条） | 指定 session 时 Dispatcher 按临时 HOME 找到的 socket 就是用户的命名 session（herdr 后起、`XDG_CONFIG_HOME` 也一样）；接管终端的 herdr 包装器恢复本机 HOME；不指定时不接线；删临时目录不动用户的 session 目录 | 无（`pnpm test`） |
| `test/dispatcher-selection.test.ts`（钥匙串两条） | 临时 HOME 里的 `Library/Keychains` 就是用户的，codex 启动的 Chrome 找得到默认钥匙串；删临时目录不动用户的钥匙串 | 无（`pnpm test`） |

## Coordinator 真实 Sonnet 冒烟检查

`pnpm --filter @vibench/e2e coordinator-smoke` 只运行隔离 stack，查八步工作流的 Thread、实际送达的会话输入、块尝试和三个桌面控件。通过条件及报告位置见 [stack 指南](stack.md#coordinator-冒烟检查)。`test/coordinator-smoke.test.ts` 在普通 `pnpm test` 中验证取证和失败收尾逻辑，不启动 Claude。

## 设备隧道与托管 Web（`pnpm test:hosted`）

不要 Agent（推送检查起一个不跑 Agent 的 Dispatcher）。每个测试一套独立的中转和 Server；一个文件共用一次托管 Web 构建、一组固定端口和一个浏览器，每个测试开自己的 context。中转前面是记录帧、注入故障的代理（`src/tunnel/proxy.ts`）。`tunnel` 的设备端是参考实现 `src/tunnel/device.ts`；`hosted*` 的设备端是真正的托管 Web（`build:hosted`，Playwright 的 Chromium，harness 是 `src/hosted/harness.ts`）。编号是[总 plan](../plans/2026-10-29-hosted-pwa-relay/index.md)「验收标准」的。

| 编号 | 守什么 | 文件 |
|---|---|---|
| 11、14、21 | 通行密钥登录、写、登出到只有通行密钥的登录页；中转的帧里找不到 token、session、user handle、`/api/` | hosted、tunnel |
| 1、11、21 | 没配对过的浏览器从 `#offer=` 链接配对、注册：fragment 立即清掉，token 不出现在请求、帧和控制台 | hosted |
| 12 | `wrong-key`：整页「无法验证…的身份」，公钥不变、不自动重试；错的公钥握手失败 | hosted、tunnel |
| 13 | 重放、篡改、换序、超长的记录：通道关闭、没有业务效果，页面自己开新隧道 | hosted、tunnel |
| 13a | 真实中转同时传 3 个 4 MiB 文件，测试主机暂停 5 秒再恢复，三份都传完，通道不断 | tunnel |
| 14 | 隧道里碰不到 Dispatcher、Agent、CLI 接口和密码登录，伪造头没用；本机入口带伪造的 ingress 头仍是本机入口：密码照常，通行密钥接口 403 `tunnel_required`（配对 spec 的 3） | tunnel |
| 16、W1 | Mac 版本旧时可复制升级命令，升级后自动连上，不刷新。Mac 先升级时提示网页还没有这个版本，不刷新。中转明文谎报版本不起作用，版本不同不派发业务帧 | hosted、tunnel |
| 17 | `drop-response`：写只执行一次，页面「结果未确认」后读到结果 | hosted、tunnel |
| 18 | 匿名连接超限、控制帧洪泛、持续的 `host_busy`：只关掉滥用的那条，已登录页面和主机的控制连接不受影响（参考设备上的同一检查已删，洪泛另由 Server 的 `tunnel-data.test.ts` 守着） | hosted |
| 10、19 | 中转被杀、主机 off、中转不在时起 Server、`quota`：页面说明原因并自己恢复，本机入口一直可用 | hosted、tunnel |
| 推送 | 设备上线不刷新就显示；断线期间的推送重连后补拉 | hosted |
| 推送换订阅 | Issue 页在两条会话之间换五次：推送连接始终一条（页面的流量记录里只有一个 `ready`，换订阅的 `PUT /api/stream/:streamId/sessions` 都成功），新选中会话的条目实时出现；设备那一段断开再接回，断开期间的条目补上、之后的照常实时出现。`src/hosted/session-seed.ts` 启动同一 Issue 下两条能收输入的设备会话，Codex app-server 用本地替身，每条测试消息都经真实接口并等设备确认送达（[换订阅](../plans/2026-12-07-runtime-layering/stream-subscriptions.md)） | hosted |
| 连接提示 | 切到后台超过 10 秒再回来：换了新握手，任何时刻都没有「连接提示」。中转不在、主机 off 时提示先出现，恢复后换成「已重新连接」再撤掉 | hosted |
| 登出 | 一个标签页登出，另一个回登录页；主机收到完整 204 后关通道 | hosted、tunnel |

### 托管直连（`test/hosted-direct.test.ts`）

用真实的中转、Server 直连监听器和 Chromium 通行密钥。直连地址使用回环端口，不启用 Tailscale。编号来自[托管直连设计](../plans/2026-12-04-hosted-direct-connect/direct-connection.md)的「托管 Web 端到端」。

| 编号 | 守什么 |
|---|---|
| ① | 新配对登录后自动走直连。首页菜单的「连接方式」显示主机名和「直连」，连接页的推送通道显示「已连接」，期间没有连接浮层，换过去后中转上没有新增设备连接。 |
| ② | 主机关闭直连后，页面说明连不上的原因。点「改用中转」才恢复。主机重新开启后，打开连接页就能切回直连，页面无需重新加载。 |
| ③ | 主机没有提供直连地址时，浏览器没有发起直连，连接页禁用「直连」。 |
| ④ | 两个标签页同步切换。延后其中一页的新握手响应，连接页显示「正在切换」，旧隧道继续用到新隧道就绪。 |
| ⑤ | 缩短主机的匿名直连时限。登出后停在登录页，收到 4408 关闭，页面没有连接提示，也不重连。再点通行密钥还能登录。 |

### 配对与登录（`test/hosted-pairing.test.ts`）

编号是[配对 spec](../plans/2026-10-29-hosted-pwa-relay/pairing-login.md)验收标准的。托管文件放宽了中转对同一地址的设备连接速率（`DEVICE_RATE_RAISED`），同时匿名 2 条照默认，每项都在这个数以内。

| 编号 | 守什么 |
|---|---|
| 1、2 | 两个标签页停在同一链接：先配好的留下，另一个跟上，主机上只有一把钥匙；再打开新链接，配对和登录不变，链接没用掉 |
| 2 | 清过网站数据：用过的链接找到主机，用已有的钥匙直接登录 |
| 2 | 别的主机的钥匙（两台主机同一个 RP）：提示换一把，不让浏览器忘掉它 |
| 4 | 删钥匙：它的登录的通道和推送流由主机关闭，页面回登录页；别的登录不受影响 |
| 4 | 页面开着时钥匙被删：再登录被拒，让系统忘掉这把钥匙，可以重新配对 |
| 5 | 「断开这台主机」：所有标签页忘掉配对、登录、草稿 |

其余情形由便宜的测试守着：取消、用不了的链接、注册回包丢失、选项之后断隧道或 Server 重启在 `apps/web/test/pairing-flow.test.ts`，页面上的文字和按钮在 `apps/web/test/pair-page.test.tsx`，退出、改密码、到期时关哪些通道在 `apps/server/test/revocation.test.ts`，主机不在线或两个标签页同时断开在 `apps/web/test/tunnel-disconnect.test.ts`。

### 推送（`test/hosted-push.test.ts`、`test/hosted-push.e2e.test.ts`）

Server 经 `src/hosted/push-hook.ts` 把推送交给假推送服务，再经 CDP 交给构建出的 `sw.js`；点击是合成的 `notificationclick`。证明主机发什么、SW 和页面怎么处理，不证明推送服务送达。编号是[推送 spec](../plans/2026-10-29-hosted-pwa-relay/hosted-push.md)的。

| 编号 | 守什么 |
|---|---|
| 1、6 | 托管订阅绑定当前主机和钥匙，正文伪造无效；信封固定（三个键、TTL、urgency、不超过 3000 字节） |
| 3、4 | 只有当前主机的通知带内容；别的主机、别的版本、坏载荷只给通用的一句 |
| 3 | 点击：有窗口就去 Issue；没有窗口打开 `/notification` 入口，经隧道和登录到 Issue；别的主机的入口回首页 |
| 3 | 多标签：配对变过之后的旧入口、旧 worker 消息不跟；断开后主机删订阅、浏览器退订 |
| 1 | 删钥匙就删订阅，挂着的重试不再发 |
| 2 | 登出照常收；主机离开中转删托管订阅、留本机的；Server 没有的订阅打开账号页时退订；退订失败留清理标记 |
| 1、3 | `hosted-push.e2e`（Claude 加托管）：真实回合结束，托管和本机订阅各一条信封、topic 不同，SW 显示，点击到 Issue |

### 安全审阅的修复（`test/hosted-security.test.ts`）

条目是[安全审阅](../reviews/2026-11-02-hosted-relay-security-review.md)的。

| 条目 | 守什么 |
|---|---|
| 第 5 条 | 主机在线时登出两边都没了，另一个标签页跟着走；主机不在线时本地登出并说明 Mac 没收到，回来后自己重读登录方式 |
| 第 13 条 | 命令行离线改密码后，开着的推送流在一次复查内被关（产品 15 秒，测试经 `server-timing-hook` 改成 1 秒） |
| 第 3 条 | 正文上限：匿名 64 KiB、登录后 16 MiB，超了 413 |
| B-O1 | 补验窗口过了：账号页弹「用通行密钥确认」，取消就留着，验证后原请求再发 |
| C-O4 | `wrong-key` 页上「用原来的公钥再试一次」开新连接，「断开并重新配对」先确认 |

### 页面沙箱（`test/hosted-sandbox.test.ts`）

[设计稿 plan](../plans/2026-11-10-design-session-artifact-pages.md) C 期。HTML 附件经隧道读进来，在沙箱站点的 `sandbox="allow-scripts"` 框里运行；Chromium 1280 宽、WebKit 390 宽各一遍。Chromium 还检查 Service Worker 接管后能用 `replaceState` 切换 hash。另起一个「外面」的站点，主机由 `src/hosted/request-log-hook.ts` 记请求：证据是收端的记录，不是页面自己说失败。

| 页面 | 守什么 |
|---|---|
| `design.html` | 页面片段能跑脚本、加载 cdnjs 和 Google Fonts（由检查代答，不走外网），`origin` 是 `null`，没有 CSP 报错 |
| `evil.html` | 读父页面和存储、各种网络请求、导航顶层、开窗口都失败；外面和主机都没收到它的请求；伪造的消息不改查看器的状态 |
| `refresh.html` | meta refresh 到外面不生效 |
| `back.html` | `history.back()` 不动 app 的地址（只在 Chromium 断言；WebKit 会退，已接受） |

不检查 WebRTC；WebKit 的 preconnect 能和外站建连接而不发 HTTP 请求（SEC-C01）。

同一个文件的第二组是 plan 里的内嵌预览（[内嵌预览](../plans/2026-11-14-plan-artifact-links/inline-preview.md)）：另一个 Issue 的 `embedded.html` 由 `src/hosted/plan-seed.ts` 改成产物、配一版引用它的 plan，在审阅页上看。Chromium 1280 宽是缩放框，WebKit 390 宽带触摸屏是缩略图。

| 页面 | 守什么 |
|---|---|
| `embedded.html` | 预览框在引用它的列表项里；发给壳的是 `embedDocument` 的结果（页面自带的 CSP meta 去掉了、带量尺寸的脚本）；脚本照常运行（不加载 CDN，CDN 由 `design.html` 覆盖，同一个壳、同一份 CSP）；尺寸经壳回来，框从 800 长到页面的高度；放大查看打开的查看器里没有量尺寸的脚本 |

### 原址产物经真实中转（`test/hosted-artifacts.e2e.test.ts`，Claude 加托管）

| 名称 | 守什么 |
|---|---|
| D1、D3 | 参考设备经中转全速下载 12 MiB，完整、哈希一致；Range 卡在隧道队列预算的边界也完整；中转限速而不断 |
| 产物 | 从托管页「产物」区的指定批次打开文件，避开「待你处理」里同一批次。图片预览完整，PDF 只给下载、没有 iframe，12 MiB 经 service worker 下载一致 |
| 流失败 | 下载途中源文件消失：只有这个流 `internal_error`，通道照常 |

## 没有自动化的

- 配对：链接过期、验签和登记途中的并发由 Server 测试守着；WebKit 没有虚拟验证器；iPhone 的安装、Face ID、iCloud 同步留给用户。
- 推送：真实推送服务的送达和时延、真实的系统通知点击、iOS 的权限提示。
- Dispatcher 正常退出时 Server 也不在：只在 stack 里手动编排过，见 Claude 补验（私有归档 2026-10-12-ki144-claude-followup.md）。
