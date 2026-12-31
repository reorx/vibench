---
created: 2026-10-03
updated: 2026-12-30
tags:
  - server
  - web
  - api
---

# Server 的 HTTP 接口与推送

写给开发 Web、写 e2e 检查或者调用 Server 接口的人：Server 提供哪些接口，返回什么，状态怎么变化。Server 与 Dispatcher 之间的协议不在这里，见 `kb/docs/dispatcher-protocol.md`；运行和开发 Server 见 `apps/server/AGENTS.md` 和 `kb/docs/server-internals.md`。

这份文档是接口的依据。响应和推送的 JSON 结构另有一份 TypeScript 定义，在 `packages/http`（`@vibench/http`）：Server 的输出映射（`apps/server/src/domain/views.ts`）和 Web（`apps/web/src/lib/api/types.ts` 转出它，假 Server 也用它）都引用这一份，不再各写各的。它只有类型，不在运行时校验；值的集合对客户端是开放的（要容忍不认识的值）。Web 只和同一 API_VERSION 的 Server 说话，所以 Server 每次都发的字段在这里都是必填的，Web 不为旧 Server 留分支；只有命令行读的 `/agent/v1` 不过版本闸门，那边为旧 Server 留的可选字段注明了原因。Server 的类型检查要求它把字段全部发出、只发已知的值。改了字段，同一次改动里改这里和这个包。Web 的假 Server 的行为（`apps/web/src/storybook/fake-server.ts`）、e2e 的接口类型（`apps/e2e/src/types.ts`）和 e2e 核对 Server 拼的文字的代码（`apps/e2e/src/plan-review.ts`、`apps/e2e/src/detached.ts`）仍然照这份文档手写，不引用 Server 的代码。改了接口或规则，先改这里，再告诉这几处。

Issue 总是带 `attention`、`shelf`、`endedAt`，没有值时为 null。Workbench 列表、活动读取以及结束、重新打开、搁置接口均使用 `packages/http` 的契约。迁移不回填历史关注和活动。

## 约定

Web 接口版本是 `packages/connection/src/version.ts` 的 `API_VERSION`，客户端与 Server 的版本须一致，见下面「Web 接口版本」。

API 86 增加账号的 Claude API 凭证接口和 `claude_api.updated`，设备能力目录的既有 Claude 项标为 `subscription`，会话视图带 Provider 和认证观测字段。

API 87 接入 Claude Provider 的选择和运行。API 88 将 Coordinator 创建、预设和接力默认的 Provider 请求类型收紧为 `subscription`、`api`、`null` 或省略，并将 Issue 和上次选择的五个 Provider 字段声明为必返。这两项类型更新沿用 API 87 的运行时行为。

- Web 接口在 `/api` 下，请求和响应都是 JSON。另有 `GET /healthz`，不需要登录，返回 `{ ok: true }`。
- `/api` 下除版本查询及下文列出的登录方式查询、密码登录和通行密钥登录/注册接口外都需要登录。登录状态保存在 cookie `vibench_session` 里（HttpOnly，SameSite=Lax），浏览器自动携带。开发时让 Vite 把 `/api` 代理到 Server，保持同源。
- 时间是 UTC 的 ISO 8601 字符串。
- **请求正文有上限**（API 5，安全审阅第 3 条）：没登录的请求（登录方式之外只有密码登录、五个通行密钥接口和 `/dispatcher/pair` 读正文）最多 64 KiB，已登录的最多 16 MiB（一条 Dispatcher 帧：写给 Agent 的文字更大也送不到它）。两个入口相同，按块读，声明的 `Content-Length` 超过上限、或读到超过上限的那个字节时就返回 413 `request_too_large`，余下的不再读；整个正文从不先读进内存再判断。实现在 `apps/server/src/http/body.ts`，设备通道另有授信封顶，见「设备隧道」的「资源」。
- **用户写给 claude 的文字不要做任何处理**：description、额外验收要求、消息、回答提问时自己输入的答案和整体想法，都不要裁剪首尾空白。Server 原样保存、原样发送。
- **只有空白的内容被拒绝**：标题、description、额外验收要求、消息、项目名称、回答提问时自己输入的答案和整体想法里一个非空白字符都没有时（空字符串，或者只有空格、换行、制表符、全角空格这类字符），返回 400 `invalid_request`，`message` 写明是哪个字段，例如 `✖ 标题不能为空或只有空白\n  → at title`。零宽字符不算空白。这只是判断，通过的内容照样原样保存、原样发送。可以不填的字段（额外验收要求、项目名称、恢复时的消息）不填就是没有，填了就要有内容；额外验收要求用 `null` 表示没有，空字符串不会被当成 `null`。草稿的 description 也可以先不填（空字符串），填了同样要有内容；启动时必须有，见下面 Issue 一节。预览接口不做这个检查。

### 网页操作耗时（API 215）

登录后 `POST /api/perf/page`，正文为 `PagePerformance` 数组，成功 204。上限 16 KiB，超出 413 `request_too_large`。只认契约里列出的操作、数字和 Server 登记的路由模板，其他行丢弃。地址去掉查询和动态值。错误只计类型和函数名的数字摘要。不开性能记录时也检查登录和大小。

操作行依次是操作名、送出时距开始的毫秒数、总毫秒数、路上、页面、接收、处理、保存、等设备和压缩的毫秒数。Server 用收到时的时间倒推起点。普通已登录请求的 `Server-Timing` 头给出各段时长，如 `handle;dur=1.25, gzip;dur=0.50`，隧道保留它。上传时从开始读正文到收到隧道第一块的等待计入路上，头里的 `handle` 已扣除这段。登录、配对和上报本身没有这个头。网页只向当前主机送，每分钟至多一次、每次至多 5000 字节。见[页面测速](ui-bench.md)。

### 安装版浏览器入口（API 168）

页面、静态资源和所有 `/api/*` 请求在分流和版本检查前先核对 Host。回环监听器只认 `http://localhost:P`、`http://127.0.0.1:P`（P 为实际 Web 端口）及显式配置的 `https://N.localhost`（N 为 `portless.name`）。局域网监听器还认 `http://IP:P`，IP 取 `server.web_bind`。只有匹配这一项的登录和续期 cookie 去掉 `Secure`，原有地址沿用 `server.secure_cookie`。局域网入口仍是本机入口，权限和登录期限相同。域名忽略 ASCII 大小写，默认端口可省略。转发头不授予权限。主端口、子设备、设备通道和开发服务器沿用各自的入口规则。

地址不匹配返回 403，网页为静态中文指引，API（含版本查询、文件和流）为 `{ "error": { "code": "web_host_forbidden", "message": "无法用这个地址访问 Vibench" } }`，带下述两个版本头。拒绝响应均为 `no-store`，HEAD 无正文，不设置或续期 Cookie。已打开的本机页面识别该错误后暂停请求，保留未提交的内容，不自动跳转或重发。

### Web 接口版本

进入业务前先调用匿名 `GET /api/version`，响应固定四字段：

```json
{ "apiVersion": 1, "tunnelVersion": 1, "dispatcherProtocolVersion": 10, "build": "dev" }
```

查询忽略请求版本，始终 `Cache-Control: no-store`，不续期登录。API 与 tunnel 必须同时相等；Dispatcher 版本由协议包读取，build 来自 `VIBENCH_BUILD_ID`（缺省 dev，1–128 个 ASCII 字母、数字、点、下划线、短横线），两者仅供诊断。

其他请求都带 `X-Vibench-Api-Version` 和 `X-Vibench-Tunnel-Version` 两个十进制正安全整数头。原生 EventSource 使用 `/api/stream?apiVersion=1&tunnelVersion=1&sessionId=…`；独立终端流 `/api/herdr/terminal/stream` 同样接受这两个版本 query（GET），无需版本头；浏览器自己打开的文件（`<img src>`、框架、新标签页）的 GET/HEAD 可用相同 query 代替头，只有这四条文件路由本身接受：`/api/issues/:issueId/files/:fileId`、`/api/coordinators/:id/files/:fileId`、`/api/coordinators/:id/artifacts/:key/tree/*`、`/api/coordinators/:id/reply-files/:n`（各自的 `…/state` 不接受），一般 JSON API 不接受 query 替代头；query 只代替版本头，登录照旧看 cookie。重复版本 query、畸形版本或头与 query 冲突均被拒绝。

所有 /api 响应包括错误、404、文件、206、304、416、204 和 HEAD 都携带这两个响应头。版本检查先于登录验证、cookie 续期、正文解析和业务副作用；缺版本返回 428 `version_required`，畸形返回 400 `invalid_version`，有效但不符返回 409 `version_mismatch`。这三种响应均 no-store，永久错误信封为：

```json
{ "error": { "code": "version_mismatch", "message": "页面与主机版本不一致" }, "versions": { "apiVersion": 1, "tunnelVersion": 1, "dispatcherProtocolVersion": 10, "build": "dev" } }
```

没有 detail 或跳转 URL。HEAD 没有正文，客户端从头识别版本并重新查询。唯一健康检查豁免是网络 loopback 的匿名 GET /api/auth/me：没有登录 cookie、没有版本头/query，按真实的回环连接判断，不看任何来源头，保留带版本头的 401 unauthorized；有 cookie 或错误版本不豁免。/healthz、/dispatcher、/agent/v1、/cli 不走此闸门。经设备隧道的请求总带版本头（由帧字段写入），也由可信上下文排除在这个例外之外，见「设备隧道」。

**正在更新**（API 196）：升级后的新版本在确认正常之前不开门，除 `/healthz` 外所有路径（含 `/api/version`、`/agent/v1`、`/mcp`、`/dispatcher`、`/cli`）都答 503 `updating`（「Vibench 正在更新，稍后再试」），no-store，**不带两个版本头**：旧网页见到不同的版本号会当作要刷新，见到不带版本的 5xx 只当 Server 没起来，继续等。请求在进入任何处理之前就被拦下，重发安全。例外是不带登录 cookie 也不带 `Authorization` 的 `GET /api/auth/me`，照常 401（新旧命令行靠它判断浏览器入口起来了）；带着登录 cookie 时不管有没有效都是 503，因为网页收到 401 就去登录页。见 `server-internals.md`「升级还没确认时不开门」。

版本常量与严格解析/比较在 `@vibench/connection/version`，固定信封类型在 `@vibench/http`。改 HTTP/推送/Web Push 类型、请求 schema 或路由契约，增加 API_VERSION，再运行根命令 `pnpm api:contract --record --base HEAD` 追加不可覆盖的指纹历史。路由清单在 `apps/server/src/http/api-contract.ts`，测试同时核对实际 app.ts 中的路由、内联校验和直接响应状态。指纹忽略格式/注释，字段含义和域错误语义由审阅把关。CI 的 --base 应传目标分支 merge-base；不传基准时明确不报告历史保护通过。

Server 测试 helper 默认带正确版本；测试版本缺失要用原生 fetch 明确省略，不能关闭测试环境的闸门。基线之前的旧网页不认识版本错误，首次上线要手动刷新；本机旧页提示与托管 reload 由 Web 的版本闸门处理。

### 主机中转控制连接（第 2 期）

Server 在本机 HTTP listener 启动后后台连接中转；不可达、凭据错误、资格撤销或注册文件损坏均不影响本机 HTTP、健康检查和 Dispatcher。主机凭据独立于业务登录。控制连接每次 `host_ready` 得到中转的 generation（随机字符串），这一代的设备通道只属于它：控制连接断开、`relay off`、`leave`、撤销或被替换时，这一代的全部设备通道立即结束，迟到的 incoming 和 attach 不会复活。

Server CLI 可加入自建或官方中转、开关或放弃资格，运行中经私有 Unix socket 操作。命令、去敏状态字段、持久化和恢复规则见 [部署文档「主机加入中转」](deployment.md#主机加入中转)。CLI `status` 的 `devices` 是当前设备通道数（匿名与已登录合计）。安装版本机网页也可[加入官方中转](#本机网页加入中转)，和 CLI 共用主机命令队列。Web 只读 `GET /api/relay/status` 的精简视图。同一个 socket 还承接生成配对链接（`relay pair-link`）和改密码（`user:set`），见「登录」。

### 设备隧道（第 3 期）

托管 Web 可经中转或主机的直连入口建立设备通道。通道内是 Noise NK（`@vibench/noise`）加密的 tunnel v1 帧（`@vibench/connection/tunnel`，格式与流规则见 `packages/connection/AGENTS.md`）。主机端在 `apps/server/src/relay/`：`data.ts` 处理中转配对，`direct.ts` 接受直连升级，`device-channel.ts` 共用握手、版本发现、发送队列与心跳，`http-tunnel.ts` 是流与 credit，`ingress.ts` 是进入 API 的唯一入口和通道的登录状态，`identity.ts` 是主机的 Noise 静态密钥。

直连开启时，主机在独立回环端口接受 WebSocket 升级。普通 HTTP 请求返回 404。升级要求原始路径恰为 `/` 或 `/vibench/<主机 ID 去掉 rh_ 后的前八位>`、Origin 与托管 Web 的源一致、子协议恰为 `vibench-direct.v1`，并且还有匿名名额。升级后第一条记录发起 Noise NK 握手。主端口、浏览器入口、子设备入口继续使用各自的路由。

**入口**：隧道里的请求只经进程内的 `createTunnelDispatch`（`ingress.ts`）进入同一个 Hono app，可信标记是挂在 Request 对象上的私有上下文，任何 HTTP 头都造不出它，网络 listener 的请求永远是本机入口。原始 path 先校验再构造 URL：只接受可打印 ASCII、以 `/api/` 开头的规范路径；绝对 URL、`//`、反斜线、`#`、控制字符、点段（含编码）、编码的 `/` `\` `%` 与控制字符、畸形百分号一律拒绝，`/api/auth/login` 的任何方法也拒绝。路径部分（不含 query）的百分号编码必须规范（安全审阅第 14 条）：编码的非保留字符（字母、数字和 `-._~`，例如 `/api/%73tream`、`/api/auth/%6dethods`）会成为同一路由的第二种写法，解不出 UTF-8 的字节（例如 `%ff`）不指向任何路由，两者都拒绝；`encodeURIComponent` 会编码的字符（`%C3%A9`、`%20`、`%40` 等）照常接受，query 里的编码不受限。「每条通道 SSE 最多 2 个」按解码后的路由判断（`ingress.ts` 的 `tunnelRoute`）。被拒的请求得到传输错误 `route_not_allowed`，不是 HTTP 响应。请求头只转 `content-type`、`accept`、`range`、`if-range` 和 `vibench_session`、`vibench_preauth_login`、`vibench_preauth_register` 三个 cookie（多条 cookie 头合成一条）；`origin` 由 Server 配置的 `VIBENCH_WEB_ORIGIN` 设定，两个版本头由帧字段写入（与 path 里的版本 query 冲突仍 400）。内层请求带 `content-encoding` 或业务接口的响应是 3xx（304 除外）、带 `content-encoding`，都按传输错误拒绝。响应只转 `content-type`、`content-length`、`content-disposition`、`content-range`、`accept-ranges`、`etag`、`last-modified`、`cache-control`、`retry-after`、两个版本头和每条独立的 `Set-Cookie`。

**登录**：`/api/auth/methods` 报 `tunnel`，密码登录 403（路由层本来就拒）。匿名只能访问 `GET /api/version`、`GET /api/auth/methods` 和五个通行密钥登录/注册接口；其余接口要求 cookie 对应的登录是为当前 RP 和主机 ID 添加的通行密钥建的，密码登录或旧主机身份的 cookie 当作未登录（401，不续期、不删过期行）。反过来，本机入口只认密码登录的 cookie，通行密钥登录的 cookie 在那里同样当作未登录（API 6，见「登录」）。一条通道一生只绑定一个登录：第一次成功的通行密钥登录、注册或带有效通行密钥 cookie 的请求绑定它，并向中转报 `device_state authenticated`；之后别的登录的 cookie 返回 401，在已绑定的通道上再登录或注册，在验签之前就返回 401 `unauthorized`（「请重新连接后登录」），不消耗挑战和链接、不新建登录。`POST /api/auth/logout` 照常返回完整的 204，同时结束这条通道的其他流；之后由设备关闭通道，设备不关则主机 5 秒后关闭，再登录要新建通道。版本发现不一致时同样不发任何业务帧、等设备离开，5 秒后或设备再发任何记录时关闭。主机从不在刚写完最后几条记录时立即断开，因为中转关闭配对时会丢掉还没转发的记录。主机的已登录通道满 16 条时，新登录同样在验签前被拒。

**隧道压缩**：托管 Web 支持 `DecompressionStream` 时在 GET 帧里声明 `accept-encoding: gzip`，Server 在隧道入口消费这个头，不转给业务接口。只有 `ingress.ts` 逐条列出的 Coordinator、会话、Issue、项目和 Deck 读取，在 200、`application/json`、正文至少 1024 字节且没有 `content-disposition` 时才压缩。新路由默认关闭，登录、凭据、配对、命令行授权、文件和推送不压缩。Server 过滤业务响应头后、加密前压缩，添加 `content-encoding: gzip` 并去掉 `content-length`。流量和授信按压缩后的正文计算。Web 去掉编码头，流式解压后交给调用方。未声明的页面和本机 HTTP 入口不受影响。

**推送**：本机和隧道的 `GET /api/stream` 都登记在 `StreamRegistry`（按登录关闭，撤销规则见「登录」的「撤销」）；第一条是 ready，之后才订阅总线。每条连接的待发事件最多 1 MiB，读得慢的连接超出就被关闭并退订，由客户端重连补拉。隧道里的 SSE 另外从该隧道的 4 MiB 总预算里占 1 MiB。

**资源**：中转与直连各自最多 16 条匿名通道、16 条已登录通道，满了拒绝新来的，不挤掉已有的。握手不单设名额：配对后 3 秒内收不到设备的第一条握手消息就关闭通道。拒绝新设备的 `reject` 每秒最多 10 条、突发 20，超出的不回，由中转的 attach 期限（10 秒）结束那个配对，这样设备洪泛花不掉中转给主机 control 的额度。看不懂的中转消息只断开重连，不再像中转明确拒绝那样停止自动连接（`lastError` 为 `unexpected_relay_message`）。每条通道最多 16 个并发请求（其中 SSE 2 个），收发队列合计 4 MiB（64 KiB 留给控制帧），WS 缓冲高/低水位 512/128 KiB，控制帧每秒 100 个、突发 200 个，队列 30 秒无进展关闭通道。响应正文先按 32 KiB 切开再占队列预算（设备上的产物文件按 4 MiB 读，任意大小都能经隧道下载）；队列没有空间时流暂停，等已排队的记录送出后继续，不算失败。某条流的帧放不进队列或无法成帧时只结束这条流（传输错误 `internal_error`），Server 日志记一条 `tunnel stream failed`（只有连接 id、流 id、帧种类和固定的原因码）；只有连控制帧都放不进时才关闭整条通道。

**上传窗口**：主机读请求正文时，未用授信低于 128 KiB 就补到 256 KiB。累计授信最多到 `content-length`，用完声明长度后不再补。没声明长度或补足会动用通道 4 MiB 预算的最后一半时，用完再给最多 32 KiB。取消、出错或结束都释放预留。设备在发送缓冲积压到 32 KiB 时暂停大请求，每 50 毫秒再看，小请求照发。

**上传**（安全审阅第 3 条）：主机只在 handler 读正文时授信，一个请求累计不超过正文上限加 1 字节：匿名通道 64 KiB，已绑定登录的通道 16 MiB，与「约定」里 API 的上限相同；在 handler 读的时候判断，这时 API 已经把这次请求的登录绑到通道上。多出的那 1 字节让 API 回 413 `request_too_large`，随后照常是 response、end 和取消余下上传的 `cancel`；handler 读满了还要，主机不再授信，以传输错误 `request_limit` 结束这条流，余下的上传由墓碑吸收，通道不断。设备声明的 `content-length` 超过上限不提前拒绝（托管 Web 每个请求都带它），同样走 413。最坏情况：16 条匿名通道各开满 16 个流、每个流都发到上限后停着不结束，主机内存里的上传字节是 16 × 16 × 64 KiB = 16 MiB，读完的正文转成字符串和 JSON 时短暂再多两三倍；实测（`probe-anon-worst.ts`）RSS 多 17 MiB、堆多 5 MiB，再发 1 字节后 256 个流全部 413、内存回落。修之前单个 240 MiB 的匿名上传就让堆涨到 985 MiB、RSS 1.5 GiB。匿名通道最多保留 60 秒。经中转时由中转计时，直连时由主机计时，到期发关闭码 4408。

### 错误

出错时 HTTP 状态码不是 2xx，响应为：

```json
{ "error": { "code": "not_a_git_repo", "message": "not a git repository", "detail": "fatal: not a git repository" } }
```

`detail` 是原始错误文本（来自 Dispatcher 或 claude），有就原样展示给用户。`internal_error`（Dispatcher 没有归类的错误）没有 `detail`：2026-11-14 之前的 Dispatcher 把 JS 堆栈放在里面，Server 收到时去掉，只写进自己的日志（`dispatcher reported an unclassified error`，API 45）。

| 状态码 | code | 含义 |
|---|---|---|
| 400 | `invalid_request` | 请求内容不合要求，`message` 说明哪里不对、是哪个字段。 |
| 413 | `request_too_large` | 请求正文超过上限：没登录 64 KiB，已登录 16 MiB（API 5）。见「约定」。 |
| 400 | `invalid_dependency`、`dependency_cycle` | 依赖的 Issue 不存在、不在同一个项目，或形成了环。 |
| 400 | `device_required` | 添加项目时有多台设备，没有指定 `deviceId`。 |
| 401 | `unauthorized` | 没有登录，或登录已失效。跳到登录页。 |
| 401 | `invalid_credentials` | 用户名或密码不正确。 |
| 403 | `password_not_allowed` | 设备通道里只能用通行密钥登录（路由层本来就不放行密码登录，这是兜底）；不计入密码节流。 |
| 403 | `tunnel_required` | 通行密钥的登录、注册、补验和配对链接兑换只在经中转的设备通道里进行，本机入口一律拒绝。 |
| 403 | `passkey_verification_required` | 通行密钥登录做敏感操作（发放访问、删通行密钥，API 6；新建推送订阅，API 7）之前 5 分钟内没有做过用户验证。什么都没做，也不是退出：用 `POST /api/auth/passkey/verify` 补验后重发。见「登录」的「敏感操作与补验」。 |
| 409 | `relay_unjoined`、`relay_revoked`、`relay_disabled` | 不能生成或兑换配对链接：主机没加入中转、资格被撤销、中转开关关着。见「登录」的「配对链接」。 |
| 503 | `web_origin_missing` | 尚未设置托管网页的地址（`VIBENCH_WEB_ORIGIN`）。 |
| 503 | `host_identity_unavailable` | 主机的 Noise 身份文件不可用（缺失、损坏、权限不对），或中转状态读不出，不能生成或兑换配对链接。 |
| 503 | `user_missing` | 尚无账号，请先在 Mac 上创建账号。 |
| 401 | `passkey_unknown` | 钥匙的 user handle 是这台主机当前身份的，但主机上已经没有它（删掉了，或注册没完成）；在 Mac 上生成配对链接，重新添加。错误对象另带 `userId`，网页核对 handle 之后才可以让浏览器忘掉这把钥匙。见「通行密钥」的「登录」。 |
| 401 | `passkey_other_host` | 钥匙不是这台主机当前身份的：另一台主机的（所有主机共用一个 RP）、这台主机重新加入中转之前的，或回应里没有 user handle。不让浏览器忘掉它，让用户重新选。 |
| 403 | `passkey_origin_mismatch` | 获取选项的 Origin 不匹配托管网页的地址或为跨站请求，未写入预认证 cookie。 |
| 503 | `passkey_busy` | 五分钟内已完成的通行密钥验证达到防重放存储上限，稍后重试；匿名选项和无效验证不占此额度。 |
| 401 | `passkey_failed` | 通行密钥验证未通过（含回应里的 user handle 为空或不对），重新获取选项再试。 |
| 404 | `passkey_link_invalid` | 配对链接不对（找不到或 token 格式不对），回到 Mac 上重新生成。 |
| 410 | `passkey_link_used`、`passkey_link_revoked`、`passkey_link_expired` | 配对链接已使用、已失效（被新链接取代，或主机身份变了）、过期；回到 Mac 上重新生成。 |
| 409 | `passkey_exists` | 已添加过这个凭据。 |
| 401 | `invalid_agent_credential` | `/agent/v1` 的请求没有带对会话的凭据（`X-Vibench-Session` 和 `Authorization: Bearer`）。见"Agent 命令行"。 |
| 429 | `login_locked` | 登录失败次数过多。响应头 `Retry-After` 是还要等的秒数。 |
| 404 | `not_found` | 对象不存在。 |
| 404 | `stream_not_found` | 换订阅时那条推送连接不在了，或不属于这个登录（API 91）。重新连接。见「推送」。 |
| 404 | `cli_binary_missing`、`cli_unavailable` | 下载 CLI：编译产物不存在；读不到 `apps/cli/package.json` 的版本号。见"Agent 命令行"。 |
| 409 | `issue_not_editable`、`issue_not_startable` | Issue 当前的状态不允许这个操作。 |
| 429 | `upload_limit` | 本次上传会使调用方的未绑定附件超过 40 个或 320 MiB（API 62）。 |
| 400 | `invalid_attachment` | 上传附件时没有文件名，或者宽高不是正整数（API 11）。 |
| 409 | `attachments_invalid` | 保存 Issue 时上传过期、不存在或归属不符，已有附件不属于该 Issue，文件名或 ID 重复，或超过 20 个。整次保存回滚。归属不符与上传已失效使用相同提示。旧表单版本过期优先返回 `issue_edit_conflict`。 |
| 409 | `issue_ended` | Issue 已结束（done、cancelled）：启动、会话命令、plan 写操作和修改 Issue 都要先重新打开。见「结束、重新打开与搁置」。 |
| 409 | `issue_not_movable` | 已启动的 Issue 不能换列；In Review 和 Done 由系统决定。 |
| 409 | `session_not_running` | 会话的进程不在了，先恢复。 |
| 409 | `not_usage_limited` | 会话的 Issue 没有在等待额度。 |
| 409 | `continue_in_progress` | 自动或手动继续已在提交，或自动继续的回合尚未结束。 |
| 409 | `no_auto_continue` | 没有排定的自动继续，或已经取消。 |
| 409 | `session_not_resumable` | 会话正在运行，或者 claude 从未报告过会话 ID。 |
| 409 | `session_starting` | 会话正在恢复（Dispatcher 重启后 Server 自动恢复它，或者用户刚让它恢复），几秒后再试。在执行 claude 已不在等的 plan、额度继续时出现；回答这样的提问、发送这样的 plan 的批注会先等它恢复好（最多一分钟），等满还在恢复才返回它。见"Dispatcher 重启之后"。 |
| 409 | `session_not_found` | Dispatcher 那边已经没有这个会话。Server 会把它标记为已中断。 |
| 409 | `request_not_pending` | 请求已结束，或同一请求的提交已占用，不能再回答或取消。 |
| 409 | `answer_submitting` | 权限决定正在提交，暂时不能发消息、恢复或以消息发回 plan。 |
| 409 | `request_delivery_unresolved` | 提问的 `answerDelivery` 为 `pending` 或 `unknown`。先核对会话记录，避免重复提交。 |
| 409 | `version_not_pending` | 这一版 plan 不在等待（已发回、已执行、已作废，或者回答没有保存下来），或者正在发送、正在执行。见"审阅 plan"。 |
| 409 | `plan_source_removed` | 交这一版 plan 的会话已删除，不能发回，`message` 为「交这一版的会话已删除，不能发回；可以执行这一版，或者新开会话修订 plan」。见"审阅 plan"。 |
| 409 | `plan_busy` | 删除 plan 或其中一版时，有会话的进程还在等要删的那一版的回复（原生、没 detached、会话活着；删整份时看每一版），或者那一版正在发回、正在执行。见"删除 plan"。 |
| 409 | `request_not_found` | Dispatcher 那边已经没有这个请求。Server 会把它标记为已作废。 |
| 409 | `session_superseded` | 这条会话已经不是主会话（同一个 Issue 有了更新的会话）：额度继续、取消自动继续、额度操作只对主会话。旧会话的发消息、打断、恢复、回答、发回和执行 plan 照常（执行 plan 要等主会话不在工作，见 `main_session_busy`），见"会话"里的"主会话与旧会话"。 |
| 409 | `side_session` | 这是 Server 的辅助会话，不接受用户的命令：发消息、恢复、打断、回答、额度继续、取消自动继续、改 title。读取照常。见"会话"里的"Side Agent 的会话"。 |
| 409 | `issue_device_locked` | Issue 只能在项目主设备上执行。旧的子设备会话只能查看。草稿启动时作为 `startError` 返回。 |
| 409 | `no_worktree` | 这个 Issue 没有 worktree：主分支 Issue，或者还没启动过的 worktree Issue。刷新、合并、合并预览、Rebase、Rebase 预览、快进、重建和回收会返回它。 |
| 409 | `worktree_missing` | worktree 的目录不在了（`state` 为 `missing`）：恢复会话、执行 plan、合并、新建会话，以及给在这个目录里运行的会话发消息、回答提问、发回 plan 批注（进程还在也一样）时返回。启动和重试时的同一种情况作为 `startError` 返回。`message` 分两种，见"worktree Issue 的 worktree"里的"结束、回收与重建"。 |
| 409 | `issue_not_mergeable` | Issue 还没启动过，没有可以合并的工作。 |
| 409 | `issue_busy` | Agent 正在工作：结束 Issue、合并或新建会话时没有带 `interrupt: true`。确认后带上它重发，会先打断再做。新建会话要排队时主会话正在工作，也是它（`interrupt` 不能代替，要等它停下）。 |
| 409 | `main_branch_busy` | 执行 plan、新建改代码的会话、合并时，目录被其他 Issue 持有或有人在排队，`message` 为「主分支被其他 Issue 占用」，错误的 `issues` 是 `BranchHolder[]`（`{ id, number, title, status, queued }`，先持有者、再排在前面的条目）。带 `queue: true` 排队、带 `acknowledgeMainBusy: true` 仍然开始，执行 plan 还可以切换 worktree。见「主分支持有与排队」。 |
| 409 | `issue_queued` | Issue 已在排队：执行 plan、新建会话、合并、启动、改成 worktree 都不受理，`message` 为「已在排队，先取消排队或立即开始」。 |
| 409 | `not_queued` | 取消排队、立即开始时 Issue 没有待准入的条目（可能刚被准入）。 |
| 409 | `not_holding` | 释放主分支时这个 Issue 没有持有任何目录。 |
| 409 | `main_release_busy` | 释放主分支时 Agent 正在工作（在等回答或审阅的不算）、Reporter 正在整理，或有还没开始的接力。 |
| 409 | `master_dirty` | 已启动 Issue 切换 worktree 时，项目目录有未提交改动。确认这些改动不会带过去后带 `acknowledgeDirty` 重试。 |
| 409 | `main_session_busy` | 执行旧的规划会话交上的 plan 时，主会话正在工作（回合进行中、有后台任务，或在等回答提问、审阅 plan，和新建会话的口径相同），`message` 为「主会话正在进行，想要执行，先停止主会话」。执行没有 `interrupt` 可带：用户先打断主会话，等它不在工作了再执行。什么都没停，版本仍是 `pending`。见"会话"里的"主会话与旧会话"。 |
| 409 | `worktree_unmerged` | 结束 worktree Issue 时还有没合并的工作：任务分支上有目标分支没有的提交，或者 worktree 里有未提交的改动，`message` 写明各有几个。确认后带 `acknowledgeUnmerged: true` 重发。 |
| 409 | `worktree_busy` | 重建 worktree 时有会话的 Agent 正在工作（回合进行中或有后台任务，旧会话也算），等它停下来再重建；快进时有 Agent 在工作或 Reporter 在整理（见「Rebase 与快进」）。 |
| 409 | `worktree_not_fast_forward` | 快进时任务分支上有自己的提交（API 54）。改为开一条 rebase 会话。 |
| 409 | `session_compacting` | 正在压缩上下文（API 94）：发消息、回答提问、发回 plan 批注当场拒绝，什么都不发，写的内容留在客户端。见「压缩上下文」。 |
| 409 | `session_read_only` | 这条会话只能看（`Session.readOnly` 非空，API 94）。 |
| 409 | `session_not_idle` | 发起压缩时会话不空闲，或手动释放时会话不能释放（Agent 在工作、Issue 出错或在排队、有发送中的消息等），`message` 写明原因。见「空闲释放」。 |
| 409 | `process_not_unattributed` | 结束进程时它已经不在未归属的进程里（会话活着、进程没了，或 Server 还没收到采样），或者它的 Dispatcher 说自己还握着它。见「设备的进程与资源」。 |
| 409 | `issue_not_ended` | 回收 worktree 只用于已结束的 Issue。 |
| 409 | `project_exists`、`no_device` | 仓库已添加过；还没有 Dispatcher 连接过。 |
| 409 | `project_in_use`、`project_deleted_there` | 有进行中的 Coordinator 或会话，不能删除、换文件夹；新的文件夹是删除过的 Project 的（API 207）。见「Project 管理」「换文件夹」。 |
| 403 | `system_dialog_unavailable` | 系统选择器只能在那台 Mac 上、用本机地址打开网页时用（API 207）。见「选文件夹」。 |
| 409 | `template_title_taken` | 会话模板的名字和自己的另一个模板（含五个内置标题）相同。见"提示词"里的"会话模板"。 |
| 409 | `template_builtin` | 内置的「返工」「验证」「Code Review」模板不能通过模板接口修改或删除：内容在 `/api/prompts/:key` 修改和恢复默认。 |
| 409 | `nothing_to_check` | 渲染验证 / Code Review 模板时 Issue 没有主会话：「Issue 还没有会话，没有可以验证的工作」。 |
| 413 | `file_too_large` | 一次提交的文件超过 20 个（报告不算），单个文件超过 50 MB，或报告超过 1 MB；Reporter multipart 上限为 42 MiB 小文件内容加 framing 余量（两个各 20 文件的集合及两份报告）；旧写接口已停用。什么都不存。读文件时：HTML 文件超过 10 MiB，不能拼成内嵌预览（`?view=embed`，API 49，见「提交」的「内嵌预览」）。 |
| 422 | `file_manifest_mismatch` | 清单不合法，或 part 路径、大小、SHA-256 不匹配；小文件缺 part、大文件带 part、重复或多余 part 都拒绝；核对设备上的文件时它已经变了。 |
| 410 | `file_gone` | 大文件已不在原路径。 |
| 503 | `device_offline` | 文件所在设备离线，稍后重试。 |
| 502 | `file_unreadable` | 设备上的文件读不出，message 保留原始错误。 |
| 415 | `file_type_not_allowed` | Reporter 回报里的验证或 Code Review 报告不是 `.md`（扩展名不区分大小写）。证据和产物不限制扩展名。`message` 列出每一个。什么都不存。 |
| 503 | `dispatcher_offline` | Dispatcher 不在线。 |
| 409 | `privacy_pending` | 设备上 macOS 在等人回答隐私授权弹窗：Agent 的配置、会话的工作目录或项目的仓库落在受保护的位置（iCloud 云盘、桌面、文稿、下载、云存储、外接卷），Dispatcher 打不开。在那台 Mac 上点允许（或在「系统设置 → 隐私与安全性」里授权）之后重试。`message` 是英文，写明哪些位置；`detail` 每行一处，形如 `iCloud Drive, waiting for permission: <入口> -> <实际位置>`（入口就在受保护位置里时只有一个路径）。作为 `startError`、能力目录的 `error` 或命令的错误出现（API 45），见「Agent、Model 与 Effort」。 |
| 409 | `privacy_denied` | macOS 拒绝了 Dispatcher 打开这样的位置，要在「系统设置 → 隐私与安全性」里授权。`detail` 同上，状态写作 `denied`。同时有在等的和被拒的，报 `privacy_pending`，`detail` 两种都列。 |
| 504 | `command_timeout` | Dispatcher 没有在时限内答复。 |
| 503 | `agent_check_unanswered` | 启动前检查 Agent 没有得到答复（超时或断开），Server 这次运行里也没有它上次的回答可以用，所以什么都没有发出去，可以再试（API 51，KI-122）。`detail` 是检查的原文（如「等待 Dispatcher 答复超时」）。启动、重试、恢复和自动恢复是 `startError`，回答 detached 提问、发 detached plan 批注、执行 plan、合并、新建会话是错误。见「Agent、Model 与 Effort」。 |
| 502 | `dispatcher_disconnected` 等 | 等待答复期间连接断开，或 Dispatcher 内部出错（`internal_error`，没有 `detail`）。 |
| 422 | `invalid_file_name` | 交上来的文件名不合要求：只有空白、有换行、是 `.` 或 `..`，证据或产物用了保留名（`verification-list.md`、`verification-report.md`、`review-report.md`），或者同一次交的两个文件（报告也算）同名；产物的标题（`--title`）为空、有换行或超过 80 个字符也是它。`message` 写明是哪个文件。什么都不存。 |
| 422 | `invalid_session_name` | 新建会话时 `name` 不合要求：只有空白、有换行，或者超过 24 个字符（不带是可以的，由 Server 起名，API 74）。`message` 写明是哪一条。见"会话"里的"新建会话"。 |
| 422 | `invalid_session_goal` | 新建会话时 Goal 不合要求：没有、只有空白，或者超过 2000 个字符（按字符算，一个 emoji 是一个）。见"会话"里的"新建会话"（API 74）。 |
| 422 | `invalid_request` | 新建会话指定 `kind: verification` / `review` 或 `purpose: design` 时不能同时使用 `planMode: true`。（`writesCode`、`queue` 的冲突是 400，见「新建会话」。） |
| 422 | 其他 | Dispatcher 拒绝了命令，例如 `path_not_found`、`not_a_git_repo`。要容忍不认识的 code。 |
| 500 | `internal_error` | Server 自己出错，没有 `detail`。原因只在 Server 的日志里。 |
| 403 | `not_reporter` | 只有当前 Reporter 能交回报。 |
| 409 | `report_closed` | 回报已经结束、替换或作废。 |
| 409 | `report_unavailable` | 当前不能重新回报，message 写明原因。 |
| 410 | `command_retired` | 旧写命令已停用，详见 Agent 命令行。 |
| 422 | `invalid_report` | 回报字段组合或工作目录边界不合法。 |

## 使用记录

登录后，Web 首次显示页面和切换路径时异步发送 `POST /api/usage/pages`，正文为 `{ page, agentCheck? }`。只接受 `@vibench/connection/usage` 列出的页面模板和可选的布尔标记，其他值或额外字段返回 400。成功返回 204。只换查询参数或锚点不算打开新页面。首页的 Deck 和 Coordinator 列表共用 `/`。登录页、旧地址跳转和未找到页不报。离线或失败不补报。

Server 按本机日期、入口、来源在 `usage_daily` 累加次数。入口是 `page` 加模板，或 HTTP 方法加路由模板。只数 `/api/*` 和 `/agent/v1/*` 下返回 2xx 的 POST、PUT、PATCH、DELETE，跳过页面上报本身。后台自动写请求也算，2xx 不代表后续任务一定成功。GET、纯前端操作、MCP、直接操作数据库的命令（如 `import-issues`）不在范围内。

来源以认证结果为准。批准的命令行是 `client`，会话凭据是 `session`，其他请求按可信隧道上下文分为 `hosted` 和 `local`。登录前的请求按入口归类。`live-browser open` 在自己的浏览器资料中写入统计标记。Web 随页面上报发送 `agentCheck: true` 后，这次上报和同一登录以后的页面及操作都归 `agent_check`。标记只用于统计，不授予权限。首次上报前以及未使用该工具的 Agent 访问无法区分。

只在本机保存以上汇总，登录上另存走查布尔值。上报不写访问日志。查看时在 `apps/server` 运行 `pnpm usage:report --days 14`，默认只读本机安装版的库，可用 `--db` 指定副本。次数包含今天及之前 13 个本地日期，最近一天查全部历史，区分窗口内为零和从未出现。

## Web Push 通知

这些接口都需要登录，本机入口和设备通道均可使用，未配置 `VIBENCH_WEB_ORIGIN` 也可用。契约在 `packages/http/src/push.ts`，由 `@vibench/http` 导出；信封的读取和示例在 `@vibench/connection/push`、`@vibench/connection/fixtures/push`。

| 接口 | 请求 | 成功响应 |
|---|---|---|
| `GET /api/push` | — | `200 PushSettings { publicKey, subscriptions }` |
| `POST /api/push/notices` | `{ endpoint }` | `200 PushNotices { notices: { key, event, entry }[] }` |
| `POST /api/push/notices/opened` | `{ endpoint, key }` | 204 |
| `POST /api/push/subscriptions` | `PushSubscribeInput { endpoint, keys: { p256dh, auth }, name }` | `200 { subscription }`；通行密钥登录新建（endpoint 主机上没有）要新近验证，重交同一订阅的钥匙不要（API 7，「登录」的「敏感操作与补验」） |
| `PATCH /api/push/subscriptions/:id` | `{ name }` | `200 { subscription }` |
| `DELETE /api/push/subscriptions/:id` | — | 204；已不存在也成功 |
| `POST /api/push/subscriptions/:id/test` | — | `200 { subscription }` |

API 234 起，`notices` 只列当前账号这个订阅最近 24 小时已送出的 Coordinator 通知，包括由页面弹出的，最多 100 条，最新的在后。找不到或不属于当前账号就回空列表。`key` 是 `noticeId`，`event` 是通知类型，`entry` 是本站的通知入口，不返回文字。页面从后台回来后自行打开一条时调用 `notices/opened`。主机只记录能核对到该订阅近期投递的编号和时间。两个接口都把 endpoint 放在请求体里，地址和日志里没有 endpoint。

设备视图 `PushSubscriptionView` 是 `id, name, endpoint, createdAt, lastSuccessAt, lastFailureAt, lastFailure, deliveryScope, hostId, requiresReenable, goneAt`；`last*` 初始为 null，`goneAt`（API 208）是推送服务说它不存在了的时间，非空时 `requiresReenable` 为 true，不返回加密 keys、VAPID 私钥、订阅用的通行密钥和授权版本。GET 首次生成并持久保存 VAPID 密钥，重启公钥不变，两种入口用同一把。列表是当前账号的全部订阅（两种入口看到的一样），按创建时间及 id 排序。名字不能为空或只有空白，最多 60 个 Unicode 字符，校验后原样保存。

endpoint 只接受无凭据、无 fragment、默认端口的 HTTPS URL，主机须为 `*.push.apple.com`（包含 `web.push.apple.com`）、`fcm.googleapis.com`、`updates.push.services.mozilla.com` 或 `*.notify.windows.com`。不允许为 400 `push_endpoint_not_allowed`。keys 必须是 base64url，p256dh 为 65 字节非压缩公钥格式，auth 为 16 字节；格式错误为 400 `invalid_request`。

### 订阅归谁（第 5 期）

订阅归谁只看请求从哪个入口进来、用的是哪个登录，正文里别的字段（`deliveryScope`、`hostId`、`passkeyId` 等）一律忽略：

| `deliveryScope` | 怎么建 | `hostId` | 记下的通行密钥 |
|---|---|---|---|
| `local` | 本机入口（密码登录） | null；主机加入中转之后也是 null | 无 |
| `hosted` | 设备通道（只接受当前 RP 和主机 ID 的通行密钥登录，见「设备隧道」） | 建立时主机的中转 ID，之后不改、不回填 | 这次登录用的那把 |

数据库的约束保证 local 两项都空、hosted 两项都有；hosted 的通行密钥外键 `ON DELETE CASCADE`。

登录在读正文之前核对过；写订阅的事务里再复查一次那把钥匙：还在、钥匙的主机 ID 等于这次的主机 ID、而且仍是当前 RP 和主机 ID 的，否则 401 `unauthorized`，什么都不写。这样读正文期间在线换了身份时，不会写出一条 hostId 是新的、钥匙是旧的、永远发不出去而 `hostChanged` 也删不掉的订阅（安全审阅 P-1）。

按 endpoint upsert：同一账号、同一 `deliveryScope`、同一 `hostId`、同一把通行密钥时，keys 没变就原样返回，keys 变了就换 keys 并把授权版本（`authorizationRevision`，不输出）加一；已失效的（`goneAt` 非空）按换 keys 处理，清掉 `goneAt`，恢复发送；都保留 id、名字和送达历史，不发 enabled。授权不同（本机和托管之间、换了一把钥匙、换了主机 ID）返回 409 `push_subscription_scope_mismatch`，原订阅不变：这台浏览器要先退订（换 endpoint）再在当前登录下开启，不会把旧订阅悄悄改到别的钥匙或主机名下。跨账号同 endpoint 返回 409 `push_subscription_exists`。新建（主机上没有这个 endpoint）时，通行密钥登录要 5 分钟内做过用户验证，否则 403 `passkey_verification_required`，在事务里、写之前判断，什么都不写（API 7）；上面的原样返回和换 keys 不要求。新建时发送 enabled，等首次发送有结果再返回设备，最多等待 10 秒，失败不撤销新建；若服务返回 404/410，仍返回 200，设备已经标成失效（`goneAt`）。

两种入口都能改名、测试、删除账号的任何一条订阅；没有接口能改订阅的 `deliveryScope`、`hostId` 或钥匙。

**什么时候发、什么时候停**：local 一直发。hosted 只在它的 `hostId` 等于主机当前的中转 ID、记下的通行密钥还在而且属于当前 RP 和主机 ID 时发；否则不发，视图里 `requiresReenable: true`，测试返回 409 `push_reenable_required`（服务端读不出中转身份时也是这样）。具体：

| 事件 | 订阅 |
|---|---|
| 删除通行密钥 | 用它开启的订阅在同一事务里删掉（所有设备上的），提交后取消它们待重试的发送 |
| `relay leave`、重新加入（Server 在线） | 不是当前主机 ID 的 hosted 订阅删掉，待重试的取消；local 留着 |
| Server 停着时换了主机身份、`VIBENCH_WEB_ORIGIN` 改了 | hosted 订阅留在列表里，`requiresReenable: true`，不发 |
| 退出、登录到期、改密码 | 不变，照常发；点开通知后先登录 |
| `relay off`、中转连不上、资格被撤销（主机 ID 没变） | 不变，照常由主机直接发 |
| 推送服务回 404/410 | 留在列表里，`goneAt` 记下时间，不再发，待重试的取消；同一个 endpoint 再订阅就恢复，满 30 天在下一次读列表时删掉（API 208，之前是立即删除） |

**每次发送都重新核对**：首次、测试和 30 秒后的重试都只带订阅 id 和授权版本，发送前重新读这一行，版本不同、行不在了或上面的条件不满足就不发。发送结果（成功时间、失败、404/410 标成失效）只写同一 id、同一授权版本的行，所以换 keys 之前发出的那次晚到 410 不会把新的订阅标成失效，已删除的订阅也不会被晚到的结果写回来。已经交给推送服务的那一次撤不回。

改名或测试不存在/其他账号的设备返回 404 `push_subscription_not_found`。测试通知：404/410 把订阅标成失效并返回 410 `push_gone`；其余失败返回 502 `push_failed`，message 为 `HTTP <状态码>` 或通用连接失败说明，不暴露端点 token。网络错误、429、5xx 会在 30 秒后后台再试一次，首次接口响应不会等待这次重试；关闭 Server、移除订阅、删钥匙、leave 都清理重试，换 keys 后旧授权版本的重试不发。设备状态按 `lastFailureAt` 是否晚于 `lastSuccessAt` 判断；成功不清掉旧失败历史。

**旧数据**：第 5 期之前的订阅分不出是本机还是远程、用哪把钥匙开的，而且从未发布到 live（决定 16）；迁移 `push_scopes` 删掉了全部旧订阅，VAPID 密钥和 Issue 的去重标记留着，设备重新开启通知即可。

### 通知的内容

Issue 的新一次关注在事务提交后触发，持久化 `attentionPushedSince` 去重，同一次关注的原因升级不重复通知；`interrupted`、`reopened`、`merge_ready` 不发送也不标记，随后升级到其他原因可以发送。draft/done/cancelled 和过时事件跳过。重启保留标记，不补发历史等待。每条该发的订阅各发一条，TTL 为 0（API 208 起，所有推送都一样：推送服务只送给此刻连着的设备，不替离线的存着，D26）、urgency 为 high、`aes128gcm`、沿用推送代理。

每条推送都有一个固定信封 `PushNotice`。

```json
{ "apiVersion": 5, "hostId": "rh_…", "notice": { "kind": "attention", "...": "..." } }
```

三个字段的类型和含义永远不变：`apiVersion` 是主机的 API_VERSION（正安全整数），`hostId` 是这条订阅的 `hostId`（hosted 是订阅时的主机 ID，local 是 null，即使主机已加入中转），`notice` 是 `PushNoticeContent`（`enabled`、`test`、`attention`、`herdr`、`coordinator` 五种），只在接收方的 API_VERSION 与 `apiVersion` 相等时才按它解读。信封里没有 URL、中转地址、token、cookie 或公钥。`readPushEnvelope`（`@vibench/connection/push`）读入最多 8 KiB，只认恰好这三个字段；版本不同时照样交出外壳和原样的 notice。

API 223 起，发往 `*.push.apple.com` 且配置了网页地址时，正文用声明式推送。其余仍直接发信封。`readPush` 对整个正文执行 8 KiB 上限检查，读出两种格式里的同一份信封。

```json
{
  "web_push": 8030,
  "mutable": true,
  "notification": {
    "title": "Vibench",
    "body": "Vibench 有新的待处理事项。",
    "navigate": "https://app.vibench.dev/notification?host=rh_…&version=233&page=notifications",
    "data": { "apiVersion": 233, "hostId": "rh_…", "notice": { "kind": "test" } }
  }
}
```

API 233 起，`navigate` 是配置的网页源加上这条通知的 `/notification` 入口，读不懂目标时用首页。`data` 是原信封。3000 字节的上限只计算信封。支持声明式推送的 Safari 在脚本没有及时显示通知时，直接显示自带的通用通知。脚本能处理时自行核对主机、版本，生成文字和入口。版本不同时仍显示通用文字，仅在同源入口的主机和版本与信封相符、主机仍是当前这台且通知开着时沿用该入口。页面先完成连接、版本核对和登录，再检查主机和入口版本。

验证通知的 verification 字段为 `{ number, confirmCount } | null`，number 是第几次验证，confirmCount 是待确认项数，只有最终回报结果产生关注和通知，整理中不先发 turn_end。

attention 的 notice 包含项目名、Issue id/number/title/attention、当前原因需要的错误或会话字段（error 带错误的第一行；resume_needed 带 note 和 `errorText` 的第一行，自动恢复被预检拒绝时才有原文，另带会话所在设备的名字 `deviceName`（最多 64 个字符，设备没了是 null）和会话的 `agent`，API 50，service worker 没有设备列表，所以带名字不带 id；别的原因这两项是 null），以及 question/plan/lastText 摘要。长字段最多 200 个字符，lastText 最多 300；再按信封（按托管的主机 ID 长度算）的 UTF-8 大小缩短，保证每条信封的 JSON 不超过 3000 字节（`PUSH_PAYLOAD_LIMIT`）。enabled、test 没有 topic；attention 的 topic 是 `base64url(SHA256(UTF8('vibench-push-topic-v1\0' + deliveryScope + '\0' + (hostId ?? 'local') + '\0' + issueId))).slice(0, 32)`，按入口和主机隔开。通知的 tag 和文案由 Web 生成，点击入口由 Web 与 Server 共用，见 `kb/docs/web/notifications.md`「通知里显示什么」。

herdr 的 notice 包含 `{ kind: 'herdr', device: { id, name }, showDevice, agent: { paneId, kind, name, workspace, tab } }`。Agent 名字按 name、title、tab 名回退；有多台启用 herdr 的设备时 showDevice 为 true（包括离线设备）。设备名、Agent 种类和名字、workspace、tab 先限制为 200 个 Unicode 字符，再按托管信封的 JSON 缩短到 3000 字节。路由用的 device id、pane id 不裁剪；标识本身超出预算时跳过该通知，目录更新照常完成。

herdr 复用现有的有效订阅、授权复查、代理、失败重试和发送参数。topic 使用同一个哈希算法，最后一项换成 `herdr:<deviceId>:<paneId>`，所以每个 pane 独占一条，不与 Issue 通知相互覆盖。是否进入在等你、何时静默的规则见下文「herdr Agent 目录」；不再等待之后不会撤回已发送通知。

#### Coordinator 的通知（API 111、144、145）

Coordinator 包在让一件事成立的那个事务里记下一条通知（`crd_notices`，`event` 见术语表「要告诉用户的事」），Server 到投递时先告诉开着的页面（见「页面提醒」），再把它发给账号当时的每个有效订阅。notice 是：

```json
{ "kind": "coordinator", "noticeId": "crd_…:3", "coordinator": { "id": "crd_…", "title": "结账页改版", "project": "vibench" },
  "event": "question_reminder", "ref": "Q2", "occurrence": 2, "text": "支付先接 Stripe 还是 Adyen？",
  "question": { "forWorker": "checkout", "count": 2, "files": 1, "filesKind": null, "across": null, "askedEntry": 41, "waitedMinutes": 35 } }
```

- API 229 增加 `coordinator.project`（项目名称）。日期名和带序号的日期名前显示项目。旧通知没有这个字段时只显示名称。
- `noticeId` 是 `<Coordinator ID>:<通知的 id>`，同一条通知每次发都一样。`coordinator.title` 是发的时候的标题，没起名是 null。`question` 在提问时每组立即记一次，`occurrence` 为 1。旧的按组再通知（`question` 且 `occurrence` 大于 1）仍能投递，不参与新时钟计数。
- `question` 和 `question_reminder` 都带 `question { forWorker, count, files, filesKind, askedEntry, waitedMinutes, across }`，`ref` 为目标组第一题的短 ID。首次通知写该组第一题、替哪个 Worker 问、组内题数、提问的 entry，`files` 为 0，等待分钟数和 `across` 为 null。
- API 214 的 `review.kind` 是请求时这些文件共同的报告类型，`question.filesKind` 是提醒时仍在等的文件共同的类型。没有文件、类型混合或有文件没有类型时为 `null`。
- `review`（API 178）在 Router 请用户审阅时立即记一次，`ref` 是那条 `request_review` 的 `E:<seq>`，`text` 是第一个文件的标题，`review { count, artifact, forUser, kind }` 写文件数、第一个文件的版本和要用户看什么。
- `question_reminder` （API 239）每台主机每次只发一条，`occurrence` 全机递增。只在主机设置的工作时段记录，休息时到期的等下次开工只记一次。目标是最早还有待答题的那一组，`text`、`forWorker` 取该组第一道待答题，`askedEntry` 和等待的整分钟数取该组，`count` 数全机进行中、未静音的 Coordinator 里等用户回答的题，`files` 数同一范围内等用户审阅的文件（不含搁置或已经先开工的）。等得最久的是文件时，`ref` 是请求的 `E:<seq>`，`text` 是文件标题，`forWorker` 是交它的 Worker，`askedEntry` 是请求的 entry，`count` 可以是 0。投递时再看整台主机有没有在等的事，只有最新一条有效。
- 只有一个 Coordinator 时 `across` 为 null，仍打开那组题或那次审阅。涉及多个时为 `{ coordinators, top: [{ title, project?, things }] }`，分别是总处数和件数最多的两处，件数相同时最近新增的在前。每道题和每份文件各算一件。标题和项目名在发送时读。点开经 `/notification?host=…&version=239&page=waits` 到 `/?list=waits`，切到「待处理」。
- `reply` 带 `reply { why, worker }`，`text` 是回复的开头（最多 500 个字符），这条回复所在的那次尝试里 Router 提了 Question 的不另记回复通知（同一个 batch 前一次出错的尝试提的不算）；`flag` 的 `text` 是 Flag 的标题；`router_stopped` 带 `router { code, waiting }`（`waiting` 为 true 是在等额度、要人继续），`text` 是错误的第一行，没有就是空的。
- 截短：对着托管的信封（最长的外壳）算，标题（含 `top`）先截到 80 个字符，必要时舍去可选的项目名，再把 `text` 截到放得下的最多整字符；ID 和 `ref` 不截，连空的 `text` 都放不下就不发。
- topic 用同一个哈希算法，最后一项是 `crd:<Coordinator ID>:<event>:<ref>`：同一件事的推送互相替换，不同的事各占一条。只有再通知省去 `ref`，用 `crd:<Coordinator ID>:question_reminder`，不替换各组首次推送。
- **何时发**（API 145）。只有 `question`、`review` 和 `reply` 先等 5 秒。通知前 60 秒内有动作的，等到通知后 60 秒。只要投递前发现通知之后有动作，就按 `seen` 了结。动作包括这个 Coordinator 工作页的实际输入、未取消的发言和答题，取所有用户中最近一次。仅打开页面或推进已读位置不算。再通知的计时会因工作页操作顺延，已经记下的再通知、等用户动手的 Flag 和 Router 停下仍直接投递。
- **发几次**：开始投递时给当时的每个订阅各建一行投递（`coordinator_notice_deliveries`），之后新加的订阅收不到这一条；开始后不再等待在场确认，后来发现已看到就停止重试，不撤回已发的通知。发出之前那件事不成立了（答了、取消了、文件处理了或撤回了、Flag 已关闭、现在做不了、已搁置或已报告处理、Router 又动了、Coordinator end 了）就不发；回复过一小时、别的过一天还没发出的也不发。暂时失败（网络错误、超时、429、5xx）30 秒后再试一次，还不成就算了；被拒（别的 4xx）不再试；404/410 把订阅标成失效。**错过的不补**（D26，API 208）：该投递的那一刻过去 2 分钟还没发的那一行不发了（主机睡过去、网络断了一阵），通知在记下 2 分钟之后才第一次轮到投递的直接按 `expired` 了结，等代答的时间不算在内。2 分钟容得下一次升级重启。Server 在发出之后、记下结果之前停了，重启后会再发一次，内容、topic 和 tag 都一样，所以手机上还是一条。
- **发给谁**（API 209）：只发给开着这一类的账号，页面事件和订阅都是，见「通知类型和提示音」。没有账号开着就按 `off` 了结，之后再打开也不补发。
- **静音着的 Coordinator**（API 213）：它的事不计入全机的「还在等你」，其他五类通知都不发，没有页面事件，也没有 Web Push，轮到投递时当场按 `muted` 了结，到期或取消以后不补发。先看那件事还成不成立，已经不成立的仍是 `obsolete`。别的 Coordinator 不受影响。怎么设见「Coordinator 的 HTTP 接口」的 `noticeMute`。
- 了结的原因（`delivered`、`seen`、`obsolete`、`expired`、`no_targets`、`off`、`muted`）见术语表「通知了结」；了结一周后连同投递行删掉，每个 Coordinator 最新的那条留着，所以 `noticeId` 不会重复出现。升级前已经攒在表里的通知，第一次扫到时按同样的规则了结或发出。

#### 页面提醒（API 208）

开着的页面自己弹 Coordinator 的通知、播放提示音，不经过推送服务。Server 只负责不让同一台设备收到两次：

| 接口 | 请求 | 成功响应 |
|---|---|---|
| `PUT /api/stream/:streamId/alerts` | `StreamAlertsInput { notifies, endpoint }` | 204。这条推送连接背后的页面负责提醒：`notifies` 是它弹得了系统通知，`endpoint` 是这个浏览器持有的推送订阅，没有就是 null。再说一次就替换，连接断了登记就没了 |
| `POST /api/stream/:streamId/alerts/claim` | `StreamAlertClaimInput { key }` | `200 StreamAlertClaim { show }`。页面弹或响之前问，`show` 为 false 就什么都不做 |

- 两条都只认建立这条连接的登录，连接不在或不是它建的返回 404 `stream_not_found`；命令行客户端和会话凭据不能调用。`endpoint` 只在本账号的订阅里找，找不到当没有。
- 通知第一次投递时，开着这一类的账号的每条 `GET /api/stream` 连接收到一次 `{ type: "notice", key, notice }`：`notice` 就是 Web Push 里的那一份，`key` 是 `noticeId`。重试不再发。
- 登记过而且 `notifies` 为真的浏览器，它的订阅等 3 秒再发；这期间被认领了，那一行记成 `sent`，不调推送服务。没登记的订阅立刻发，不受别的页面影响。
- `show` 为 true 要同时满足：这条通知是这个 Server 进程发出的事件、到现在不超过 10 秒，这个浏览器的订阅还没开始发、也没有别的页面认领过。`notifies` 为 false 的页面（只响不弹）也要认领，但不算弹过，Web Push 照发。
- 一个订阅都没有时，有能弹的页面就等 3 秒：认领了了结成 `delivered`，没有就是 `no_targets`。
- 登记和认领只在内存里。Server 重启后页面重连、重新登记；重启之前发出的事件认领不了，还没了结的通知由新进程重新发一次事件，页面按 `key` 去重。

#### 通知类型和提示音（API 209）

Coordinator 的六类通知（`question`、`review`、`flag`、`router_stopped`、`reply`、`question_reminder`）哪些要、各用哪个提示音，账号级，所有设备共用。类型在 `packages/http/src/notifications.ts`。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/notification-settings` | — | `NotificationPreferences { settings, sounds, updatedAt }` |
| `PUT /api/notification-settings` | `NotificationSettings { events }`，strict | 同上 |

- `events` 的键是六类，每类 `{ notify, sound }`。`sound` 是 `{ kind: 'none' }`（照样通知，只是不响）或 `{ kind: 'builtin', id }`，`id` 是 `BUILTIN_SOUND_IDS`（`@vibench/connection/notification-sounds`）八个之一，或 `{ kind: 'custom', id }`，`id` 是 `sounds` 里的一个（API 210，见下面「录的提示音」）。
- 没保存过：六类都开、各用 `DEFAULT_SOUNDS` 里的音，`updatedAt` 为 null。PUT 是整体替换，恢复默认就是把默认值存一遍。
- **错误**：少一类、多一类、不认识的内置音、多余的字段都是 400 `invalid_request`；`custom` 的 `id` 不是这个账号的，404 `sound_not_found`。都不保存。未登录 401。
- **关掉一类**（`notify` 为 false）：这个账号的页面收不到这一类的 `notice` 事件，它的订阅不建投递行。
- **提示音由页面选**：Server 只存，`notice` 事件里不带。
- **推送**：每次 PUT 成功都发 `notification_settings.updated`，只给这个账号的连接，见「推送」。
- 表是 `notification_settings`（`userId` 主键，`settings` JSON，`updatedAt`），服务是 `apps/server/src/domain/notification-settings.ts` 的 `NotificationSettingsService`。

#### 录的提示音（API 210）

用户自己录的提示音，账号级，最多 12 个。声音在网页里录、去掉首尾静音、调好音量、编码，Server 只存。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/notification-sounds?name=…` | 正文是 WAV 的原始字节 | 201 `NotificationPreferences`，新的在 `sounds` 最后 |
| `GET /api/notification-sounds/:id` | — | WAV 的字节，`audio/wav`，`Cache-Control: private, max-age=31536000, immutable`：同一个 `id` 的内容不会变 |
| `PATCH /api/notification-sounds/:id` | `{ name }`，strict | 200 `NotificationPreferences` |
| `DELETE /api/notification-sounds/:id` | — | 200 `NotificationPreferences` |

- `sounds` 是 `{ id, name, durationMs, createdAt }[]`，按录的先后排，不带字节。
- **只收一种文件**：`encodeWav`（`@vibench/connection/notification-sounds`）写得出的那种，44 字节的头、PCM、单声道、16 位，采样率 24000，时长 0.2 到 5 秒，不超过 260,000 字节。Server 只核对头和长度，不解码；头里任何一个字节不对都拒绝。上限和 `encodeWav`、`readWavHeader` 两边用同一份。
- `name` 去掉空白后不能为空，最多 20 个字（按字符数，不按 UTF-16 码元），原样保存，可以重名。
- **删除**时，设置里用到它的类型在同一个事务里改回各自的默认音，开关不变。
- **错误**：名字不合要求 400 `invalid_request`；文件不合要求 400 `sound_invalid`，`detail` 写哪里不对；太大 413 `request_too_large`；已有 12 个 409 `sound_limit_reached`；不存在、已删除或是别的账号的 404 `sound_not_found`。
- **推送**：三种写都发 `notification_settings.updated`。
- 表是 `notification_sounds`（`wav` 是 BLOB，不走文件层，跟着库一起备份），随账号删除。服务是 `apps/server/src/domain/notification-sounds.ts` 的 `NotificationSoundsService`。

## 稳定版更新（API 134，从网页更新 API 197，跳过的版本和等设备程序 API 198）

类型在 `packages/http/src/version.ts`，方案见 `kb/plans/2026-12-23-in-app-update/index.md`。五个接口都只给网页登录用：命令行客户端答 403 `client_not_allowed`，会话令牌答 403 `session_not_allowed`。除 `GET` 外，做完都返回最新的 `UpdateStatus`。

| 接口 | 做什么 |
|---|---|
| `GET /api/update` | 读状态，不触发检查 |
| `POST /api/update/check` | 现在查一次。能直连时通常 1 秒内，要换代理时可能多等十几秒，最多 60 秒，有其他平台的设备时再加最多 25 秒。查不到时照常 200，原因在 `error`。关掉每天的检查后仍能用。`own_build`、`not_installed` 答 409 `update_blocked` |
| `POST /api/update/download` `{version}` | 开始下载，202。正在下载或已经下载好同一版时也是 202，不重复开始。409 `update_changed`：清单里的已经不是这一版，回答之前重新查过，之后读到的就是新的。409 `update_blocked`：不能从网页开始，原因同 `blocked`；正在下载别的版本时也是它 |
| `POST /api/update/restart` `{version}` | 用下载好的那一版重启更新，202。已经在用这一版重启时也是 202。正在下载别的版本时，先取消那次下载。409 `update_not_ready`（没有下载好，或不是这一版）、`update_blocked` |
| `POST /api/update/cancel` | 取消网页发起的下载，或重启前的检查（下载好的留着），等它停下才回答，200。没有在做的也是 200。已经开始重启，或是终端发起的，409 `update_not_cancellable` |

- `version` 只能是三段数字，不能带网址或路径，多出的字段答 400。
- 更新程序没有启动起来：502 `update_start_failed`，什么都没改，`message` 里写要在终端运行的命令。
- **成功只看 `run.state`**。换不回去时（`failure.outcome` 是 `stuck`）运行的也是新版本，那时 `state` 是 `failed`，`blocked.code` 是 `unfinished`。
- `failure.message` 给用户看，终端打印同一句，第一句能单独成立。`failure.code` 可能来自别的版本写的进度，不认识的按「其余」处理。
- 推送 `update.changed`：阶段或结果变了，`latest`、`ready` 有了或没了；下载时最多每秒一次。
- 重启期间和新版本确认正常之前，网页接口答 503 `updating`，见上文。

**跳过的版本**（API 198）：`latest`、`ready` 和 `run` 都带 `skipped: { version, notes }[]`，是装着的那一版和它之间各版的说明，新的在前，不含它自己。它自己的仍在 `notes`。来自公开清单的 `recent`（见[发布说明](deployment.md)「`release.json`」），按版本号比，装着的版本不在 `recent` 里也算得对。清单没有 `recent`、进度文件是旧版本写的、自己编译的包和回滚，都是空数组。

**等其他平台的程序**（API 198）：公开的版本先只有主机用的包，Linux 和 Intel Mac 设备用的程序由 GitHub 随后附加。这时更新主机，这些设备可能连不上，所以晚一点提示（`src/domain/update-waiting.ts`）。

- `waiting` 是 `{ version, platforms, devices } | null`：哪一版、缺哪些平台、哪几台设备用得上（名字）。只算没移除的、在线或 7 天内连过的设备。没有这样的设备时不查也不等。
- **等的时候 `latest` 是 null**，每小时查一次（开着每天检查时）。程序齐了就提示，`waiting` 变回 null。
- **从第一次看到这一版起满 24 小时照常提示**：`latest` 和 `waiting` 都有值，网页写明哪几台可能连不上。第一次看到的时间记在 `run/update-seen.json`，Server 重启不会重新算。
- 清单的 `devices` 里有的平台，公开时就带着程序，不用等。读不到 GitHub 和没有程序一样算缺：那时主机也给不了设备。
- `POST /api/update/download` 不看 `waiting`：不等的人在终端运行 `vibench upgrade`，它说同样的话，再问要不要现在就更新。

`GET` 的四个旧字段：current 是安装版本（开发环境为 null），latest 只在有新版、又不用等程序时包含 version、纯文本 notes、skipped 和 affectsPhone（接口或隧道有变动或未知）。checkedAt 是上次成功的 Unix 毫秒数，失败时保留上次结果，error 只给简短原因。未查过时 latest、checkedAt 为 null，无错误时 error 为 null。读取不触发检查。

仅稳定安装且开启检查时，启动一分钟后、此后每 24 小时下载公开清单（等程序时每小时），最多 64 KiB，不发送用户信息。结果只在内存里。清单和设备程序的 JSON 由命令行去取，直连不通时依次换这台 Mac 上设过的代理，顺序见[部署](deployment.md)「升级与回滚」。日志记一行用了哪种走法，不写代理的地址。

## 登录

**来源只看可信上下文**：经中转的设备通道进来的请求带着进程内的可信上下文（见「设备隧道」），是 `tunnel`；网络 listener 收到的请求一律是本机入口 `local`。任何请求头都改变不了来源，`X-Vibench-Ingress` 不再被读取，本机伪造它不开启任何远程权限，设备删改它也不会降为本机。本机浏览器用密码登录，命令行客户端可用经批准的令牌（API 59，见「命令行客户端」）。本机入口的 cookie 只认密码登录：通行密钥登录的 cookie 在本机入口当作没登录（401，不续期、不删过期行），即使它是当前主机身份的（安全审阅第 12 条，API 6）；所以被盗的托管 cookie 在本机入口（127.0.0.1，dev 的 tailnet 转发）没有用。通行密钥的登录、注册、补验和配对链接的兑换只在设备通道里进行。设备通道里的密码登录在路由层就被拒（传输错误 `route_not_allowed`），应用层再兜底返回 403 `password_not_allowed`；本机入口调用五个通行密钥接口返回 403 `tunnel_required`，在读 cookie 和正文之前，不发预认证 cookie。

**配置**：`VIBENCH_WEB_ORIGIN` 是托管网页的 origin（正式环境 `https://app.vibench.dev`），与子设备用的 `VIBENCH_PUBLIC_URL` 无关。只接受 HTTPS 或 HTTP localhost，不接受用户名密码、路径（末尾斜杠除外）、query 或 fragment，存储为无末尾斜杠的 origin。通行密钥的 RP ID 是它的 hostname；RP 和 expectedOrigin 只来自这项配置，不从 URL 或请求头推。未配置时设备通道里登录方式的 passkey 为 false，生成配对链接返回 503 `web_origin_missing`。`VIBENCH_HOST_NAME` 是配对时告诉设备的主机名，1–60 个字符、原样保存，缺省是系统主机名去掉末尾的 `.local`；它只给人辨认，不是身份。

下表接口不用登录：

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/auth/methods` | — | `AuthMethods { ingress, password, passkey, webOrigin, accountMissing }`：本机 `{ ingress: 'local', password: true, passkey: false }`；设备通道 `{ ingress: 'tunnel', password: false, passkey: <配置了 web origin> }`；webOrigin 未配置为 null。`accountMissing`（API 164）在本机入口、库里还没有用户时为 true，建了用户就是 false；设备通道固定 false，不读库 |
| `POST /api/auth/login` | `{ username, password }` | 本机 `200 { user }` 并设置 cookie；设备通道 403 `password_not_allowed` |
| `POST /api/auth/passkey/login/options` | — | 设备通道：WebAuthn 认证选项；不限制 allowCredentials，要求 userVerification |
| `POST /api/auth/passkey/login` | WebAuthn 认证回应对象，直接作为请求体 | 设备通道：`200 { user }` 并设置 cookie |
| `POST /api/auth/passkey/link` | `{ token }` | 设备通道：`200 PasskeyLinkState { expiresAt, host: { id, name, publicKey } }` |
| `POST /api/auth/passkey/register/options` | `{ token }` | 设备通道：WebAuthn 注册选项；可发现凭据和用户验证均 required |
| `POST /api/auth/passkey/register` | `{ token, name, response }`；response 为 WebAuthn 注册回应对象 | 设备通道：`200 { user }` 并设置 cookie |

下表接口需要登录，本机和设备通道都可以：

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/auth/logout` | — | 204，结束当前登录、删 cookie；见下文「撤销」 |
| `GET /api/auth/me` | — | `200 { user }`，失效为 401 |
| `GET /api/relay/status` | — | `200 HostRelayStatus`，见「配对链接」 |
| `POST /api/relay/join` | `RelayJoinRequest` | `200 HostRelayStatus`，见「本机网页加入中转」 |
| `GET /api/passkeys` | — | `200 { passkeys: Passkey[] }`，按添加时间从旧到新，同一时间按 id |
| `PATCH /api/passkeys/:id` | `{ name }` | `200 { passkey: Passkey }`，不存在为 404 `not_found` |
| `DELETE /api/passkeys/:id` | — | 204，不存在为 404 `not_found`；见下文「撤销」。通行密钥登录要新近验证 |
| `POST /api/passkey-links` | — | `200 PasskeyLink { url, expiresAt }`；不能生成时 409/503，见「配对链接」。通行密钥登录要新近验证 |
| `POST /api/auth/passkey/verify/options` | — | 只在设备通道：WebAuthn 认证选项，`allowCredentials` 只有这个登录的那把钥匙，要求 userVerification；本机入口 403 `tunnel_required` |
| `POST /api/auth/passkey/verify` | WebAuthn 认证回应对象，直接作为请求体 | 只在设备通道：`200 PasskeyVerification { verifiedUntil }`；见下文「敏感操作与补验」 |

`user` 为 `{ id, username }`。`Passkey` 为 `{ id, name, createdAt, lastUsedAt, usable }`：未使用的 lastUsedAt 为 null；`usable` 表示它是为当前 RP 和当前主机 ID 添加的，现在能登录，放弃中转资格、换了主机身份或 web origin 之后为 false。列表包含所有记录（包括不可用的），不暴露 user handle、凭据 ID 或公钥。名字不能为空或只有空白，最多 60 个 Unicode 字符；通过校验后原样保存，失败为 400 `invalid_request`。

本机的密码登录默认保持 180 天（`VIBENCH_LOGIN_TTL_DAYS`），设备通道的通行密钥登录 30 天（`VIBENCH_PASSKEY_LOGIN_TTL_DAYS`，安全审阅 B-O1，API 6）：托管登录的 cookie 在网页的 IndexedDB 里、经中转在哪里都能用，所以短一些。两种都在每次使用时从这一刻重新算起（最多每小时写回一次），续期时 `Set-Cookie` 的 Max-Age 跟着各自的期限；闲置满期限就到期。API 6 之前按 180 天签的通行密钥登录，迁移 `login_verification` 把到期缩到最后一次使用之后 30 天（本来更早的不变），也就是新规则从它们最后一次使用起本来会给的期限，不多给。密码登录按 TCP 对端分成回环、非回环两组，不读转发头。同组共享计数，连续输错 5 次后该组锁定 10 分钟，另一组仍能登录。锁定期过后再输错一次立即重新锁定，直到该组登录成功。设备通道的密码请求和通行密钥登录都不触发或使用这个节流，已经登录的浏览器不受影响。

### 配对链接

`POST /api/passkey-links`（本机密码登录或设备通道里的通行密钥登录都可以）和命令行 `relay pair-link` 生成同一种链接：`<VIBENCH_WEB_ORIGIN>/#offer=<b64>`。`<b64>` 是 UTF-8 JSON 的无填充 base64url，JSON 只有这五个键、按这个顺序：`{ format: 1, relayUrl, hostId, hostPublicKey, token }`（类型 `PairingOffer`）。relayUrl 和 hostId 来自主机的注册，hostPublicKey 是主机 Noise 静态公钥（canonical base64url，32 字节），token 是 32 字节 CSPRNG 的 canonical base64url（43 个字符）。链接里没有主机名、cookie 或私钥。数据库只存 token 的 SHA-256，另存生成时的 hostId 和 hostPublicKey 快照。

链接 15 分钟有效、只用一次；生成新链接在同一事务里作废此前未使用且未过期的链接，命令行和网页生成的互相作废。兑换（`link`）、取注册选项和注册都先核对主机现在能配对，再查链接：失效顺序为已使用（`passkey_link_used`）、已作废（`passkey_link_revoked`，包括快照与主机现在的 hostId 或公钥不同，即重新加入中转或换了 Noise 密钥）、已过期（`passkey_link_expired`），找不到或 token 不是 43 个 base64url 字符为 404 `passkey_link_invalid`。只有有效的 token 才在 `link` 的响应里得到主机自己报的 `{ id, name, publicKey }`，主机名不匿名泄露。取消系统面板不调用注册提交，链接仍有效；验证失败、凭据重复都不消耗链接；并发注册只有一次成功。注册事务里再查一次链接、主机身份和凭据，任何一步失败整个回滚。

**能不能生成**由一条规则决定，账号页的状态接口、HTTP 生成、兑换和命令行都用它，只看主机存下来的状态，不看连接此刻通不通：

| 情况 | 错误 |
|---|---|
| 没加入中转 | 409 `relay_unjoined` |
| 资格被撤销 | 409 `relay_revoked` |
| 中转开关关着 | 409 `relay_disabled` |
| 没有 `VIBENCH_WEB_ORIGIN` | 503 `web_origin_missing` |
| Noise 身份文件不可用（缺失、损坏、权限不对），或注册文件读不出、状态目录被别的进程占着（这时不当作没加入） | 503 `host_identity_unavailable` |

已加入、开着、身份完整时，控制连接暂时连不上（`connection` 为 `connecting` 或 `error`）照样可以生成；设备要等主机连上中转才能用它。没有中转状态目录的 Server（只在内存测试里）当作没加入。

`GET /api/relay/status` 返回 `HostRelayStatus`：

```json
{ "host": { "id": "rh_…", "name": "Atlas" }, "membership": "joined", "enabled": true, "connection": "connected", "direct": null, "pairing": { "available": true, "reason": null } }
```

`direct` 在直连已开启且正在监听时为 `{ "url": "<直连地址>" }`，其他时候为 null。`host.id` 未加入时为 null；`membership` 为 `unjoined`、`joined`、`revoked`；`connection` 为 `stopped`、`connecting`、`connected`、`error`；`pairing.reason` 是上表的错误码之一，可用时为 null。不含凭据、密钥或 token；连接出错不改变 membership。状态变化没有推送事件，账号页打开时读取即可。

**命令行**：`vibench relay pair-link`（dev 为 `pnpm relay pair-link`；旧名 `passkey-link` / `pnpm passkey:link` 是它的别名，输出同样的新格式）。Server 运行时经状态目录的 owner socket 由 Server 生成，只需要状态目录；Server 停着时拿同一把 owner 锁，用自己的配置和数据库做同一个事务（需要 `VIBENCH_DB_PATH`、`VIBENCH_AGENT_KEY` 或 `VIBENCH_DISPATCHER_SECRET`、`VIBENCH_WEB_ORIGIN`）；锁被占又没有 socket 回应时报 `state_busy`，不写库。资格不满足时以错误码退出，不能绕过。链接只打到标准输出（连同到期时间和终端二维码），不进日志；命令不重启 Server 或 Dispatcher。

### 本机网页加入中转

API 152 新增 `POST /api/relay/join`。请求、专有错误码和成功响应分别见 `@vibench/http` 的 `RelayJoinRequest`、`RelayJoinErrorCode`、`HostRelayStatus`。只收 `application/json` 正文 `{ "code": "vb_…" }`。API 159 起，`code` 与管理命令和中转首帧的 `join.invite` 都接受两种格式，严格匹配 `^vb_[0-7][0-9abcdefghjkmnpqrstvwxyz]{25}$` 或 `^ri_[A-Za-z0-9_-]{43}$`。仅网页和终端粘贴时去掉首尾空白，保留大小写，网页提交后清空输入。不得把码放进 URL、日志、持久存储或重试队列。

只接受安装版浏览器入口上密码登录的 Cookie。通过入口和版本检查后，Origin 必须精确等于本次 Host 对应的标准来源，`localhost` 和 `127.0.0.1` 之间也不能交叉提交。Sec-Fetch-Site 如有必须是 `same-origin`。即使带有 Cookie 也拒绝 Authorization 和 X-Vibench-Session。来源或凭据组合不符合要求时返回 403 `relay_join_forbidden`，不占用各地址共用的每分钟五次限额。

Server 只向 `wss://relay.vibench.dev/ws` 尝试一次。成功表示登记已保存，连接可能还在建立。沿用上面的状态视图，按 `pairing.available` 判断能否生成配对链接。已加入但暂时断线等主机重连。成功和错误均为 `Cache-Control: no-store`，错误没有准入码、凭据或底层异常。例如回包丢失时，HTTP 502 返回

```json
{ "error": { "code": "join_unknown", "message": "加入结果未确认，准入码可能已用。请先检查本机状态，不要重试。仍未确认请联系 vibench-support@intake.llc，不要发送准入码。" } }
```

| HTTP | error.code | 含义与处理 |
| --- | --- | --- |
| 400 | `invalid_request` | 非 JSON、结构错误、额外字段（包括 url 或 command）或带查询参数。 |
| 400 | `invite_invalid` | 格式不对或中转不认识，请重新复制完整的准入码。 |
| 401 | `unauthorized` | 先登录本机网页。 |
| 403 | `relay_join_forbidden` | 主端口、隧道（含直连）、会话、CLI 客户端、跨站或来源不明。子设备监听器不开放这条路由，返回 404。 |
| 409 | `already_joined` | 包括已关闭或已撤销的旧登记。刷新状态，不覆盖或自动退出。 |
| 409 | `invite_used` | 码已用，不能据此判断哪台主机加入。 |
| 410 | `invite_revoked` | 码已撤销，查看本机状态并联系维护者。 |
| 409 | `relay_full` | 兼容旧中转。已满，未扣码，在有效期内稍后再试。 |
| 409 | `relay_waiting` | 兼容旧中转。暂时没有空位，未扣码，在有效期内稍后再试。 |
| 409 | `relay_full_manual` | 所有码满额时均未扣码，可在有效期内再试。手工码联系发码人。 |
| 410 | `invite_expired` | 码已过期（手工码或自建中转）：请联系发码人。 |
| 410 | `invite_expired_linked` | 申请码已过期，用原邮箱获取新的七天准入码。 |
| 413 | `request_too_large` | 正文超过 1024 字节。 |
| 429 | `rate_limited` | 每台主机的网页在最近 60 秒最多提交 5 次，含格式错误。中转也可独立限流。 |
| 503 | `relay_state_error` | 本机状态不可用或发送前写入检查失败，检查配置和存储权限。 |
| 503 | `relay_unreachable` | 尚未发出兑换请求，先检查网络。 |
| 503 | `relay_checking` | 中转暂时无法核对名额，这次没有用掉码，稍后再试。 |
| 503 | `relay_unavailable` | 服务繁忙、关闭中或不支持当前中转协议（也是不声明新结果的旧中转的通用拒绝）。 |
| 502 | `join_unknown` | 发出后断线、超时、回包异常或登记保存失败，结果未确认。 |

API 160 起细分上面五个中转拒绝。Server 向中转发 join 时在 WebSocket 子协议里同时提供 `vibench-relay-v1` 和 `vibench-relay-join-outcomes-v1`（`RELAY_JOIN_OUTCOMES`）；中转仍回 `vibench-relay-v1`，只对提供了后者的客户端发 `relay_full_manual`、`invite_expired_linked`、`relay_checking`（`@vibench/connection/relay`），对其他客户端（包括只认旧回复的稳定版）沿用 `capacity`、`service_unavailable` 等旧的通用拒绝。旧中转不认识这个提议，照常工作。这些码都没有用掉准入码；中转发来不认识的码或畸形回复仍是 `join_unknown`，不当成可重兑。API 219 起只在 `invite_expired_linked` 附「获取准入码」（`https://vibench.dev/survey#code`）。`join_unknown` 先读本机状态，仍未确认才联系 vibench-support@intake.llc，不要发送准入码。

**不自动重兑**。遇到 `invite_used`、`invite_revoked`、`join_unknown` 或浏览器未收到 HTTP 回应，先读 `GET /api/relay/status`。本机确认已加入就继续连接，无法确认时联系维护者核对。即使本机没有登记，码也可能已被消耗。

### 通行密钥

**user handle**：`SHA256(UTF8('vibench-passkey-user-v1\0') || U32BE(byteLength(hostId)) || UTF8(hostId) || U32BE(byteLength(userId)) || UTF8(userId))`，32 字节（`@vibench/connection/passkey` 的 `passkeyUserHandle`，返回 canonical base64url，Server 和网页共用）。注册选项的 `user.id` 是它的 base64url；`user.name` 和 `displayName` 是 `<用户名> @ <主机名>`，只给系统的通行密钥选择器看。同一个账号在另一台主机（另一个 hostId）得到另一个 handle。数据库存 canonical base64url 的 handle 和添加时的 hostId。

**注册**：excludeCredentials 只列当前 RP 且当前 hostId 的凭据，不可用的旧记录不妨碍在新身份下重新添加。注册成功直接登录（一次系统验证）。

**登录**：按凭据 ID、当前 RP 和当前 hostId 找记录。找不到时看回应里的 userHandle（没有公钥，验不了签，只作分类）：等于本机当前 hostId 和账号算出的 handle，是这台主机做过、现在没有的钥匙，401 `passkey_unknown`，错误对象是 `{ code, message, userId }`；不等或没有，401 `passkey_other_host`，不带 `userId`。所有主机共用 `app.vibench.dev` 这一个 RP，系统的选择器会同时列出别的主机的钥匙，网页拿 `userId` 自己核对过才让浏览器忘掉这把钥匙，主机说什么都不算（`kb/docs/web/login.md`「通行密钥和共用的 RP」）。只有已经拿着本机 handle 的人才拿得到 `userId`。重新加入中转之前的钥匙算 `passkey_other_host`：身份文件从备份恢复后旧 hostId 可能回来，那时它们又能用。找到记录之后，校验 origin、RP ID、用户验证和计数器；回应里的 userHandle 必须非空且等于记录值，否则 401 `passkey_failed`。验签之后在事务里复查记录还在、计数器没变、RP 和 hostId 还是当前的，才消费挑战、写计数并建登录，验签期间被删除或主机身份变了都不会复活。设备通道只接受这样建的通行密钥登录：每个请求核对登录对应的通行密钥仍是当前 RP 和 hostId 的，旧身份的登录即使还在库里也是 401。

**挑战与预认证**：WebAuthn challenge 是有效期 5 分钟的签名票据，绑定用途、浏览器预认证 cookie，注册时还绑定链接。匿名申请不在 Server 占位，其他人的请求不能挤掉尚未过期的挑战。完整验证成功并复查业务条件后才同步消费；并发或重放不能重复登录。无效签名不消费挑战或链接。Server 重启换签名密钥，旧挑战失效。options 响应设置 HttpOnly、SameSite=Strict、Path=/api/auth/passkey、Max-Age=300 的 `vibench_preauth_login` 或 `vibench_preauth_register`；Secure 沿用登录 cookie 配置，用途分开，后续同用途选项复用绑定值。options 响应 no-store，拒绝 Origin 不匹配 `VIBENCH_WEB_ORIGIN` 或 Sec-Fetch-Site=cross-site 的请求（设备通道里 Origin 由主机按配置写入）。Server 只保存已成功消费挑战的哈希及到期时间，上限 4096 条，到期后在校验时回收；满额时完成验证的新兑换返回 503 `passkey_busy`。

**旧数据**：第 4 期之前的通行密钥从未发布，迁移 `pairing_hosts` 删除了它们和用它们建的登录，未用的旧注册链接标为作废，用过的留着；密码登录和业务数据不变。

### 敏感操作与补验

（安全审阅 B-O1，API 6；推送订阅 API 7，决定 46）托管登录是一个经中转在哪里都能用的 bearer cookie，偷到它的人能做的事受 30 天的期限和退出、删钥匙约束。为了不让它被悄悄变成更持久的访问，下面这些操作要求通行密钥登录在 5 分钟内做过一次用户验证（UV，iPhone 上就是面容 ID）；本机入口的密码登录从不要求。通行密钥的登录和注册本身算一次。

| 操作 | 为什么算 |
|---|---|
| `POST /api/cli/authorizations/:code/approve` | 批准命令行客户端领取长期令牌 |
| `PATCH /api/cli/clients/:id` 带 `permission` | 改变已批准客户端的权限 |
| `POST /api/passkey-links` | 配对链接能注册一把新的通行密钥，比被盗的登录活得久 |
| `DELETE /api/passkeys/:id` | 删掉用户自己的钥匙，连同用它的登录和推送订阅 |
| `POST /api/devices/pairings` | 配对码让一台新机器拿到 Dispatcher 的凭据 |
| `PUT /api/devices/:subId/access/:masterId` | 把子设备的 SSH 公钥装进主设备，是系统级的访问 |
| `POST /api/push/subscriptions`，只在新建时 | 新的 endpoint 是一个新的接收者：退出、到期都不删它，直到删那把钥匙，它一直收得到关注事项的摘要（项目名、Issue 标题、出错文字，以及提问、plan 或最后一段回复） |
| `PUT /api/claude-api-credentials`、`DELETE /api/claude-api-credentials` | 保存、更换或清除全账号共用的 Claude API Key |
| `POST /api/claude-api-credentials/test`，带 `apiKey` 时 | 让主机使用这次输入的凭证请求 Claude API |

清单是 `apps/server/src/http/api-contract.ts` 的 `API_PASSKEY_VERIFICATION`（`routes`、只在新建时的 `creating`、涉及指定字段的 `changing`），随接口指纹。`routes` 的检查在找对象和读正文之前：过期时，不存在的 id 同样是 403 `passkey_verification_required`，什么都没做，通道和登录照常。

**推送订阅为什么只在新建时要求**：账号页打开时，网页会在后台把浏览器的同一个订阅（主机列表里已经有的 endpoint）的钥匙重交给主机（对账），那时不能弹面容 ID，所以这条路不要求。它借不来新的访问：

- 主机按 endpoint 找订阅。endpoint 是推送服务给某个浏览器的投递地址，知道它只能往里发、收不到；推送服务只投给注册了它的那个浏览器。重交只能对主机已有的 endpoint 换 `p256dh`、`auth`，攻击者换成自己的钥匙也只是让那台浏览器解不开（和删订阅一样是打断，删订阅本来就不要求），收不到任何内容。
- 重交只对同一账号、同一入口、同一主机 ID、同一把通行密钥开的订阅生效；别的钥匙开的、本机开的都是 409 `push_subscription_scope_mismatch`，不改。
- 指向攻击者自己推送服务的 endpoint 主机上一定没有，只能新建，新建就要求 UV。

不算的写操作：

- 业务操作（Issue、会话、消息、回答、plan、提示词、模板、各种设置）：让 Agent 在 Mac 上做事是这个应用的用途，每次都要面容 ID 会让手机上的日常使用不可用；它们都留在时间线上，用户看得到。
- 重交同一推送订阅的钥匙（见上）。
- 只收窄访问的撤销（`DELETE /api/devices/:id`、`DELETE /api/devices/:subId/access/:masterId`、删推送订阅）：最坏是打断使用，都能在 Mac 上恢复；断开这台主机时网页还要自动删自己的订阅。
- 改设备的 SSH 地址（`PATCH /api/devices/:id`）：子设备连主设备时核对的主机公钥是授权时主设备自己的 Dispatcher 报的（`access.authorize` 的 `hostKeys`），不是从地址取的，所以改地址只会让连接失败，引不到别的主机。
- 改名（通行密钥、推送订阅）。

**补验**：

1. `POST /api/auth/passkey/verify/options`（无正文）返回 WebAuthn 认证选项：`allowCredentials` 只有这个登录用的那把钥匙（带 transports），`userVerification: 'required'`。挑战 5 分钟有效，绑定这个登录，不用预认证 cookie。
2. 浏览器 `navigator.credentials.get` 之后，把回应原样作为 `POST /api/auth/passkey/verify` 的正文，得到 `200 PasskeyVerification { verifiedUntil }`（现在加 5 分钟）。验签之后在同一事务里复查钥匙还在、计数器没变、仍是当前 RP 和主机 ID 的、这个登录还是用它建的，才消费挑战、写计数和使用时间、把这个登录的验证时间设为现在。
3. 别的钥匙（同账号的也不行）、别的登录或别的用途（登录、注册）的挑战、没有 UV、挑战用过或过期、回应带了与记录不同的 user handle：401 `passkey_failed`，什么都不写，重新取选项再试。登录已被删或到期是 401 `unauthorized`，和其他接口一样。
4. 本机入口调这两个接口：403 `tunnel_required`；没登录：401 `unauthorized`。

验证时间记在登录上（`logins.verifiedAt`），同一登录的别的通道也算；验证不续期登录，续期也不刷新验证。

403 `passkey_verification_required` 不是退出登录。网页怎么请用户补验、什么时候重发，见 `kb/docs/web/login.md`「敏感操作前的补验」。

### 撤销

每个本机或设备通道的 `GET /api/stream` 和每条已绑定登录的设备通道都按登录登记在 `StreamRegistry`（`relay/streams.ts`）。登录被撤销时，它们在撤销的事务提交后同步关闭，不等客户端再发请求，也不靠客户端合作；登记后立即复查登录仍有效，「认证之后、登记之前被撤销」的也会关掉。撤销钩子只听得到本进程里的改动，所以登记表里有东西时，还每隔 `streamPingMs`（15 秒，与推送的 ping 同周期）按登录复查一次库里的登录（每个登录一次索引读，空着时不读）：命令行找不到 owner socket 而直接改库（命令行与 Server 的 state dir 不同，或 Server 的中转模块启动失败）时，存量的推送和设备通道在一个周期内关闭，不再活到到期计时器（安全审阅第 13 条）。

| 什么时候 | 结束哪些登录 | 关闭 |
|---|---|---|
| `DELETE /api/passkeys/:id` | 用它建的全部登录（同一事务里删通行密钥、登录和用它开启的 Web Push 订阅，所有设备上的都删，待重试的发送一并取消） | 这些登录的全部推送和设备通道，204 返回时已经关闭；设备删自己正在用的钥匙，自己的通道也会断。别的钥匙不受影响 |
| `POST /api/auth/logout` | 当前这一个登录 | 同一登录的其他设备通道和本机推送；发起退出的设备通道先退出登记，送完 204 后由设备关闭（主机 5 秒后兜底）。配对和推送订阅不动 |
| 登录到期 | 到期的登录 | 定时器到点关闭，没有任何请求也生效；之后的请求 401。续期（每小时最多一次）把关闭时间推后，推送的 ping 不续期 |
| 改密码（`user:set`），加 `--rename` 时连用户名一起改 | 这个用户的全部登录和命令行客户端（与改密码同一事务），通行密钥本身不删，用户 id 不变 | 全部连接。Server 运行时命令行经 owner socket 交给 Server 做；停着时拿 owner 锁改库，下次启动自然没有旧连接；锁被占且 socket 不在就报 `state_busy` |
| `relay leave`、重新加入 | 全部通行密钥登录；本机密码登录留着 | 全部设备通道（中转连接本来就断开）与这些登录的推送；钥匙留在列表里，`usable` 变为 false。为旧主机 ID 开启的 Web Push 订阅删掉，本机入口的留着 |
| Server 停着时 `relay leave`、`join`（命令行走离线路径） | 命令行有 `VIBENCH_DB_PATH` 时当场删掉全部通行密钥登录（只删登录，订阅照「订阅归谁」留着、停发；`vibench relay` 会传 live 的数据库）；没有时标准错误里说明，留给下一行 | 这时没有 Server，也就没有连接 |
| Server 启动 | 不属于当前 RP 和主机 ID 的通行密钥登录（主机没加入时是全部）：Server 停着时换了身份、换了 `VIBENCH_WEB_ORIGIN`，或者从备份放回了状态目录。中转状态读不出（注册文件坏了、状态目录被占）时不知道当前身份，不删 | 在开始接受请求之前，这时还没有连接 |

退出、到期、改密码不删 Web Push 订阅（「Web Push 通知」）。HTTP 类型见 `packages/http/src/auth.ts`。实现与行为测试在 `apps/server/src/auth/`（`pairing.ts` 是能不能配对、链接格式和状态视图）、`test/pairing.test.ts`、`test/passkeys.test.ts`、`test/revocation.test.ts`、`test/ingress.test.ts`，本机入口的 cookie 只认密码登录、启动和离线撤销、30 天和补验在 `test/hosted-login.test.ts`。

## Claude API 凭证

每个账号保存一份 Key，设备共用。接口只认 Web 登录，归属从登录取。

| 接口 | 正文和结果 |
|---|---|
| `GET /api/claude-api-credentials` | `200` 返回 `ClaudeApiCredentialsView`。 |
| `PUT /api/claude-api-credentials` | `{ apiKey }`。保存或更换 Key，清除余额告警，`200` 返回新视图。 |
| `DELETE /api/claude-api-credentials` | 清除凭证和这份凭证的余额状态，幂等，返回 `204`。 |
| `POST /api/claude-api-credentials/test` | `{ apiKey }` 测试待保存的 Key，省略字段或正文时测试已保存的 Key。`200` 返回 `{ ok: true }` 或 `{ ok: false, error: { code, message } }`。 |

凭证接口的登录后响应带 `Cache-Control: no-store`。保存和测试读完正文后重新核验登录，已退出或过期会返回 `401 unauthorized`。保存和测试待保存 Key 此时也核对最新的通行密钥补验时间。

视图字段是 `configured`、`keyPreview`、`unreadable`、`balanceLowAt`、`updatedAt`。保存后只显示 Key 的前七位和后四位，中间用省略号。十一位以内只显示省略号。`configured` 表示存在一行已保存的凭证，`unreadable` 表示在当前主机密钥下解不开，需要重新录入。`updatedAt` 记录凭证上次保存时间。清除后返回的视图里 `configured` 和 `unreadable` 为 `false`，其余为 `null`。

Key 要求 1 到 1024 个可见 ASCII 字符，不接受首尾空格或换行。不合要求时返回 `400 invalid_request`。测试已保存 Key 时如果缺少凭证或凭证无法解密，返回 `409 claude_api_key_missing`。上游测试结果只包含以下错误码和固定提示：

| 错误码 | 含义 |
|---|---|
| `invalid_key` | Anthropic 以 `401 authentication_error` 拒绝凭证。 |
| `balance_low` | Anthropic 返回账单错误，或明确报告 API 信用余额不足。 |
| `network` | 网络或代理连接失败，含超时和代理认证失败。 |
| `upstream` | 其余上游失败，包括限流、服务过载或响应格式不符。 |

测试由主机向 Anthropic 发一个输出 token 的请求。待保存 Key 的测试不写凭证或余额状态。已保存 Key 测试成功后，只清除同一份凭证在测试开始前收到的余额告警。相同时间的成功与余额不足记录保留告警。保存、清除以及余额告警可见状态变化时，`/api/stream` 只向同一账号发送 `claude_api.updated`，其 `credentials` 等于当前凭证视图。托管补验规则见「敏感操作与补验」。

## 命令行客户端

会话外的命令行直连主机申请登录，把验证码和批准链接显示给用户。其他设备上的命令行通过子设备入口（默认 4631）连接主机。本机浏览器或手机用已登录的账号打开批准页，核对名字和验证码，选择权限。申请有效期 20 分钟，同时最多 5 条待批准。所有 `/api` 请求都带 API 和 tunnel 版本头。

| 路由 | 输入 | 成功响应 |
|---|---|---|
| `POST /api/cli/authorizations` | 匿名，直连，`CliAuthorizationRequest { name }` | 201 `CliAuthorizationResponse { deviceCode, userCode, expiresAt, intervalSeconds, hostedUrl, localUrl }` |
| `POST /api/cli/authorizations/token` | 匿名，直连，`CliPollRequest { deviceCode }` | 200 `CliPollResponse`；每 3 秒轮询一次 |
| `GET /api/cli/authorizations/:code` | Web cookie，路径中给验证码 | 200 `CliAuthorization { name, userCode, requestedAt, status }` |
| `POST /api/cli/authorizations/:code/approve`、`/deny` | Web cookie，批准用 `CliApproveRequest { permission }`，拒绝无需正文 | 200 `CliAuthorization`，状态由 `pending` 变为 `approved` 或 `denied` |
| `GET /api/cli/clients` | Web cookie | 200 `CliClientsResponse { clients: CliClient[] }`，包括已批准待领取的有效申请 |
| `PATCH /api/cli/clients/:id`、`DELETE /api/cli/clients/:id` | Web cookie，修改用 `CliClientUpdate { name?, permission? }`，至少一项 | 修改 200 `CliClient`，撤销 204 |
| `GET /api/cli/whoami`、`POST /api/cli/logout` | 客户端令牌 | 自己的 `CliClient`，退出时撤销自己的令牌并返回 204 |

`CliClient` 含 `id`、`name`、`permission`、`approvedAt`、`lastUsedAt`。名字为 1–60 个 Unicode 码点，空白名字被拒，通过后原样保存。权限为 `read`、`write`、`start`，显示名见术语表。批准和带权限字段的修改遵守「敏感操作与补验」。

批准链接的路径为 `/account/cli/authorize?code=XXXX-XXXX`。配置了托管 Web origin 时返回 `hostedUrl`；Server 自己运行浏览器入口时，`localUrl` 使用该入口实际监听的 `http://127.0.0.1:<端口>`。两者独立，缺省为 null。账号页也可输入验证码。只有发起申请的终端保存 `deviceCode`。

轮询状态为 `pending`、`denied`、`expired` 或 `approved`。最后一种附带 `token` 和 `client`，只能领取一次。过期、未知和已领取的 device code 再轮询均为 `expired`。库中仅保存 device code 和令牌的 SHA-256；领取后清除 device code 哈希及明文验证码，批准页在原有效期内仍可查看结果。撤销或改密码后，后续请求立即失效。

客户端用 `Authorization: Bearer <token>` 鉴权。主端口和浏览器入口同时收到令牌和登录 cookie 时，按 cookie 鉴权。子设备入口拒绝所有带 cookie 的 `/api` 请求。中转隧道拒绝申请与轮询，并过滤 Authorization 头。所有客户端可读 GET `/api/projects`、`/api/workbench`、`/api/issue-choices`、`/api/cli/whoami`、`/api/coordinators`、`/api/coordinators/:id/work-report/export`，也可退出自己的登录。令牌按批准账号取数据，最后使用时间每分钟最多写一次。

API 61 起，`write` 和 `start` 可上传附件、建草稿、在指定项目的 Issue 上评论。用 `POST /api/attachments?name=…&width=…&height=…` 发送文件字节（宽高可省略），把返回的 `upload.id` 按顺序放进创建请求的 `attachments`。创建走 `POST /api/projects/:projectId/issues`。要求立即启动时传 `start: true`，需要 `start` 权限，缺权限在保存草稿前返回 403。创建成功返回 201 `StartResult`，若启动受阻，检查 `issue.run.status`（包括排队）和 `startError`。子设备入口也支持这些客户端操作。API 62 起，客户端请求启动时，直接启动的 `session_started.data.by` 或入队的 `queued.data.by` 记录同一份客户端快照 `{ type: 'client', clientId, name }`。用户操作及后续自动准入沿用原记录格式。

主端口和浏览器入口还接受做事会话自己的 `X-Vibench-Session` 和 Bearer 凭据。会话只能 GET `/api/issue-choices`、POST `/api/attachments`、POST `/api/projects/:projectId/issues`。创建时路径可填本项目 ID，也可填 `current`，由 Server 从会话解析；会话环境没有项目 ID。只能建本项目的草稿，每条会话上限 10 个。Worker 可在主端口、浏览器入口和子设备入口用会话凭据 GET `/api/coordinators/current/work-report/export`。子设备入口对带会话头的其他 `/api` 请求返回 404。隧道过滤命令行凭据。

客户端和会话建 Issue 时，调用方可先用 `IssueChoicesView` 填入上次的设置。创建保留账号的选择及 Agent preset 最近使用时间，在 `created.data.by` 记录来源，并推送 `issue.updated` 让已打开的项目列表加入新 Issue。会话创建时，同一事务还在原 Issue 留下 `issue_created` 活动，指向新 Issue。

| 错误 | 含义 |
|---|---|
| 400 `invalid_request` | 名字、权限、正文格式或参数错误 |
| 401 `unauthorized` | 缺登录、令牌无效或已撤销 |
| 403 `tunnel_not_allowed`、`client_not_allowed`、`client_required` | 经隧道申请或轮询、令牌超出白名单、或用 cookie 访问了客户端专属接口 |
| 401 `invalid_agent_credential` | 会话凭据无效或会话已删除 |
| 403 `session_not_allowed` | 会话不是做事会话、路由未开放、跨项目创建或要求启动 |
| 429 `issue_limit` | 这条会话已建 10 个 Issue |
| 429 `upload_limit` | 本次上传会超出调用方的暂存额度，见「附件」 |
| 403 `passkey_verification_required` | 手机需要补验 |
| 404 `not_found` | 客户端不存在 |
| 409 `authorization_processed`、410 `authorization_expired` | 重复处理，或验证码未知、过期 |
| 429 `too_many_authorizations` | 已有 5 个待批准的申请 |

## 存储（API 130）

仅限已登录的 Web 和托管 Web。命令行客户端、做事会话和子设备入口不开放。类型见 `packages/http/src/storage.ts`。

- `GET /api/storage` 返回 `StorageResponse`。用 Server 当地日期 `today`（YYYY-MM-DD）排最近 7 天，按 `devices[].local` 选运行 Server 的设备。每台设备有在线状态、磁盘总量与可用空间、最近结果 `result`（首次计算前为 null）、是否计算中、失败原因和 `history`。缺日期表示没有记录，`categories: null` 表示当天只有不完整的结果。
- `POST /api/storage/:deviceId/measure` 无正文，返回 202 和 `{ measuring: true }`。同一设备同时只算一次，轮询 GET 直到 `measuring` 为 false。设备不存在返回 404，离线返回 503 `dispatcher_offline`。整次失败保留上次结果。打开页面时超过一小时未更新的在线设备可用这个接口刷新。
- `result.items` 每项有分类、种类、份数和字节数。保留规则按适用情况给 `keepCount` 或 `keepDays`（0 天表示关闭），安装版保留份数由启动器传入。`replica` 和 `deviceStore` 另给 `detailKeepDays`（API 203）：会话停下几天后每一步只留摘要，0 表示不清。备份、安装版本和 worktree 在 `parts` 逐份给路径与大小。部分失败时 `complete` 为 false，`totalBytes` 是下限，失败项含 `error`，有上次完整值就给 `previousBytes`。
- 数据库按表和索引计页，Server 的库只计入本机一次。各类合计不含 `agents`。设备事件和时间线、Server 时间线以及文件按内容字节数归属到 `largest` 前十名，不把共享索引和空闲页摊给具体的会话。Coordinator 的文件内容相同的只存一份，字节数也只算一次：有 Artifact 用到就算 Artifact 的，否则算附件的。`largest` 里每个 Coordinator 各算自己用到的内容。份数仍是文件数。
- worktree 的 `parts[].owner` 是建它的 Issue 或 Coordinator。Coordinator 的带 `worktree: { name, worker }`（API 204），`worker` 是建它的 Worker，Router 建的是 `null`。已回收的和没有记录的没有 `owner`。
- Server 启动及之后每 24 小时给在线设备采样，设备上线时补当天。按本机当地日历日保留 90 天，每天每台至多一行。同日完整结果覆盖旧样本，部分失败不会覆盖完整样本。每台设备另存最近一次完整明细供重启和离线时读取。

## 设备

设备接口（均需登录）：

| 接口 | 请求 | 响应 |
|---|---|---|
| POST /api/devices/pairings | { name? }，省略名称时用目标主机名 | 201 PairingCode { id, code, expiresAt, installCommand }；通行密钥登录要新近验证（「登录」的「敏感操作与补验」） |
| GET /api/devices/pairings/:id | — | 200 PairingStatus { id, expiresAt, usedAt: string或null, deviceId: string或null } |
| PATCH /api/devices/:id | { sshTarget?: string或null, updateProxyAllowed?: boolean }，至少一项 | 200 { device } |
| DELETE /api/devices/:id | — | 204 |

配对查询使用创建时返回的 id（不是明文配对码），不存在返回 404，未登录返回 401。未兑换时 usedAt/deviceId 为 null；兑换后指向准确的设备，即使设备未上线、已移除或码已过期也保留关联。响应不含码、码哈希或设备凭据。页面怎么用它认出新设备，见 `kb/docs/web/devices-and-worktrees.md`「设备页」。

配对码为 8 位 base32，显示 ABCD-EFGH，只存 SHA-256，15 分钟后失效且只能兑换一次。安装命令由 VIBENCH_PUBLIC_URL 生成；未配置返回 503 public_url_missing，说明需要配置。GET /dispatcher/install.sh 已提供无需登录的安装脚本（macOS 和 Linux 同一份）；地址取 VIBENCH_PUBLIC_URL，未配置同样返回 503 public_url_missing。

POST /dispatcher/pair 不经过登录鉴权，请求为 { code, name, version, os, arch }，成功返回 { deviceId, token, serverUrl, name }。最终 name 优先采用创建码时的名称，否则采用请求中的主机名。码无效、过期、已用返回 400 invalid_pairing_code。按 TCP 来源 IP 分别限制失败次数，沿用登录的次数与锁定时长；不信任客户端自带的 X-Forwarded-For，反向代理后的设备可能共享一个限额。锁定返回 429 pairing_locked 和 Retry-After；计数在 Server 重启后清空。

**兑换返回哪个地址**：请求看起来来自这台机器时（和 Dispatcher 的 WebSocket 同一个地址判断，`http/loopback.ts` 的 `fromThisMachine`：来源是回环地址、Host 是回环的名字、`X-Forwarded-For` 没有或全是回环），`serverUrl` 是 `http://127.0.0.1:<Server 实际监听的主端口>`，不需要 `VIBENCH_PUBLIC_URL`，设备页生成的码从本机兑换也是这样。别的来源返回 `VIBENCH_PUBLIC_URL`（去掉末尾 `/`）；没配置时 503 `public_url_missing`，码不算用掉。`/dispatcher/pair` 的响应结构没变，不在 Web 接口版本的范围里。

sshTarget 接受 user@host[:port]（DNS 名/IPv4，端口 1–65535），null 清除；非法格式返回 400 invalid_ssh_target。IPv6 字面量暂不支持，使用主机名。移除主设备返回 409 device_is_master；其他设备清空凭据、记录移除时间并以 4401 断开，不发停止会话命令。历史数据保留；列表和项目默认设备选择不再返回已移除设备。移除前撤销全部子设备授权；离线主设备的撤销保留为 revoking，重连补做。

Device 的 autoUpdate 表示最近一次 hello 上报的自动升级配置，旧 Dispatcher 未上报时为 false；sshTargetSuggestion 是 HOME 最后一段加 @ 和上报的系统 hostname，无有效 HOME 或主机名时为 null。建议值不依赖显示名或项目路径、不自动保存到 sshTarget，也不保证 DNS 或 SSH 连通，用户可编辑后保存。

**设备的 Vibench 根目录**：Server 另存 hello 的 `dispatcher.vibenchHome`（`devices.vibenchHome`），它是这台设备上命令行、SSH 目录、附件、Dispatcher 状态等全部文件所在的目录（dev 是 `~/.vibench.dev`，live 和子设备默认 `~/.vibench`，见 `kb/plans/2026-11-13-release-install/vibench-home.md`）。它不在 Device 视图里，只用来拼给 Agent 的路径：会话说明和 Reporter 的命令行是 `<根目录>/bin/vibench`，子设备说明里的 SSH 配置是 `<子设备的根目录>/ssh/config`。每次 hello 都覆盖它；旧 Dispatcher 不报这个字段，存为空，路径退回上报的 HOME 加 `/.vibench`（旧 Dispatcher 的文件都在那里），连 HOME 也没报时命令行写 `~/.vibench/bin/vibench`。Server 不假定根目录在哪，也不读自己的 `VIBENCH_HOME`。取值是 `domain/devices.ts` 的 `vibenchHomeOf`，目录布局用 `@vibench/home` 的 `vibenchPaths`，和 Dispatcher 是同一份。改动在会话创建时才进说明，已有会话重试和恢复沿用快照里的旧路径。

**设备的开机**：Server 另存 hello 的 `dispatcher.boot`（`devices.boot`，`{ id, at }`），每次 hello 都覆盖，旧 Dispatcher 不报时存为空。它不在 Device 视图里，只用来告诉 Router 设备重启过，见 `kb/docs/agent-messages.md`「Coordinator 发给 Router 的文字」。

Device 新增 removed、sshTarget、claudeProxy、masterOf（项目 id 数组）、runningSessions（starting/running 的会话数）、processes（最新一份采样的进程摘要，见「设备的进程与资源」）。设备属性变化也推送 device.updated，移除时推送 removed=true；设备凭据和 SSH 公钥不在 Web 视图里。

### 主机自己的 Dispatcher 与领养（安装版）

安装版的 Server 没有共享密钥：只设 `VIBENCH_AGENT_KEY`，不设 `VIBENCH_DISPATCHER_SECRET`，Dispatcher 只能用配对得到的设备令牌连接，主机自己的也一样（`kb/plans/2026-11-13-release-install/release-package.md` T9、T10）。`vibench setup` 向运行中的 Server 要一个配对码，让本机的 Dispatcher 经回环兑换。这两个命令走 owner socket，不是 HTTP 接口。

- **owner socket 的 `pair_code`**：`{ command: 'pair_code', name?, adoptDeviceId? }`（`name` 1–200 字，`adoptDeviceId` 1–100 字；多了别的键是 `invalid_message`），返回 `{ id, code, expiresAt }`，不拼安装命令，所以不需要公开地址。码的规则和设备页的相同（15 分钟、只能兑换一次、只存哈希），`GET /api/devices/pairings/:id` 也查得到。只有运行中的 Server 做，没有离线回退：离线的命令行（`runHostCommand`）报 `management_unavailable`。
- **领养**：带 `adoptDeviceId` 的码兑换时不新建设备，而是给那一行设备设上令牌，返回它原来的 id 和名字（`serverUrl` 按上面的规则）。那台设备要存在（不存在时生成就报 `device_not_found`）、没有移除、还没有令牌（只用共享密钥连过，例如作者 live 的主设备），否则报 `device_not_adoptable`。兑换时在同一个事务里再查一次，不满足就 409 `device_not_adoptable`，码不算用掉，也不算失败次数。领养之后这台设备有了令牌，`allowDevice` 不再允许用共享密钥以它的 id 连接（4401）；项目、会话、worktree 都还在原来的 id 上。列是 `pairing_codes.adoptDeviceId`（迁移 `20261113132231_pairing_adopt`）。
- **owner socket 的 `server_status`**：`{ command: 'server_status' }`，返回 `{ version, build, migrations, devices, listeners }`。`version` 是 `VIBENCH_VERSION`，checkout 里为 null；`build` 是 `VIBENCH_BUILD_ID`；`migrations` 是 `__drizzle_migrations` 的行数。`devices` 是没移除的设备，每台 `{ id, name, online, loopback, version, readiness }`，`loopback` 为 true 的是经本机连上的，也就是主机自己的 Dispatcher。`listeners` 的 `server`、`web`、`devices` 各是 `{ host, port, listening, error }`，没配置的入口为 null。同样没有离线回退。

调用方式：中转状态目录（`VIBENCH_RELAY_STATE_DIR`，安装版是 `<根目录>/relay`）下的 Unix socket `control.sock`，`POST /`，正文是命令的 JSON（不超过 8 KiB），回答 `{ ok: true, result }`，失败是 HTTP 400 加 `{ ok: false, code }`。Server 的中转模块没能启动（状态目录坏了）时没有这个 socket。命令的模式和错误码在 `relay/rpc.ts`，执行在 `auth/owner-commands.ts` 的 `runServerCommand`，行为测试在 `apps/server/test/pairing-adopt.test.ts`。

### 子设备入口

`VIBENCH_DEVICE_BIND` 设成一个 IP 地址时（不接受主机名；`0.0.0.0`、`::` 也接受，要不要允许由 `vibench config` 管），Server 在这个地址的 `VIBENCH_DEVICE_PORT`（默认 4631）上多开一个 HTTP 监听，开放 `/dispatcher/*`、`/agent/v1/*`、`/cli/download/*`、`/healthz`，WebSocket 升级只认 `DISPATCHER_WS_PATH`。HTTP 路径按 WHATWG 规范化后检查。

在 `/api` 下，这个端口开放匿名 POST 申请和轮询，以及「命令行客户端」列出的六个 GET 和退出登录的 POST（需要 Bearer 令牌）。带 cookie、缺少所需令牌或请求其他方法和路径，一律返回 404、空正文，包括密码登录、Web 批准和管理接口。允许的路由上令牌错误或已撤销返回 401。子设备的安装命令和会话的 `VIBENCH_URL` 仍取 `VIBENCH_PUBLIC_URL`，它应当指向这个入口。不设 `VIBENCH_DEVICE_BIND` 时不监听，和以前一样。

监听失败（开机时 tailnet 地址还没有，`EADDRNOTAVAIL`；端口被占，`EADDRINUSE`）不影响 Server 启动和本机的入口：记一条 warn，每 10 秒再试一次，`server_status` 的 `listeners.devices` 报 `listening: false` 和 `error`。实现在 `http/device-entry.ts`，行为测试在 `apps/server/test/device-entry.test.ts`。

### 账号的 Agent presets

- HTTP 类型统一在 `packages/http/src/agent-presets.ts`：`AgentPreset`、`AgentPresetState`、`SaveAgentPresetInput`。
- `GET /api/agent-presets` → `{ presets, lastUsedId }`。按登录账号保存，跨设备、跨项目共用；初始为 `[]` 和 `null`。只返回未移除的 preset，按 `usedAt` 从新到旧排；没用过的排在后面，后存的在前。使用时间相同也按保存顺序倒序排。`lastUsedId` 从排首位且用过的 preset 推出，没有就为 null，不再单独存一列。
- 每个 preset 为 `{ id, agent, model, modelName, effort, usedAt }`，`usedAt` 是 ISO 时间或 null。`modelName` 只随 preset 保存。这些是偏好，不保证当前设备支持；执行仍做原有预检。墓碑字段 `deletedAt` 不发给客户端。
- `POST /api/agent-presets` 接受 `{ agent, model, modelName, effort }`，返回相同结构。agent 为 `claude | codex | agy`，model 是模型 ID，modelName 是显示名，effort 为明确值或不适用时的 null。相同 agent / model / effort 去重；已存在的更新显示名，使用记录不变。已移除的同组合复活，保留 id、清空使用时间，按新存的排到未用过的最前面。
- `POST /api/agent-presets/:id/use` 记录确认执行时使用的 preset（写当前 `usedAt`），返回相同结构。不存在、属于别人或已移除的 ID 返回 404 `not_found`。
- `DELETE /api/agent-presets/:id` 无请求体，打移除墓碑，返回 `AgentPresetState`；不存在、属于别人或已经移除的都是 404 `not_found`。
- `POST /api/agent-presets/:id/restore` 无请求体，撤销移除，返回 `AgentPresetState`；不存在、属于别人或未移除的都是 404 `not_found`。撤销保留原 id、使用时间和保存顺序，因此回到原来的排序位置。墓碑不清理。
- **Web 新建 Issue 保存时记用过**：存草稿、创建并启动都记初始会话的组合。客户端和会话创建时保留原使用时间；再次保存草稿只在初始或后续会话配置变化时记。和 `rememberChoices` 在同一个事务、用同一个时间戳，创建失败一起回滚。只匹配 agent / model / effort 全等的未移除 preset；agent 或 model 为空、组合没存过（含 null effort 与明确档位不等）都跳过。已启动 Issue 的设置、合并和提示词设置不记。
- 移除不改变 Issue 或会话保存的模型配置。无专门推送，其他客户端下次读取看到相同排序和移除结果。
- 历史使用记录补齐：`20261116153202_issue_choice_preset_usage` 在升级时，把每个账号 `issue_choices` 中初始会话组合对应的未移除 preset 的 `usedAt` 写成迁移时间。按 agent / model / effort 全等匹配（null 只匹配 null）；没有上次选择、没有对应 preset 或已移除的都不动。它会优先于此前执行 plan、新建会话留下的使用记录；只执行一次，不修改上次选择本身。
- Web 在哪用 preset、默认选哪个、怎么写，见 `kb/docs/web/agent-config.md`。

### 新建 Issue 的上次选择

新 Issue 的表单从账号上一次新建 Issue 时的选择开始（API 32）：初始会话的种类、plan mode、设计 skill、`agent/model/effort`，和后续会话四行（`execute*`、`autoReview` 与 `review*`、`verificationMode` 与 `verification*`、`merge*`）。每个账号一份，所有项目、所有设备共用。工作区、设备、Claude 运行方式的覆盖不记。

- `GET /api/issue-choices` → `{ choices, updatedAt }`。`choices` 是 `IssueChoices`（`packages/http` 的 `issues.ts`），字段和取值与 Issue 的 `run` 上同名的字段一样；还没新建过 Issue 时两项都是 null。没有写接口。
- **什么时候记**：用 Web 登录 `POST /api/projects/:projectId/issues` 每次都记（存草稿和创建并启动一样），用客户端或会话凭据创建不记；`PATCH` 一个草稿时，这些字段存完和存之前有任何不同才记，只改标题、描述等不动上一次的选择。已启动的 Issue 在设置页改后续会话不记：那是这个 Issue 自己的事。记的是存进 Issue 的值，所以 `planMode` 是发出去的样子（Agent 没有 plan mode 时为 false），省略的字段是 Server 的默认值，选了「跟随最新的 Opus」记的是 `opus`、xhigh。
- 和 Issue 写在同一个事务里，表是 `issue_choices`（`userId` 主键，`choices` JSON，`updatedAt`），代码在 `apps/server/src/domain/issue-sessions/issue-choices.ts`。不推送：Web 每次打开新建表单都重新读。
- 这只是表单的起点，不保证当前设备能运行；Web 怎么用、用不了时怎么办见 `kb/docs/web/agent-config.md`「在哪选，默认是什么」。

`GET /api/devices` → `{ devices: Device[] }`

```ts
interface Device {
  id: string;
  name: string;
  version: string;        // Dispatcher 的版本
  os: string;
  arch: string;
  claude: { path: string; version: string | null } | null;  // null 表示那台机器上没找到 claude
  online: boolean;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  agents: DeviceAgent[];  // Claude 和 Codex 两项，带最近一次已知额度
  // 以及下面几节说的 removed、readiness、claudeGuard、upgrade 等
}
```

设备在 Dispatcher 第一次连接时自动出现，不需要手工添加。

`Device.agents` 和设备详情里的 `agents` 是同一份：同样的两项（Claude、Codex）、同样的字段和 `quota`（见「设备详情与检查清单」「设备 Agent 最近一次已知额度」），列表、`device.updated`、`PATCH /api/devices/:id` 的响应和 `GET /api/projects/:id/devices` 里的 `device` 都带着它，读的是库里的快照，不触发检查。所以首页这样的列表不用逐台读详情就能显示额度，额度变了推送里的设备也带着新的额度。已移除设备的最后一次推送同样带着它。

### 设备的进程与资源

Dispatcher 每 30 秒报一份 `monitor.state`（协议 v18，`kb/docs/dispatcher-protocol.md`「协议 v18：进程监控」）：它登记过的每个 Agent 进程组，加上自己和整机的几个数。Server 把每台设备的最新一份放在内存里（`domain/monitor.ts` 的 `MonitorDirectory`），每分钟往 `device_samples` 写一行（时间取整到分钟，同一分钟后一份覆盖前一份），每小时删一次 7 天前的行，删设备时一起删。类型在 `packages/http/src/monitor.ts`。

这几个接口都不走推送，Web 每 30 秒轮询。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/devices/:id/monitor` | — | `{ monitor: DeviceMonitor | null }`：最新一份采样。Server 重启后、Dispatcher 刚连上还没报时是 null；设备离线时是最后一份，`stale: true` |
| `GET /api/devices/:id/monitor/history` | `?range=24h|7d`，必填，别的值 400 | `MonitorHistory { range, bucketMs, points, gaps }` |
| `POST /api/devices/:id/processes/:pid/end` | `{ startedAt }` | 204：结束一个未归属的进程组 |
| `POST /api/sessions/:sessionId/release` | — | 204：手动释放一个空闲的会话 |

**清单和未归属**（`classify`）：每个进程组按 `sessionId` 对到会话。会话在这台设备上活着（`starting`、`running`，启动和恢复途中也算）、Dispatcher 握着这个组，就是清单（`processes`）里的一行。组长不在也一样：Agent 刚退出时，Dispatcher 要停掉组里剩下的进程再报会话结束，这几秒里组还是这条会话的，从这里结束它会把会话的结束原因（`exited`、`failed`）变成 `stopped`。其余都是未归属的进程（`unattributed`），原因有两种：

- `session_not_alive`：有会话 id，但会话已经结束、暂停、删掉或在别的设备上，而这个组还被握着或组长还在；
- `leftover`：没有会话 id（探测进程留下的）；或者没人握着这个组，且组长已经退出或会话还在这台设备上活着。同一条会话恢复后，仍带着该会话 id 的未持有旧组也属于这一类。结束请求按旧组的 PID 和 `startedAt` 发 `process.end`，当前组仍归会话持有。

清单的行带会话的 `name` 和 Issue、项目，按内存从大到小。`state` 是 `working` 还是 `idle` 按空闲释放的口径（`agentAtWork`）；空闲的 `idleSince` 读 `sessions.idleSince`（Side Agent 的会话不计时，是 null），`waitingFor` 是等待中的请求（`question`、`plan`、别的请求是 `other`），没有就是 `reply`（等你的下一条消息）。未归属的带组长的命令行（组长不在时是最老的成员，截到 200 字）。

清单的行还带 `command` 和 `commandSince`（API 211）：上一段采样间隔里最占 CPU 的那个进程的命令行（最多 200 字，`--token`、`--password`、`--key` 这类参数的值写成 `***`）和它的启动时间。都闲着、第一次采样和协议 v54 之前的设备都是 null。只在最新一份里有，不进 `device_samples`。

Coordinator 的清单行用 `coordinator: { id, title, who, sessionId }` 表示归属。`who` 是 `router` 或 Worker 的名字。Router 第一次写 Status 前 `title` 为 null。`state` 按会话包的工作状态判断，空闲时 `idleSince` 取会话的 `quietSince`，`waitingFor` 为 null。会话已经结束、在别的设备上或查不到 Coordinator 归属的进程组，按未归属的规则处理。这些清单行计入设备的进程摘要和历史采样，调用结束接口得到 409 `process_not_unattributed`，用 `as_` 会话 ID 调释放接口得到 404 `not_found`。

**`Device.processes`**：`{ count, rssBytes, unattributed } | null`，从最新一份采样算，没有采样时是 null。`runningSessions` 照旧。

**曲线**：24 小时按 5 分钟一桶，7 天按 30 分钟一桶；桶里的三类数量取最大，负载和 Agent 内存取平均；没有采样的桶不出现。`gaps` 是相邻两份采样之间两分钟以上的空档（设备离线、Dispatcher 没在运行），从前一份之后一分钟算到后一份，Web 在那里断开曲线。

**结束未归属的进程**：Server 用内存里的最新一份重新分一次，确认它还在未归属里（否则 409 `process_not_unattributed`），设备离线 503 `dispatcher_offline`。组还被 Dispatcher 握着的（会话在 Dispatcher 里活着、Server 这边已经不是，例如启动命令超时、Server 已经记成失败而进程其实起来了）发 `sessions.stop`（带 `commandId`），设备上的会话随后以 `stopped` 结束，副本把它记成已结束；其余发 `process.end`。Dispatcher 回 `process_not_found`、`session_not_found`（进程已经没了）也算结束；回 `process_held` 是 409 `process_not_unattributed`；别的失败按命令错误映射。结束后这一行立即从内存的最新一份里拿掉，不等下一次采样。

**手动释放**：调 `SessionService.release(id, 'manual')`（见「空闲释放」），能释放的 204，并把这条会话的行从最新一份里拿掉；不能释放的 409 `session_not_idle`，`message` 写明原因（Agent 在工作、Issue 出错或在排队等）。会话不存在 404，Side Agent 的会话 409 `side_session`。

测试：`apps/server/test/monitor.test.ts`。

## herdr Agent 目录

herdr Agent 是设备上的 herdr 识别出的 Claude、Codex 等 Agent，与 Vibench 的 Issue 和会话独立。每台 Dispatcher 在配置打开后报告自己的 herdr；未启用时设备的 `herdr` 为 null。`GET /api/herdr` 需要登录，本机入口和设备隧道使用相同接口，返回 `200 { devices: HerdrDeviceView[] }`，只列未移除且 herdr 不为 null 的设备。

- 设备列表、详情及 `device.updated` 的 `Device.herdr` 为 null 或 `{ state: 'connected' | 'unavailable', reason: string | null, serverVersion: string | null, serverStale: boolean }`。原因保留 Dispatcher 原值，可能是 not_installed、not_running、unsupported、error 或将来的新值。serverStale 仅在 server 与磁盘二进制版本都能严格按 semver 解析、且二进制版本更高时为 true；不比较构建元数据，未知版本为 false。它只提示 herdr server 待重启，不影响设备其他功能。
- 每台设备的目录带 `deviceId, deviceName, online, status, revision, workspaces, tabs, agents`，status 与 Device.herdr 相同。workspace 为 `{ id, number, label }`，tab 为 `{ id, workspaceId, label }`。Agent 为 `{ paneId, workspaceId, tabId, kind, name, title, cwd, status, statusSince, blockedSince }`；名字、标题和目录未知时为 null，kind 保留原种类。Agent 的标识为设备 ID 与 paneId 的组合。
- status 归一化为 blocked、done、working、idle、unknown，不认识的状态为 unknown。statusSince 是 Server 首次看到这个 pane 或其状态变化的时间，改名字和重报相同状态不重置。进入 blocked 记下 blockedSince，离开清空；同一次 blocked 的状态序号改变会再通知，但保留这一等待区间的开始时间。
- 每台设备的整份视图通过 `herdr.updated { device }` 发布。revision 从 Server 启动的毫秒时间起步，每次快照、hello、断线或关闭 herdr 时递增；同一进程里关闭再开启也不回退。Web 按 revision 取较新的整份视图，断线重连重新 GET 即可补齐。
- Dispatcher 离线或 herdr 不可用时 agents 为空。Server 保留上次 connected 快照供重连比较，避免同一次 blocked 再推；设备离线仍能从持久化连接情况显示入口和设备版本。Agent 列表本身不落库，Server 重启后重新由 Dispatcher 上报。
- 每台设备在本次 Server 进程中的第一份 connected 快照只作基线，不发送通知，unavailable 消息不消费这个基线。之后从其他状态进入 blocked、新出现的 blocked pane，或者保持 blocked 但 stateChangeSeq 改变，发送一次通知；相同序号、仅改元数据、重复快照和重连不重复发送。没有状态序号时按状态变化判断。部署停机期间新出现的等待可能静默，这是避免部署后重复通知的取舍。
- hello 不带 herdr 时清空连接情况、目录和基线，并发布 status 为 null、空目录的视图；下一次启用重新建立基线。移除设备后不另发 herdr 事件，Web 收到 removed=true 的 `device.updated` 时清理这台设备的目录。

持久化只保存最近一次 herdr 连接情况（含原始版本、原因、错误原文、协议号和 Server 的 reportedAt），连接情况没变不重写。Agent 是否仍存在及是否在线以最近快照为准。终端状态为 live 且至少有一个页面保持 SSE 连接时，抑制这个设备和 pane 的 blocked 通知；断开后及释放后不再抑制，下次进入 blocked 照常通知。

类型见 `packages/http/src/herdr.ts`，实现与行为测试见 `apps/server/src/domain/herdr.ts`、`apps/server/test/herdr.test.ts`；设计见 [herdr 第一期 spec](../plans/2026-11-06-herdr-remote/herdr-agent-list.md)。


## herdr 终端

终端不是 Vibench 会话，不生成 Issue 或时间线，控制信息、viewer 和帧只存在内存。Server 为每个 `(deviceId, paneId)` 最多持有一条 control，所有页面共享，Dispatcher 负责执行命令。本机入口和设备隧道均要求当前入口有效的登录，不要求通行密钥补验。

| 方法与路径 | 请求 | 成功 |
|---|---|---|
| `GET /api/herdr/terminal/stream` | query：`device`、`pane`、正整数 `cols` / `rows`，另带版本 query 或头 | 200 SSE，事件见下文 |
| `POST /api/herdr/terminal/:viewerId/input` | `{ text: string, submit?: boolean }` | 204 |
| `POST /api/herdr/terminal/:viewerId/mouse` | `{ action: 'down' \| 'up' \| 'drag' \| 'move', button: 'left' \| 'right' \| 'middle', column, row, modifiers? }` | 204 |
| `POST /api/herdr/terminal/:viewerId/scroll` | `{ direction: 'up' \| 'down', steps, column, row }`，`steps` 为 1–1024 的整数，坐标从 0 开始 | 204 |
| `POST /api/herdr/terminal/:viewerId/size` | `{ cols, rows }`，正整数，这个页面想要的尺寸 | 204 |
| `POST /api/herdr/terminal/:viewerId/takeover` | `{}` | 204 |
| `DELETE /api/herdr/terminal/:viewerId` | 无正文，明确离开 | 204 |

POST 正文严格校验，不接受额外字段；text 允许空串和空白，原样透传 ANSI 字节、中文和换行。Web 把 Composer 发送的文字（单行、多行、斜杠命令都一样）包成 bracketed paste（`\x1b[200~…\x1b[201~`），Server 不再改写；`submit: true` 在同一条 write 命令中追加单独的 `input { text: '\r' }`，Dispatcher 按两行 NDJSON 顺序写入，不等待。mouse 的行列从 0 开始，modifiers 是可选的非负整数。滑动由 Web 转成 SGR wheel 文本走 input（上 `\x1b[<64;列;行M`，下 65，行列从 1 开始），没有 scroll 路由。

### 终端流事件

`Content-Type: text/event-stream`，所有事件都是没有名字的 `data: JSON`，按 type 区分，独立于全局 PushEvent：

- 第一条 `ready { versions, viewerId, terminal, replay }`。replay 为最近一份 full 及之后的增量，数组元素为 `HerdrFrame { seq, full, width, height, bytes }`，bytes 是原样 base64 ANSI，不解码、不落库；seq 只属于当前 control。新 control 的 full 帧会重置屏幕和回放。
- `frame { frame }`：后续原样画面。当前 streamId 之外、其他设备或不递增的帧忽略。
- `terminal { terminal }`：共享接管状态和尺寸变化。
- `ping`：每 15 秒发送一次，不依赖画面是否有变化，避免隧道 30 秒空闲切断。

terminal 为 `{ state, detail, viewers, size, serverStale }`。state 为 opening / live / busy / taken_over / released / exited / offline / failed，detail 为原始错误、关闭原因或释放原因，没有时 null；viewers 为仍连接的页面数；size 为共享 `{ cols, rows }`，未知时 null；serverStale 来自设备当前 herdr 连接情况，提示 server 待重启。

每条终端 SSE 使用现有 StreamRegistry，登录撤销或过期立即关闭流；客户端取消、请求中止或慢读超限会退订并释放预算。队列最多 1 MiB；隧道另外从该通道 4 MiB 总预算预留 1 MiB。终端路径按普通长响应计入 16 条总请求数，不占仅 `/api/stream` 使用的 2 个 SSE 名额。缓存按序列化后的字节数限制在 512 KiB，留出 ready 外壳与实时帧空间；超限清空回放并发当前尺寸的 resize 请求 full，收到新 full 前不缓存增量，连续超大 full 不重复触发刷新循环。慢读导致的持续堆积仍由每流 1 MiB 上限断开，客户端重连后重放。

### 归属、尺寸与释放

viewerId 是一次 SSE 连接的身份，绑定登录的 loginHash 和入口（local / tunnel）；POST 和 DELETE 都检查归属，其他登录即使拿到 ID 也返回 404 `herdr_viewer_not_found`。重连产生新 viewerId，在宽限内共享原 control 和缓存，旧 viewer 到期不影响新页面。control 归属是 Server 的内部 streamId，页面无法指定；旧流迟到的 frame、closed 和 open result 都不能影响替换后的 control。

API 78 加入 `/scroll`。Server 用与输入相同的 viewer 和 live 状态检查，并刷新空闲释放计时。一批中每一步对应一项单行 `scroll`，按顺序通过一次 `herdr.terminal.write` 送出。

打开和输入前检查设备在线及目录里仍有 Agent：离线 503 `dispatcher_offline`；Agent 不存在 410 `herdr_agent_gone`；状态不是 live 的输入返回 409 `herdr_terminal_not_live`。设备刚 ready 尚无新快照时也返回 409，不使用旧连接保留的目录开启终端。write 命令（包括输入、鼠标、滚动和尺寸）超时为 5 秒，失败按通用 command 错误映射，如 504 `command_timeout`；成功只表示已写入，不证明 Agent 已处理，超时不自动重发。原始错误 detail 保留。

Server 始终带 cols / rows 打开 control。原尺寸仅来自 Dispatcher 快照 Agent.size（layout 宽减 1、高不变），共享尺寸的列、行分别取连接页面的最小值，并不超过原尺寸；本来少于 62 列也不加宽。原尺寸缺失时状态 failed、detail 为 `herdr snapshot has no pane size`，不开 control、不猜默认 120×40；后续快照补全后可重新接管。接管期间不随控制后的快照反复缩小原尺寸。

- 最后一个 viewer DELETE 立即释放；SSE 断开保留 viewer 60 秒，其间不计入尺寸或 watched，宽限到期移除。仍有其他页面时只重新计算尺寸。
- 打开或最近输入后 10 分钟无输入自动释放，size 更新及第二个页面加入不续期。释放后页面保留 released 状态，可点重新接管。
- Agent 从快照消失或设备被移除时立即 close，状态 exited，之后输入拒绝；不会把 Agent 退出后剩下的 shell 当终端继续开放。
- Dispatcher 断线时状态 offline、旧 streamId 失效；ready 后等待新的 herdr 快照，有仍保留的 viewer 且 Agent 仍在时才自动 open。
- open 返回 herdr_terminal_busy，或 closed 原因含 `already has an attached client`，状态 busy；closed 的 `terminal attach taken over` 为 taken_over，`detached` 为 released，其余保留 reason 并显示 failed（Agent 已消失则 exited）。takeover 为 busy / taken_over / released / failed 开新 streamId，`takeover: true`；opening / live 中的重复点击不再开 control。
- 释放只发 close，由 Dispatcher release、关 stdin、结束 control，尺寸恢复交给 herdr，Server 不补 resize。例外由 Dispatcher 处理：herdr 0.9.5 在跑着 Agent 的 pane 上释放后列数多 1，Dispatcher 在正常释放后改回（`kb/known-issues.md` KI-103）。接管、释放及被抢均写 info 日志，带设备、pane、入口、动作和原因，不记录输入文字、帧或登录凭据。

类型见 `packages/http/src/herdr.ts`，实现见 `apps/server/src/domain/herdr-terminals.ts`，行为测试见 `test/herdr-terminal{,-http,-tunnel}.test.ts`；协议见 [Dispatcher 协议](dispatcher-protocol.md#协议-v14herdr-终端)，探针结论见 [二期 spec](../plans/2026-11-06-herdr-remote/herdr-terminal.md#探针实施的第一步结果写回本节)。

## 项目

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/projects` | — | `{ projects: ProjectSummary[] }`，按添加的先后 |
| `POST /api/projects` | `{ path, name?, deviceId? }` | `201 { project, dir, restored }`。这个文件夹以前删除过时等于恢复，回 200 和 `restored: true`（API 206）。`dir` 是所选文件夹的真实路径（API 150），可与 `project.path` 比较。`name` 填了就不能只有空白 |
| `GET /api/projects/:id` | 可选 `refreshGit=1`（API 150） | `{ project }`。默认读库，指定刷新时让设备重新检查并更新 `git`，设备离线时刷新会失败 |
| `GET /api/deck/project-list`（API 206） | — | `ProjectListResponse`：`projects` 按最近活动排，`deleted` 按删除时间，见「Project 管理」 |
| `GET /api/projects/:id/details`（API 206） | — | `ProjectDetailsResponse`：设置页的内容和删除时会停下什么（`use`） |
| `PATCH /api/projects/:id`（API 206） | `{ name }`，不能只有空白；或 `{ path }`（API 207），见「换文件夹」。一次一个 | `{ project }` |
| `DELETE /api/projects/:id`（API 206） | `{ coordinatorIds, issueIds }` | `{ restorable }` |
| `POST /api/projects/:id/restore`（API 206） | — | `{ project }`，没有删除的照样回 200 |
| `GET /api/projects/:id/categories` | — | `{ categories: [{ id, projectId, name, type, description, position }] }`，按 position 排序 |

```ts
interface Project {
  id: string;
  deviceId: string;
  name: string;                  // 不填时取目录名
  path: string;                  // 登记的文件夹，添加时在 git 仓库里就取根目录
  git: boolean;                  // 最近一次观测，仅供界面展示
  currentBranch: string | null;  // 添加时的分支，非 git 或 HEAD 分离时为 null
  createdAt: string;
  deletedAt: string | null;      // 删除过，记录留着（API 206）
}
```

添加项目时 `path` 是绝对路径，或者以 `~/` 开头，按设备的家目录补全（API 136）。API 149 起可选普通文件夹，保存真实路径。在 git 仓库里时保存仓库根目录。若最终路径是设备家目录（含仓库根目录是家目录的情况）、`/`、第一级目录、`/Users/<用户名>` 或 `/Volumes/<盘名>`，返回 `400 path_too_broad`。只有一台设备时 `deviceId` 不用填。

### Project 管理

API 206 起。结构在 `packages/http/src/projects.ts`，实现在 `domain/project-management.ts`，只有网页登录能用这几个接口。

- **删除是一个标记**（`projects.deletedAt`）。同一个事务里核对清单、结束进行中的 Coordinator、写标记，提交后停下旧版 Issue 的会话和排队。电脑上的文件夹、worktree 都不动。一个 Issue 和 Coordinator 都没有的直接删掉那一行，`restorable` 为 false。
- **清单要完全相等**：请求里的 ID 和现在进行中的不一样（多了、少了都算），回 `409 project_in_use`，现状在 `error.use`，什么都没发生。
- **删除过的不在任何列表、计数和推送里**。按项目 ID 读列表的回 `404 project_deleted`；`GET /api/projects/:id` 和按地址读它的 Issue、Coordinator 照旧；新建、开工、发送、重新打开、修改都是 `409 project_deleted`。`GET /api/storage` 照旧算它的占用，名字后加「（已删除）」。新加的读取接口要用 `domain/live-projects.ts` 排除，`test/project-removal.test.ts` 会逐个请求契约里的接口查有没有漏。
- **恢复**：去掉标记，被结束的不会重新开始。设备已经移除时回 `409 device_removed`。
- `folder` 是文件夹最近一次看的结果：`ok`、`missing`，或 null（设备离线，或在 macOS 保护的位置，列表不去看）。放内存，不存库。

### 换文件夹

`PATCH /api/projects/:id` 带 `{ path }`（API 207）：用户已经在电脑上把文件夹挪走或改名了，告诉 Vibench 它现在在哪。Vibench 不搬文件。规则和添加一样：在 git 仓库里就取根目录，太大的不行。

- 还有进行中的 Coordinator 或在跑的 Issue 会话时是 `409 project_in_use`，现状在 `error.use`：进程的工作目录就是旧路径。
- 新的文件夹已经是别的 Project 是 `409 project_exists`，是删除过的 Project 的是 `409 project_deleted_there`。
- 同一个事务里改项目的路径、它的 Coordinator 和 Worker 的工作目录、按仓库路径记的 worktree。旧的文件夹里面的 worktree 当作一起挪走了。提交后让设备运行 `worktree.repair`，失败只记日志，worktree 自己会显示问题。
- **会话不改**：它在哪里跑过是当时的事实，Claude Code 也按目录存对话，换了目录续不上。之后第一条输入会换一条新会话接着做，`reason` 是 `moved`。在 worktree 里、目录没变的会话照旧。

### 选文件夹

API 207 起。结构在 `packages/http/src/folders.ts`，实现在 `domain/device-folders.ts`，都是现问设备，不存库。只有网页登录能用。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/devices/:id/folders/places` | — | `{ places, recent, systemDialog }`。`places` 最前面是 `parent`：已有 Project 最多的上级文件夹，最多两个。`recent` 去掉已经添加的，删除过的标 `deleted` |
| `GET /api/devices/:id/folders` | `path`、可选 `hidden=1` | `{ path, folders, truncated }`，每个带 `git` 和它是哪个 Project |
| `GET /api/devices/:id/folders/check` | `path`，可以 `~/` 开头 | 添加它会怎样：`{ path, root, git, branch, tooBroad, project }`。`root` 是真正会添加的。什么都不拒绝，由页面说明 |
| `POST /api/devices/:id/folders` | `{ parent, name }` | `201 { path }` |
| `POST /api/devices/:id/folders/dialog` | `{ projectId?, start? }` | `202 { id }`，在那台 Mac 上打开系统选择器。那台上还开着的先关掉 |
| `GET /api/devices/:id/folders/dialog/:dialogId` | — | `{ state, path, error? }`，`state` 是 `open`、`chosen`、`cancelled`、`failed`。网页每秒问一次，90 秒没人问就关掉窗口 |
| `DELETE /api/devices/:id/folders/dialog/:dialogId` | — | 204 |

- **系统选择器只给坐在那台 Mac 前的人**：请求来自这台机器（`http/loopback.ts`，经隧道的不算），设备也是它，系统是 macOS。`systemDialog` 说的就是这个，不符合时打开是 `403 system_dialog_unavailable`。
- `409 privacy_pending` 是 macOS 在那台设备上弹框，过几秒再问同一个地址。
- 一个设备的窗口状态放在内存里，Server 重启后旧的 `dialogId` 是 404。

### 项目列表的统计

项目列表里的每一项是 `ProjectSummary`：`Project` 加上它的 Issue 在各类别的数量、最近动静和最近一次新建 Issue 的时间。只有 `GET /api/projects` 带这几项；`Project` 本身不变，Workbench 列表和 `GET /api/projects/:id` 里的项目没有它们。

```ts
interface ProjectSummary extends Project {
  categoryCounts: ProjectCategoryCount[];
  lastActivityAt: string | null;
  lastIssueCreatedAt: string | null;  // API 69
}
interface ProjectCategoryCount {
  categoryId: string;
  type: 'backlog' | 'todo' | 'in_progress' | 'in_review' | 'to_merge' | 'done';  // 和类别的 type 相同
  name: string;
  position: number;
  count: number;
}
```

- `categoryCounts`：这个项目的每个类别一项，顺序和 `GET /api/projects/:id/categories` 相同（按 `position`），没有 Issue 的类别也在，`count` 为 0。`count` 是 `categoryId` 等于这个类别的 Issue 数，草稿、已结束（Done 里的完成和取消）都算，所以和看板、列表里按类别数出来的一致（看板隐藏 Done 列，数量照样有）。现在每个项目是固定的六个类别。
- `lastActivityAt` 取这个项目所有 Issue 的 `revision` 和它们自己的会话（不含 Reporter 等辅助会话，见「Side Agent 的会话」）的 `updatedAt` 里最晚的一个。执行设置、关注和看板位置变化都会推进 `revision`。会话每收到一个事件都更新 `updatedAt`。还没有 Issue 时为 `null`。
- `lastIssueCreatedAt`（API 69）：这个项目里 Issue 的 `createdAt` 最大值，网页、命令行、Agent 经命令行建的都算；Issue 被修改、会话有动静都不影响它。还没有 Issue 时为 `null`。Web 新建 Issue 的项目下拉框按它排序（`kb/docs/web/workbench.md`「从顶栏新建」）。
- 这几项都按读取时算，不存储、不推送：Issue 变化时没有项目的推送，客户端自己决定什么时候重读（Web 见 `kb/docs/web/home-and-projects.md`「项目列表」）。

## Deck（API 110）

`/api/deck` 只接受已登录的 Web 用户，沿用版本检查。无登录返回 401，Issue 会话和 CLI 客户端分别返回 403 `session_not_allowed` 和 `client_not_allowed`。请求体和查询参数依照 `packages/http/src/deck.ts`，未知键、缺字段或格式错误返回 400 `invalid_request`。下表路径均省略该前缀。范围参数 `projectId` 省略时读全部项目，指定项目不存在返回 404 `not_found`。列表含 `asOf`、`scope`（全部时为 null）和 `rows`。

| 请求 | 参数 | 成功响应 |
|---|---|---|
| GET /projects | 无 | 200，各项目计数、活动水位和总计 |
| GET /issues | 范围、必填 `group`（open、recent 或 closed）、可选 `q`、`cursor` 和 `limit` | 200，组内列表、三组计数、`nextCursor` 和 `nextChangeAt` |
| GET /issues/:id | 可选 `before` 和 `limit` | 200，`{asOf, issue, activities, nextBefore}`，找不到时 404 |
| GET /coordinators | 范围 | 200，进行中和最近结束的 Coordinator、`nextChangeAt`。每行的 `quotaAlerts`（API 189）是额度提醒的开关：`on`、`off`，配置里没有规则是 `null`。`autopilot`（API 232）、`deputyUnseen`（API 200）和 `noticeMute`（API 213）见「Coordinator 的 HTTP 接口」。`GET /attention` 的每行也带它所属 Coordinator 的 `noticeMute` |
| GET /attention | 范围 | 200，全部 Coordinator 待处理项，提问组带定位用的 `n`，`firstN` 和 `lastN` 是第一道和最后一道还在等的题（API 190），请用户审阅的一次请求一行（API 178） |
| GET /issue-events | 范围 | 200，等用户处理的执行，行上带 `reason` 和 `since` |
| GET /stats | 范围 | 200，含 `totals`、`weekStart` 和 `nextChangeAt`，指定项目时 rows 为空 |
| GET /preference | 必填 `projectId`（API 120） | 200，`{preference}`，现在不带任何选择开工会用的配置 |
| POST /issues | `projectId, title, description, attachments?` | 201，创建打开的 Issue，描述可为空 |
| PATCH /issues/:id | `expectedUpdatedAt` 和 `title, description, attachments, dependsOn` 中至少一项 | 200，数组给完整选择，省略的字段保留 |
| PUT /issues/:id/planned | `expectedUpdatedAt, planned` | 200，设置「准备做」 |
| PUT /issues/:id/state | `expectedUpdatedAt, state` | 200，状态为 open、done 或 dropped |
| GET /start-settings | 无 | 200，`{dateName: boolean}`，当前账号开工时是否自动填日期，没设置过为 true |
| PUT /start-settings | `{dateName: boolean}` | 200，返回保存的整份设置。未知字段或缺字段返回 400 |
| POST /start | `projectId, text, issueIds`，可选 `title, attachments, provider, routerMode, routerModel, features` | 201，`{coordinator, firstSeq}`，已提交首条并交给调度，设备可能尚未收到 |

`GET /issues` 的 `q` 去掉首尾空白后为空时不筛选。数字或 `#` 加数字精确匹配编号，其他文字按标题子串匹配，忽略大小写，`%` 和 `_` 按原文匹配。三个组的 `counts` 和 `nextChangeAt` 都只按匹配项计算。

两处 `limit` 默认为 50，接受 1–200 的整数。打开的 Issue 依次列在做、准备做、其余，段内按创建时间倒排。关闭的按结束时间倒排，缺时间的排最后，同时间按 ID 升序。最近关闭属于全部关闭。沿用同一范围、组和筛选词的 `nextCursor` 取下一页。换组、换项目、换筛选词后沿用原游标或传损坏的游标会返回 400。翻页排除游标本身，末页游标为 null。时间窗口到 `nextChangeAt` 时重读，无到期时间时为 null。

`GET /api/deck/projects` 的每行都带 `watermark`。API 110 增加必填的 `activityTotal`，用十进制字符串传精确非负整数，空项目为 `"0"`。每条 Issue 取 `updatedAt` 的 Unix 毫秒数加一，逐条累加，再加上项目的 Coordinator 总数（含已结束）、所有 Thread 的条目总数和评论的最大 `position`（没有评论加零）。只改执行配置、给已有条目分批、改 Coordinator 名称或标为已读都不增加该值。

判断未读时比较全部六项，除累计值外还包括 `issueUpdatedAt`、`commentPosition`、`coordinatorCreatedAt`、`entryAt` 和 `entryKey`。这样即使两条 Issue 同毫秒更新，或第二次编辑的时间早于项目的最大更新时间，也能区分两次变化。API 225 起，首页项目按该项目所有 Coordinator 的 `lastUserAt`（含已结束）和所有 Issue 创建时间中的最晚时间倒排，无记录的在最后，同时间按 ID 升序。`lastActivityAt` 和水位仍记录实际活动，Project 管理的 `/api/deck/project-list` 保持按活动排序。两个响应的 `asOf` 相同时，累计值或评论位置倒退的响应不能覆盖已读记录。累计值用 BigInt 比较，旧记录缺该字段时重新建立基线。

四个 Issue 写入口直接返回 `{id, projectId, number, state, planned, updatedAt, endedAt}`。按 ID 重读，保留完整视图的缓存结构。沿用原上传和评论入口。依赖无效或成环分别报 400 `invalid_dependency`、`dependency_cycle`，附件不可用报 409 `attachments_invalid`。从打开改为关闭时，尚在预检的排队项撤掉一次。已占用准入但尚未提交时报 409 `issue_admission_in_progress`，原状态和队列都保留。先提交则只关 Issue，正在进行的执行继续。重开不自动执行。普通移列沿用原参数，目标失效报 409 `issue_not_movable`。

开工按标签顺序传本项目的 Issue ID。重复、缺失、跨项目或既无标签和附件又无有效文字时返回 400。附件为当前用户的上传 ID，最多 20 个。创建 Coordinator、绑定、首条消息和关联动态一起提交。成功后不再补发 messages，连接中断时先重读确认结果，禁止自动重发。

API 229 起，`POST /api/deck/start` 的 `title` 是用户指定的名称，Router 写 Status 时保留。规则和改名相同，去掉首尾空白后必须是非空单行，最多 80 个 Unicode 码点，否则回 400。四位数字中间带短横线的名字（如 `12-30`）在创建事务里按项目编号。只看进行中或最近 30 天新建的 Coordinator，已有同名或同名加数字后缀时用最大序号加一，原名算 0。其他名称允许重复。省略 `title` 时只带一个 Issue 就用它的标题，否则留给 Router 起名。`POST /api/coordinators` 仍不接受 `title`。

`provider` 只管 Router，缺省或 null 用 subscription。`routerModel` 为 `{agent: "claude", model, effort}`，和 `routerMode`、`features.notify_router`、`features.worker_messages` 一样仅在显式选择时提交，未传的从文件取。两个创建入口相同。

`GET /preference` 经 Dispatcher 现读设备上的两份文件，和开工走同一套合成，所以来源、模型、Roles 和 Guidelines 与随后开工的一致。`overrides` 总是空的。它不写库，也不改文件。和开工有两处不同：配置里的模型全都用不了时照样返回，每个模型带着自己的问题；Claude 检查没有答复时用 Server 已知的模型目录，认不出的模型标 `catalog_unknown`，不报错。项目不存在报 404，设备离线报 503 `dispatcher_offline`，设备不是主机报 422 `coordinator_device_not_local`，不知道设备的主目录报 422 `coordinator_device_home_unknown`。

## Issue

轻建只写 Issue、初始版本、附件、创建动态和 Backlog 位置，不创建执行行。旧表单在同一事务追加执行设置。Coordinator 新建 Issue 时保留工具上下文中的作者和当时的标题。只有开工时显式选择的 Issue 才有关联，结束和重开保留它们。

Deck 修改正文、附件、依赖、「准备做」或状态都要先核对 `expectedUpdatedAt`，过期报 409 `issue_edit_conflict`。相同目标不更新版本、不重复记动态。附件只接受本 Issue 已有的文件或当前用户的暂存上传。同名替换也记为修改。切换「准备做」推进公开版本，保留启动版本和看板位置。

旧表单编辑必须带打开时的 `expectedRevision`。保存接启动和确认脏目录时都传保存结果的 `revision`，独立启动可省略。缺少必填版本返回 400，版本过期直接返回 409 `issue_edit_conflict`，不写入、不投递、不发推送。客户端保留草稿，重读后由用户决定，不能换上新版本自动重试。

Deck 抽屉只读 Issue 自身的动态和评论。执行结束时如果同时关闭了 Issue，就保留这次关闭。若 Issue 已经关闭，只结束执行的同名动态、排队和撤队明细都留在原 Issue 页。评论即使随取消或搁置一起写入也保留。按全局 `position` 排他地向前翻页，页内升序，位置可以不连续。创建者取自创建记录，翻页不改变来源。抽屉列出全部关联，列表只列仍在进行的 Coordinator，只有开放的 Issue 才能算「在做」。

`GET /projects` 和 `GET /stats` 的每行及 `totals` 分开统计两类等待。`waitingCount` 是未截断的 Coordinator 事件数，`issueWaitingCount` 是 Workbench「轮到你」中未搁置的 Issue 数，与 `GET /issue-events` 一致。一个提问组只算一条，时间取首题的，编号范围只算还在等的题，定位第一道仍待回答的题。纯评论按最大位置推进项目活动水位，同一毫秒的 Thread 条目按 Coordinator ID 和序号一起标识。最近关闭取过去 24 小时，最近结束的 Coordinator 取过去 7 天，两个窗口都排除下界。本周从主机当地周一零时起，只计本周关闭且当前仍为 `done` 的 Issue。

用户或 Coordinator 从外部改状态时，每次实际变化只记一条 `state_changed`，含原状态、目标状态和作者。关闭或在两种关闭状态之间切换时，Issue 的 `endedAt` 和这条动态的 `createdAt` 相同。重开清空 `endedAt`。执行自己的结束和重开仍走原流程。事务提交后才发布动态和变更推送。

看板为每个项目保存一套类别。`name` 是显示名，`type` 决定行为，`description` 是说明。`issue.board.categoryId` 指向所在列。看板隐藏 done 类型。按下表从上到下取第一条符合的规则。

| Issue 状态和执行状态 | 允许的类别 type |
|---|---|
| `run.status` 为 draft / done / cancelled，`state` 为 open | backlog / todo，新建进入第一个 backlog |
| `run.status` 为 draft / done / cancelled，`state` 为 done / dropped | done |
| 其余执行有 `run.toMergeAt` 标记或处于 pending_merge | to_merge |
| pending_acceptance | in_review |
| waiting / running / needs_attention / error / usage_limited | in_progress |

状态改变时，类别已经符合则保留，否则移到对应类型中 position 最小的类别。撤掉启动排队从 waiting 回到 draft 时，若 Issue 仍打开，优先恢复同项目内仍合法的 `previousCategoryId`。类别按 position、id 排序。

move 的类别不存在或属于别的项目时返回 400 `invalid_request`，同列请求不写入。手动换到 backlog / todo 仅限仍打开的草稿，按写事务内的当前状态判断。已关后迟到的换列请求、已启动的 Issue 换列、草稿手动移入 in_review / to_merge / done 都返回 409 `issue_not_movable`，位置和版本不变。

草稿拖入 in_progress 单独走启动流程。离线及预检失败返回 `startError` 且不改列，命令启动失败则 error 留在 in_progress。2xx 也必须检查 `startError`。验证会话交上「通过」、回合结束之后，Issue 进入 pending_acceptance，类别移到 in_review。用户接着发消息让 Agent 做事，回到 running 和 in_progress（见"接力与 Agent 验证"）。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/projects/:id/issues` | — | `{ issues: Issue[] }`，从新到旧 |
| `GET /api/projects/:id/issues/refs`（API 176） | — | `{ issues: IssueRef[] }`，编号从大到小，已关闭的也在。给只引用 Issue 的页面用（Thread 里的卡片和 `#编号`、选依赖），见下 |
| `POST /api/projects/:id/issues` | 见下 | `201 { issue, startError }` |
| `GET /api/issues/:id` | — | `{ issue }` |
| `PATCH /api/issues/:id` | 必填 `expectedRevision`，另可传创建时的任意字段（除 `start`） | `{ issue }`。草稿可以改任意字段；已启动、还没结束的 Issue 可以改额外验收要求、执行 Agent 配置、Code Review 和验证的开关与配置、合并的 Agent 配置和自动合并、Claude 运行方式的覆盖，带了别的字段是 409 `issue_not_editable`；已结束的（done、cancelled）什么都不能改，带什么字段都是 409 `issue_ended`，不写入、不推送，重新打开后才能改。带上的字段按创建时的规则检查 |
| `POST /api/issues/preview` | `IssuePreviewInput`（见「预览」） | `{ text, origin? }` |
| `GET /api/issues/:id/preview` | — | `{ text, origin? }` |
| `POST /api/attachments?name=…&width=…&height=…` | 文件的原始字节 | `201 { upload: AttachmentUpload }`。附件先上传、保存 Issue 时再绑定，见下面"附件" |
| `POST /api/issues/:id/start` | `{ expectedRevision? }` 可省略 | `{ issue, startError }`。description 为空（或者是规则之前存下的只有空白）时返回 409 `issue_not_startable`，什么都不发；主分支「直接执行」的目录被占用时自动排队，见「主分支持有与排队」 |
| `POST /api/issues/:id/move` | `{ categoryId }`（`MoveIssueInput`） | `{ issue, startError }`，原地移动不写入；草稿进入 backlog / todo 只换列并推送 `issue.updated`，进入 in_progress 调用相同的启动流程 |

`IssueRef` 是 `{ id, number, title, summary, state, updatedAt }`，不含会话、执行和看板，Server 只读 Issue 表。`summary` 是描述的开头，最多 200 个 UTF-16 码元，不把一个字符（含组合的 emoji）切成两半；收到 `issue.updated` 时 Web 用同一个函数（`@vibench/connection/issue-ref` 的 `issueRef`）从 Issue 算出这一条，按 `updatedAt` 留较新的。登录、访问规则和错误与完整的列表一样，经隧道时压缩。

每个项目用 `projects.lastIssueNumber` 在创建事务中递增，草稿立即取得序号；改标题、启动、结束、重新打开不变号，删除后不重用。`issues(projectId, number)` 唯一。迁移按项目、`createdAt`、`id` 连续回填，计数器设为最大号；已有 worktree 保留记录分支，已有会话但没有 worktree 的 Issue 保留旧 ID 分支，未启动的使用序号分支。导入和 sync-dev 保留目标已有行的号码和任务分支，新行按导入顺序接着编号，fresh-data 清空后从 1 开始。

创建时的请求：

```ts
interface CreateIssue {
  title: string;                       // 必填，不能为空或只有空白
  description: string;                 // 用户的描述原文，按初始会话类型决定直接发送或渲染设计提示词。存草稿时可以是空字符串，但不能只有空白；start 为 true 时不能为空
  workspace: 'main' | 'worktree';      // 必填
  agent?: 'claude' | 'codex' | 'agy';           // 默认 claude
  model?: string;                      // 默认 opus（最新的 Opus，见「Agent、Model 与 Effort」）；选择 Codex 时必须指定其模型
  effort?: string | null;              // 默认 null；启动时解析目录默认值，不能确定时要求选择
  initialKind?: 'planning' | 'design' | 'default'; // 默认 planning，初始会话用途
  designSkills?: boolean;              // 默认 true；设计会话用 Claude 时带设计 skill
  planMode?: boolean;                  // 默认 true；planning 必须为 true，其他类型忽略但保留
  executeAgent?: 'claude' | 'codex' | 'agy' | null; // 以下三项默认 null，跟随提示词页
  executeModel?: string | null;
  executeEffort?: string | null;
  extraRequirements?: string | null;  // 不填或 null 表示没有；填了就不能为空或只有空白
  autoReview?: boolean;                // 默认 false
  reviewAgent?: 'claude' | 'codex' | 'agy' | null; // 三个值全 null：跟随提示词页
  reviewModel?: string | null;
  reviewEffort?: string | null;
  verificationMode?: 'auto' | 'off';      // 默认 auto；不要求额外验收要求
  verificationAgent?: 'claude' | 'codex' | 'agy' | null;  // 默认 null：跟随提示词页
  verificationModel?: string | null;     // 默认 null：跟随提示词页；verificationAgent 与 Issue 不同时必须给
  verificationEffort?: string | null;    // 默认 null：跟随提示词页
  mergeAgent?: 'claude' | 'codex' | 'agy' | null; // 默认 null：跟随提示词页
  mergeModel?: string | null;
  mergeEffort?: string | null;
  autoMerge?: boolean;                 // 默认 false：worktree Issue 进 To Merge 时自动排队合并（API 36）。已启动、没结束的也能改；主分支 Issue 存着但用不到
  claudeRuntimeOverride?: ClaudeRuntimeOverride | null; // 默认 null：全部跟随账号的 Claude 运行方式。只记和当时账号默认不同的项，见"Claude 运行方式"
  dependsOn?: string[];                // 同项目下其他 Issue 的 id
  attachments?: string[];              // 附件的完整列表：已有的 ii_ 和新上传的 upl_，见下面"附件"
  start?: boolean;                     // 默认 false，即存为草稿
}
```

初始会话使用 `agent/model/effort` 和 `initialKind/planMode/designSkills`。启动后这六项只读，PATCH 带任一项都是 409 `issue_not_editable`。规划可以关闭 plan mode；仅在实际开启时检查 Agent 的 plan mode 能力，不支持该能力的 Agent 也能启动关闭 plan mode 的规划。切换类型只改类型，plan mode 和设计 skill 的值各自保留。

执行、Code Review、验证、合并使用独立的四组配置；执行是 `executeAgent/executeModel/executeEffort`。已启动、未结束的 Issue 可以修改这些配置、接力开关、额外验收要求及 Claude 运行方式，只影响之后创建的会话。换 Agent 必须同时带 model；与回退配置的 Agent 不同则 model 不能为 null。换 Agent 或 model 而没带 effort 时，该行 effort 清回 null；显式选择的 effort 为 null 时由设备解析模型默认。配置修改推送 `issue.updated`，不记 `edited` 活动。取值顺序见「Agent、Model 与 Effort」。

API 110 的 Issue 详情、项目列表、Workbench 卡片、写操作响应和 `issue.updated` 推送共用下面的结构。顶层是 Issue 本身，`state` 为 `open`、`done` 或 `dropped`，`planned` 表示准备做，默认为 false。草稿也有 `run`。执行设置、执行状态、会话、关注、排队和 worktree 只从 `run` 读，类别只从 `board.categoryId` 读。`endedAt` 和 `run.endedAt` 分别记录 Issue 和执行的结束时间，两者可以独立变化。

没有执行记录的 Issue 也返回默认草稿，使用项目主分支和 `vibench/<序号>`，与查看者的设置无关。读取、评论、只改标题或描述、依赖和附件、提交相同设置、普通移列或单独关闭和重开 Issue 都不会创建执行记录。首次实际改变执行设置或执行启动、排队、取消等命令时，在同一事务内创建执行记录。

顶层 `updatedAt` 只记录 Issue 本身的修改。比较整份视图的新旧和按更新时间排序用 `revision`，执行或看板变化也会推进它。只刷新 worktree 检查时间或排队位置时版本不变。

创建和修改请求仍用平铺字段。`/api/issue-choices` 从 `IssueRun` 取设置，响应保持原结构。命令行客户端的 `--json` 原样输出对应接口的结构。`/agent/v1` 中 `status` 仍表示执行状态，列表的 `updatedAt` 取 `revision`。Web Push 通知使用独立的 `PushNoticeContent`。

```ts
interface IssueCore {
  id: string;
  number: number;                      // 项目内序号，创建时分配，不可变
  projectId: string;
  title: string;
  description: string;
  attachments: IssueAttachment[];  // 描述的附件，从旧到新，见下面"附件"
  dependsOn: string[];
  state: 'open' | 'done' | 'dropped';
  planned: boolean;                   // 准备做，默认为 false
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
}

interface IssueRun {
  deviceId: string | null;
  taskBranch: string;                  // 持久化的任务分支，冲突后回写实际分支
  delivery: BranchDelivery | null;
  agent: 'claude' | 'codex' | 'agy';
  provider: ClaudeProvider | null;
  model: string;                       // 初始会话配置；opus、sonnet 是跟随最新版本，开会话时才定
  effort: string | null;
  initialKind: 'planning' | 'design' | 'default';
  designSkills: boolean;
  executeAgent: 'claude' | 'codex' | 'agy' | null;
  executeProvider: ClaudeProvider | null;
  executeModel: string | null;
  executeEffort: string | null;
  planMode: boolean;
  workspace: 'main' | 'worktree';
  extraRequirements: string | null;
  autoReview: boolean;                 // 做完后自动 Code Review
  reviewAgent: 'claude' | 'codex' | 'agy' | null;
  reviewProvider: ClaudeProvider | null;
  reviewModel: string | null;
  reviewEffort: string | null;
  verificationMode: 'auto' | 'off';        // 自动 / 不验证；不影响已有结论
  verificationAgent: 'claude' | 'codex' | 'agy' | null;  // 验证会话用的 Agent；三项全 null 表示跟随提示词页
  verificationProvider: ClaudeProvider | null;
  verificationModel: string | null;      // 同上，Model；三项全 null 表示跟随提示词页
  verificationEffort: string | null;     // 同上，Effort；三项全 null 表示跟随提示词页
  toMergeAt: string | null; // 进 To Merge 后等待合并；合并运行、错误和额度等待期间保留
  mergeAgent: 'claude' | 'codex' | 'agy' | null;
  mergeProvider: ClaudeProvider | null;
  mergeModel: string | null;
  mergeEffort: string | null;
  autoMerge: boolean;                  // 进 To Merge 时自动排队合并（API 36）
  claudeRuntimeOverride: ClaudeRuntimeOverride | null; // 这个 Issue 对账号 Claude 运行方式的覆盖，只有改了的项；null 表示全部跟随。见"Claude 运行方式"
  status: 'draft' | 'waiting' | 'running' | 'needs_attention' | 'pending_acceptance' | 'pending_merge' | 'done' | 'cancelled' | 'error' | 'usage_limited'; // waiting 是排队中
  queue: IssueQueue | null;   // 待准入的排队条目，或关注是 queue_failed 时那个失败的条目；见「主分支持有与排队」
  mainHold: { since: string; queuedBehind: number; deviceId: string; cwd: string } | null; // 持有主分支时：从什么时候开始、几个条目在等它的目录、占着哪处目录（API 64）
  mainReleasedAt: string | null; // 被放开（Agent 验证通过、用户释放、重新打开）的时间，重新占用后为 null
  errorText: string | null;   // 最近一次错误或额度用完的原始文本；自动恢复被预检拒绝时（resume_needed，见「需要关注」）是那次拒绝的原文
  attention: { reason: AttentionReason; since: string; note: string | null; reportId: string | null } | null; // reportId 见「需要关注」
  shelf: { reason: AttentionReason; at: string } | null;
  endedAt: string | null;
  session: Session | null;    // 主会话：sessions 里最新的那条。启动过才有
  sessions: Session[];        // 全部会话，从旧到新。执行 plan 之后有两条，见"会话"。Side Agent 的会话不在其中，见"会话"里的"Side Agent 的会话"
  worktree: IssueWorktree | null;  // worktree Issue 的 worktree，见下面"worktree Issue 的 worktree"
}

interface Issue extends IssueCore {
  run: IssueRun;
  board: { categoryId: string };
  revision: string;
}
```

**后续会话设置**：autoReview 默认 false，verificationMode 默认 auto；已有 Issue 迁移为 auto。两组 Agent 配置全 null 时跟随账号设置，再回退执行配置。后续会话由已生效回报触发，不再有申请或取消登记接口。

### 附件

Issue 描述里的文件（[附件的计划](../plans/2026-11-04-issue-attachments.md)）。名字、占位符和上限的规则在 `@vibench/connection/attachments`，Web 和 Server 共用（API 11）。

- **先上传，保存时绑定**：`POST /api/attachments` 的正文是文件的原始字节，`Content-Type` 是文件的类型（不知道就 `application/octet-stream`），文件名和量出的宽高放在查询参数里。不用 multipart：设备隧道只转发几个请求头，multipart 的 boundary 过不去。
  - 上限就是已登录请求体的上限 16 MiB，超了 413 `request_too_large`。
  - 名字按 `attachmentName` 规整（返回规整后的名字）；Web 已经去重过，Server 不再改名，重名在保存时 409。
  - 类型：PNG、JPEG、GIF、WebP 按文件头认，不信扩展名和请求头；其余按扩展名（`FILE_TYPES`），图片扩展名但文件头不对的、认不出的都是 `application/octet-stream`。宽高只有这四种图片才存，量不出是 null。
  - API 62 起，暂存按已验证的身份分别计数。每个命令行客户端 ID、每条做事会话 ID、每个网页登录账号各有 **40 个文件、共 320 MiB** 的额度。同一账号的多个浏览器共用该账号的额度。上传后恰好达到上限可以成功；超出任何一项返回 429 `upload_limit`，本次文件不会写入。
  - 上传暂存在 `attachment_uploads`。绑定时按上传时的账号 ID、客户端 ID 或做事会话 ID 核对，即使属于同一账号，不同客户端或会话之间也不能借用上传。身份不匹配返回 409 `attachments_invalid`，整次保存回滚。客户端和做事会话只可在获准创建草稿时绑定附件，不能编辑已有 Issue。
  - 一份暂存只能绑定一次，保存成功后随即释放对应额度。超过 24 小时的在下一次上传时清理，也不能再绑定。仅下述旧创建和编辑入口兼容 API 62 以前没有调用方记录的暂存，过期规则相同。Deck 和 Coordinator 要求暂存有明确归属。
- **保存**：`POST /api/projects/:id/issues` 和草稿的 `PATCH /api/issues/:id` 的 `attachments` 是附件的完整列表。已有的（`ii_`）留下，新上传的（`upl_`）按给出的顺序成为新附件、排在已有的后面，列表外的删掉，回收失去引用的文件；不给 `attachments` 就不变。不成立时 409 `attachments_invalid`，整个保存不生效。已启动的 Issue 带 `attachments` 是 409 `issue_not_editable`，和描述一样。
- **存储**：每个附件在 `issue_attachments` 里有一行，用 `fileId` 指向 `files` 中的文件。文件包含字节和图片的 `width`、`height`。只在 `issue.attachments` 列出附件，沿用原 item 的 ID。文件用 `GET /api/issues/:issueId/files/:fileId` 下载（`fileId` 见下面的视图），响应头同提交的文件。
- **视图**：`Issue.attachments` 是 `IssueAttachment[]`（`id` 是附件 ID、`fileId` 是它的文件、`name`、`mime`、`size`、`width`、`height`、`createdAt`），按创建时间从旧到新，Issue 详情、项目列表、Workbench 和 `issue.updated` 推送都带着它。
- **活动**：增删附件或同名替换时，`edited` 动态记一项 `{ field: 'attachments', before, after }`（名字，从旧到新）。同名替换的两个名字列表可以相同。一起修改执行设置时合在同一条 Issue 动态里。重交原有附件 ID 不重复记附件变化。
- **启动**：会话开始前把附件写到运行会话的设备上，第一条消息里的占位符换成路径，见"启动的结果"后面的"附件的投递"。

### 删除会话与清空会话

| 接口 | 成功 |
|---|---|
| `DELETE /api/sessions/:sessionId` | 200 `{ issue: Issue }`，删除最新的 coding 会话及其总结 side 会话 |
| `DELETE /api/issues/:issueId/sessions` | 200 `{ issue: Issue }`，删除 Issue 全部会话；没有会话时原样返回 |

只能从最新主会话往回删除；较早的会话返回 409 `session_not_main`，side 会话返回 409 `side_session`，已结束的 Issue 返回 409 `issue_ended`，缺失的会话为 404 `session_not_found`。进行中的回合（包含等待回答）、后台任务、待打断、自动恢复、额度自动继续返回 409 `issue_busy`；正在启动为 409 `session_starting`；删除会取消 Reporter 与未完成读取。暂停连接（autoResume idle）与手动额度等待允许删除。启动锁已持有时优先返回 409 `issue_not_startable`；其他结束、重新打开、删除或命令提交在途为 409 `issue_lifecycle_busy`。清空检查任何一条被拦就整体拒绝。

先检查全部目标，再停止仍活着但空闲的进程，读回 ended 后才在单一事务里删除。Dispatcher 离线返回 503 `dispatcher_offline`；停止失败保留记录，先前停止的进程可能已经停止。外键提交失败整体回滚并返回 500 `session_removal_failed`。删除只影响 Vibench 数据，不读写代码、worktree 目录、分支或 Agent 本地会话记录；`issue_worktrees` 行保留，再启动复用同一目录。

删除范围含按 subjectSessionId 关联的 Reporter、session_report_files/session_reports、时间线、事件、产物版本及文件、空 item，会话的提交（验证、Code Review、产物）连同它们的文件关联、只属于这些提交的文件，以及相关活动（`verification_submitted`、`review_submitted` 按 `data.number`，`artifacts_submitted` 按 `data.submissionId`）。附件没有 sessionId，保留。共享 `agent_quota` 行保留，仅清空来源 sessionId。会话交的 plan 版本不删（plan 属于 Issue，kb/plans/2026-11-11-plan-as-issue-data.md）：版本的 `sessionId`、`requestId` 置空，状态照旧（存在版本上），推 `issue.item.updated`；它的 `plan_version` 活动随会话删掉。这样的版本不能发回（409 `plan_source_removed`），可以执行，执行会话接在主会话后面，见"审阅 plan"。执行会话被删时，它执行的那版恢复 pending：交它的会话还在，原请求标 detached，能够重新执行、发回或换 Agent 执行；交它的会话也一起删了，只清掉决定。plan 和产物的版本号不复用（item 的 `lastVersion`，见"版本是怎么来的"），产物被删光的 item 跟着删掉，之后同名再交从 V1 开始；验证和 Code Review 的次数会复用。

还有会话时，最新一条成为主会话：曾取得 Agent 会话 ID 则 running 并清 errorText，否则 error。关注只按新主会话等提问 / plan 或 error 重算，锚定对应活动，`attentionPushedSince = attentionSince`，不发 Web Push；清搁置与结束时间。没有会话时回 draft 和首个 backlog（没有 backlog 则 todo），清 errorText、全部关注、搁置、endedAt；保留没有 sessionId 的 `created`、`edited`、`comment` 和 `issue_created` 活动。两种情况均保证 Issue.revision 晚于所有被删会话。

评论不随会话删：活动的 sessionId 一律为空，作者存在 `data` 里，是写入时的快照。写评论的会话（可能是别的 Issue 的）被删后评论留着，按快照显示名字，命令行读到的 `sessionIndex` 为 null。评论跟着的那条操作（`shelved`、重新打开之前的 `cancelled`）被清空删掉后，评论的 `action.activityId` 指向不存在的活动，不改写；Web 把它当单独的评论显示，`action.kind` 仍说明是取消还是搁置时写的。

事务成功先推 `{ type: 'session.deleted', issueId, sessionIds: string[] }`（含 side ID），再推同事务的条目、活动与最终 `issue.updated`。客户端移除时间线及版本等缓存并记墓碑，晚到推送不复活会话；删除后的 Agent 凭据返回 401，Dispatcher 晚到事件丢弃。

### worktree Issue 的 worktree

`issue.run.worktree` 在 worktree Issue 第一次启动、或已启动的主分支 Issue 切换并建好 worktree 后才有。尚未切换的主分支 Issue 和还没建 worktree 的 Issue 为 null。类型在 `packages/http` 的 `src/worktrees.ts`：

```ts
interface IssueWorktree {
  path: string;                   // Issue 的工作目录。建好后不变，重建也在原路径
  branch: string;                 // 创建时保存的实际任务分支
  target: string;                 // 建 worktree 时项目目录所在的分支，合并进这里
  baseCommit: string;             // 分支自己的工作从哪个提交开始：创建或重建时的起点，快进或 rebase 后跟着换。区分"还没有提交"和"已合并"，也是 Code Review 的改动起点
  deviceId: string;               // 项目的主设备，worktree 在这台机器上
  createdAt: string;
  recycledAt: string | null;      // Vibench 删除目录的时间，重建后清空
  branchDeleted: boolean | null;  // 回收时是否连分支一起删了（只删已并入目标分支的）。没回收过为 null
  preservedPath: string | null;   // 回收时 tmp/ 复制到了哪里。没有 tmp/、没回收过为 null
  observation: WorktreeObservation | null;  // 最近一次查看 git 的结果，可能是旧的（设备离线）。没查看过为 null
  problem: WorktreeProblem | null;          // 最近一次查看、回收或重建的失败，这一步成功后清空
  state: 'active' | 'missing' | 'recycling' | 'recycled' | 'recycle_failed';  // 见下表，要容忍不认识的值
}

interface WorktreeObservation {
  checkedAt: string;              // Server 发出查看的时间
  exists: boolean;                // 目录在，并且是一个 worktree 的根目录
  branchExists: boolean;
  head: { commit: string; subject: string; committedAt: string } | null;  // 任务分支最后一个提交
  ahead: number | null;           // 任务分支上有、目标分支上没有的提交数
  behind: number | null;          // 目标分支上有、任务分支上没有的提交数
  mergeBase: string | null;       // git merge-base <target> <branch>；任一分支不在、没有共同历史，或 v19 之前存的观测为 null
  dirty: number | null;           // worktree 里未提交的改动（git status 的条目数，不含被忽略的文件）
  wouldConflict: boolean | null;  // 把任务分支合并进目标分支会冲突
  integrated: boolean | null;     // 任务分支的 head 是目标分支的祖先：已合并，或者还没有自己的提交
}

interface WorktreeProblem {
  action: 'observe' | 'recycle' | 'rebuild';  // 哪一步失败了，要容忍不认识的值
  code: string;
  message: string;
  detail?: string;                // 原始错误文本（例如 git 的 stderr），原样展示
  at: string;
}
```

Server 只存 Vibench 做过的决定（建在哪、目标分支、回收过没有、分支删了没有、`tmp/` 去了哪里）和最近一次观测；领先、落后、改动、冲突、是否已并入以 git 为准，每次查看后更新。任务分支和目标分支有一个不存在时，`head`、`ahead`、`behind`、`wouldConflict`、`integrated` 为 null；目录不存在时 `dirty` 为 null。用户在终端里自己合并或删掉 worktree，下一次查看就如实反映。

`baseCommit` 是 Server 维护的唯一一个跟着 git 变的值（Issue #77）。Web 靠它区分「还没有新提交」（`head.commit === baseCommit`）和「已合并」，Code Review 提示词拿它当改动的起点，所以分支被快进或 rebase 到新的目标分支之后它要跟着换，否则没提交的分支会显示成「已合并」、Review 的范围会把目标分支的新提交也算进来。规则在每次查看后、和观测写在同一个事务里（`domain/issue-sessions/worktrees.ts` 的 `followedBase`）：

- **快进**（见「Rebase 与快进」）成功后，`baseCommit` 换成快进后的 head。
- **规则 G**：`ahead > 0 && behind === 0`，`mergeBase` 有值且和 `baseCommit` 不同：分支已经包含整个目标分支，又有自己的提交，被 rebase 过（rebase 会话或终端里）。`baseCommit` 换成 `mergeBase`。
- **规则 R**：`ahead === 0 && behind === 0`，上一次观测的 head 等于 `baseCommit`，这次的 head 变了：没有提交的分支被别处快进了（例如在终端里 `git merge master`）。`baseCommit` 换成新的 head。
- 已知的简化：两次查看之间在终端里提交、又把它快进合并进目标分支，读出来和规则 R 一样，会被当成「还没有新提交」，不处理。

`state` 由 Server 在读取时推出，不存：

| state | 条件 |
|---|---|
| `recycled` | Issue 已结束（done、cancelled），`recycledAt` 有值 |
| `recycle_failed` | Issue 已结束，`recycledAt` 为空，`problem.action` 是 `recycle` |
| `recycling` | Issue 已结束，`recycledAt` 为空，不是上一行的情况。之前查看失败留下的 `problem` 不影响它 |
| `missing` | Issue 没结束，`recycledAt` 有值（重新打开后还没重建，或者重建失败了）；或者最近一次观测 `exists` 为 false |
| `active` | Issue 没结束的其余情况，包括还没查看过 |

已结束的 Issue 不会是 `missing`：目录在回收之前就没了，回收照样收尾。推出规则在 `apps/server/src/domain/views.ts` 的 `worktreeState`，行为测试在 `apps/server/test/worktree-view.test.ts`。

Issue 详情、项目的 Issue 列表、Workbench 和推送的 `issue.updated` 带的 `run.worktree` 相同；列表一次读出全部 Issue 的 worktree。

#### 启动时建 worktree

worktree Issue 第一次启动时（包括以 plan mode 开始规划），Server 先让项目主设备的 Dispatcher 建 worktree，再在里面启动会话：

1. 设备必须是项目主设备（`issue.run.deviceId` 为 null 或主设备），否则返回 `startError: issue_device_locked`，什么命令都不发。然后和主分支 Issue 一样检查在线、Claude 保护和 Agent 配置。这些检查没通过时不建 worktree。
2. 新任务分支为 `vibench/<序号>`。发 `worktree.create { repoPath: 项目目录, branch: issue.run.taskBranch, mode: 'new' }`。目录由 Dispatcher 定（`<worktree_root>/<仓库目录名>/<分支名最后一段>`，例如 `…/12`），目标分支是项目目录当前所在的分支。
3. 仅 `worktree_branch_exists` / `worktree_path_exists` 时，Server 依次试原名、`-2` 至 `-20`；成功后保存实际 `taskBranch` 并推送 `issue.updated`，写入 `issue_worktrees`，排一次查看，再照常启动会话：`cwd` 是 worktree 的路径，`systemAppend` 是 worktree 的系统说明。

worktree 的系统说明由 `@vibench/prompts` 生成（`composePlacementNote`，`src/blocks/worktree.ts`；Server 的 `domain/issue-sessions/worktrees.ts` 只给路径和分支，英文）：worktree 和项目目录的路径、任务分支和目标分支；worktree 里只有 git 跟踪的文件，需要 `.env`、依赖时从项目目录复制或按仓库说明安装；不要 `cd` 进项目目录（按路径或用 `git -C` 读它），不要修改项目目录，唯一的例外是合并会话按合并提示词做的那一步合并，不要切换分支；回收时只复制 `tmp/`，其他被忽略的文件随目录删除；在任务分支上提交。系统说明独立于用户消息，用户写的 description 原样发送。逐字的样子见 `apps/server/test/fixtures/worktree/append.txt`。说明存在会话上，改了说明只影响之后新开的会话（包括已有 Issue 之后追加的执行、合并会话），已有会话重试和恢复时仍发出它存的原文。

建好之后 Issue 的工作目录不再改变：

- 删除最后一条会话或清空会话只把 Issue 退回草稿，不回收 worktree、分支或 `issue_worktrees` 记录；再次启动直接复用原目录。
- 重试和恢复沿用会话上的 `cwd` 和 `systemAppend`，不再建 worktree。只有该会话在丢失的 worktree 目录里运行时才拒绝；切换前在项目目录里的会话仍可恢复。
- 执行 plan、新建会话和接力会话从 worktree 记录取放置，带同一段说明（按表里的路径、分支和项目目录重新生成）。主分支 Issue 执行 plan 可先切换并创建 worktree，见「执行 plan 遇到主分支被占用」。
- 已经有 worktree、还没有会话的 Issue（建好 worktree 之后启动被拒绝，例如 Issue 刚被修改）再启动时直接用它，不发 `worktree.create`。它的目录不在了（`state` 为 `missing`）时返回 `startError: worktree_missing`，不启动。
- 正在建 worktree 或已经建好之后，草稿的 `workspace` 不能再改成 `main`（PATCH 返回 409 `issue_not_editable`），别的字段照常能改。否则一个主分支 Issue 会带着 worktree。还没建的草稿照常能切换。

建 worktree 失败时作为 `startError` 返回：Issue 状态不变，没有会话，不写表，处理之后可以再次启动。

| `startError.code` | 情况 | `message` | `detail` |
|---|---|---|---|
| `worktree_no_target` | 项目目录不在任何分支上（detached HEAD），或者所在分支还没有提交 | 目标分支无法确定，并说明原因 | Dispatcher 的原文 |
| `worktree_branch_exists` | 原名及 `-2` 至 `-20` 全部被占用，最后一次是分支占用 | 写明尝试过的范围；到终端核对并清理不需要的分支或 worktree 后再启动 | Dispatcher 的原文 |
| `worktree_path_exists` | 原名及后缀全被占用，最后一次是目录占用 | worktree 的目录已被占用 | Dispatcher 的原文，含路径 |
| `issue_device_locked` | 草稿指向子设备（见下一节） | worktree Issue 只能在项目的主设备上运行 | — |
| `worktree_missing` | 已经有 worktree，但目录不在了 | 两种说法，见「结束、回收与重建」的「目录不在的时候」 | — |
| 其他（`git_failed`、`dispatcher_offline`、`command_timeout` 等） | 原样 | 原样 | 原样，例如 git 的 stderr |

`worktree.create` 的回执丢失时（超时、断线），分支和目录其实已经建好，Server 没有记下来，再启动会尝试后缀。Server 不自动收回旧目录和分支：它分不清是自己建的还是用户在终端里建的。已有 worktree 记录的重建始终传原 `path`，不改名。

#### 已启动的 Issue 改成 worktree

`POST /api/issues/:issueId/worktree`，正文 `{ acknowledgeDirty?: boolean }`，创建完成后返回 `200 { issue }`。草稿返回 `issue_not_editable`，已结束返回 `issue_ended`，已有记录原样返回；历史 worktree Issue 没记录时返回 `issue_not_editable`。主会话在子设备返回 `issue_device_locked`。会话工作中、Reporter 在整理或已要求接力但尚未取得启动锁时返回 `worktree_busy`；启动锁已持有时优先返回 `issue_not_startable`；只在等待提问或 plan 审阅的会话不挡切换。主设备离线返回 503 `dispatcher_offline`。

无 dirty 确认时向主设备查询项目目录，有未提交改动返回 409 `master_dirty`：「项目目录里有未提交的改动，这些改动不会带到 worktree 里」。确认后照常从项目目录当前分支创建，未提交改动不复制。创建失败沿用首次启动的错误码，不写工作区或 worktree 记录。

worktree 记录、workspace、revision 和 edited 活动同一事务保存，随后推送并查看 worktree。切换不能撤回，PATCH 仍拒绝已启动 Issue 改 workspace。后续执行、新建会话、Code Review、验证和合并从 worktree 记录取放置；旧会话及其重试、恢复保留原目录与配置，worktree 丢失也不妨碍项目目录中旧会话恢复。


历史 worktree Issue 没有 worktree 记录时，在主设备的原目录继续执行，不补建 worktree。

#### 查看与刷新

Server 用 `worktree.status { repoPath, path, branch, target }` 查看 worktree，把结果连同发出命令的时间（`checkedAt`）存成 `observation`，推送 `issue.updated`。看到的东西（`checkedAt` 以外的观测字段、`problem`、`baseCommit`）变了才推进 Issue 的 `revision`；只有 `checkedAt` 变了时只写 worktree 这一行，按更新时间排序的列表不会因为有人打开 Issue 而跳动（API 54）。这时推送的 `issue.updated` 和 Web 手里的 `revision` 相同，Web 的推送路径不收它，新的 `checkedAt` 由刷新接口的响应带回。什么时候查看：

- 建好 worktree 之后一次。回收、重建的命令回来之后各一次，成败都看。
- 任意一条会话每个回合结束、后台任务也清空之后一次：主会话，以及用户回去接着问的旧会话，它也可能改了 worktree 里的代码。
- 调用刷新接口时。Web 打开一个 `active` 的 worktree Issue、主设备在线、上次查看超过 60 秒时会静默调一次（`kb/docs/web/devices-and-worktrees.md`）。

同一个 Issue 的建 worktree、查看、回收和重建依次进行，晚到的答复不会盖掉后来的结果。

- 设备离线或连接中断：什么都不写，`observation` 保留上一次的结果。客户端用设备的在线状态标出"设备离线"。
- 命令失败（如 `git_failed`、`command_timeout`）：写 `problem: { action: 'observe', … }`，`observation` 不动；下一次查看成功后清掉。
- 回收、重建留下的 `problem` 不会被查看的失败盖掉，也不会被查看的成功清掉。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/issues/:id/worktree/refresh` | — | `{ issue }`：立即查看一次，写好后返回。Issue 没有 worktree 时 409 `no_worktree`；设备离线 503 `dispatcher_offline`，什么都不写；查看命令失败仍返回 200，失败写在 `issue.run.worktree.problem` 里 |

实现在 `apps/server/src/domain/issue-sessions/worktrees.ts`（`WorktreeService`），行为测试在 `apps/server/test/worktree-start.test.ts`。

#### 合并

worktree 卡片上的「合并」给 Issue 追加一条合并会话：当前会话停下，新会话在 Issue 的 worktree 里运行（`cwd` 和系统说明与这个 Issue 的其他会话相同），第一条消息是渲染后的合并提示词（见"提示词"），它成为 Issue 的当前会话。合并成功没有，由 git 判断：合并会话的回合结束后照常查看 worktree，`integrated`、`ahead` 随之变化。没有待合并标记的中途合并不会完成 Issue。To Merge 中开合并会话保留标记和类别，状态变为 running；启动失败变为 error，额度用完变为 usage_limited，重试和继续仍保留标记。To Merge 的回合结算与自动完成由 Reporter 合并结算处理。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/issues/:id/merge/preview` | — | `MergePreview { text, segments, variables, target, selection }`：现在合并时第一条消息的全文，不改时与实际发送的一字不差；`segments` 是同一份全文分成的段（模板文字 `{ text }`、变量代入的值 `{ variable, value }`，按顺序拼起来就是 `text`，API 65），`variables` 是合并提示词的变量和说明，给弹层的编辑器显示；`target` 是目标分支；`selection` 是按「Issue mergeAgent/Model/Effort → 提示词页 merge 默认 → Issue 执行配置」计算的完整 Agent 选择。Issue 不存在 404，没有 worktree 409 `no_worktree` |
| `POST /api/issues/:id/merge` | `MergeIssueInput { agent, model, effort?, interrupt?, queue?, acknowledgeMainBusy?, prompt? }`，strict。`prompt`（API 65）是用户在合并弹层里只为这一次改过的全文，不能只有空白（400 `invalid_request`），没改就不带 | `StartResult { issue, startError }` |

合并依次做这些事：

1. 检查，没通过时什么都不发：Issue 没结束（409 `issue_ended`）；有 worktree（409 `no_worktree`）；启动过（409 `issue_not_mergeable`）；目录在，`state` 不是 `missing`（409 `worktree_missing`）；主设备在线（503 `dispatcher_offline`）；当前会话没在工作（回合进行中或有后台任务），或者带了 `interrupt: true`（409 `issue_busy`）。
2. Agent 配置预检：`agent`、`model` 必填，`effort` 不填或 null 时取模型的默认值，规则和执行 plan 相同。不通过时返回对应的错误（例如 422 `model_unavailable`），当前会话不受影响。预检之后再查一次当前会话：换了会话返回 409 `issue_not_startable`，开始工作了而没有 `interrupt` 返回 409 `issue_busy`。
3. 渲染提示词：用户自己的合并提示词，没有就用默认的，代入这个 Issue 现在的值，`previousTranscript` 是当前会话的记录路径。和预览是同一个函数（`PromptService.merge`）。带了 `prompt` 时第一条消息就是它，一字不改，`origin` 仍是 `merge`；和这时渲染的全文不同，时间线上这条 `user_message` 带 `edited: true`。只影响这一次，提示词页的合并提示词不变。
4. 当前会话的进程还在就发 `sessions.stop` 并等待进程结束。正在进行的回合算作打断，和结束 Issue 时一样。停不下来时返回原来的错误（例如 504 `command_timeout`），不新开会话；Dispatcher 说会话已经不在了，当作已经停了。
5. 新开合并会话：`name` 和 `source` 都是 `merge`，`title` 是 `合并 <任务分支> 到 <目标分支>`，`previousSessionId` 指向原来的当前会话，`planMode: false`，用所选的 Agent 配置，带会话说明（见"会话"里的"会话说明"）；第一条消息带 `origin: 'merge'`；记 `session_started` 活动（`name: 'merge'`、`trigger: 'start'`）；Issue 回到 running。然后经 `sessions.open` 登记会话、用 `sessions.send` 交第一条消息，结果和启动一样放在 `startError` 里：启动失败时合并会话 `failed`、Issue `error`，可以重试。

- 合并会话启动成功后，Issue 当前的关注不论原因都清除：旧会话在等的东西随它一起结束。
- 同一个 Issue 的合并、新建会话和启动（含重试）互斥，正在提交时再来一次返回 409 `issue_not_startable`。
- 合并占的是项目目录：第 1 步之后查占用，有别的 Issue 持有或在排队时，带 `queue: true` 排队（带着 `prompt` 的，它存在排队项上，轮到时原样发出），带 `acknowledgeMainBusy: true` 仍然合并，都没带返回 409 `main_branch_busy`。打开了自动合并（`autoMerge`）的 Issue 进 To Merge 时自动排队，所以几个 Issue 的合并一个接一个。见「主分支持有与排队」。
- 合并会话和其他会话一样：提问、出错、打断、额度用完、恢复都照常，它成为主会话；原来的会话成为旧会话，用户还能回去接着问（见"会话"里的"主会话与旧会话"）。
- 重试合并会话重新发送会话上存的那份合并提示词（不重新渲染），第一条消息仍带 `origin: 'merge'`，改过的仍带 `edited: true`，会话的 name、title、source 不变，活动的 `name` 仍是 `merge`。恢复时活动的 `name` 也是 `merge`。
- 合并之后可以再合并：新的合并会话接替上一条合并会话。
- 修改合并提示词只影响之后新开的合并会话，已经开过的保留当时发出的原文。
- 项目目录不在目标分支上、或者里面的改动挡住合并时，由合并 Agent 按提示词停下来问用户，Server 不检查。

To Merge 的合并回合正常结束、有工具调用且没有等待回答时，Reporter 回报本回合的事实，Server 再向 Dispatcher 等待一次 git 观测。自动完成要求观测的 `checkedAt >= report.createdAt`、`integrated === true` 且 `(dirty ?? 0) === 0`；做过行为验证时还要求结论通过。仓库检查不算行为验证，回报 verification=none 时不建验证提交。

结算按以下顺序决定，Agent 声称已经合并不作为 git 证据：

| 条件 | 结果 |
|---|---|
| 验证 fail，包括 git 已并入 | pending_merge，merge_verification_failed；不自动回滚 |
| 无观测、观测过旧、未并入或还有未提交改动 | pending_merge，merge_incomplete |
| 已并入且干净，但验证 needs_user | pending_merge，merge_needs_user；用户确认后点完成，仍经普通结束接口 |
| 已并入且干净，验证 pass 或没有行为验证 | 自动 done，accepted 活动带 stage=merged，回收 worktree |

三种保留结果都发关注与通知；merge_needs_user 的 Web Push 带这次验证的 number 和 confirmCount。merge_ready 仍不推送。合并时的验证是一次验证提交，接着 Issue 的验证往下编号，来源会话为 merge，没有行为验证不建提交。

回报先以 applied / outcome.merge=pending 持久化，查 git 后再次核对最新 applied 回报、主会话、回合、输入边界、空闲且无请求、待合并标记与未结束状态。任何一项过期都不结算。关注结果记 kept；成功决定记 done，再经 `endIssue` 停止会话、结束和回收。停止失败只在仍无新输入、没有开始工作时改为 merge_incomplete；不会覆盖新回合。重启补做 pending 和尚未结束的 done，包含已停进程、尚未来得及写 Issue 结束的情况；按回报 ID 防重入，重复完成不会重复活动或回收。

实现在 `apps/server/src/domain/issue-sessions/service.ts` 的 `mergeIssue` 和 `launch.ts` 的 `prepareAppend`（执行 plan 也用它），行为测试在 `apps/server/test/worktree-merge.test.ts`。

#### Rebase 与快进

任务分支建得早，目标分支之后进了很多提交时，合并的冲突多、合并会话的工作量大。worktree 卡片上「合并」旁边的按钮让任务分支先跟上目标分支（Issue #77）：分支还没有自己的提交、也没有未提交的改动时是「快进到 <目标分支>」，由 Dispatcher 直接快进，不开会话；其余情况是「Rebase」，开一条 rebase 会话由 Agent 做。两者都只动 worktree、不碰项目目录，所以**不占主分支、不排队**。Web 在 To Merge 里不给这两个按钮（合并本来就先 rebase）；Server 不额外拦，To Merge 中开 rebase 会话和返工一样清掉 `toMergeAt`。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/issues/:id/worktree/fast-forward` | — | `{ issue }`，快进并再查看一次之后返回 |
| `GET /api/issues/:id/rebase/preview` | — | `RebasePreview { text, segments, variables, target, selection }`：现在开 rebase 会话时第一条消息的全文，不改时与实际发送的一字不差；`segments`、`variables` 同合并预览；`selection` 和合并预览的取法相同（Issue 的合并配置 → 提示词页 merge 默认 → Issue 执行配置），没有单独的设置项。Issue 不存在 404，没有 worktree 409 `no_worktree` |
| `POST /api/issues/:id/rebase` | `RebaseIssueInput { agent, model, effort?, interrupt?, prompt? }`，strict（没有 `queue`、`acknowledgeMainBusy`）；`prompt` 同合并 | `StartResult { issue, startError }` |

**快进**（`SessionService.fastForwardWorktree` → `WorktreeService.fastForward`）：

1. 检查，没通过时什么都不发：Issue 存在（404）、没结束（409 `issue_ended`）；有 worktree（409 `no_worktree`）；目录在（409 `worktree_missing`）；主设备在线（503 `dispatcher_offline`）；没有 Agent 在工作、没有 Reporter 在整理、没有已要求还没开始的接力（409 `worktree_busy`；启动锁已持有时优先返回 `issue_not_startable`）。规则和「已启动的 Issue 改成 worktree」相同：只在等回答或等 plan 审阅的会话不挡，也不打断它。和启动、合并、新建会话共用同一把锁（`inFlight` 的 `start`）。
2. 排进这个 Issue 的 worktree 队列，发 `worktree.fast_forward`（协议 v19）。Dispatcher 再查一遍：有未提交的改动回 `worktree_dirty`，分支上有自己的提交回 `not_fast_forward`，目录不在或检出的不是任务分支回 `path_not_found` / `path_occupied`。
3. 成功：同一个事务里 `baseCommit` 换成新的 head，前进了提交时记 `worktree_fast_forwarded { target, from, to, commits }` 活动；然后查看一次，返回 `{ issue }`。会话一概不动：规划会话照旧等审阅，之后执行 plan 就在新的基点上。

| Dispatcher 的错误 | HTTP | `message` |
|---|---|---|
| `not_fast_forward` | 409 `worktree_not_fast_forward` | 任务分支上有自己的提交，不能快进到 <目标分支>，开一条 rebase 会话 |
| `worktree_dirty` | 409 `worktree_dirty` | worktree 里有未提交的改动，不能快进，开一条 rebase 会话 |
| `path_not_found`、`path_occupied` | 409 `worktree_missing` | 目录不在了，或者检出的不是任务分支 |
| 其他 | 原样（例如 `git_failed`、`command_timeout`） | 原样 |

前两个是 Web 的观测过旧：Web 收到它们就改为打开 Rebase 弹层。`detail` 是 Dispatcher 的原文。

**rebase 会话**（`SessionService.rebaseIssue`）照合并会话搭（「合并」的第 1–5 步），不同的是：

- 检查：不查主分支占用、不排队；在排队的 Issue（例如排着合并）409 `issue_queued`；还没启动过 409 `issue_not_startable`（「Issue 还没启动过，不能 rebase」）。其余同合并：`issue_ended`、`no_worktree`、`worktree_missing`、`dispatcher_offline`、`issue_busy`（带 `interrupt: true` 先打断）。
- 新会话的 `name`、`source` 都是 `rebase`，`title` 是 `Rebase <任务分支> 到 <目标分支>`，第一条消息带 `origin: 'rebase'`，`writesCode: true`（worktree Issue 不因此持有主分支），`planMode: false`；在 worktree 里运行，系统说明与其他会话相同。启动成功清掉的关注和新建会话相同（`append`，合并能清的它都清）。
- 不跑 Reporter（Reporter 只给 `start`、`execute`、`manual`、`review`、`verification` 和 To Merge 里的合并会话），回合结束出 `turn_end`；之后照常查看 worktree，rebase 成功（`ahead > 0`、`behind === 0`）时规则 G 把 `baseCommit` 换成新的分叉点。
- 带了 `prompt` 时和合并一样原样发出，改过的条目带 `edited: true`。重试重发存着的提示词，`origin` 仍是 `rebase`，`edited` 照旧；恢复、提问、额度和其他会话一样。之后这条会话就是主会话，用户在里面接着开发，提交到任务分支。
- **规划会话在等 plan 审阅时开 rebase**：要 `interrupt`，规划会话被停下，它的 plan 版本仍是 `pending`。rebase 回合结束后照常能执行那一版 plan：执行会话接在规划会话之后（`previousSessionId` 指向它），先停掉当前的 rebase 会话，在 worktree 里、在 rebase 之后的代码上开始。
- 改 rebase 提示词只影响之后新开的 rebase 会话。


#### 结束、回收与重建

worktree Issue 结束后，Server 在后台删掉它的 worktree（回收）；重新打开时在原路径建回来（重建）。目录不在的时候，这个目录里什么都不继续，直到查 git 看到它回来（KI-118）。

**首次验证**：有 worktree、尚无 `toMergeAt` 标记且没带 `acknowledgeUnmerged` 时，先查看 git（离线用最近结果）。有未合并工作或从未观测过则进入 To Merge；明确没有待合并工作才直接 Done。进入时停掉全部会话、作废待处理请求、关闭工具和额度等待、清除旧关注与搁置，写 `pending_merge` 和 `toMergeAt`，记 `accepted { stage: 'to_merge' }`（不是从 pending_acceptance 进来的另带 `direct: true`，见「结束、重新打开与搁置」）并置 `merge_ready`，不写 `endedAt`、不回收 worktree。`issue_busy` 仍最先检查，查 git 后再次核对。

**结束前提醒**：取消，或在 To Merge 中再次选 Done 时，仍先查看一次 worktree（离线用最近结果，没有结果就放行）。还有没合并的工作就返回 409 `worktree_unmerged`，什么都不停、不写：

- 没合并的工作是：任务分支上有目标分支没有的提交（`ahead > 0` 且 `integrated` 不为 true），或者 worktree 里有未提交的改动（`dirty > 0`）。
- `message` 写明数量，例如 `任务分支上有 3 个提交没有合并到 main，worktree 里有 2 处改动没有提交`；只有一种时只写那一种。
- 用户确认后带 `acknowledgeUnmerged: true` 重发。它排在 `issue_busy` 之后：Agent 正在工作时先返回 `issue_busy`，带上 `interrupt: true` 再来才判断这一条，两个都确认时一起带上。查看期间 Agent 开始了工作，照样返回 `issue_busy`。
- 主分支 Issue 和还没建过 worktree 的 Issue 不查看。

**回收**：Issue 进入 done 或 cancelled 之后，Server 重读主会话已知的总结路径（见「会话的总结」），读取结束（成功或失败）再在后台发 `worktree.remove`。结束请求两样都不等：

```ts
{ repoPath: 项目目录, path, branch, target, deleteMergedBranch: true, preserveTmpTo: '<项目目录>/tmp/<日期>-<任务分支里的 / 换成 ->' }
```

- 日期是 Server 所在机器的本地日期 `YYYY-MM-DD`（`domain/issue-sessions/worktrees.ts` 的 `preservedTmpPath`）。Server 运行在用户自己的机器上，这就是用户的日期。
- 成功：写 `recycledAt`、`branchDeleted`（任务分支已并入目标分支时连分支一起删）、`preservedPath`（worktree 里没有 `tmp/` 时为 null），清掉 `problem`，`state` 变为 `recycled`。
- 失败：写 `problem: { action: 'recycle', … }`，`state` 变为 `recycle_failed`，目录和 `tmp/` 都不动。回收不自动重试，用户在卡片上重试（见下面的接口）。

| `problem.code` | 情况 | `message` | `detail` |
|---|---|---|---|
| `worktree_dirty` | worktree 里有未提交的改动 | worktree 里有未提交的改动，没有回收 | 改动的文件（`git status --porcelain` 的前 20 行） |
| `dispatcher_offline` | 主设备离线 | 主设备离线，没有回收 | — |
| `path_occupied` | 路径上不是这个仓库的 worktree | worktree 的路径上不是这个仓库的 worktree，没有删除 | Dispatcher 的原文 |
| 其他（`git_failed`、`command_timeout` 等） | 原样 | 原样 | 原样 |

命令回来之后，不论成败再查看一次。

**重新打开**：Issue 重新打开后，Server 在后台处理它的 worktree，排在可能还没回来的回收后面：

- 已回收（`recycledAt` 有值）：发 `worktree.create { repoPath, branch, mode: 'restore', base: target, path }`，在原路径重建。任务分支还在就接着用它；已经被删了，就从目标分支当前的位置新建一个同名分支。
  - 成功：清掉 `recycledAt`、`branchDeleted`、`preservedPath`、`problem`，然后查看一次。新建了分支（`createdBranch: true`）才把 `baseCommit` 换成新的起点；接着用原来的分支时保留原值，这样已经合并的工作仍显示为已合并。
  - 失败：Issue 照样重新打开，写 `problem: { action: 'rebuild', … }`，`state` 为 `missing`。`worktree_path_exists` 写成"worktree 的目录已被占用，没有重建"，`worktree_no_target` 写明目标分支不在了或者还没有提交，主设备离线是 `dispatcher_offline`"主设备离线，没有重建"，其他原样；Dispatcher 的原文在 `detail` 里。
- 回收失败过、目录还在：不重建，清掉回收留下的 `problem`，`state` 回到 `active`。

**目录不在的时候**（`state` 为 `missing`：重新打开后还没重建好，或者查看时发现目录被删了）：

- 恢复会话：409 `worktree_missing`，什么都不发。包括 `POST /api/sessions/:id/resume`，以及进程已不在时回答 detached 提问、发 detached plan 批注、额度用完后的继续，它们都靠恢复把内容送过去。
- 进程还在的会话：发消息、回答提问、发回 plan 批注同样 409 `worktree_missing`，什么都不写、不发，请求和版本仍在等（API 44）。打断、停止、结束、取消、搁置照常。
- 重试（`POST /api/issues/:id/start`，Issue 已有会话）：`startError: worktree_missing`，Issue 状态不变。
- 执行 plan：409 `worktree_missing`，版本仍是 `pending`，规划会话不停。
- 合并、新建会话：409 `worktree_missing`。
- 只挡在 worktree 路径里运行的会话：改成 worktree 之前、在项目目录里的旧会话照常（`requireUsable` 带会话的 `cwd`）。
- Dispatcher 重启后的自动恢复同样被拒绝：会话留在 `interrupted`，置位 `resume_needed`（note 是 `worktree_missing`，见「需要关注」），目录回来后由用户恢复。目录尚未核对时，设备按已保存的策略尝试启动一次，得到 `path_not_found` 之后 Server 认出目录已被看作不在（`recovery_failed`），结果同上（B8b 决定 26 A）。

`message` 分两种：查 git 看到目录不在（`recycledAt` 为空）是「worktree 的目录不在了。手动恢复之后点「重新检查」」，这种情况 Vibench 不重建，由用户把目录放回原处或在终端里用 git 建回来；重新打开后还没建回来（`recycledAt` 有值）是「重新打开后 worktree 还没建回来，等它建好，或者在 worktree 卡片上重建」。

**Server 怎么知道目录不在、又回来了**：只看查 git 的结果（见「查看与刷新」）。目录被删、还没查过时，恢复或重试照常向设备提交开始会话，设备以 `path_not_found` 拒绝，走「启动的结果」里的出错路径；所以 worktree Issue 的会话启动失败后（不论原因）Server 都排一次查看，之后就是 `missing`。用户恢复目录后调用刷新接口（Web 的「重新检查」），看到目录在了，`state` 回到 `active`，以上操作全部放行；每个回合结束的查看也一样。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/issues/:id/worktree/rebuild` | — | `{ issue }`：排进队列就返回，结果通过推送送达。Web 只在重新打开后没建回来（`recycledAt` 有值）时给这个操作；被外部删掉的目录多半建不回来（git 还登记着它，`git worktree add` 拒绝），由用户手动处理。Issue 不存在 404；没有 worktree 409 `no_worktree`；已结束 409 `issue_ended`（重新打开时会自动重建）；任意一条会话的 Agent 正在工作（旧会话也算）409 `worktree_busy`；主设备离线 503 `dispatcher_offline`，什么都不写 |
| `POST /api/issues/:id/worktree/recycle` | 可省略的 `RecycleWorktreeInput { force?: boolean }`，strict | `{ issue }`：排进队列就返回。`force: true` 时有未提交的改动也删，改动丢失。Issue 不存在 404；没有 worktree 409 `no_worktree`；没结束 409 `issue_not_ended`；已经回收过的直接返回，不发命令；主设备离线 503，什么都不写 |

- 重建不要求 `state` 是 `missing`：目录还在时 restore 直接成功，之后多查看一次。
- 同一个 Issue 的建 worktree、查看、回收和重建排成一队依次执行。所以回收还没回来时重新打开，等回收结束再决定要不要重建。

实现在 `apps/server/src/domain/issue-sessions/worktrees.ts`（`checkUnmerged`、`queueRecycle`、`queueReopened`、`rebuild`、`recycle`、`requireUsable`）和 `service.ts` 的 `endIssue`、`reopenIssue`，行为测试在 `apps/server/test/worktree-end.test.ts`。

### 需要关注

按钮发起压缩和压缩回合正常结束时保留原有关注。压缩回合跳过 Reporter 和回合结束推送。出错、额度耗尽照常处理。

关注独立于 Issue 的生命周期状态：它表示现在轮到人处理，`since` 是这次开始等待的时间。只有主会话（最新的会话）影响关注：旧会话的提问、plan、回合结束、出错、额度用完只记活动，不置位关注；对旧会话的回答、批注、消息送到了也不清除关注（见"会话"里的"主会话与旧会话"）。草稿、排队中的 Issue、已完成和已取消的 Issue 不会产生新关注。历史闲置会话收到无关事件也不回填关注。

删除主会话后，只按新主会话等提问 / plan 或 error 重算关注，锚定对应活动并视为已推送，不发 Web Push；清空会话则清除全部关注。其他历史关注原因不还原。

| reason | 何时置位 | 成功后清除的用户操作 |
|---|---|---|
| question | 阻塞提问到达 | 回答送达 |
| plan | 等待审阅的 plan 到达；没有可读正文时也算 | 批注送达、执行启动成功 |
| error | 启动失败、回合错误或进程异常结束，含自动恢复失败 | 重试、恢复、发消息 |
| usage_limit | Claude 回合因额度用完结束 | 继续、重试、恢复、发消息 |
| turn_end | 不需后续处理的有效回报、Reporter 失败，或不参与回报的正常空闲回合 | 发消息 |
| interrupted | 用户打断的回合结束 | 发消息、恢复 |
| resume_needed | 会话丢失且没有自动恢复，或自动恢复的预检没过 | 恢复 |
| reopened | 已完成或已取消的 Issue 重新打开 | 发消息、恢复；无会话 ID 的边界以重试成功清除 |
| verification_passed | Reporter 应用「通过」；代替这次的 turn_end，Issue 同时进入 pending_acceptance。只在 Issue 仍是 pending_acceptance 时挡住同档的新原因 | 发消息 |
| verification_failed | Reporter 应用「不通过」 | 发消息 |
| verification_needs_user | 应用「待你确认」，Issue 为 pending_acceptance，列出确认项 | 发消息 |
| development_done | 开发完成、不自动开下一环，等用户查看 | 发消息 |
| review_missing | Code Review 主会话正常结束、空闲、无后台任务与待回答请求，却没有交审查报告 | 发消息让它补交 |
| verification_missing | 同上，没有交结论 | 发消息 |
| merge_ready | 验证进入 To Merge，等用户合并，不发推送 | 发消息、恢复、合并、新建会话 |
| merge_incomplete | 合并结算未完成 | 发消息、合并、新建会话 |
| merge_verification_failed | 合并时验证未通过 | 发消息、合并、新建会话 |
| merge_needs_user | 已合并，验证还有项目需用户确认 | 发消息、合并、新建会话；完成结束 Issue |
| queue_failed | 排队的条目准入时失败（Issue 回到入队前的状态，`issue.run.queue.failure` 是原因），和 error 同档 | 执行 plan、合并、新建会话、发消息、重试、恢复、发回 plan |

合并会话、新建的会话启动成功清除以上任何原因（用户操作 `merge`、`append`）：它取代了主会话，原来在等的东西随之结束（见"合并"和"新建会话"）。

同时存在的原因按 question、plan、error/usage_limit/验证原因、其余原因取优先级（error、usage_limit、verification_* 和四种 merge_* 同档；四种 merge_* 仅在 pending_merge 时继续阻挡同档新原因）；其余原因同级。已有关注的原因升级，或者旧提问、plan 已不再等待、旧错误已不成立时，只改变原因和 note，保留最初的 since 和活动锚点；相同原因不重复置位。新的一次停止在上一段关注被清除以后重新计时。Issue 的 `revision` 随关注变化单调推进。

`reportId` 是引起这次关注的 Reporter 回报（`session_reports` 的 id，逻辑引用）。Reporter 回报生效时拉起的关注（回合结束、开发完成、三种验证结论、验证会话没有结论、Code Review 没有报告、Reporter 交的 plan）、合并结算留下的三种 merge_*、后续会话没开成时补的 turn_end / development_done 都带上那份回报；不经回报的关注为 null：没调用工具的回合、Reporter 最终失败、出错、提问等。它跟原因一起写：每次置位原因都重写它（没有回报就写 null），所以更高档的原因顶掉回报引起的关注时它变成 null；原因相同、回报不同时只换 reportId，since、活动锚点不变，不重新推送。清除关注、删会话、`verification:remove` 一并清掉；新建会话排队时随入队前的关注存下，取消排队、恢复入队前的关注时原样带回（更新前入队的条目没有它，恢复为 null）。Web 只在 `attention.reportId` 等于主会话 `session.report.id` 时显示那份回报的内容（见「会话」的 `report`）。

回答、批注、消息、重试和恢复失败时不清除关注或搁置标签，超时也不算送达。新停止事件抢在命令成功回执之前到达，回执不能清除它；旧会话的回执也不能清除新会话的关注。用户发出消息后，打断的原生结束事件才到达、且被合并到之前的打断条目时，不再次置位。Server 为整体回答代发的打断不记为用户的 interrupt 活动。

Agent 自己开始新回合，或者后台任务开始运行，且没有阻塞请求时，清除关注；等待额度时单独的后台任务事件不清关注并保留搁置标签。后台任务从非零变为零、会话仍空闲时，Server 等 10 秒再检查；只有会话仍 running、没有新事件、没有后台任务、没有关注且仍为最新会话时，才重新执行 idle 判断：可回报的回合启动 Reporter，其余补 turn_end。这项内存检查在 Server 重启后丢失，不扫描历史补造。

resume_needed 的 note 取以下的值，并写入对应 session_interrupted 活动的 `data.notResumed`：

| note | 原因 |
|---|---|
| recently_resumed | 五分钟内已经自动恢复过，或者没有可恢复的会话 ID |
| auto_resume_off | 配置关闭了自动恢复；保留原来的恢复模式标记 |
| session_lost | 用户命令收到 Dispatcher 的 session_not_found，没有自动恢复 |
| 其余的值：startError 的 code（如 `agent_not_authenticated`、`model_unavailable`、`worktree_missing`、`dispatcher_offline`、`agent_check_unanswered`） | 自动恢复的预检没过（返回 startError，或抛出同样的拒绝），什么都没发（KI-85）。Issue 的 `errorText` 是它的原文（detail 优先），推送也带它的第一行；恢复时随 Issue 回到 `running` 清空。Claude 保护挡住的（`claude_halted`，或预检途中进了 halted）不置位，和认领时一样留给用户 |

每次中断只置位一次：认领自动恢复时已经去掉了标记，之后 Dispatcher 再重连、再重发都不会再试，也不会再置位或再推送。用户手动恢复时预检再失败，照旧当场返回 startError，关注、note 和 `errorText` 不变；恢复成功才清除。

关注与活动区间在同一个事务里写入。引起关注的活动带 `attention: { since, until, outcome }`；仍在等时 until 和 outcome 为 null，成功推动后 outcome 为 handled。搁置会结束区间并记 shelved、保留原原因标签，下一次成功用户操作或新停止事件去掉标签；结束清除关注和标签。

### 结束、重新打开与搁置

**Issue 与执行各自结束**。下面的接口操作执行。执行结束时，只在 Issue 还开着时一起关掉它。若 Issue 已关，保留它的状态和结束时间，把本次 `accepted` 或 `cancelled` 记在执行的动态里。重新打开时分别判断两边。已关的草稿只打开 Issue。Issue 已开而执行已结束时只重开执行，有会话时照常置关注，但不再记 `reopened`，关注也不挂在旧动态上。

Server 内部可以单独关闭或重开 Issue，Web API 没有这个入口。此操作保留执行状态、关注、主分支持有和 worktree，正在工作的会话和自动接力照常进行。唯一例外是从 `open` 变成 `done` 或 `dropped` 时，执行若为 `waiting`，撤掉当时的排队，记 `dequeued { outcome: 'dropped' }`。启动、执行 plan、新建会话、合并都按取消排队恢复，启动回草稿后进 Done 列。失败的条目和关闭后新排的队不受影响。

自动准入和立即开始都按同一条排队请求判断。预检时可以关闭，撤队后旧请求不会投递，也不会影响后来排的新请求。预检通过并占用条目后，单独关闭 Issue 的内部命令拒绝写入（`issue_admission_in_progress`），稍后重读再试。新会话的事务一提交，就可以单独关闭 Issue，执行照常继续。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/issues/:issueId/accept` | 可省略的 `EndIssueInput { interrupt?: boolean, acknowledgeUnmerged?: boolean }`，strict | `{ issue }`，`run.status` 为 done 或 pending_merge |
| `POST /api/issues/:issueId/cancel` | 可省略的 `CancelIssueInput`：同上，另加 `comment?: string`，strict | `{ issue }`，`run.status` 为 cancelled |
| `POST /api/issues/:issueId/reopen` | — | `{ issue }` |
| `POST /api/issues/:issueId/shelve` | 可省略的 `ShelveIssueInput { comment?: string }`，strict | `{ issue }` |

`accept` 和取消用于所有未结束的执行（包括草稿、pending_acceptance），不要求 Agent 验证通过。`accept` 在界面上有两种叫法：Issue 在 In Review（pending_acceptance）时是「确认通过」，确认 Agent 的验证结论；其余时候是「完成」（草稿叫「标记为完成」），不经验证直接结束。Server 按 `endIssue` 开头读到的状态区分，请求体不变：不在 In Review 的（不是 pending_acceptance，或者在 To Merge 里：合并会话交上结论时会短暂经过 pending_acceptance），记的 accepted 活动带 `direct: true`（进 To Merge 和直接结束都带，草稿也带）；合并成功自动结束（stage merged）不带。之后停会话期间状态变了（比如用户发了消息）也按开头读到的记，和用户点按钮时看到的叫法一致。草稿直接写 done/cancelled、endedAt、done 类别，清除关注和搁置并记 accepted/cancelled 活动；不走停止会话、worktree 检查和找总结路径。要停的是 Issue 下所有进程还在的会话：主会话，以及用户回去接着问的旧会话。其中任意一条正在工作（回合进行中或后台任务非零）时，必须明确传 `interrupt: true`；否则返回 `409 issue_busy`。确认后从主会话开始逐条发送 `session.stop`，停止过程中抑制关注，把正在停掉的回合算作打断。有一条进程仍在而设备离线时返回 `503 dispatcher_offline`，什么都不停；有一条停止超时或失败时返回它的原命令错误，不提交结束状态、清除关注或记录验证/取消，在它之前已经停下的会话保持停下。Dispatcher 的 `session_not_found` 当作已经停止。原生事件仍照实保存。

有 worktree 的 Issue 首次验证按观测进入 To Merge 或直接结束；已在 To Merge 或取消时，还有未合并工作就在停止之前返回 409 `worktree_unmerged`，确认后带 `acknowledgeUnmerged: true` 重发。结束会清除 `toMergeAt`，之后在后台回收 worktree。见"worktree Issue 的 worktree"里的"结束、回收与重建"。

停止成功后，Server 写入 `endedAt`，状态进入 done/cancelled，类别进入 done 类型。仍在整理的 Reporter 和暂存回报作废，清除关注和搁置，记录 accepted/cancelled 活动。会话历史仍可读取，`canResume` 为 false。主动停止会作废等待中的提问和权限请求，原生 plan 保持待审阅并标为 `detached`，非原生 plan 保持原状。已结束的 Issue 读取时把其余等待中的非 plan 请求显示为已取消。已释放会话中仅被这层视图隐藏的提问，重新打开 Issue 后可能仍可回答。

在 To Merge 中恢复非合并工作会话、给非合并主会话发消息，或新建非合并会话（包括执行 plan），清除 `toMergeAt` 并回到 In Progress；合并会话继续工作保留标记。

从没有会话的 Issue 重新打开后回到 draft 和第一个 backlog 类别，清空 endedAt，记录 reopened，不置关注；此后可以编辑。已结束的无会话 Issue 同样禁止 PATCH，须先重新打开。

有会话的 Issue 重新打开不启动 Agent：清空 `endedAt`，状态回到 running，类别回到 in_progress，记录 reopened 并置位同名关注。若当前会话从未拿到 Agent 会话 ID，则回到 error，错误取原会话错误；保留 reopened 关注，可重试从头启动，成功后清除。可恢复的会话通过 resume 带消息继续原上下文。worktree Issue 重新打开后，Server 在后台把回收掉的 worktree 在原路径重建；重建完成之前恢复和重试都被拒绝（`worktree_missing`）。

搁置只清除关注并记 `{ reason, at }` 标签，不改状态、类别或待回答请求。没有手动取消搁置接口。

**取消、搁置时的评论**（`domain/issues/comments.ts`）：`comment` 不能只有空白（`isBlank`），不超过 8192 个字符，通过的原样保存、不裁剪；不合规是 400 `invalid_request`，在停任何会话之前就拒绝，什么都不写。操作成功时，同一个事务里记完 `cancelled` / `shelved` 活动紧接着记一条 `comment` 活动：`{ text, author: { type: 'user' }, action: { activityId: <那条操作>, kind } }`，两条都经 `issue.activity.updated` 推出。操作失败（`issue_busy`、`worktree_unmerged`、`issue_not_waiting`、`issue_lifecycle_busy`、离线、停止失败）就不记，重发成功后只有一条。确认通过不收 `comment`（400）。评论不置关注、不发通知，也不发给 Agent；之后新会话的会话说明只提示条数（见「会话说明里的用法」）。

| 情况 | 错误 |
|---|---|
| Issue 不存在 | 404 not_found |
| 已结束 Issue 要结束 | 409 issue_not_endable |
| 未结束 Issue 要重新打开 | 409 issue_not_reopenable |
| 没有关注时搁置 | 409 issue_not_waiting |
| 结束、重开互相竞争，或启动/恢复/消息/打断/回答/批注/执行/手动释放仍在途 | 409 issue_lifecycle_busy；启动键竞争可返回 issue_not_startable |
| 已结束 Issue 的启动、恢复、消息、打断、回答、plan 写操作、修改（`PATCH /api/issues/:id`） | 409 issue_ended，重新打开后才能继续 |

启动与生命周期键互斥；所有会话命令从能力预检到回执持有 Issue 的在途计数，结束不会越过它们。执行结束后的迟到事件保存原生记录和活动，但不改执行状态、关注或自动恢复；新请求（包括 Codex 的合成 plan）入库为 cancelled，迟到 started 不复活进程状态。

### Workbench 列表

`GET /api/workbench`（需登录）返回 `WorkbenchList { projects, cards }`。项目沿项目列表的创建顺序。卡片筛选和依赖项的 `status` 使用显示状态。执行仍在进行时照执行显示。执行为 `draft`、`done` 或 `cancelled` 时，按 Issue 的 `open`、`done`、`dropped` 分别显示为 `draft`、`done`、`cancelled`。`issue.run.status` 始终保留执行原值。

卡片包含全部显示为未结束的 Issue，以及 `issue.endedAt >= Server 当前时间 - 14 天` 的 done/cancelled，14 天边界包含。没有 endedAt 的历史结束记录不补造时间。客户端负责分 Tab 和排序，空库是两个空数组，空项目仍在 projects 中。

每张卡片是 `{ issue, glance }`；issue 与详情接口相同。glance 包含类别 `{ name, type }` 和依赖 `{ id, title, status }[]`，可选 question `{ first, count }`、plan `{ itemId, version, title }`、lastText `{ excerpt, at }`、activity `{ kind: 'tool_call' | 'text', text, at }`。摘要只取主会话（最新会话）：阻塞提问取第一题与总数，读不出结构时用 previewQuestions；plan 取当前会话最新 pending 版本和围栏外标题。lastText 是最后一条 Agent 正文前 300 字符；activity 是最后一次工具（名称及关键参数）或正文摘要，at 为条目记录时间。未知历史不补配置或内容。`issue.run.sessions` 里每条会话的 `waitingForUser` 与详情接口相同，旧会话的也算。

会话、依赖、类别、等待状态和 pending 版本批量读取；每个已启动 Issue 再用会话索引读两条最近正文/活动，不扫描全部会话记录或全部旧 plan 正文。

### 会话活动

`GET /api/issues/:issueId/activities`（需登录）返回 `{ activities: IssueActivity[] }`，从旧到新，同毫秒按写入顺序，无分页。不存在的 Issue 返回 404；历史没有记录的 Issue 返回空数组，不因读取而补活动。

`POST /api/issues/:issueId/comments`（API 71 起，需 Web 登录）接收 `IssueCommentInput { text: string }`，返回 `201 { activity }`。正文须非空、含非空白字符，且最多 8192 个字符，额外字段或非法正文返回 400 `invalid_request`。Issue 不存在返回 404 `issue_not_found`，各状态的 Issue 均可评论。

Server 原样保存正文，写入一条 `comment` 活动，作者是 `{ type: 'user' }`，省略 `action`。事务提交后推送 `issue.activity.updated`，其中的活动与接口返回的相同。`vibench comments` 可读到原文。发表评论不改变 Issue 状态、类别或关注，也不发送会话消息或通知。

| kind | 快照与记录时机 |
|---|---|
| created | 创建时标题、description 和额外验收要求原文；命令行或 Coordinator 创建时另有 `by: IssueCreator`，形状同下面的客户端、会话或 Coordinator 评论作者 |
| issue_created | 做事会话建草稿时在原 Issue 留下的记录。`{ issueId, issueNumber, title, sessionId, sessionName }` 保存新 Issue 的 ID、号和标题，以及来源会话的 ID 和名字。活动行的 sessionId 为空，删除会话后两边仍可读 |
| edited | 一次保存的 changes：field/before/after，记标题、description、额外验收要求、初始会话的 Agent/Model/Effort、initialKind、designSkills、plan mode、工作区和依赖；依赖按 ID 集合比较，保存当时 id/title；无变化不记。接力设置、Claude 运行方式和设备的修改不记 |
| session_started | 启动/重试/恢复/合并准备时记录，trigger 为 start/retry/resume/auto_resume（合并是 start），带会话的 `name` 和 Agent/Model/Effort 快照；2026-10-23 之前记下的没有 `name`，带的是 `phase`（planning、execution 或 merge），旧活动不改，客户端显示 `name ?? phase`；客户端创建时直接启动带 `by`（客户端快照），自动 Continue. 标 continued，用户恢复文字截取前 300 字符 |
| question / plan_version | 每次提问（含非阻塞）/提交 plan 版本，带请求或版本引用 |
| plan_executed | 执行会话创建时记录版本和执行配置，指向新会话与第一条消息，不另记 session_started |
| plan_deleted / plan_version_deleted | 用户删掉整份 plan `{ itemId, versions }` / 只删一版 `{ itemId, versionId, version }`（API 77），见"删除 plan"；sessionId 为 null，之后删某条会话不跟着删 |
| agent_reply | 正常回合最后一条正文，遇到提问就停，提问前的回复归到该提问；错误、打断、无正文的回合不记；后台仍在跑时照记，但不引起关注。data 只有摘要和长度；这一回合的回报交了什么看关注的 `reportId` 和会话的 `report.submissions` |
| user_message / interrupt | 用户追加消息或打断，消息摘要和 length；打断失败补原始错误 |
| error / session_interrupted | 启动、回合、进程失败的原始错误；Dispatcher 中断、暂停连接（`paused`，释放进程的另带 `pausedBy`、`idleMinutes`，同中断条目）及不自动恢复的 note |
| usage_limit | 撞额度原文 text 与当时的 resetsAt/window/continueAt/manualReason 快照，锚定额度回合条目 |
| usage_limit_continued | 继续准备时记录 by: auto/manual、resumed: boolean，锚定代发消息；恢复方式不另记 session_started |
| usage_limit_auto_cancelled | 用户取消自动继续，data 为 {} |
| accepted / cancelled / reopened / shelved | 用户结束为 done（确认通过或完成）、取消、重开、搁置，搁置保存原因；accepted 的 stage 为 to_merge 时表示进入待合并，merged 表示合并成功自动完成；`direct: true` 表示结束时不在 In Review（「完成」，API 56），没有它是「确认通过」，API 56 之前记的都没有，照旧显示确认通过；普通验证仍为 {} |
| review_requested / verification_requested | 历史接力申请活动，新流程不再创建；旧记录按原 data 读取。 |
| review_submitted | Code Review 会话交上报告时记录，data 为 `{ number }`（第几次 Code Review） |
| verification_plan_uploaded | Reporter 之前验证会话先交验证方案时记录的，data 为 `{}`，sessionId 是上传会话；现在不再记录，旧的留着 |
| verification_submitted | 验证会话交上结论时记录，data 为 `{ number, verdict }`（number 同上）；结论生效时引起的 verification_passed、verification_failed 关注锚定它 |
| artifacts_submitted | 交上一次产物，data 为 `{ submissionId, title, count }`；sessionId 是交它的会话，sessionItemId 为 null；不改变状态或关注 |
| artifacts_deleted | 用户删掉一批产物（API 77），data 为 `{ submissionId, title, count }`，同被删那批的快照；sessionId 为 null；被删那批的 artifacts_submitted 随之删掉，见"删除一批产物" |
| queued / dequeued | 排进主分支的队列 `{ kind, version?, auto?, by? }`（客户端请求启动而入队时带 `by`）；离开队列 `{ kind, outcome, bypass?, code?, message? }`，outcome 是 started（准入或立即开始，后者 bypass 为 true）、cancelled、dropped（离开 waiting、发回 plan）、failed（带错误码和说明，`queue_failed` 关注锚定它）。见「主分支持有与排队」 |
| main_released / main_reclaimed | 放开主分支 `{ by: 'verification' \| 'user' }`；重新占用 `{}`，sessionId 是又开始工作的那条会话 |
| comment | 评论原文 `text`；`author` 是 `{ type: 'user' }`（直接发表或随取消、搁置写的）、客户端快照 `{ type: 'client', clientId, name }` 或写它的会话的快照 `{ type: 'agent', issueId, issueNumber, sessionId, sessionName }`（`vibench comment`，可能是别的 Issue 的会话），也可以是 Coordinator 快照 `{ type: 'coordinator', coordinatorId, title, worker, sessionId }`；随操作写的带 `action: { activityId, kind: 'cancelled' \| 'shelved' }`，紧跟在那条操作之后。sessionId、sessionItemId 一律为 null，不引起关注 |

每条活动携带 id、issueId、sessionId、sessionItemId、data、attention、createdAt 和 updatedAt；没有会话或定位条目时为 null。agent_reply 与 user_message 摘要为前 300 字符，length 保留全文长度，条目仍保留原文。不记类别移动、工具调用、Agent 中间文字或普通的 Server 代发消息；额度继续记专门的 usage_limit_continued。恢复携带用户文字归到 session_started；回答/批注改为消息时归到请求主体，不另造 user_message 活动。

`issue.activity.updated` 携带完整活动对象。question 的 subject 读取原请求的题目、每题回答、整体想法、状态和 viaMessage（是否有 answerRequestId 对应的消息）；消息创建即推 viaMessage=true，发送失败时仍保留 pending 与原关注。API 63 起，question 的 subject 在读取时查找提问前的回复，包括历史提问。从请求条目往前跳过工具，遇到回合结束、会话结束或中断、用户消息或其他请求就停。找到正文才带 `reply: { itemId, excerpt, length }`，分别是正文条目 ID、前 300 字符和全文长度。plan_version 读取版本状态、批注数和整体意见；user_message 读取 delivery。subject 不写入活动表，快照保留发生时的内容。主体变更时（送达/失败/未知、回答、请求作废/历史修复、plan 草稿/批注/执行/撤销执行）主动推完整活动，无需订阅会话，也不依赖它是否仍有关注；对应行的 updatedAt 在源数据事务内单调推进。同一次操作已经包含完整活动时不重复推。

对应实现为 `domain/issue-sessions/attention.ts`、`domain/issue-sessions/attention-spans.ts`、`domain/issue-views/activities.ts` 和 `domain/issue-views/workbench.ts`；规则由 attention、issue-lifecycle、activities、workbench 行为测试验证。

### Agent、Model 与 Effort

Coordinator 的 `preference.overrides[].by` 记录每项设置最后一次修改的来源。重新读取时保留开工选择（`start`）和用户中途选择的模型（`user`），模型不可用时取消覆盖，回到文件并列入 `dropped`。Coordinator 通过工具修改的项（`session`）全部取消。菜单与 `set_preference reload:true` 使用同一规则。这个 Coordinator 自己的 guidelines（`meta.ownGuidelines`）不是覆盖项，重新读取不动它。

Issue、会话、preset 与 Worker 可以选 Antigravity（`agy`）。设备只列 Gemini 模型，模型与 effort 分开，例如 `gemini-4-neon` 和 `low`。Preference 可写 `agy/gemini-4-neon:high`。Provider 省略或为 null，支持规划审阅和提问卡片，暂不支持 Side Agent。规划回合成功结束后取最后一份要求反馈的计划，批注在原会话里发回，执行另开会话。提问按属性名回答，单选传选项值，多选传数组，自填另传到对应的 `_other` 属性。取消时回 `action: cancel`。设备只显示 Gemini 的 5 小时和 7 天已用比例及重置时间，查询失败保留上次观测。上下文占用按已用 token 除以窗口大小计算。Router 仍只用 Claude。

**不带版本号的模型名跟随最新版本**（API 191）：`opus`、`sonnet` 这样的名字（可带 `[1m]` 这类后缀）指设备目录里同名模型版本最高的那个，规则和 Coordinator 配置里的别名相同（`latestModel` 用 `@vibench/coordinator` 的 `resolveModel`）。名字原样存、原样返回，Issue 的 `run.model`、`GET /api/issue-choices` 的 `choices.model`、`GET /api/side-agent-settings` 的 `model`、合并和 rebase 预览与会话模板的 `selection` 都可能是它。只在开会话的检查（`resolveSelection`）里换成具体模型，会话快照存具体的 id，所以重试和恢复不会换版本。目录更新后再开的会话就用新的，不用等 Vibench 发版。写了版本的名字（`claude-opus-5`）不换，设备上没有就报 `model_unavailable`。后续会话开工前的检查被拒时，按这台设备最后一次的目录换；从没有过目录才把名字原样交给 claude，它自己认得（[Claude 行为](claude-code-behavior.md) M4）。设备目录的 `latest` 说明这些名字现在各是哪个模型，Web 只按它显示，不另算。

初始会话读取 Issue 的 `agent/model/effort`。切换 Agent 必须同时指定模型；换 Agent 或模型而没有提供 effort 时清空旧 effort。启动后初始配置只读。

执行 plan 按「Issue 的 execute 三项 → 提示词页的执行默认 → 内置 Claude Code · opus · xhigh」取值，然后应用本次弹层覆盖。仅内置默认（按值认：claude、`opus`、xhigh，草稿里存着同样三项的也算）会按设备目录调整 effort：支持 xhigh 就取 xhigh，否则取最高档，没有 effort 则为 null。Code Review、验证、合并按「该行自选 → 该行账号默认 → 执行的结果」取值。三项任一非 null 即为自选；账号默认是一份完整选择。改初始配置不改变执行或后续会话的配置。

Coordinator 的 `meta.preference` 保存来源、两份文件的绝对路径和诊断、应用时间、启动与会话覆盖、Router、Worker、role 和 guidelines。项目 `.agents/coordinator.yaml` 整份替换主机 `~/.agents/coordinator.yaml`，未写字段取内置值。启动时跳过出错文件，两份都没有或不可用就用内置值。每个列表按设备目录选第一个可用模型，`meta.defaults` 保存实际选择。角色没有可用候选时依次采用 Worker 默认、Coordinator 选中的模型。设备的模型目录变化后，开着的 Coordinator 用存下的原文重新解析，`preference` 与 `defaults` 一起更新，不重读文件，见下文 `models_changed`。旧行 `preference` 为 null，保留六个旧 role 和原快照，重读后切换。

配置文件用 `coordinator:`，继续读取 `router:`。两者并存时采用 `coordinator:`，提示忽略旧键。内部快照和 `set_preference` 仍用 `router`。模型写成 `[agent/]model[:effort]`，例如 `sonnet:high`、`codex/sol:medium`：斜线只说是谁的模型，effort 在冒号后面。1.6.1 及更早 effort 也写在斜线后面，这种写法不再认（API 217）：那一项跳过，`problem` 是 `slash_effort`，页面和说明都写出该改成什么。更新时自动换好已有的文件和库里存的设置，见 [Server 内部](server-internals.md)「启动与安装版」；Thread 里以前的记录不改，还是斜线。完整型号优先，其次匹配连续的型号段，最后尝试去掉版本数字段，如 `gemini-neon` 匹配 `gemini-4-neon`。Pi 的型号一定带 `pi/`，见下面。主会话只接受 `ROUTER_AGENTS` 中的 Agent，其他候选标记 `router_unsupported`，历史 `claude_only` 仍可读。

**Pi 的型号**（API 217）写成 `pi/[供应商/]型号[:effort]`，例如 `pi/opus:high`、`pi/anthropic/claude-opus-5-6`，effort 多一个 `off`。不带 `pi/` 的名字永远不指 Pi。`pi/` 后面有斜线时，第一段就是供应商，只在这一家里找，没登录这一家也是 `unknown_model`，不换成别家的。不写供应商时每一家各自对，对上的不止一家是 `ambiguous_provider`，不替用户挑，因为各家花的是各自的钱。在一家里面，写出的整段和型号完全相同的优先，没有后缀的本名优先于变体，再取同一系列最新的。规则和理由见 `kb/plans/2026-12-25-pi-support/coordinator.md`「Pi 的名字」。

**谁能用 Pi**：Coordinator 和它的 Worker。接受 `pi` 的请求只有设备的 Agent 查询和更新、新建 Coordinator 和 Deck 开工的 `routerModel`、`router/switch-model`、常用组合（`/api/agent-presets`）。Issue 的草稿、执行、审阅、验证、合并、跟进设置和提示词预览仍然是 400。Pi 能不能跑 Coordinator 由 `ROUTER_AGENTS` 决定，不在里面时 `routerModel` 和 `switch-model` 是 400「该 Agent 还不能运行 Coordinator」，配置里给 Coordinator 写的 `pi/…` 标 `router_unsupported`，做 Worker 不受影响。

**没写 `pi/…` 就不等 Pi**：开 Coordinator、重新读取配置、两个预览、`initial_instructions` 和设备检查都会顺带问一次 Pi，但不等它，用它上次的回答。用得上的列表里写了 `pi/…` 时才等，和另外三家一样。所以 Pi 没装、没登录、很慢或者出错，都影响不到没写它的人。`GET /api/devices/:id/agents` 不带 `agent` 时四家都等。

新建会话接口要求明确传 Agent 和模型：空白、返工、自建模板的表单默认取执行配置；规划、设计模板预填初始配置，用户仍可修改。API 不按会话 name 猜模型或用途。

启动时按设备目录检查安装、认证、模型和能力。模型支持 effort 时，省略选择必须有目录默认值，否则返回 `effort_unsupported`；自选和账号保存的值不自动降档。启动只检查所选的那个 Agent，不等另一个。这个 Agent 有好答案时不等检查，直接按它判断，同时在后台检查（什么算好答案见「Agent 能力目录与 Codex 会话」）。好答案超过 60 秒，或者模型列表可能偏短时，只用来放行，不用来拒绝：里面没有要的模型或 effort，就等现场结果再判断。用户刚好在这期间退出了登录，会话会先开起来，几秒后以「未登录」失败。没有好答案时等现场结果，下面几种情况说的都是这时。检查没答上来（`command_timeout`、`agent_timeout`、`internal_error`：超时，或者设备上的检查本身出错）不算不能用，按这次 Server 运行以来这个 Agent 最后一次完整的回答判断（数据库里存的那份没有模型列表，不能用）。`privacy_pending`、`privacy_denied` 是答上来了：Agent 卡在 macOS 的隐私授权上，换成旧回答也启动不了，所以照样不启动，`startError` 就是它（API 45）。其余情况照旧不启动：这次运行里还没检查成功过、检查明确说不行（没安装、没登录、模型不在了）、Claude 保护暂停、设备离线、目录因重连或保护状态变化作废。还没检查成功过（Server 刚重启）时检查又以 `command_timeout`、`dispatcher_disconnected` 结束，拒绝的码换成 503 `agent_check_unanswered`，原文放进 `detail`：这两个码在发消息、回答时表示「不确定送到没有」，而这里什么都还没发（API 51，KI-122）。`agent_timeout`、`internal_error` 照原样返回。不换模型或 Agent 回退。为什么：机器慢的时候检查会超时，以前一次超时就让回答提问、自动恢复白白失败（KI-119，kb/plans/2026-11-13-detached-answer-after-restart.md）。草稿可保存暂时不可用的配置。

新会话保存解析出的 Agent / Model / Effort 快照。本次执行覆盖不回写 Issue；失败重试和恢复读取原快照，不重新套默认。已有 Issue 升级时 execute 三项保存为原初始配置，旧行为不变；历史会话未知的模型、effort、purpose 保持 null。

### Claude Provider

`subscription` 使用订阅，`api` 使用发起账号的 Claude API 凭证。Codex 的 Provider 为 `null`。历史 Claude 会话的 Provider 为 `null`，展示为「未记录」，执行仍走订阅。API 87 接受 Issue 的 `provider` 与 `executeProvider`、`reviewProvider`、`verificationProvider`、`mergeProvider`。执行计划、手动新建、合并、rebase 各接受 `provider`。省略时按相应选择的继承规则回退，内置默认使用订阅。

创建 Issue（含保存草稿）或 PATCH 时，校验执行行的非空 Provider 依次看 Issue 显式选择的执行 Agent、账号的执行默认 Agent、内置 Claude。若校验得到 Codex，非空 Provider 会导致 400 `invalid_request`。PATCH 校验合并后的设置。若账号默认改为 Codex 后留下冲突，可同时传 `executeProvider: null` 清除显式 Provider 并恢复跟随，或显式选择 Claude。

新 Claude 会话保存 Provider 快照。API 会话保存凭证所属账号，重试、恢复和 Reporter 继续用该账号当前保存的 Key。Reporter 随主体的 Provider，Codex 主体使用 Claude 订阅。凭证清除或无法解密时报 `claude_api_key_missing`。当前连接无法证明受保护时，发送 Key 的命令在写帧前返回 `claude_api_transport_unprotected`。两个错误均为 409，或作为现有启动接口的 `startError`。

设备目录用 `agent`、`provider` 区分条目，Claude API 能力按当前账号单独探测。Claude API 检查受保护连接及账号凭证，API 无需 Claude 订阅登录。安装版本机默认经受文件权限保护的 owner socket 建立 Dispatcher 连接，沿用设备令牌。跨机默认关闭，放行需配对设备直达独立设备监听器的原生 TLS，并明确允许 `devices.claude_api`。配置、验证和回退见 [安装版 Claude API](deployment.md#安装版-claude-api) 和 [子设备 TLS 入口](multi-device.md#子设备-tls-入口)。

`authSource` 是 SDK 报告的认证来源，`authMismatch` 和 `auth_mismatch` 条目描述已知来源不一致。API 期望 `apiKeyHelper`，订阅来源 `none` 也可能出现在未登录或 Bearer 认证的回合。API 跳过订阅额度等待和额度记录。SDK `billing_error` 标记余额不足，已观测到 `apiKeyHelper` 的正常回合可清除。凭证版本校验阻止旧运行覆盖新 Key 的余额状态。

`PUT /api/follow-up-agent-settings` 的 `selection.provider` 可给执行、Code Review、验证及合并保存 Claude Provider。执行等后续会话先用 Issue 该行的显式值，再按 Agent 配置的继承规则取账号默认。Issue 后续会话的 Provider 为 `null` 时沿用默认。`PUT /api/side-agent-settings` 通过 `provider` 独立保存 Side 的选择。`POST /api/agent-presets` 接收 `provider`，同 Agent、Model、Effort 的两个 Claude Provider 可各保存一项，历史 Claude 预设读为订阅。`GET /api/issue-choices` 的上次选择同时保存五个 Provider 字段，历史初始选择按 Agent 补值，缺失的后续覆盖读为 `null`。

### Claude 运行方式

Vibench 启动的每条 Claude 会话都按一份「Claude 运行方式」运行：Artifact、claude.ai 同步的 skill、同步的插件、内置 git 指令、只能手动调用的 skill 清单。它决定 claude 带哪些工具、skill 和系统指令，每次请求能省下约 15k tokens（产品规则见 `kb/plans/2026-11-03-claude-runtime-settings.md`）。

```ts
interface ClaudeRuntime {
  artifact: 'off' | 'design_skills' | 'on'; // 关 / 只要设计 skill（artifact-design、artifact-diagramming，不带 Artifact 工具）/ 全开；要容忍不认识的值
  claudeAiSkills: boolean;     // claude.ai 同步的 skill（anthropic-skills:*）
  claudeAiPlugins: boolean;    // claude.ai 同步的插件
  gitInstructions: boolean;    // Claude Code 自带的 git 规则、署名提醒和 git 状态快照
  manualOnlySkills: string[];  // 只能手动调用（/名字）的 skill，按用户给的顺序，不重复
}
type ClaudeRuntimeOverride = Partial<Omit<ClaudeRuntime, 'manualOnlySkills'>> & { manualOnlySkills?: [] };
```

**合成顺序**：内置默认 ← 账号设置 ← Issue 覆盖。

- **内置默认**只在 Server 的代码里有一份（`apps/server/src/domain/claude-runtime.ts` 的 `BUILT_IN_CLAUDE_RUNTIME`）：Artifact 关，两项同步关，git 指令关，清单是 code-review、simplify、security-review、init、fewer-permission-prompts、loop、schedule、keybindings-help、run、plugin-authoring、herdr、herdr-coordinator 十二个。
- **账号设置**（Agents 页）每个账号一份，所有项目共用，存在 `claude_runtime_settings` 表里；没有行就是内置默认。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/claude-runtime-settings` | — | `{ settings, builtIn, customized, updatedAt }` |
| `PUT /api/claude-runtime-settings` | `{ settings: ClaudeRuntime \| null }`，strict | 同上 |

`settings` 是现在生效的账号设置，`builtIn` 是内置默认；`customized` 表示用户保存过自己的，`updatedAt` 是最后保存的时间，没保存过为 null。PUT 必须带全部五项，原样保存；`null` 删掉那一行，回到内置默认。skill 名字是字母或数字开头，由字母、数字、点、下划线、短横线组成，可以带一个插件前缀（`plugin:skill`，规则与协议的 `CLAUDE_SKILL_NAME_PATTERN` 相同），每个最多 128 个字符，最多 100 个，不能重复；不合要求、多了或少了字段、取值未知都是 400 `invalid_request`，什么都不保存。

**Issue 的覆盖**：`claudeRuntimeOverride`，随 Issue 的其他字段在创建、修改草稿和修改已启动的 Issue 时一起保存（`PATCH` 带上它即可，已启动的也能改），只影响之后新开的 Claude 会话。

- **只记差异**：保存时，和当时登录账号的设置相同的项去掉，以后账号设置变了，这些项跟着变。去完是空对象就存 null，空对象本身也存 null；带 `null` 就清空覆盖。
- **清单只能整体关掉**：覆盖里的 `manualOnlySkills` 要么不出现（隐藏账号清单里的 skill），要么是 `[]`（这个 Issue 的会话不隐藏任何 skill）；别的数组 400。清单本身只在 Agents 页编辑。账号清单本来就空时，`[]` 和它相同，不算覆盖。
- 未知的项、取值未知是 400 `invalid_request`。改覆盖照常推送 `issue.updated`，不记 `edited` 活动。
- 执行行选了 Codex 也能设：接力的 Code Review、验证可能用 Claude。

**会话的快照**：每条 Claude 会话创建时，按当时的账号设置和 Issue 覆盖合成一份完整的 `ClaudeRuntime`，存在会话上（`sessions.claudeRuntime`），视图里是 `session.claudeRuntime`。

- Server 经 `sessions.open` 提交 `claudeRuntime` 快照（见 [Dispatcher 协议](dispatcher-protocol.md)），Dispatcher 只把它翻译成 claude 的设置、环境变量和禁用工具。
- 首次启动、执行 Plan、新建会话、合并、Code Review、验证接力都在创建时合成。执行 Plan 的会话重新合成，不沿用规划会话的快照：用户常常审 plan 时才决定执行阶段要不要 Artifact。账号设置取启动它的账号的（接力和渲染接力提示词一样用最早创建的账号）。
- 设计初始会话选 Claude 且开设计 skill 时，只把这条会话的 Artifact 快照提为 `design_skills`；原值为 `on` 时保留全开。不写入 Issue 覆盖，之后新建、执行、接力都重新合成。
- 之后改 Agents 页或 Issue 覆盖都不影响已有的会话：失败重试、恢复、Dispatcher 重启后的自动恢复都发原来的快照。
- Codex 会话的快照为 null，登记会话时省略该字段；Reporter 使用固定的受限快照，关闭用户技能/插件、gitInstructions 和 artifact。
- 功能上线前的会话快照为 null，照原来的方式运行，重试、恢复也不补上（历史未知值不补造）。

**和设备上 Claude 配置的关系**：只对 Vibench 启动的会话生效，不改设备上的任何配置文件，也不移动同步的 skill 和插件（经 `--settings` 关掉同步只是隐藏，见 `kb/docs/claude-code-behavior.md`）。设备上 Claude 自己的配置关掉的功能（Artifact、两项同步，以及在那里设成只能手动调用的 skill），这里打开也不生效；只有内置 git 指令例外，这里设为开时会盖过设备 user settings 里的关。Server 不检测这种冲突。

### 外观

账号级的颜色设置（外观设置页，规格见 `kb/plans/2026-11-10-theme-settings/appearance-settings.md`）：每个账号一份，所有设备共用；明暗不在这里，仍按设备存在浏览器里。

- **Server 只存差异、只校验取值**（API 31）：存 `{ preset, colors, reasons }`，`colors` 只记和方案不同的项，`reasons` 只记和默认不同的原因。方案的内容、默认颜色和默认归属都只在 Web 的 `lib/signal-scheme.ts`，Server 不知道，也不合成配色。表是 `appearance_settings`（`userId` 主键，`settings` JSON，`updatedAt`），没有行就是 `signal` 加零改动。服务是 `apps/server/src/domain/appearance.ts` 的 `AppearanceSettingsService`。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/appearance` | — | `{ settings, customized, updatedAt }` |
| `PUT /api/appearance` | `{ settings: AppearanceSettings \| null }`，strict | 同上 |

- `settings` 是 `{ preset, colors, reasons }`：`preset` 是 `signal`、`colorblind`、`contrast` 之一；`colors` 的键是 18 个项（`work`、`ask`、`done`、`fault`、`cat-*`、`wf-*`、`verdict-*`），值是 12 种颜色（`red`、`orange`、`amber`、`yellow`、`lime`、`green`、`teal`、`blue`、`indigo`、`purple`、`pink`、`grey`）；`reasons` 的键是 `AttentionReason` 的取值，值是 `fault`、`decide`、`stopped`、`wrapup` 四个分类。`colors`、`reasons` 都必须出现，可以是 `{}`。
- 没保存过：`{ settings: { preset: 'signal', colors: {}, reasons: {} }, customized: false, updatedAt: null }`。保存过：`customized` 为 true，`updatedAt` 是最后一次保存的时间。
- PUT 是整体替换，不合并；`null` 删掉那一行，回到默认（响应就是上面没保存过的样子，`updatedAt` 为 null）。
- **错误**：不认识的方案、项、颜色、原因、分类，settings 或请求体里多余的字段，缺 `settings`、`colors`、`reasons`，一律 400 `invalid_request`，不保存。未登录 401。Server 不判断「这一项的颜色能不能是灰」之类的规则（Agent 的灯没有灰是 Web 的限制）。
- **推送**：每次 PUT 成功（包括 `null`）都发 `appearance.updated`，见「推送」。

### 预览

预览返回 `{ text, origin? }`。开启 plan mode 的规划和默认会话返回描述原文，不带 origin；关闭 plan mode 的规划按账号规划提示词渲染，带 `origin: planning`；设计会话一律按账号的设计提示词渲染，带 `origin: 'design'`（API 30 起，之前 Claude 开设计 skill 时返回描述原文），`{{pageFormat}}` 按请求或 Issue 的 Agent 和 `designSkills` 代入：Claude 且开着设计 skill 时是点名 artifact-design 的一句，否则是页面规范的正文（见 `kb/docs/agent-messages.md`「初始会话与执行提示词」）。启动时也按这条规则生成首条消息。

POST 接收必填 `description`，可选 `initialKind`、`planMode`、`designSkills`、`agent`、`title`、`extraRequirements`（可 null）、`issueId`，严格拒绝未知字段。有 issueId 时取该 Issue 的模板变量，再用请求里的标题、描述、额外要求覆盖；不提供的配置取 Issue 保存值。无 issueId 时只填请求给的变量，其余为空，默认 planning、planMode=true、designSkills=true、agent=claude。GET 按已保存的 Issue 和当前账号提示词生成。

描述可为空或纯空白；是否可启动由创建、修改和启动接口判断。附件是唯一的路径差异：预览保留 `![[名字]]`，启动先把占位符换成设备路径、列出未引用附件，再把描述代入规划或设计提示词。渲染只替换一遍，不改用户原文里的花括号。

### 启动的结果

启动 Issue 和新建会话（`POST /api/issues/:id/sessions`）都会在开会话前重新检查并更新 `git`。项目目录不是仓库根目录时返回 `409 project_not_git`，说明如何交给 Coordinator，并给出设备名和 `git init` 命令。上层目录变成仓库不会改变项目路径。从 Deck 开 Coordinator 也刷新观测，允许普通文件夹。目录真实路径变化时返回 `409 project_changed`。

创建并启动、启动草稿、恢复会话三个接口的响应相同：`{ issue, startError }`。**HTTP 状态码是 2xx 不代表启动成功，要看 `startError`**：

| `startError` | `issue.run.status` | 含义 |
|---|---|---|
| `null` | `running` | Dispatcher 已受理。 |
| `{ code: 'dispatcher_offline', … }` | 不变 | Dispatcher 不在线，什么都没发生，可以稍后再试。 |
| 预检失败（如 `agent_not_authenticated`、`model_unavailable`、`effort_unsupported`） | 不变 | 不建会话、不向设备提交启动。草稿和选择保留，修正后可以再次启动。 |
| worktree Issue 建不成 worktree（如 `worktree_no_target`、`worktree_branch_exists`） | 不变 | 同上，见"worktree Issue 的 worktree"。 |
| `{ code: 'attachment_delivery_failed', … }` | 不变 | 有附件没能写到设备上：`message` 写明是哪一个和 Dispatcher 的说明，`detail` 是 Dispatcher 的原始错误（Dispatcher 没归类的 `internal_error` 没有，原因只在 `message` 里，API 45）。同上，不建会话、不建 worktree，见下面"附件的投递"。 |
| 启动命令失败 | `error` | 会话已经建立，启动失败。`issue.run.errorText` 是原始错误文本。 |

出错的 Issue 可以再次调用 `POST /api/issues/:id/start` 重试（从头开始，发送内容不变），也可以恢复会话（接着之前的上下文，见下）。出错时 claude 进程还在的情况见下面"出错但进程还在"。

新会话若尚未收到设备的启动通知、没有原生会话 ID，先收到正常退出（`exited`），随后启动命令返回失败，仍按启动失败处理：会话为 `failed`、Issue 为 `error`、关注为 `error`，可用上述接口重试。这同样适用于手动新建、Code Review 和独立验证会话；已经确认启动的会话及主动停止、保护暂停的结果不被迟到的失败回执覆盖。

### 附件的投递

Issue 有附件（见"Issue"里的"附件"）时，会话的 Agent 读的是设备上的副本（协议 v12，`kb/docs/dispatcher-protocol.md`「协议 v12：附件」）。实现在 `domain/attachment-delivery.ts`，测试在 `test/attachment-delivery.test.ts`。

- **怎么投递**：每个附件先 `attachment.stat`，副本不在或对不上（大小、sha256）才按 4 MiB 一块 `attachment.write`，字节这时才从库里读。路径是 `<attachment_root>/<scope>/<itemId>/<名字>`（`scope` 是 Issue 的 id），由 Dispatcher 给出。同一个附件往同一台设备的投递同时只有一个，后来的等它的结果。副本不清理。
- **启动和重试**（`POST /api/issues/:id/start`，以及创建并启动）：在预检之后、建 worktree 之前投递到要运行的设备上，**任何一个失败就不启动**，`startError` 为 `attachment_delivery_failed`。重试也重新投递一遍（多半只有 stat）。
- **第一条消息**：新会话用投递的结果拼（`@vibench/prompts` 的 `composeLaunch`，零件是 `src/blocks/attachments.ts`，规则见 `kb/docs/agent-messages.md`「附件」），文字存进会话的 `prompt`、原生附上的图片存进 `promptImages`，第一条 `sessions.send` 带 `images`（没有就不带这个字段）。重试沿用第一次的文字和图片，不重新拼。时间线上的第一条消息就是发出去的文字。
- **原生附上的图片**：PNG、JPEG、GIF、WebP（按文件头认），不超过 3.75 MiB，宽高都量到了、都不超过 8000 像素（`isNativeImage`）。其余的图片和文件只给路径。
- **之后的会话**：新建会话、执行 plan、合并、恢复、接力和验证会话启动之前（`launch()`，Side Agent 除外），把附件补到它们运行的设备上，失败只记日志、不挡启动。这些会话的第一条消息不带附件。
- **`vibench issue`**：`GET /agent/v1/issue` 当场把附件投递到这条会话的设备上，返回每个附件的路径，见"Agent 命令行"。

### 现在会出现的状态

Issue 本身的 `state` 只有打开（`open`）、已完成（`done`）、已放弃（`dropped`）。下表是 `issue.run.status` 的取值，表示执行进度。

| 状态 | 何时 |
|---|---|
| `draft` | 创建后未启动；从未启动的 Issue 重新打开后也回到草稿、首个 backlog 类别，可以编辑。 |
| `waiting` | 排队中：在等主分支，有一个待准入的条目（API 36），见「主分支持有与排队」。 |
| `running` | 启动之后。回合结束、会话正常结束后仍然是 `running`，要知道 claude 是否在工作看 `session.busy`，要知道进程是否还在看 `session.status`。 |
| `error` | 启动失败，会话异常结束，或者一个回合以错误结束（例如 Claude Code 未登录）。`errorText` 是原始错误文本。用户打断的回合不算出错。 |
| `pending_acceptance` | 验证会话交上「通过」、它的回合正常结束之后，类别为 in_review 类型，等用户点「确认通过」。用户接着发消息、Agent 自己开始新回合，或者新建、合并的会话启动，都回到 `running`（见"接力与 Agent 验证"）。 |
| `pending_merge` | 已确认完成，等合并或处理合并结果。合并会话运行时用 `running`，保留 `toMergeAt`。 |
| `usage_limited` | 主会话在等额度，见「额度用完之后」。 |
| `needs_attention` | 预留。当前需要人介入时看 `run.attention`。 |
| `done` | 用户确认完成，或 To Merge 的合并经 Server 查 git 和回报后自动完成，类别为 done 类型，记录 `run.endedAt`。草稿可直接标记为完成，不创建会话；worktree Issue 首次结束为 done（确认通过或完成）时若仍有待合并工作，先进入 To Merge。 |
| `cancelled` | 用户取消（包括草稿），类别也为 done 类型，记录 `run.endedAt`。草稿不创建会话。 |

In Review 只在 Agent 验证通过后进入，普通回合结束不会进入。

### 出错但进程还在

一个回合以错误结束时，claude 进程不一定退出。例如已运行的会话遇到认证失效或服务端错误后，Agent 可能报告错误，然后继续等待下一条消息。启动前已知未登录会在能力预检时被拦截，不进入这种状态。这时 `issue.run.status` 是 `error`，而 `issue.run.session.status` 仍是 `running`（`canResume` 为 false）。判断方法：`issue.run.status === 'error'` 并且 `session.status` 是 `starting` 或 `running`。

| 操作 | 是否允许 | 结果 |
|---|---|---|
| 发消息 | 允许 | 消息照常发给 claude。收到原生工作事件或送达回执后 Issue 回到 `running`，`errorText` 清空；这一回合如果又出错，Issue 再次变为 `error`。错误事件早于送达回执到达时保留新错误，迟到的成功回执不会清掉它。 |
| 重试（`POST /api/issues/:id/start`） | 允许 | Server 先让 Dispatcher 停掉这个进程，再用同一个会话从头启动，响应与"启动的结果"相同。停不掉时（例如 Dispatcher 超时）不会启动，`startError` 是停止失败的原因，Issue 仍是 `error`。 |
| 恢复 | 不允许 | 进程还在，返回 409 `session_not_resumable`。要接着之前的上下文，直接发消息。 |

所以出错的 Issue 至少有一个操作可以做：进程还在时发消息或重试，进程不在时恢复或重试。

### 主分支持有与排队

API 36（`kb/plans/2026-11-09-auto-queue.md`）。主分支 Issue 在项目目录里改代码，和别的主分支 Issue 写的是同一份工作区。这里规定谁占着目录、别人怎么等：**排队的是 Issue，不是会话**，一个 Issue 开始改代码就持有目录，停下来等人（包括等你验收）也不放开。实现在 `domain/issue-sessions/main-branch.ts`（持有、放开、重新占用）、`domain/issue-sessions/queue.ts`（队列表 `issue_queue`）、`domain/issue-sessions/service.ts`（入队、准入、释放、取消、立即开始）和 `domain/issue-sessions/queue-pump.ts`（什么时候准入）；行为测试在 `test/issue-queue.test.ts`。

**目录（place）**：同一项目、同一设备、同一 `cwd`。直接启动使用主设备的项目目录，执行 plan 沿用规划会话目录，新建会话沿用主会话目录。合并占用项目目录，因为合并会话虽然在 worktree 里运行，最后仍在项目目录里执行 `git merge`。

**改代码的会话（`Session.writesCode`）**：创建时定下，重试、恢复沿用，规则只看它。执行 plan、直接执行的初始会话（`source: start`、`purpose: default`、非 plan mode）、验证（自动接力或手动新建）和合并是 true；手动新建取请求的 `writesCode`，不带为 false；规划、设计、Code Review、Reporter 和 plan mode 的会话是 false。迁移按这个规则回填历史会话，历史上的手动会话一律 false。

**持有**：Issue 不是草稿、不在排队、没结束、没被放开（`mainReleasedAt` 为 null），并且满足下面一条：

- **A**：没有 worktree 记录，有一条 `writesCode` 的会话在这个目录上启动过（`startedAt` 不为 null，或正在 `starting`）。Agent 停下来等人（回合结束、待验收、验证不通过、开发完成）、出错、额度用完、搁置都**仍然持有**；启动失败、从没跑起来的会话不算。
- **B1**：有 worktree 记录、在 To Merge（`toMergeAt` 不为 null），并且有一条在 `toMergeAt` 之后建的合并会话启动过：持有项目目录。合并后要人处理（`merge_incomplete` 等）仍持有；自动完成、结束，或开返工会话离开 To Merge 时放开。
- **B2**：有 worktree 记录，主会话是正在进行的中途合并（Issue `running`、没有关注、没搁置，会话活着或中断后会自动恢复）：只在合并进行期间持有项目目录。

一个目录可以有几个持有者（「仍然执行」「立即开始」进来的）。Issue 自己已经持有这个目录时，它的执行、启动、新建会话、合并都不查。

**放开与重新占用**：

- Agent 验证的结论是「通过」、Issue 正持有时放开，记 `main_released { by: 'verification' }`；`needs_user`、`fail` 不放开。
- 用户释放（下面的接口），记 `main_released { by: 'user' }`。
- 重新打开已结束的 Issue 直接写 `mainReleasedAt`，不记活动：之后有改代码的动作才占用。
- 放开后，它的 `writesCode` 会话又开始工作（设备通知已启动，或用户的消息、回答被受理）就重新占用：`mainReleasedAt` 置 null、`mainReclaimedAt` 为现在，记 `main_reclaimed`（`sessionId` 是那条会话）。发消息、回答、恢复、重试都不查占用、不排队，所以重新占用的 Issue 可能和期间准入的 Issue 同时持有。worktree Issue 只有合并会话会重新占用。
- 删光会话、退回草稿时两列都清空。
- `mainHold.since`：有 `mainReclaimedAt` 用它，否则是 A 里最早启动的那条会话的 `startedAt`；B1、B2 是合并会话的。
- `mainHold.deviceId`、`mainHold.cwd`（API 64）：它占着的那处目录。同时占着两处时只给最新那条改代码的会话的那处。Web 用它和 `queue.cwd` 把项目的 Issue 列表按目录分组，画排队条和排队卡片，不另有接口。

**挡住一个请求的**：这个目录现在的持有者（不含自己，按序号），再接这个目录上待准入的条目（不含自己，按入队先后，`queued: true`）。所以目录空着、队里还有条目（例如设备离线）时，新来的请求也排在后面，不插队。

**入队**：

| 入口 | 什么时候查 | 被挡住时 |
|---|---|---|
| 执行 plan | 见「执行 plan 遇到主分支被占用」，预检前后各一次 | 带 `queue: true`：入队，`running → waiting`，清掉 `plan` 关注；版本仍待审阅，规划会话不停，不发命令 |
| 直接启动：草稿、主分支、初始会话是 `default`（创建时 `start`、`POST /start`、拖进 In Progress 都算） | 在线检查之后 | 自动入队，不问：`draft → waiting`，类别进 In Progress（拖动时用目标类别），返回 `{ issue, startError: null }`。已经有会话的重试不查 |
| 新建会话：主分支 Issue，新会话 `writesCode` 为 true（验证也是） | 在线和主会话检查之后、Agent 配置预检之前，预检之后再查一次 | 带 `queue: true`：入队，状态改 `waiting`、清掉关注，记下入队前的状态和关注，不停主会话。主会话在工作（在等回答或审阅的不算）时不能排队：409 `issue_busy`「Agent 正在工作，等它停下或打断后再排队」 |
| 合并 | 在线和会话检查之后、预检之前 | 带 `queue: true`：入队，`pending_merge → waiting`（`toMergeAt` 保留，仍在 To Merge），清掉 `merge_ready` |
| 自动合并：`autoMerge` 为 true 的 Issue 进 To Merge | 总是入队，目录空着就由准入马上开始 | 同上，不置 `merge_ready`；准入时按合并那一行（`PromptService.merge`）取 Agent 配置 |

- 被挡住、没带 `queue` 也没带 `acknowledgeMainBusy`：409 `main_branch_busy`，什么都不改。带 `acknowledgeMainBusy` 不查。目录没被挡住时 `queue` 不起作用，照常开始。
- `queue` 和 `acknowledgeMainBusy` 同时带：400 `invalid_request`。执行 plan 带了 `switchToWorktree` 就按切换处理。
- 自动接力的验证、`writesCode` 为 false 的新会话不查。
- 入队记 `queued { kind, version?, auto?, by? }`，推送 `issue.updated`。已在排队的 Issue 再执行 plan、新建会话（改不改代码都算）、合并、启动、改成 worktree：409 `issue_queued`。

**准入**：`QueuePump` 在 `issue.updated`、`session.updated`、`session.deleted`、`device.updated` 之后合并成一轮去查；Server 启动做完恢复后查一次，有条目时每 60 秒兜底。每个目录取最早的待准入条目：设备在线、没有别的持有者，就做它要做的事（执行那一版 plan、启动、新建那条会话、合并），和直接去做的结果一样（目录、Agent 配置、第一条消息）。一个目录同时只准入一个。新会话建好的那个事务里删掉条目、状态改 `running`，记 `dequeued { kind, outcome: 'started' }`；之后启动失败照原来的规则（会话 `failed`、Issue `error`），这条会话没启动过、不持有，队列接着往前走。

- **暂时的错误**留着条目下次再试：`dispatcher_offline`、`dispatcher_disconnected`、`command_timeout`、`agent_check_unanswered`（预检没得到答复，API 51）、`claude_halted`、被人抢先的 `main_branch_busy`、`issue_busy`、`main_session_busy`，以及 Issue 有别的命令在途。
- **其他错误**和启动的预检失败（`startError`）：条目标失败（`failedAt`、`failure`，不再参与准入），状态恢复（execute 回 `running`，merge 已接受的回 `pending_merge`、中途合并的回 `running`（以 `toMergeAt` 是否为空区分），start 回 `error` 且 `errorText` 是失败的 message，session 回入队前的状态），关注置 `queue_failed`，记 `dequeued { kind, outcome: 'failed', code, message }`，发 Web Push。下一次入队覆盖失败的条目。
- 自动准入成功不发通知。

**用户的操作**（都和准入、同一个 Issue 的其他命令串行）：

| 接口 | 请求 | 结果 |
|---|---|---|
| `POST /api/issues/:issueId/main-branch/release` | — | `{ issue }`。不持有：409 `not_holding`「这个 Issue 没有占用主分支」；Agent 在工作（在等回答或审阅的不算）、Reporter 在整理、有还没开始的接力：409 `main_release_busy`「Agent 正在工作或 Reporter 正在整理，请等它停下来」。Issue 的状态不变，队首随后准入 |
| `DELETE /api/issues/:issueId/queue` | — | `{ issue }`。回到入队前：execute 回 `running`，版本仍待审阅就重新置 `plan` 关注；start 回 `draft` 和原来的类别（类别不在了用第一个 backlog）；session 回入队前的状态和关注；merge 已接受的回 `pending_merge` 并置 `merge_ready`，中途合并的回 `running` 且不置 `merge_ready`（以 `toMergeAt` 是否为空区分）。记 `dequeued { outcome: 'cancelled' }`。没在排队：409 `not_queued`。准入（自动的或立即开始）还在预检时取消：取消生效，准入作罢，不停主会话、不开会话，立即开始返回 409 `not_queued`；准入过了预检、开始停主会话之后取消：409 `not_queued`，当作刚被准入，会话照样开出 |
| `POST /api/issues/:issueId/queue/now` | — | `StartResult`。不管谁持有，马上做条目要做的事，和别的持有者同时写这个目录（用户自己选的）。错误原样返回，条目留着、不标失败，`dequeued` 带 `bypass: true`。没在排队：409 `not_queued` |

**`waiting` 的规则**：Issue 是 `waiting` 等价于它有一个待准入的条目。

- 状态离开 `waiting` 就丢掉条目，记 `dequeued { outcome: 'dropped' }`：结束或取消 Issue、删光会话退回草稿、主会话出错或额度用完、用户给主会话发消息或回答提问（送达时 `waiting` 改成 `running`）。给旧会话发消息不改状态，排队留着。
- 发回 plan 丢掉这个 Issue 的条目。
- 恢复主会话（例如 Dispatcher 重启后的规划会话）：设备的自动恢复和随后同步的启动通知都不改 `waiting`，排队不受影响；带着用户的消息恢复算发消息，丢掉条目。
- `waiting` 的类别是 In Progress；带 `toMergeAt` 的合并排队仍在 To Merge。

**视图**：

```ts
interface IssueQueue {
  kind: 'execute' | 'start' | 'session' | 'merge';
  deviceId: string;              // 排队等待的目录所在设备，历史条目保留原值
  cwd: string;                   // 排队等的那处目录，在 deviceId 上（API 64）；失败的条目照样带着
  since: string;                 // 入队时间
  auto: boolean;                 // 自动合并排进来的
  version: number | null;        // execute：plan 的版本号
  sessionName: string | null;    // session：要新建的会话的 name；没填 name 的是它现在准入会得到的名字，准入时按当时的占用再算一次（API 74）
  position: number | null;       // 待准入时在这个目录里排第几，从 1 开始；失败的为 null
  blockers: BranchHolder[];      // 现在挡着它的：持有者，然后是排在它前面的条目
  failure: { code: string; message: string; detail?: string; at: string } | null;
}
```

视图读一次队列表（只有排队和失败的条目），列表里的 Issue 共用这一份，不逐个查；挡住它的持有者一次读出候选 Issue 的会话。挡住它的 Issue 变了时，排队的 Issue 自己没有事件，所以 QueuePump 每一轮重算排队者和持有者的 `queue`、`mainHold`，和上次推送的不同才推 `issue.updated`；上次的值只在内存里，Server 重启后第一轮全推一次。

## 会话

一个 Issue 启动后有一条会话。执行 plan（见"Issue 的 item"里的"审阅 plan"）会结束规划会话、另起一条执行会话，合并（见"worktree Issue 的 worktree"里的"合并"）会结束当前会话、另起一条合并会话，用户也可以随时新建一条会话（见下面"新建会话"），所以一个 Issue 可以先后有多条会话：`issue.run.sessions` 从旧到新列出全部，`issue.run.session` 是最新的那条。

- **最新的那条是主会话，之前的是旧会话**：两者都能发消息、打断、恢复、回答提问、发回和执行 plan，但只有主会话影响 Issue 的状态和关注。规则见下面"主会话与旧会话"。
- 执行会话的 `previousSessionId` 指向规划会话，`planMode` 为 false；它中断后恢复，以最大权限恢复它自己的 claude 会话。
- 重试（`POST /api/issues/:id/start`）作用于主会话，发送内容是那条会话自己的第一条消息：执行会话重试时仍是 plan 全文，仍以最大权限；合并会话重试时仍是那份合并提示词。第一条消息由 Server 生成的（带 `origin`），重试发出的那条带同样的 `origin`。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/sessions/:id` | — | `{ session }` |
| `PATCH /api/sessions/:id` | `UpdateSessionInput { title }`，strict | `{ session }`，见下面"改 title" |
| `GET /api/sessions/:id/items` | `?limit=&before=&after=` | `{ items: Item[], hasMore, turnsBefore }` |
| `GET /api/sessions/:id/items/:itemId` | — | `{ item }`，带 `detail` |
| `POST /api/sessions/:id/messages` | `{ text }` | `201 { item, inputId? }`，或时限内条目还没出现时 `201 { item: null, pending: true, inputId, session }`（`session.pendingInputs` 里带着它）。`text` 不能为空或只有空白。压缩中 409 `session_compacting` |
| `POST /api/sessions/:id/continue` | 空请求或 `{}`，严格拒绝其他字段 | `200 { issue, startError }`；恢复方式须检查 startError，发送方式失败返回原命令错误 |
| `POST /api/sessions/:id/auto-continue/cancel` | 空请求或 `{}`，严格拒绝其他字段 | `200 { issue }` |
| `POST /api/sessions/:id/interrupt` | — | `{ session }` |
| `POST /api/sessions/:id/resume` | `{ text }` | `{ issue, startError }`。给能恢复的会话发送一条消息，继续原上下文；缺少文字返回 409 `session_not_resumable`。 |
| `GET /api/sessions/:id/requests/:requestId` | — | `{ item }`，这个请求的 `request` 条目（提问，或者请求退出 plan mode） |
| `POST /api/sessions/:id/requests/:requestId/answer` | 见"回答提问" | `200 { item }`，更新后的 `request` 条目 |
| `POST /api/sessions/:id/requests/:requestId/decide` | 见"权限请求" | `200 { item }`，更新后的 `request` 条目 |

审阅和执行 plan 的接口不在这里：它们挂在 Issue 的 item 和版本下，见"Issue 的 item"。

```ts
interface Session {
  deviceId: string;              // 会话运行所在的设备
  delivery: BranchDelivery | null; // 历史会话推回主设备的任务分支
  systemAppend: string | null;   // worktree 的系统说明快照；没有时为 null
  usageLimit: UsageLimitView | null;
  id: string;
  issueId: string;
  previousSessionId: string | null;  // 这条会话接替的那条：执行会话的是规划会话，合并会话的是合并前的当前会话，其余为 null
  status: 'starting' | 'running' | 'interrupted' | 'ended' | 'failed';
  name: string;                  // 会话的名字：创建时给定，之后不变，只用来显示，可以重名。见下面"name、title、source 与回合数"
  title: string | null;          // 一句话说明这条会话做什么；null 时客户端按"标题回退"显示 Goal 或第一条消息。见下面"name、title、source 与回合数"
  goal: string | null;           // 会话 Goal：新建会话时用户写的原文；其余会话和 API 74 之前的为 null
  source: 'start' | 'execute' | 'merge' | 'manual' | 'summary' | 'review' | 'verification'; // 为什么创建这条会话，规则只看它，不看 name；要容忍不认识的值
  purpose: 'planning' | 'design' | 'default' | null; // 用途；历史会话和其他新会话为 null，不从名字推断
  sessionNote: string | null;    // 会话说明原文，创建时写下，恢复和重试沿用；加入会话说明之前建的会话为 null。见下面"会话说明"
  turns: number;                 // 这条会话里 turn_end 条目的个数
  summary: SessionSummary | null; // 会话自己写的总结，从没找过时为 null。见下面"会话的总结"
  verification: { number: number; verdict: 'pass' | 'fail' | 'needs_user'; submittedAt: string } | null; // 这条会话最近一次没作废的验证：结论和第几次，见"Issue 的 item"里的"提交"；没交过为 null
  review: { number: number; submittedAt: string } | null; // Code Review 会话最近一次交的 Code Review 是第几次，见"Issue 的 item"里的"提交"；别的会话为 null
  busy: boolean;                 // claude 正在工作：回合进行中，或有后台任务在跑（不算监视器这类不代表工作的任务）
  retrying: { cause: 'unreachable' | 'overloaded' | 'error'; since: string } | null; // API 176：Agent 在回合里得不到模型的回应，正自己重试；since 是第一次报告重试的时间，原因中途变了不重新计时。模型一有回应、回合结束或进程没了就是 null。现在只有 Codex 和 Pi 会报，只读的会话总是 null
  backgroundStop: { at: string; minutes: number | null; tasks: { taskId: string; description: string }[] } | null; // Server 在回合结束后等满 minutes 分钟停掉了这条会话的后台任务（2026-11-19 之前的记录没有分钟数，为 null），用户还没对它有新的输入；没有为 null（API 66）。见"回合结束后的后台任务"
  waitingForUser: 'question' | 'plan' | 'other' | null; // 有效的待用户处理请求，优先 question > plan > other
  waitingRequestId: string | null; // 等待中的最新阻塞提问的 requestId，可跨时间线分页定位。其余情况为 null
  planMode: boolean;
  writesCode: boolean;           // 改代码的会话，创建时定下，主分支 Issue 靠它持有目录。见「主分支持有与排队」
  agent: 'claude' | 'codex' | 'agy'; // P1 生产只有 claude
  agentSessionId: string | null; // Agent 现在的会话：claude /clear 之后是清空后的那个（session.agent_session_changed）。API 33 起不再同时发它的旧别名 claudeSessionId
  model: string | null;          // 配置快照，P1 旧会话保持 null
  effort: string | null;
  observedModel: string | null;  // 原生端观测，不回写 model
  claudeRuntime: ClaudeRuntime | null; // 创建时合成的 Claude 运行方式快照，重试和恢复沿用；Codex 与功能上线前的会话为 null；Reporter 用受限快照。见"Claude 运行方式"
  promptCacheExpiresAt: string | null;
  compaction: { since: string } | null; // 正在压缩上下文，从这时起；见"压缩上下文"
  readOnly: 'legacy' | 'dead' | null; // 非空时这条会话只能看（API 94）：legacy 是升级前的会话，dead 是它的设备上已经没有它
  pendingInputs: { inputId: string; text: string; origin: string | null; createdAt: string; state: 'waiting' | 'failed'; error: string | null }[]; // 收下了、还不在时间线上的输入；没有为 []
  contextUsage: { percent: number; usedTokens: number; cacheTtlMinutes: number } | null; // context 用了模型窗口的百分之几，整数；不知道时为 null。见下面"会话的 context 占用"
  lastSeq: number;               // 已保存的最后一个事件的序号
  endReason: string | null;      // exited | stopped | failed | shutdown（Dispatcher 正常退出时结束了进程）| lost（进程随被强制结束的 Dispatcher 一起没了）
  exitCode: number | null;
  errorMessage: string | null;
  errorDetail: string | null;    // 原始错误文本
  canResume: boolean;            // 已结束的 Issue 的会话总是 false；旧会话照常算
  paused: boolean;               // 暂停连接：随 Dispatcher 中断时 Agent 不在工作，或者等你超过时限被 Server 释放了进程，Server 不自动恢复，等用户的下一次操作。见"Dispatcher 重启之后"、"空闲释放"
  createdAt: string;
  updatedAt: string;             // 会话每次变化都更新，同一毫秒里的两次变化也不相同。见下面"新旧副本"
  startedAt: string | null;      // claude 第一次就绪的时间。恢复不改变它；重试是从头开始，改为重试后就绪的时间
  endedAt: string | null;
}
```

```ts
interface SessionSummary {
  status: 'locating' | 'found' | 'not_found' | 'failed'; // 正在找、找到了、没找到、出错；要容忍不认识的值
  path: string | null;       // 总结文件，相对于会话的工作目录；还不知道时为 null
  text: string | null;       // 文件的全文，按读到的原样，超过 256 KB 截断；还没读到时为 null
  firstSentence: string | null; // text 的第一句，Server 按下面"会话的总结"的规则取；text 为 null 或里面没有文字时为 null
  truncated: boolean;        // text 截断过
  readAt: string | null;     // 最后一次读取文件的时间
  error: string | null;      // 出错时的原始错误，原样显示
}
```

**新旧副本**：同一个会话会从几条路到达浏览器（`issue.run.session`、`GET /api/sessions/:id`、推送的 `session.updated`、启动类接口的响应），先发出的可能后到。`updatedAt` 较早的副本更旧，和 Issue 的 `revision` 一样比（Web 的做法见 `kb/docs/web/data.md`「一份缓存，一个写入口」）。只有事件序号变化时不推送会话，所以推送来的副本的 `updatedAt` 可能比随后读取到的旧，这时内容相同。

| status | 含义 | 可以做什么 |
|---|---|---|
| `starting` | 启动命令已发出，claude 还没就绪。 | 发消息、打断 |
| `running` | claude 进程在运行。 | 发消息、打断；Issue 出错时还可以重试，见"出错但进程还在" |
| `interrupted` | 已中断：进程随 Dispatcher 的重启一起没了。Dispatcher 正常退出时结束了它（`endReason` 为 `shutdown`），被强制结束的 Dispatcher 重启后补报（`lost`），或者 Dispatcher 重启后根本不知道这个会话。Issue 不会因此出错。中断时 Agent 正在工作的，Dispatcher 重新连上后 Server 自动恢复它一次，所以只停留几秒；Agent 不在工作的暂停连接（`paused`），一直停在这里，直到用户回答、发回批注或发消息。见"Dispatcher 重启之后"。等你超过时限的会话被 Server 停掉进程（`endReason` 为 `stopped`），同样是暂停连接，见"空闲释放"。 | 恢复（暂停连接的由发消息带着恢复）；回答它留下的提问、审阅和执行它留下的 plan |
| `ended` | 进程正常结束。 | 恢复 |
| `failed` | 启动失败或进程异常结束。 | 恢复（`canResume` 为 true 时）、重试 |

会话的 `report` 可为 null，和 `summary` 独立。Issue 详情、项目列表、Workbench、会话详情和 `session.updated` 都使用 `Session.report` 的同一映射。

- `status`（`reporting`、`reported`、`failed`）、`error` 和 API 70 新增的 `turnItemId: number | null` 描述最近一次尝试。`turnItemId` 是这条会话按 id 升序数到第 `reportTurn` 个 `turn_end` 的条目 id。`reportTurn` 缺失或超出历史范围时返回 null。
- `id`、`conclusion`、`development`、`verification`、`verdict`、`confirmItems`、`outcome`、`followUpAt`、`submissions` 来自最近一次生效的回报，按 `appliedAt`、`id` 取最新。整理中或失败时仍保留上次结果，这份回报可能属于更早的回合。还没有生效回报时，两个数组为 `[]`，其余这些字段为 null。`at` 取生效时间，缺失时取会话 `updatedAt`。待你处理按 `attention.reportId` 匹配这里的 `id`。`/agent/v1` 的会话详情另见「Agent 命令行」。

### 按回合读取回报

`GET /api/sessions/:sessionId/reports`（API 70）需要与会话详情相同的登录权限。成功返回 `{ reports: TurnReport[] }`，一次列出整条会话的回报，按 `turnItemId` 升序。已有会话没有匹配项时返回空数组，未知会话返回 404 `not_found`。

| 字段 | 取值 |
|---|---|
| `id`、`turnItemId`、`at` | 回报 id、对应的 `turn_end` 条目 id、生效时间 `appliedAt`。 |
| `development`、`verification`、`verdict`、`confirmItems` | 开发为 `done`、`unfinished`、`none` 或 null，验证为 `done` 或 `none`。开发和验证允许客户端读到新值。验证结论可为 null，待确认项缺省为 `[]`。 |
| `conclusion`、`outcome`、`followUpAt` | Reporter 的结论原文、当时的处理结果、后续处理时间。旧回报的 `outcome` 可为 null。 |
| `submissions` | 该回报实际写入的提交，按写入顺序给出 `{ id, kind, number }`。`number` 是该种提交在 Issue 中的「第 N 次」，报告和文件可到 Issue 的提交列表按 `id` 读取。 |

每个回合只列出 `appliedAt`、`id` 最新的 `applied` 行。重新回报期间仍读到原来那份，新回报生效后只替换对应回合。`staged`、`superseded`、`void` 和找不到结束条目的回报都跳过。即使会话的 `report` 已清为 null，列表里仍能读到此前生效的回报。跨后台任务的回报只列在它覆盖的最后一个结束条目上。

`ReportOutcome` 有 `{ verdict }`、`{ attention }`、`{ followUp: 'review' | 'verification' }` 和 `{ merge: 'pending' | 'done' | 'kept'; attention? }` 四种。合并的 attention 可区分没有完成、验证失败和已合并待确认。交 plan 可由 `attention: 'plan'` 识别。`followUpAt` 表示后续已处理，后续种类为开放字符串。Web 按 `previousSessionId` 和 `source` 查实际开出的会话及编号，找不到时按 `followUpAt` 显示「即将开」或「没有开」。

### 主会话与旧会话

`issue.run.sessions` 的最后一条是主会话（`issue.run.session`），之前的都是旧会话：执行会话之前的规划会话，合并会话、新建的会话之前的那条，等等。旧会话相当于支线对话，用户可以回去接着问；推荐的用法仍然是在新会话里做实际的改动。

删除只能从主会话往前撤销，旧会话返回 `session_not_main`。删除后剩余的最新会话成为主会话；删光后 Issue 回到草稿。整批清空会检查所有会话是否允许删除，见「删除会话与清空会话」。

- **能做的事和主会话一样**：发消息、打断、恢复、回答提问、发回和执行 plan，接口、检查和错误码都相同。进程不在了就先恢复，可以带着这条消息，和暂停连接的会话一样。Issue 已结束时返回 409 `issue_ended`。
- **不影响 Issue**：
  - 状态：恢复旧会话、旧会话出错或撞额度、发给它的消息送到，都不改 Issue 的 `status` 和 `errorText`。恢复旧会话时推送它自己的 `session.updated`，Issue 不变。
  - 关注：旧会话的提问、plan、回合结束、出错、额度用完只记活动，不置位关注；对它的回答、批注、消息送到了，也不清除关注。
  - 主会话：给旧会话发消息、恢复它、打断它都不停主会话，两条会话可以同时工作，主会话在等的（提问、plan、额度）照旧。执行旧会话的 plan 例外，见下面"旧会话的 plan"。
- **视图照常算**：旧会话的 `canResume`、`paused`、`waitingForUser` 和主会话的算法相同，只有 Issue 已结束时一律是 false、false、null。旧会话的提问和 plan 只在它自己的 `waitingForUser` 和时间线上，不进 Issue 的关注，也不进 Workbench 卡片的摘要。Issue 详情、项目列表、Workbench 列表和 `GET /api/sessions/:id` 给出的值相同。
- **旧会话的 plan**：旧的规划会话再次交上 plan，就是 plan 的一个新版本，照常审阅、发回（见"审阅 plan"）。执行它要接替主会话：
  - 主会话在工作（回合进行中、有后台任务，或在等回答提问、审阅 plan，和新建会话的口径相同）时返回 409 `main_session_busy`，`message` 为「主会话正在进行，想要执行，先停止主会话」，什么都不停，版本仍是 `pending`。执行没有 `interrupt` 可带，带了是 400 `invalid_request`：用户先打断主会话，等它不在工作了再执行。预检之后再查一次主会话，这期间开始工作了同样返回 `main_session_busy`。
  - 主会话不在工作时，先停掉它的进程（和新建会话一样；进程已经不在就不停），再停掉交上 plan 的那条会话，新开一条执行会话成为主会话，`previousSessionId` 指向那条规划会话。原来的主会话成为旧会话，它的额度等待随之结束。主会话停不下来时返回它的原命令错误，规划会话不停，版本仍是 `pending`。
  - 交上 plan 的规划会话就是主会话时，照"审阅 plan"里的执行，不受这条影响。
- **只看主会话的**：重试（`POST /api/issues/:id/start`）；额度继续和取消自动继续（旧会话返回 409 `session_superseded`）；Dispatcher 重启后的自动恢复和 `resume_needed` 提示（见"Dispatcher 重启之后"）；Workbench 卡片的摘要。worktree 的查看例外，任意一条会话的回合结束都查看一次（见"查看与刷新"）。
- **新建会话、合并只停主会话**，正在运行的旧会话照常运行。结束 Issue 时停掉所有进程还在的会话（见"结束、重新打开与搁置"）。
- **旧会话碰到额度上限**（有意的简化）：只记在它自己的时间线上（`outcome` 为 `usage_limit` 的 `turn_end`，`usage_limit` 活动），`usageLimit` 一直是 null，不排定自动继续，不改 Issue 的状态和关注。用户等额度恢复后再发消息即可。
- **同一个目录里两条会话同时工作**，Server 不阻止。同一个 Issue 的命令并不互相排队：在途保护按会话（回答、额度继续）、按版本（发回、执行 plan）或按 Issue 的启动（启动、合并、新建会话）分开，见 `domain/issue-sessions/in-flight.ts`。

实现在 `apps/server/src/domain/issue-sessions/service.ts`：`commands.ts`、`requests.ts` 和 `plans.ts` 使用 `guards.ts` 的 `requireOpen`、`requireCurrent` 等检查；执行旧会话的 plan 之前由 `requireMainIdle` 查主会话。

### name、title、source 与回合数

每条会话创建时就有 `name`、`title`、`source`。`purpose` 单独记录用途：初始会话等于 initialKind，手动规划会话为 planning，「设计」模板开的会话为 design，其余和历史会话为 null；不从名字回填。重试从头开始，但和第一条消息一样沿用会话上存的值，不重新计算（执行会话重试后仍是 `execution`，不按 Issue 的 plan mode 变成 `planning`）。

| 怎么来的 | `name` | `title` | `source` |
|---|---|---|---|
| 启动 Issue 的第一条会话 | `initialKind`：`planning` / `design` / `default` | Issue 的标题，原样 | `start` |
| 执行 plan | `execution` | plan 的标题：正文里代码块之外的第一个 markdown 标题（`domain/issue-sessions/activities.ts` 的 `planTitle`，与 Web 的规则相同）；没有标题时用 Issue 的标题 | `execute` |
| 合并 | `merge` | `合并 <任务分支> 到 <目标分支>`，例如 `合并 vibench/12-2 到 main` | `merge` |
| 新建会话（会话列表最后一行的「新建会话」） | 用户填的，原样；没填时由 Server 按模板起名（见下面"自动 Name"） | null，Reporter 第一次回报时依据 Goal 写；请求里的 `title` 收下不用（API 74） | `kind` 为 `review` / `verification` 时用该值，否则 `manual` |
| 开始 Code Review | `review`，Issue 里已有 Code Review 时往后编号（`review-1`…，见"自动 Name"） | `Code Review` | `review` |
| 开始 Agent 验证 | `verification`，同上（`verification-1`…） | `按需求和 plan 验证` | `verification` |

- `name` 只用来显示，没有规则看它。要认出某一类会话（比如合并会话）看 `source`。`manual` 是用户新建且未指定 `kind` 的普通会话（见下面"新建会话"）；`report` 是 Reporter，`summary` 是历史找总结辅助会话，它不是 Issue 的会话，客户端不会在会话列表里见到它（见下面"Side Agent 的会话"）；`review` 是 Code Review 会话，`verification` 是验证会话，两者都可由 Server 根据已生效回报自动开启，或由用户指定 `kind` 手动新建，对照描述、plan 和额外验收要求检查工作（见"接力与 Agent 验证"）；以后还会加别的值，客户端要容忍不认识的值。
- **验证结论** `verification`：会话交过验证结论之后是 `{ number, verdict, submittedAt }`：`number` 是这是 Issue 的第几次验证（页面上的「第 N 次」，见"Issue 的 item"里的"提交"），`verdict` 是 `pass`（通过）或 `fail`（不通过），`submittedAt` 是交上来的时间。交结论的是验证会话，或者自己验证的接力最后一环（见"接力与 Agent 验证"里的"交结论"）；验证会话最多交一次。没交过为 null，作废的提交跳过（见"结论生效"）。Code Review 的报告另在 `review`。Issue 详情、项目列表、Workbench 和 `GET /api/sessions/:id` 给出的值相同。
- **Goal** `goal`（API 74）：用户在新建会话时写的这条会话要做什么，原样保存、不能改，最多 2000 个字符。第一条消息另存全文；两者通常一致（Web 把 Goal 接在消息末尾的 `Goal:` 段），Server 不比对。其余会话（启动、执行、合并、自动接力）和 API 74 之前的会话为 null。会话还记着新建时用的模板 `templateId`（`blank`、内置模板的 id 或自建模板的 `stp_…`，模板删了也留着），只用来给名字编号，不在视图里。
- **自动 Name**（API 74）：新建会话没填 `name` 时，在建会话的事务里起名：基名是模板的类型名（空白 `manual`，内置模板 `planning`、`design`、`rework`、`verification`、`review`，自建模板用它的 `sessionName`），同一 Issue 已有几条这一类型的会话就编到几：第一条用基名，之后 `基名-1`、`基名-2`…；候选名已被别的会话占用就顺延到下一个空闲的。类型按会话记的模板算，没记模板的按 `source`（verification、review）和 `purpose`（planning、design）算，所以初始的设计会话、用户自己起名的设计会话都算设计；类型说不清的旧会话只占着自己的名字。基名加后缀超过 24 个字符时截短基名（按字符）。不同 Issue 各自计数。自动开的验证和 Code Review 用同一个函数，所以和手动开的交替着开也连续编号；执行、合并、rebase 的名字不变。实现在 `domain/session-names.ts`。
- **标题回退**：会话没有 `title` 时，有 Goal 就显示 Goal 的前 100 个字符（超出加 `…`，换行显示成空格，保持一行）；都没有才用第一条消息第一个非空行（去掉首尾空白，同样截到 100 个字符）。两处认的换行相同：CRLF、LF、单独的 CR、U+2028、U+2029（API 75）。Agent 端（会话说明的「前面的会话」、命令行的会话列表和 `vibench session`、Reporter 和返工模板里的标题）用 `@vibench/prompts` 的 `shownTitle`，Web 用同一条规则。
- 2026-10-23 之前的会话由迁移补上：`name` 按原来的显示，原 `phase` 为 `merge` 的是 `merge`，其余按 plan mode 是 `planning` 或 `execution`；`source` 是 `merge`（合并会话）、`execute`（plan 版本的 `executionSessionId` 指向的会话）或 `start`；`title`、`sessionNote` 为 null。原来的 `phase` 字段不再发送。
- `turns` 是 `turn_end` 条目的个数：Server 写下一条 `turn_end` 时加一，打断后原位变成 `turn_end` 的那条也算一次；Dispatcher 重发已存过的事件不会再算。迁移时按已有的 `turn_end` 条目补上。它数的是结束条目，和"会话视图"给回合编号的规则不同：额度用完后 Claude Code 连着写下的空 `turn_end` 也算一个，所以可能比时间线上最大的回合号大。变化时随 `session.updated` 推送。 回报列表与时间线通过结束条目的 id 关联，卡片上的显示序号由时间线计算。

### 会话的总结

`summary` 是会话自己写的总结，由 Reporter 找到路径后通过 Dispatcher 读取。Reporter 不写总结、不改文件。只认被回报会话写过、改过或最近三条回复明确提到的文件，必须位于其 cwd 内；不采用别的会话的总结。总结不创建产物版本。回报暂存时只保存总结路径；回报生效后异步读取，`report.status=reported` 不保证总结已读完。需要正文时应等待总结读取结果，后续通过 `session.updated` 更新。

总结读取成功为 `found`，含 path/text/readAt/truncated；失败为 `failed`，保留原 path/text，error 记录原因。未找到时可能为 null；历史 `locating`、`not_found` 值仍可读取。读取上限 256 KiB，变化随主会话的 `session.updated` 推送。新输入、取消或替换后的迟到读取不会覆盖新状态。

- **第一句** `firstSentence`：会话卡片显示它，`/agent/v1` 的 `summaryFirstSentence` 也是它，都由 Server 的同一个函数从 `text` 算出（`apps/server/src/domain/first-sentence.ts` 的 `firstSentence`），客户端不要自己再取。规则：
  1. 跳过开头的 YAML frontmatter：前面只有空行、第一行是 `---` 时，到下一行 `---` 或 `...` 为止都是 frontmatter；没有结束行就整篇都算（与 gray-matter 相同）。开头的 BOM 不算。
  2. 跳过空行，取第一行有文字的行，去掉首尾空白和行首的 Markdown 标记：标题的 `#`（后面要有空格，`#3 号问题` 不是标题；结尾的 `#` 一起去掉）、引用的 `>`、列表的 `-`、`*`、`+` 和 `1.`、`1)`。去掉后没有文字的行（例如只有 `#`）跳过。
  3. 截到第一个句末标点，标点留着：中文的 `。`、`．`、`？`、`！` 在哪里都算；英文的 `.`、`?`、`!` 只在后面是空白或行尾时才算，所以 `views.ts`、`v1.2`、`3.5` 不会被截断。没有句末标点就取到行尾，不接下一行。
  4. 最多 120 个字符（按 Unicode 码点数）。超过时保留前 119 个，去掉结尾的空白，再加 `…`。
  5. 没有任何文字（空文本、只有空行或 frontmatter）时为 null。

  例：kb skill 写的总结 `---\ncreated: 2026-10-24\n---\n\n# 登录接口\n\n做完了。` 的第一句是 `登录接口`。行为测试在 `apps/server/test/summary-first-sentence.test.ts`。

Reporter 在符合条件的正常回合结束后运行，详见「接力与 Agent 验证」。会话被接替时不再另起查找。Issue 结束时只重读已知路径，worktree 回收等待这次读取，不起 Reporter。

重新回报：`POST /api/sessions/:id/report`，空请求，返回 `{ session }`。仅限未结束 Issue 的可回报主会话，要求空闲、无后台任务和等待请求、没有正在整理；不满足为 409 `report_unavailable`。成功先清关注并标 `reporting`，结果异步推送。这里的空闲包括 Dispatcher 中断后暂停连接的主会话（`interrupted` 且 `paused=true`）；重新回报只启动 Reporter，不恢复做事 Agent。等待自动恢复的中断、正在工作、等待回答或有新输入仍不可重报。暂停时 Reporter 最终失败同样出 `turn_end` 关注，重新回报成功后仍可应用结论并按原规则接力。设备离线、Claude 暂停等失败写入 report.error；没交回报就结束时，若存在失败的工具结果，错误附上最近失败工具的名称、命令摘要（最多 240 字符）和原始原因（最多 1000 字符），包含权限拒绝原因。旧 `/summary/refresh` 已删除。

Reporter 设置沿用 URL 和 HTTP 类型名：

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/side-agent-settings` | — | `{ settings: SideAgentSettings }` |
| `PUT /api/side-agent-settings` | `{ agent: 'claude', model, effort? }`，strict | `{ settings }` |

每个用户一份，默认 `{ agent: 'claude', model: 'sonnet', effort: null }`，即最新的 Sonnet；存过别的以后，把这一份存回去就又跟随。model 不得只有空白，原样保存；effort 不带或 null 都为 null。保存时不做设备能力预检，启动 Reporter 时才检查。实现为 `ReporterSettingsService`、`ReporterService`；测试见 reporter-settings、reporter、reporter-summary。


### 压缩上下文

`POST /api/sessions/:id/compact` 只接受 `{}`（API 94 起不带文字，带了是 400 `invalid_request`）。响应为 `{ session, startError }`。空闲的会话直接压缩，暂停连接的会话先空载恢复。恢复失败时返回启动错误。命令失败或送达不确定时返回相应错误。

Server 收到命令成功回执后保存 `session.compaction`。压缩中，会变成输入的三个入口（发消息、回答提问、发回 plan 批注）返回 409 `session_compacting`，不发命令，写的内容留在客户端；压缩结束后照常。

打断、回合出错、额度用完或进程丢失时，这次压缩记为失败，没有要代发的东西。Server 重启时从库中读取压缩状态，Dispatcher 重启时留在暂停连接。手打的 `/compact` 仍按用户输入处理。所有来源的压缩都从新收到的原始事件推导，历史会话不补记录。

### 会话的 context 占用

`contextUsage` 是这条会话此刻 context 里的内容占它所用模型 context 窗口的百分比，取整数（`percent`）。`usedTokens` 是最近的原始用量，`cacheTtlMinutes` 是保留分钟数。Server 存原始的 token 数（`sessions.contextUsage`：`usedTokens`、`windowTokens`、`model`、`at`、`cacheTtlMinutes`），输出时按会话的 Agent 算百分比，和各自终端里显示的一致。数字只来自会话里本来就有的原始事件，Dispatcher 和协议没有为它改。

- **Claude**，与终端 statusline 的 `used_percentage` 相同：
  - 分子是最近一条主循环 assistant 消息（`parent_tool_use_id` 为 null）`message.usage` 的 `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`，不含 output。子 Agent 的消息、`model` 为 `<synthetic>` 的消息（Claude Code 自己生成的，没有调用 API）、读不出用量或用量为 0 的消息不算。
  - 分母是模型的窗口：`result.modelUsage` 里 key 等于那条 assistant 消息的 `message.model` 的一项的 `contextWindow`；没有这个 key 时取 `canonicalModel` 等于它的那一项（`claude-opus-5-5` 对 `claude-opus-5-5[1m]`）；再没有就保留原来的窗口。用户配了更小的 `autoCompactWindow` 时它仍是模型窗口，所以会和终端 `/context` 不一致，这是有意的（二期 spec「风险与待定」）。
  - `percent = round(usedTokens / windowTokens × 100)`。
- **Codex**，与终端状态栏的「Context N% used」相同：
  - 只看本 thread 的 `thread/tokenUsage/updated`，子线程的不算。分子是 `tokenUsage.last.totalTokens`，分母是 `tokenUsage.modelContextWindow`（Codex 已经打过折的有效窗口），两个都要是正数，读不出来就忽略这一条。这条通知不改回合状态：恢复 thread 时 Codex 马上补发一条上一次的数，带的是上一个回合的 ID。
  - 照 Codex 终端，分子分母各扣掉 12000 的基线：`percent = 100 − round(clamp((W − 12000 − max(0, U − 12000)) / (W − 12000), 0, 1) × 100)`，`U`、`W` 是分子、分母，`W ≤ 12000` 时为 null。12000 是 Codex 的内部常数（codex-rs 0.164.0 的 `BASELINE_TOKENS`），升级 Codex 时对照源码复查（`domain/views.ts` 的 `CODEX_BASELINE_TOKENS`）。
- **什么时候是 null**：
  - 这次改动之前的会话：迁移补 null，不补算历史。
  - Claude 的会话第一个回合结束之前：assistant 消息先给出用量，窗口要等 `result`。
  - Claude 压缩（`compact_boundary`，手动 `/compact` 和自动压缩都是）或 `/clear`（`conversation_reset`）之后、下一次调用之前：用量设成 null，窗口保留。不用 `compact_boundary` 的 `post_tokens`，它不含系统提示词和工具，比下一次调用的实际值少 2 万到 4 万。手动 `/compact` 单独占一个回合，没有 assistant 消息，所以要等用户的下一条消息才有数；自动压缩发生在回合中间，几秒后就有。Codex 压缩后马上补发一条估计的数，照样采用，不会变成 null。
  - 还没收到过数的 Codex 会话。
  - side 会话（Reporter 等辅助会话）不记。
- **提示词缓存到期**：`promptCacheExpiresAt` 是最近观测时间加保留时长。Claude 的主调用有一小时写入取 60，否则有五分钟写入取 5，只读沿用上次，未知按 60。Codex 按 60 分钟估算。Claude 压缩后用量未知、Codex 压缩后只报告估值时，到期时间均为 null，直到下一次实际调用。
- **什么时候变**：每个事件之后更新库里的原始数，没有变化时不写；百分比、token 数或到期时间变化都推 `session.updated`。回合进行中显示最近一次的数（压缩之后除外）。会话结束、刷新页面、Dispatcher 重启之后都还是最后一次记下的数；Claude 恢复会话后，下一次调用之前不会重发用量，显示的仍是库里的数。
- Issue 详情、项目列表、Workbench 和 `GET /api/sessions/:id` 给出的值相同，Issue 已结束的会话也照常给出。

实现：`@vibench/sessions` 的适配层（`packages/sessions/src/adapters/claude/view.ts`、`codex/view.ts`）从原始消息读出变化（`DerivedView.contextUsage`），会话包在设备库合并并保存观测（`packages/sessions/src/context-usage.ts`、`ingest.ts`），Server 从副本读，`domain/views.ts` 的 `toSessionView` 算百分比。行为测试在 `apps/server/test/context-usage.test.ts`，示例消息是实测的原始消息（`test/fixtures/context-usage/`，Claude Code 2.1.310、codex-cli 0.164.0）。Claude 一侧依赖的行为见 `kb/docs/claude-code-behavior.md` 的 M 组。

### Side Agent 的会话

Reporter 的数据库行是 `role: side`、`source: report`、`name: reporter`，subjectSessionId 指向被回报会话，设备和 cwd 相同。历史 `source: summary` 保留读取。辅助会话不在 Issue 会话列表、不占序号、不成为主会话，自己的事件照常保存，但不直接推送会话、改变 Issue、创建 plan 或触发额度自动继续；主会话上的回报结果由 ReporterService 应用。

用户不能对辅助会话发消息、恢复、打断、回答、额度继续或改标题，返回 409 `side_session`；读取和 session:inspect 照常。Reporter 正常结束、失败、超时或主会话被取消后停止；Issue 结束和删除会取消它。迟到事件不复活回报，设备重连发现遗留进程会停止。Dispatcher 丢失 Reporter 时记回报失败，用户可重新回报。

Reporter 的会话开成 `permissions: 'read_with_cli'`（`sessions.open` 的启动快照带 `permissions` 和 `cli`），带 Reporter 自己的会话凭据。固定 Claude 运行快照关闭用户技能/插件、gitInstructions 和 artifact，manualOnlySkills 为空；Dispatcher 的工具与只读 git 限制见协议文档。Server 不直接读用户仓库。


### 新建会话

在已启动、未结束的 Issue 后面追加一条会话，它成为新的主会话。用途由用户定：返工、补测试、再规划一次，也可以指定 `kind` 开验证或 Code Review 会话。用户写一句 Goal 说这条会话要做什么（API 74），Server 原样存下；name 可以不填，由 Server 按模板起名。name 和第一条消息可以先用会话模板起草（见"提示词"里的"会话模板"），新建时发来的仍是用户最后留下的文字。「设计」模板开的是设计会话（`purpose: 'design'`）：和初始设计会话一样不占目录、由 Reporter 按设计会话回报，不用 plan mode，Claude 且开着设计 skill 时只有这条会话的快照带上（API 34）。

| 接口 | 请求 | 响应 |
|---|---|---|
| `POST /api/issues/:issueId/sessions` | `CreateSessionInput`，strict | `StartResult { issue, startError }` |

```ts
interface CreateSessionInput {
  name?: string;           // 可以不填，由 Server 起名（见"自动 Name"）；填了：一行，最多 24 个字符（按字符算，一个 emoji 是一个），原样保存，可以重名
  title?: string | null;   // 已弃用（API 74）：照旧校验（一行，最多 200 个字符），收下不用；Title 由 Reporter 依据 Goal 写
  goal: string;            // 会话 Goal：不能为空或只有空白，最多 2000 个字符（按字符算），可以多行，原样保存（422 invalid_session_goal）
  templateId: string;      // 从哪个模板开的：'blank'、内置模板的 id，或自建模板的 id（stp_ 加 26 位 ULID，模板已删的照收）；其他是 400 invalid_request。和 kind、purpose 要一致（API 75，见下）。没填 name 时按它起名
  prompt: string;          // 第一条消息：不能为空或只有空白，原样发送
  agent: 'claude' | 'codex' | 'agy';
  model: string;
  effort?: string | null;  // 不填或 null 时取模型的默认值，规则和执行 plan 相同
  purpose?: 'planning' | 'design'; // 规划、设计模板；不能与 kind 同时出现，不合法为 400 invalid_request。planning 的 planMode 可开可关，design 不能为 true（422）
  designSkills?: boolean;  // 只能与 purpose: 'design' 一起出现（否则 400）：这条会话带不带设计 skill，没带时取 Issue 的 designSkills；Codex 照收，由 Server 判定为不带
  kind?: 'verification' | 'review'; // 手动验证或 Code Review；不填为普通会话
  planMode?: boolean;      // 以 plan mode 启动，默认 false；有 kind 时不能为 true
  interrupt?: boolean;     // 主会话正在工作，用户确认先打断它
  writesCode?: boolean;    // 改代码（占用主分支），默认 false；只对普通会话有意义，验证总是 true。和 planMode: true、purpose、kind: review 同时带是 400（API 36）
  queue?: boolean;         // 主分支被占用时排队（API 36）
  acknowledgeMainBusy?: boolean; // 主分支被占用时仍然开始；和 queue 同时带是 400
}
```

依次做这些事：

1. 检查，没通过时什么都不发，不新开会话：Issue 存在（404）；没结束（409 `issue_ended`）；启动过，也就是有主会话（409 `issue_not_startable`）；worktree Issue 的目录在（409 `worktree_missing`）；主会话所在的设备在线（503 `dispatcher_offline`）；主会话没在工作（回合进行中或有后台任务），或者带了 `interrupt: true`（409 `issue_busy`）；Claude 没有处于保护暂停（409 `claude_halted`）。请求体里 Goal 不合要求是 422 `invalid_session_goal`，`templateId` 和 `kind`、`purpose` 不一致是 400 `invalid_request`（验证、Code Review 模板要带同名的 `kind`，规划、设计模板要带同名的 `purpose`，空白、返工和自建模板两个都不带；API 75，这样手动开的验证和 Code Review 按实际种类运行、和自动接力一起编号，普通会话不占它们的序号），`name` 不合要求是 422 `invalid_session_name`；`kind` 与 `planMode: true`、`purpose: 'design'` 与 `planMode: true` 同时出现是 422 `invalid_request`；`purpose` 与 `kind` 同时出现、`designSkills` 没有配 `purpose: 'design'` 是 400 `invalid_request`；其余不合要求也是 400 `invalid_request`。
2. Agent 配置预检，规则和执行 plan、合并相同；`planMode` 一起参与预检。不通过时返回对应的错误（例如 422 `model_unavailable`），主会话不受影响。预检之后再查一次主会话：换了会话返回 409 `issue_not_startable`，开始工作了而没有 `interrupt` 返回 409 `issue_busy`。
3. 主会话的进程还在就发 `sessions.stop` 并等待进程结束，正在进行的回合算作打断，和合并一样。停不下来时返回原来的错误（例如 504 `command_timeout`），不新开会话；Dispatcher 说会话已经不在了，当作已经停了。只停主会话，更早的会话不动。
4. 新开会话：`name` 按请求，没填就在这个事务里按"自动 Name"起；`title` 为 null；`goal`、`templateId` 按请求；`source` 是 `kind ?? 'manual'`，`purpose` 按请求保存、没传为 null，不按模板 ID 或 name 推断；`previousSessionId` 指向原来的主会话，`planMode` 按请求，用所选的 Agent 配置。设备、目录和 `systemAppend` 优先从 worktree 记录取得，没有记录时沿用主会话；新建时不能选设备或目录。写下会话说明（见下面"会话说明"）。`purpose` 为 `design` 时，用 Claude 且 `designSkills`（没传取 Issue 的）为真，这条会话的运行方式快照套 `withDesignSkills`：Artifact 从 off 提到 design_skills，已有的 on 保持；Issue 的设置不变，之后新建的会话照常按 Issue 合成。第一条消息就是 `prompt`，一字不改，不带 `origin`，算作用户写的。记 `session_started` 活动（新会话的 `name`，`trigger: 'start'`），不另记 `user_message` 活动。Issue 回到 running。然后经 `sessions.open` 登记会话、用 `sessions.send` 交第一条消息，结果放在 `startError` 里：启动失败时新会话 `failed`、Issue `error`、关注为 error，可以重试（`POST /api/issues/:id/start`）。重试发出同一条第一条消息，仍不带 `origin`，name、title、Goal、source、会话说明都不变，不重新编号。

- 手动验证 / Code Review 按对应 `source` 运行 Reporter（无工具调用的回合跳过，失败自动重跑一次），结论规则与自动开启相同。因为首条消息没有 `origin`，不占本轮自动开启的次数，也不开始新一轮；手动 Code Review 找到报告且没做验证时，验证档位为「自动」且本轮没自动开过验证时才自动开验证，否则关注「开发完成，等你看」。Code Review 已做验证时直接使用其结论；手动验证有结论时直接生效，不再自动开会话。
- 新会话启动成功后，Issue 当前的关注不论原因都清除：旧的主会话在等的东西随它一起结束。
- 主会话在等回答提问或审阅 plan 时，它的回合还没有结束，算在工作：要带 `interrupt: true`。
- 同一个 Issue 的新建会话、合并和启动（含重试）互斥，正在提交时再来一次返回 409 `issue_not_startable`。
- 执行 plan 和合并的入口不变。新建的会话交上 plan 之后照常审阅、执行，执行会话接替它。
- 主分支 Issue 新建改代码的会话（`writesCode` 为 true，验证也是）在第 1、2 步之后查目录占用，被挡住时按 `queue`、`acknowledgeMainBusy` 排队、仍然开始或返回 409 `main_branch_busy`，见「主分支持有与排队」。
- 排队的条目存下请求原样（Goal、第一条消息、模板、手填的 name），没填 name 的另存排队时模板的基名（之后模板改名或删了也按它）；名字在准入建会话时按当时的占用起，`IssueQueue.sessionName` 是它现在会得到的名字。API 74 之前入队的条目照旧用它的 name、title 和原文，没有 Goal。

实现在 `apps/server/src/domain/issue-sessions/service.ts` 的 `createSession` 和 `launch.ts` 的 `prepareAppend`，行为测试在 `apps/server/test/session-create.test.ts`。

### 改 title

`PATCH /api/sessions/:id`，请求 `UpdateSessionInput { title: string | null }`，strict，响应 `{ session }`。

- `title` 必须带上。null 和只有空白的都存为 null，客户端按"标题回退"显示 Goal 或第一条消息的第一个非空行；其余原样保存，不裁剪首尾空白。一行，最多 200 个字符，不合要求 400 `invalid_request`。会话不存在 404。
- `name` 不能改。
- Issue 的任意一条会话都能改，包括被接替的旧会话和已结束的 Issue 的会话。
- 推送 `session.updated`。会话的 `updatedAt` 前进，Issue 的不变。


### 会话说明

每条新开的会话（启动 Issue 的第一条、执行 plan、合并、新建会话、验证会话）在创建时，Server 用用户的会话说明提示词（`session_note`，见"提示词"）渲染一段说明，存在会话的 `sessionNote` 上。它告诉 Agent：属于哪个 Issue（项目内序号、ID 和标题）和哪个项目（Issue 说的是别的项目时不去那里做，停下来问用户是不是建错了项目），是第几条会话，它的 name 和 title，前面每条会话的序号、name、title 和记录文件，什么时候该回头看前面的会话（见下面「回溯规则」），以及怎么用 `vibench` 命令行查这个 Issue 和前面的会话。

- **不是消息**，时间线上看不到。登记会话的 `sessions.open` 里，`options.launch.systemAppend` 是会话的 `systemAppend`（worktree 的说明）和 `sessionNote` 用一个空行接起来；只有一段时就是它，两段都没有时不发这个字段（`@vibench/prompts` 的 `systemAppend`）。
- **两段分开存**：`systemAppend` 的含义不变，新建会话沿用主会话的 `systemAppend`，不会把上一条会话的会话说明带过来。
- **恢复、重试沿用原文**：发出会话上存的那份，不重新渲染，之后用户改了提示词也一样。Codex 只在 thread/start 注入系统说明，恢复原 thread 时用的本来就是创建时的那份。
- **之前的会话不补加**：加入会话说明之前建的会话 `sessionNote` 为 null，恢复和重试只发原来的 `systemAppend`。
- **回溯规则**（2026-11-19，Issue #104）：默认内容里，前面的会话列表之后有一段：用户常常接着前一条会话说话而不重述（「继续」「用方案 B」「把 review 提的改了」）；动手前先看这条消息自己说不说得通，说不通、或要靠之前问过、定过、做过的事，就先回头看：先看 Issue 现在的情况，再看最近一条会话的第一条消息和它怎么结束的，不够再读那条会话的完整对话；消息指向另一个 Issue 时同样。这是模板里的行为规则，提示词页能看到、能改，不是模板变量；回头看用的命令写在 `{{cliUsage}}` 里（命令行能不能用只有它知道）。它取代了原来的一句「需要时读前面会话的记录文件」，那句只说了读什么，没说什么时候读，也没点名命令；记录文件是原始 JSONL，又大，又只有 Claude 有，现在只在命令行不能用时才是回溯的办法。新文字只影响之后新建的会话，已有会话重试、恢复仍发存着的那份；用户改过模板的，`{{cliUsage}}` 部分照样跟着变。
- **材料树**（2026-11-23，API 72，plan `kb/plans/2026-11-21-session-goals-and-issue-materials.md`）：默认内容里，回溯那段之后、命令行用法之前有一句引导和 `{{issueMaterials}}`：会话创建时这个 Issue 有哪些材料，按类型分组成一棵树（描述附件、plan 各版、各批产物、各次验证、各次 Code Review），末层只写数量。引导写明这是为了让 Agent 找得到、不是指令，按任务需要去读；树不指定 Agent 依据哪份工作，也不带任何文件内容、plan 正文或 plan 的文件路径。取数在 `domain/issue-materials.ts` 的 `issueTree`（和 `GET /agent/v1/tree` 是同一个函数，见"Agent 命令行"），拼装在 `@vibench/prompts` 的 `renderIssueTree`，所以同一份数据上会话说明里的树和 `vibench tree` 的默认输出一字不差。树和会话说明一起在创建时存下：之后交的产物、验证不会出现在已有会话的说明里（重试、恢复发存着的那份），要看现在的用 `vibench tree`。还没有任何材料时是一行说明。用户改过模板、没写 `{{issueMaterials}}` 的，没有这棵树；命令行不能用时树照样有。
- **记录文件是创建时的**：列的是那时各条会话的 `transcriptPath`。前一条会话后来又发了 `/clear`，这份说明里仍是清空前的文件，不改写；API 42 之前 `/clear` 不换路径，那时在 `/clear` 之后新建的会话列的也是清空前的文件。
- **变量的取值**：
  - `issueNumber`：所属 Issue 的项目内序号。
  - `projectName`：Issue 所在项目的名字（2026-11-19 加的，KI-140：桌面 App 项目  的 Issue 写的是 Vibench 的界面，Agent 没问就去 vibench 仓库改了）。
  - `sessionIndex`：这条会话在 `issue.run.sessions` 里的序号，从 1 开始。
  - `sessionTitle`：会话的 title；没有 title 时按"标题回退"（见"name、title、source 与回合数"）：Goal 的前 100 个字符（一行），再没有是第一条消息的首个非空行，超过 100 个字符时截断，加上 `…`。
  - `previousSessions`：前面的每条会话一行，`session #序号 name — title — 记录文件的路径`，title 的取法同上。还没有记录路径（Agent 没有报告过）时写明没有记录；那条会话和新会话不在同一台设备上时，路径后面注明在另一台设备上、从这里读不到。没有前面的会话时写明这是 Issue 的第一条会话。这几种写法在 `@vibench/prompts` 的 `src/blocks/session-note.ts`。
  - `issueMaterials`：会话创建时的材料树（见上面「材料树」），每种材料一组，按 附件、Plan、产物、验证、Code Review 的顺序，只列有的；附件写名字，plan 每版一行 `vN (状态)`，产物每批一行 `#序号 标题/ (N files)`，没有产物提交带来的旧版本单列 `without a submission/`，验证和 Code Review 每次一行 `#序号 (结论[, invalidated])`，下面是 `verification plan`（只有旧的验证有）、`report`（没有时写 `no report`）和 `evidence/ (N files)`。标题和文件名原样，只把控制字符转义成一行。没有材料时是 `Issue #N has no materials yet: …` 一行。
  - `cliUsage`：这条会话能用 `vibench` 命令行时，是它在设备上的绝对路径、回溯用的读命令（`issue`、`sessions`、`session <n>`、`session <n> --transcript`）和查材料的 `tree`、按需查阅其他命令的入口，以及写评论和建草稿的命令；Issue 有评论时提示条数，plan mode 另有 plan 由 Vibench 保存的提醒；不能用时是一句说明。见"Agent 命令行"里的"会话说明里的用法"。
- **默认内容**（英文）：在 `@vibench/prompts` 的 `src/defaults/session-note.ts`，由 `composeSessionNote` 渲染；逐字的样子见快照 `packages/prompts/test/messages/system.txt`。

  2026-10-24 之前建的会话的会话说明没有最后一段，恢复和重试照旧发出原文。

#### 普通会话的命令行说明

所有普通会话的系统说明只包含项目/会话背景、CLI 读命令、写评论和在本项目建草稿的命令；plan mode 保留规划提醒。没有自我验证、handoff、报告上传或 report 命令用法。说明在创建时保存，旧会话快照不改写；恢复沿用原说明。写文件、验证和审查的结果在回合结束后由 Reporter 整理。


### 发消息、打断、恢复

- **发消息**：`text` 原样发给 claude。Claude 会话排进 claude 的队列即算送达，回合进行中发送也是如此，claude 在手头的事告一段落时读到。返回的是时间线上的那条用户消息。失败时这条消息仍在时间线上；确定未受理是 `failed`，超时、断连、原生回执不确定是 `unknown`，不自动重发。
- **打断**：结束当前回合，进程保留。时间线上立即出现一条 `interrupt`（在 Dispatcher 答复之前），之后是 `outcome` 为 `interrupted` 的 `turn_end`；正在运行的工具调用变为 `unfinished`。打断失败时接口返回错误，那条 `interrupt` 更新为带 `error`（原始错误文本），回合照常继续。会话空闲时打断立即成功，时间线不新增条目。若用户在原生结束事件到达前又发了消息，发送立即进行；真实的 interrupted 结束事件到达时，Server 将前面的 `interrupt` 原位更新为 `turn_end`（同一 ID，seq 指向该原生事件），合并操作与结果，结束标志因此在新消息之前。无后续消息的普通打断仍保留两个条目。没有打断的工作中追加不改变归属；结束事件迟迟不到或设备中途重启，也不隐藏已发送的消息。
- **恢复**：用于仍能恢复的 `interrupted`、`ended`、`failed` 会话。Web 在输入框发送消息，经 `POST /api/sessions/:id/resume` 把文字交给设备，设备用原有 Agent 会话 ID 恢复后送入。没有 `text` 返回 409 `session_not_resumable`。响应的含义见"启动的结果"。worktree Issue 的目录不在了（`state` 为 `missing`）时返回 409 `worktree_missing`，什么都不发；发消息在进程还在时也一样（见「结束、回收与重建」的「目录不在的时候」）。
- 提问的回答或取消正在提交时，普通消息仍可排队。Agent 正等原生提问时，可能要等回答或取消后才读到消息。只有权限决定在提交时，发消息、恢复、作为消息发出的 plan 批注才会返回 409 `answer_submitting`。

### 额度用完之后

主会话里 Claude 明确报告额度用完时，Issue 为 `usage_limited`，仍在 in_progress 类别；`errorText` 保留原文，关注为 `usage_limit`。提问和 plan 的关注优先于它。Codex 及历史错误会话不回填、不改变原行为。旧会话撞额度不在此列，见"会话"里的"主会话与旧会话"。

`Session.usageLimit` 是以下 `UsageLimitView`，没有等待时为 null。内部再等计数不对外发送；最近一次额度观察只存 Server。

```ts
interface UsageLimitView {
  phase: 'waiting' | 'continuing';
  hitAt: string;
  resetsAt: string | null;
  window: string | null;
  continueAt: string | null;
  manualReason: 'beyond_horizon' | 'reset_unknown' | 'rearm_cap' | 'cancelled' | 'halted' | null;
}
```

时间均为 ISO UTC。`window` 保留 Claude 的窗口名，例如 five_hour、seven_day。`continueAt` 非空表示排定自动继续；为 null 时只能手动。原因依次表示：超过 24 小时、未知重置时间、再等达到上限、用户取消、Claude 保护暂停。`phase: continuing` 表示自动继续已认领，等待命令或该回合结果。

重置在 24 小时内且设备没有保护暂停时，时间定为重置后随机 30–90 秒，且不早于现在加一分钟。设备的会话包到点认领，进程在就发送，进程不在就恢复原会话并带上同一条消息：Claude Code 自己额度重置后继续用的原句（`@vibench/prompts` 的 `composeReply`，逐字的样子见测试 `packages/prompts/test/replies.test.ts`）。

消息 `origin` 为 `usage_limit_auto` 或 `usage_limit_manual`。成功回执清除额度关注并回到 running；原生额度结果先于回执到达时保留新的等待。自动继续的回合再次撞额度，最多再等两次，下限分别为现在加 1 分钟、5 分钟；第三次继续仍撞额度则转为手动 rearm_cap。普通回合结束清除 continuing 记录；waiting 期间的空结果不清记录。

`POST /api/sessions/:id/continue` 可以在重置前调用，使用同一句原文；手动接管清除自动等待，之后再撞额度从头计数。`POST /api/sessions/:id/auto-continue/cancel` 只取消本次自动发送，仍为 usage_limited；不能重新开启，但手动继续可用，再撞额度会重新等待。取消接口推送 session.updated、issue.updated，并记录 usage_limit_auto_cancelled。

手动继续由 Server 检查是否是最新会话、Issue 是否已结束、设备是否保护暂停、在线并可送达，再由设备认领。手动的先到设备，等待就此结束，自动的不再发；自动的已经发出、Server 也知道了（`phase` 是 `continuing`），手动的返回 `continue_in_progress`。自动的刚发出、Server 还没收到设备的更新时，手动的也会被接受，Claude 收到两句同样的「继续」：空当是设备和 Server 之间约一个来回，只多一条消息，有意不去重（用户 2026-12-23 确认）。发送或恢复失败以设备记下的结果为准，页面保留错误；送达未知的输入不重放。

什么时候能做：重试包括 usage_limited。继续要求 Issue 为 usage_limited，当前会话有进程或能恢复。取消自动继续要求 `usageLimit.phase` 为 `waiting` 且 `continueAt` 非空，否则 409 `no_auto_continue`。

等待计划保存在设备库，Server 重启或离线时仍按设备策略检查，设备休眠后在醒来时继续检查。会话等额度时普通自动恢复让位给额度继续。Claude 保护暂停期间，设备按会话策略把自动等待改成手动（`halted`）或保留计划并等到解除。

用户发消息、回答提问、发回 plan、重试、恢复、执行 plan、验证或取消 Issue 会终止这次等待。用户文字仍原样发送。重新打开不恢复旧等待；空闲打断不影响等待。搁置只清关注，到点仍继续；再撞额度重新置位关注。Claude 主线程自己开始工作时也结束等待。

### 回合结束后的后台任务

只管 Claude 的主会话（Codex 没有跨回合的后台任务）。Claude 回合以 `completed` 结束时还有后台任务（`backgroundTasks > 0`），这条 `turn_end` 条目带 `backgroundPending: true`，会话记下等待的起点 `backgroundWaitSince`（回合结束的时间）；回合开始、任务清零、会话结束时清空。空闲时停掉孤儿把它的主人唤醒（任务列表从空变回有任务，最新的 `turn_end` 仍带标记，`kb/docs/claude-code-behavior.md` D5）时，从那一刻重新记起点。等待起点保存在设备库；停止记录随副本同步，经 `Session.backgroundStop` 给 Web。等待期间页面照旧显示在工作（`busy`），没有手动停止。

后台任务和归属从事件算（`packages/sessions/src/tasks.ts`，依据 D5、D6）：子 agent 用后台方式启动的命令，沿 `parent_tool_use_id` 往上追到主线程，链上没有仍在任务列表里的后台任务，就是**孤儿**，它的结果没人接收。找不到事件的不算孤儿。

Server 将 Issue 主会话的后台任务超时策略与提示词传给设备。设备会话包检查已经结束回合、仍有活动任务的 Claude 会话，按当前任务列表执行：

1. **不计时**：等待额度、打断或压缩未完成、会话不能运行，或进程正等人回答时，把起点移到当前时间。解除后从头计时。设备与 Server 断开后仍能检查本地进程。
2. **孤儿**：逐条复核是否仍是孤儿。第一次成功停止时写一个 `background_stopped`（`reason: 'orphan'`），不发输入。失败记日志；同一任务尝试 3 次后按普通任务计时。任务清零后按普通空闲规则结算回合。
3. **超时**：等满 `VIBENCH_BACKGROUND_TIMEOUT_MINUTES`（默认 20）时记 `backgroundStop`，写 `background_stopped`（`reason: 'timeout'`），把 `origin: 'background_timeout'` 的输入排入设备会话队列（`@vibench/prompts` 的 `composeReply`，测试 `packages/prompts/test/replies.test.ts`）。输入结束排队与发送状态后再停本轮留下的任务，停止失败记日志。代发输入不单列用户消息，进程已经结束时不补发。

会话包只保存任务描述第一行的非空文字，超过 200 字截断加 `…`，没有就用任务 ID。时间线、代发的消息和 `Session.backgroundStop` 都用这份描述。

**超时之后**：停止只是会话上的一条记录，不改结算。Agent 收尾的回合和之后的回合都按普通规则结算：Reporter 的结论原样生效（验证结论照常进 In Review，开发完成照常接力自动验证或 Code Review），没有工具调用的回合和 Reporter 最终失败照常是 `turn_end`。后台任务超时不是等待原因：它要你留意的是 Agent 交回的结论可能受影响，不是要你决定一件事，所以由会话自己说（`Session.backgroundStop`），Web 在待你处理上方提示（`kb/docs/web/workbench.md`「待你处理」）。新的用户输入提交给设备会话时清除该会话的 `backgroundStop` 并推送 `session.updated`。合并、重试或新建会话另开一条，新会话的记录为空，旧会话上的记录保留。设备代发的 `auto_resume`、`usage_limit_auto`、设备代发的 `background_timeout` 和空闲释放都不清除记录。

### 空闲释放

设备上的会话包在等人超过 `VIBENCH_IDLE_TIMEOUT_MINUTES` 后释放进程。默认 60 分钟，0 关闭，安装版用 `vibench config set server.idle_timeout_minutes`。Server 在 `welcome` 里给设备这项策略，设备保存后离线也照常检查和释放。Claude 和 Codex 都适用。空闲起点来自实际工作状态，等待提问或审阅时收到与工作无关的事件不重置计时。

释放要求有可恢复的原生会话 ID。Agent 在工作、有后台任务、正在压缩或打断、等待额度、正在提交输入或回答、送达情况未知、仍有原生权限请求或设备门禁阻止时，设备不释放。等待提问或 plan 审阅可以释放。实现在 `packages/sessions/src/idle.ts`。

设备按本次运行记录释放，把进程停掉后在设备库记为 `ended` / `released`。Issue 的会话视图显示 `interrupted`、`paused: true`，条目是 `session_interrupted`，`reason: 'paused'`，`pausedBy` 为 `idle` 或 `manual`；定时释放时 `idleMinutes` 记录当时的时限。等待的提问和原生 plan 标为 `detached`，下次补答或发回按普通消息送出，必要时随消息恢复。取消提问不会唤醒会话。Issue 状态、关注和 `backgroundStop` 原样保留，不为释放推送通知。

设备页的【释放】经 `POST /api/sessions/:sessionId/release` 发送 `sessions.release`；不满足条件返回 409 `session_not_idle`。此接口接收 Issue 会话 ID，用 Coordinator 的会话 ID 得到 404 `not_found`。手动释放请求仍在途时，结束 Issue 返回 409 `issue_lifecycle_busy`。设备自行释放与停止相遇时，停止优先，Server 等待结束（最多 120 秒，超时为 `issue_busy`）。释放途中请求压缩返回 409，待释放落定后可以重试。

### Dispatcher 重启之后

正常退出时设备结束登记的进程。被强制结束时，下次启动按登记清理残留进程，并把未收尾的运行补成 `lost`。会话仍用原有 Vibench ID。原生上下文用最近报告的 Agent 会话 ID，执行过 `/clear` 的会话从清空后的记录继续。

- **正在工作时**，设备在自动恢复策略允许、原生记录可恢复的情况下重新打开原会话，直接安排一条 `Continue.`（时间线 `origin: 'auto_resume'`）。订阅登录或 Codex 沿用本地凭据，Server 关闭也能继续；用 Claude API 凭证的会话等 Server 接通并交付启动凭证。设备不等 Server 的 Agent 预检或回答提交；原生提问、审阅等待和空闲状态不算正在工作。按钮发起的压缩中断后留待用户操作。
- **重启那一刻用户正好点恢复**：用户的话在重启之前到了设备，就只送这句话，不送 `Continue.`。没赶上时 Claude 先收到 `Continue.`，再收到用户的话。有两种情况：话还在路上，Dispatcher 就断开了；Dispatcher 刚连回来，还没和 Server 对齐（`sessions.synced` 之前），用户就点了恢复。话不会丢，只多一条消息，Claude 可能先接着做一会儿原来的事。有意不改（用户 2026-12-26 确认），和额度到点时的两句「继续」一致（见「额度用完之后」）。
- **正在等人时**，提问和原生 plan 保持待处理，标为 `detached`。设备没有原来的回调，提问有效期内的回答与 plan 批注经消息发送，必要时带着内容恢复。主动停止、打断回合或进程退出会结束相应的提问；原生 plan 仍可审阅。
- **目录缺失时**，设备尝试打开后报告 `recovery_failed`；Server 结合 worktree 的观测把失败显示为 `resume_needed`。目录回来后可以发送消息恢复。

只断开 Server 或设备连接时，正在运行的 Agent 仍可继续。重连时从已确认位置补推副本和通知。输入以同一个 ID 重送到设备，设备去重，并按 Agent 回执和原生工作证据更新送达状态。若 Server 重启时 Agent 仍在等待原生回答，卡片补齐后可以照常回答同一个请求。

### 回答提问

claude 提问（`AskUserQuestion`）时，时间线上出现一条 `state` 为 `pending` 的 `request`，业务类型是 `request.kind=question`，统一题目在 `request.questions` 里，`request.native=true`。`input` 保留原生输入供详情查看，Web 不解析它。claude 一直等到收到回答，或者请求作废。`:requestId` 是条目的 `requestId`。

设备已通报的提问，在回答接口的等待时限内，Server 会等到处理完该提问的关闭事件再返回已回答条目。此时读取 Issue，已经能看到这次回答对关注和搁置标签的更新。

```ts
interface AnswerRequest {
  answers: Array<{
    question: string | number; // 新提交用 request.questions 中的 id，兼容旧数字序号
    labels: string[];   // 选中的选项的 label
    custom?: string;    // 用户自己输入的答案
  }>;                   // 只放答了的题；一题都没答时是空数组
  comment?: string;     // 整体想法
}
```

Web 只提交用户选了什么、写了什么，发给 claude 的内容由 Server 生成（`apps/server/src/agents/claude/questions.ts` 决定同意还是驳回，文字由 `@vibench/prompts` 的 `composeReply` 拼，零件在 `src/blocks/answers.ts`、`blocks/claude-replies.ts`，规则写在它们开头的注释里；逐字的样子见快照 `packages/prompts/test/messages/answer.txt`）：

| 提交的内容 | 发给 claude 的 | claude 看到的 |
|---|---|---|
| 没有 `comment` | 同意这次提问。工具的输入原样带回，加上 `answers`：只有答了的题。 | 答了的题和答案。没答的题它看不到，也不会被告知跳过了。 |
| 有 `comment` | 驳回这次提问，回合继续。驳回理由是 `comment` 原文，后面列出每一题和它的回答，没答的标明没有回答。 | 一条出错的工具结果，内容就是驳回理由。它在同一个回合里回应。 |
| 提问是 `detached`（claude 已不在等它，见"Dispatcher 重启之后"） | 一条用户消息：开头是 Server 的一句说明（这是对中断前那次提问的回答，不要再问一遍），然后是 `comment` 原文（有的话）、空一行、每一题和它的回答，格式与上一行的驳回理由相同。 | 一条普通的用户消息。时间线上这条 `user_message` 的 `origin` 为 `question_answer`。 |

每题的答案：单选题是选项的 label，或者自己输入的原文。多选题是一个字符串，选中的 label 按选项的顺序排，自己输入的放最后，用 `", "` 连接；带 `", "` 或 `"` 的 label 写成 JSON 字符串（和终端一样），自己输入的不加引号、不改动。同意和驳回用的是同一个字符串。

两种情况下 claude 收到的全文见 `kb/docs/claude-code-behavior.md` 的 E13–E15。

规则，不符合时返回 400 `invalid_request`，`message` 里写明是哪一处（例如 `→ at answers[0].labels[1]`），几处不对时一起列出：

- `question` 必须对应题目 ID，同一题不能出现两次。
- `labels` 只能是这一题选项里有的，同一个不能出现两次。
- 单选题的 `labels` 和 `custom` 合起来只能有一个。多选题可以选多个，另外还可以有一个 `custom`。
- 放进 `answers` 的题至少要有一个答案。
- 至少答了一题，或者写了 `comment`。
- `custom`、`comment` 不能为空或只有空白，不写就不要带上这个字段。
- 每题的答案、`comment` 各不超过 8192 个字符，合计不超过 32768。这是 Claude Code 2.1.283 检查回答时用的上限。多选题的答案按连接之后的长度算（见下）。
- 只能回答 `AskUserQuestion`。请求退出 plan mode（`ExitPlanMode`）的请求、`input` 的形状不认识的提问（例如带 `kind` 的扩展题型）都返回 400。

结果：

| 情况 | 响应 | 条目 |
|---|---|---|
| 送到了 | `200 { item }` | `state` 变为 `answered`，带上 `answer`（提交的内容原样保存），推送 `session.item.updated`。 |
| 会话或请求不存在，或者请求不属于这个会话 | 404 `not_found` | — |
| 请求已经回答过或已经作废 | 409 `request_not_pending` | 不变 |
| 同一个请求的另一次回答正在提交 | 409 `request_not_pending` | 只有先到的那一次发给 Dispatcher |
| 会话的进程不在了 | 409 `session_not_running` | 仍是 `pending` |
| 会话在 worktree 里运行，worktree 的目录不在了（进程在不在都一样） | 409 `worktree_missing` | 仍是 `pending`，什么都不发 |
| Dispatcher 不在线、超时、答复出错 | 503 `dispatcher_offline`、504 `command_timeout`、502 等 | 仍是 `pending`，可以再提交一次 |
| Dispatcher 那边已经没有这个请求 | 409 `request_not_found` | 变为 `cancelled`：再提交也不会成功 |
| 提问是 `detached`，消息送到了（或者带着它恢复了会话） | `200 { item }` | `answered`，带上 `answer`，`detached` 留着。那次 `AskUserQuestion` 调用仍没有结果，Web 显示「已回答」（见"会话视图"） |
| 提问是 `detached`，会话正在恢复 | `200 { item }`，补答可以排队 | 送达前仍为 `pending`，送达后变为 `answered` |
| 提问是 `detached`，恢复前检查 Agent 没得到答复，又没有上次的回答（Server 刚重启） | 503 `agent_check_unanswered`（API 51，KI-122） | 仍是 `pending`，时间线上不多消息，什么都没发；可以再提交 |
| 提问是 `detached`，消息没送到、恢复失败 | 命令失败的原因（503、504、502、422 等） | 仍是 `pending`。那条消息留在时间线上，`delivery` 为 `failed`；命令发出后超时、断开的是 `unknown` |
| 提问是 `detached`，会话不在、也不能恢复（claude 没报告过会话 ID） | 409 `session_not_running` | 仍是 `pending` |

提交前检查请求、题型、状态和这次提问的送达情况，异步预检后再检查。普通消息还在发送时也可以补答。送达未知时先核对记录，不重复提交。

### 取消提问

`POST /api/sessions/:sessionId/requests/:requestId/cancel` 无请求体。成功返回 `200 { item }`，推送 `session.item.updated`。确认取消后条目为 `cancelled`，`closedReason: "user"`。Server 等待关闭事件和副本，超出等待时限可能返回仍在提交的条目，后续以推送或重读为准。

先查会话可写、设备在线，再查请求。只读或 Issue 已结束返回 409，设备离线返回 503。找不到请求返回 404，权限、plan 或无法识别的提问返回 400 `invalid_request`。已关闭返回 409 `request_not_pending`。对仍在等待的提问，先检查 `answerDelivery`，为 `pending` 或 `unknown` 时返回 409 `request_delivery_unresolved`。再检查同一请求是否正在提交回答或取消，若被占用则返回 409 `request_not_pending`。明确失败可重试。

进程仍持有原生提问时，Claude 收到带取消说明的 deny，Codex 收到 JSON-RPC 错误（-32000）。原生 Claude 受暂停保护。原生回执丢失时，工具结果仍可确认取消。单独的回合结束不能确认送达。打断或 Agent 撤回先一步移除了回调时，提问按撤回作废，取消返回 409 `request_not_pending`，不补回合结束关注。提问已 detached 或进程消失时只记账，不发消息、不恢复进程，恢复中、Claude 暂停和 worktree 缺失都不妨碍记账。取消清掉相应的提问关注和搁置标签。只记账且会话已停或空闲、没有排队输入或其他关注时，补上回合结束关注，不推送通知。

### 权限请求

claude 要用一个需要用户同意的工具时（目前就是 plan mode 里写 plan 文件以外的文件，例如用户让规划会话把 plan 写进 `kb/plans/`），请求经权限回调进入设备会话，时间线上出现一条 `request.kind=permission` 的 `request`，`toolName` 是工具名，`input` 是 claude 给的原输入（API 16）。提问和 `ExitPlanMode` 之外经过回调的都是这一类（`packages/sessions/src/adapters/claude/requests.ts`）；升级前的条目保留原有请求结构，只读显示。Codex 没有这一类（审批由设备侧处理）。

**设备自动允许权限请求**：设备收到请求后交还给 Claude，送到后条目为 `answered`，`decision` 为 `{ allow: true, auto: true }`。若仍有等待中的权限请求，可以调用下列接口。`auto` 由设备生成，请求体里带它是 400。

```ts
type PermissionDecision = { allow: true } | { allow: false; reason?: string };
```

| 提交的内容 | 发给 claude 的 |
|---|---|
| `{ allow: true }` | `allow`，`updatedInput` 是原输入：工具按 claude 给的内容执行这一次。 |
| `{ allow: false }` | `deny`，`message` 是终端里拒绝时的原句（让它停下等用户）。不带 `interrupt`。 |
| `{ allow: false, reason }` | `deny`，`message` 是终端带反馈时的前缀接上 `reason` 原文，不裁剪首尾空白。 |

两句原文在 `@vibench/prompts` 的 `src/blocks/claude-replies.ts`，经 `composeReply` 发出（测试 `packages/prompts/test/replies.test.ts`），来源见 `kb/docs/claude-code-behavior.md` 的 E20。只放行这一次调用，不改会话的权限模式：plan mode 的会话下一次写文件还会再来请求。

规则与结果：

- 请求体只能是上面两种形状，多出字段、`allow` 不是布尔值、允许时带 `reason`、`reason` 为空或只有空白，都是 400 `invalid_request`。不写理由就不带这个字段。
- 请求不是权限请求（提问、plan、`other`）是 400；提问仍用"回答提问"的接口，权限请求用它回答也是 400。
- 已回答或已作废是 409 `request_not_pending`；同一个请求两次一起提交，只有一次发给 Dispatcher。
- `detached` 的权限请求不能再决定：claude 那次工具调用已随进程没了，放行也不会执行。返回 409 `request_not_pending`，什么都不发，也不恢复会话；要它重新做就发消息。它不算在等你（`waitingForUser` 不因它是 `other`），会话继续之后按"提问的有效期"同样的证据变为 `cancelled`、`closedReason: "continued"`。
- 送到之后 `state` 变为 `answered`，带上 `decision`（提交的内容原样保存，Server 自动允许的多 `auto: true`），推送 `session.item.updated`；会话仍在工作，`waitingForUser` 回到 null。没送到时与"回答提问"相同：不在线 503、超时 504、进程不在 409 `session_not_running`，请求仍是 `pending`；Dispatcher 那边已经没有这个请求是 409 `request_not_found`，请求变为 `cancelled`。
- 决定权限需要会话正在运行。请求已被取消时返回 409 `request_not_found`；同一请求的在途回答由设备保护。

### 提问的有效期

提问在进程释放后仍能补答或取消。普通消息、自动 `Continue.`、额度继续、恢复后开始工作以及 plan 批注都不会让它作废。同一会话再次提问时，新提问（含非阻塞提问）取代旧的 detached 提问，旧条目标为 `cancelled`、`closedReason: "superseded"`。仍由进程持有的提问和提交在途或送达未知的提问保留。Agent 撤回或用户停止会话仍可结束请求。

`answerDelivery` 为 `pending` 或 `unknown` 时不能再次回答或取消，`failed` 时可以重试。取消保留先前的 `submission`，不生成 `answer`。升级前已经作废的提问保持原样。

只有 detached 权限请求仍随后续输入作废（`closedReason: "continued"`）。普通消息或自动继续确认送达，或者恢复后已有 started 和开始工作的证据，都能使它作废。只有 started 或恢复失败不够。设备重启后按同一证据判定。

每条会话的 `waitingForUser` 由它自己的有效 pending 请求派生，旧会话也一样（Issue 的关注只看主会话）：阻塞提问是 `question`，Plan 是 `plan`（包括 busy=false 的 Codex Plan），其他阻塞请求是 `other`（`detached` 的权限请求除外，见"权限请求"）；全部题目 isBlocking=false 不算等待，未知/旧形状按自动恢复规则保守阻塞。非 detached 的 interrupted/ended/failed 遗留请求和已结束的 Issue 的会话不显示等待；仍有效的 detached 请求在启动、中断或失败时保留摘要，但界面主状态文案优先。摘要不授予提交权限，送达未知的答案仍不能重发。

Issue 详情与项目列表批量读取请求摘要，同时取出 `waitingRequestId`，只投影、不顺带修复历史。会话与条目读取使用设备副本，提交时由设备再次确认请求仍在等待。列表与看板不订阅/读取会话时间线，Issue 详情仍正常订阅。

消息记录可带 `continuation: { requestIds, afterSeq, resuming }`（发出前的旧问题快照及恢复边界），答案消息可带 `answerRequestId`，用于并发保护与 Server 重启后的判定；客户端无需据此推断卡片状态。

回答送到之后 claude 继续工作，会话的 `busy` 一直是 true，Issue 的状态不变。已回答的请求不会再变成 `cancelled`，即使之后回合被打断。

### 会话视图

`GET /api/sessions/:id/items` 返回可以直接渲染的时间线：文字完整保留，工具调用折叠成一行。

分页：

| 参数 | 返回 | `hasMore` 的含义 |
|---|---|---|
| 都不带 | 最新的 `limit` 条 | 前面还有更早的 |
| `before=<id>` | 这一条之前的 `limit` 条 | 前面还有更早的 |
| `after=<id>` | 这一条之后的 `limit` 条 | 后面还有更新的 |

返回的 `items` 总是从旧到新。`limit` 默认 50，最大 200。`before` 和 `after` 不能同时带。

每一页都带 `turnsBefore`：这条会话里，这一页显示出内容的第一个回合之前有几个回合，三种分页都一样，空页为 0。条目按结束条目（`turn_end`、`session_ended`、`session_interrupted`）分块，每块到一条结束条目为止。一块算回合，要含有结束条目、`session_started`、`interrupt`、`background_stopped`、`context_cleared`、`compaction` 以外的条目：你的或 Server 代发的消息、claude 的一步、提问、不认识的条目。只有结束条目、最多再加上会话就绪、打断或 停止后台任务的块不算回合，例如取消 Issue 后的进程停止、额度用完后 Claude Code 连着写下的空 `turn_end`、Dispatcher 重启留下的会话中断。`background_stopped` 是回合结束、Claude 空闲时写的：孤儿那一行在唤醒 claude 之前单独落在 `turn_end` 之后，算内容就会多出一个 0 步、未完成的回合。Web 怎么给回合编号见 `kb/docs/web/data.md`「回合号」。

页的第一条可能落在一个回合的尾巴上，这时页上只有这个回合最后一条消息或步骤之后的条目（打断、结束）。这个回合不在页上显示，所以 `turnsBefore` 把它算在前面：从第一条往后找到第一条内容（结束条目、`session_started`、`interrupt`、`background_stopped`、`context_cleared`、`compaction` 以外的条目），数在这条内容之前结束、含内容的块。这样不管页的边界落在哪里，从 `turnsBefore` 往后数的回合号都和从会话开头读起一样，读了更早的记录也不变。只有一页里全是结束、会话就绪和打断，而且最后一块还没结束时才可能不准，50 条一页实际碰不到。

规则与 Web、Storybook 的假 Server 相同。Server 的计数在 `domain/issue-sessions/items.ts`，用 `TURN_ENDING_KINDS` 和 `NOT_CONTENT_KINDS` 两个常量。先找第一条起的第一条内容，再对它之前的条目计数：跳过 `session_started`、`interrupt`、`background_stopped`、`context_cleared`、`compaction`，用窗口函数 `lag` 看每条结束条目的前一条，有前一条、且它不是结束条目，就数一个回合。两条查询都走 `(sessionId, id)` 索引，计数对前面的全部条目扫一遍，1.7 万条的会话约 12 毫秒。改了一处的规则，三处都要改，否则回合号会偏。`interrupt` 本身不结束回合；打断后立刻发送、原生结束晚到时它被原位改成 `turn_end`（见下面"已有的条目会被更新"），此后读到的页把它算作结束。

每一条都有这些字段，其余字段由 `kind` 决定：

```ts
interface ItemBase {
  id: number;          // 递增，也是分页的游标
  sessionId: string;
  seq: number | null;  // 来自哪个原始事件；Server 自己生成的条目为 null
  issueItemVersionId: string | null;  // 只有带着 plan 的 ExitPlanMode 请求有值：它带来的那一版，写入后不变。其余为 null
  createdAt: string;
  updatedAt: string;
}
```

| kind | 字段 | 说明 |
|---|---|---|
| `user_message` | `text`、`delivery`、`error?`、`origin?` | 发给 claude 的消息，包括启动时的第一条。`delivery`：`pending` 发送中、`delivered` 已送达、`failed` 未送达、`unknown` 送达情况未知（发送途中 Server 重启、命令超时、断连或原生回执丢失，`error` 是一句说明）。`origin` 只在这条消息不是用户原样写的时候有：`auto_resume`（Dispatcher 重启后 Server 让 claude 继续的 `Continue.`）、`question_answer`（Server 把用户对 `detached` 提问的回答拼成的消息）、`plan_review`（Server 把用户对 `detached` plan 的批注拼成的消息）、`usage_limit_auto`（额度自动继续）、`usage_limit_manual`（用户点额度继续）、`merge`（合并会话的第一条消息：渲染后的合并提示词，见"提示词"）、`rebase`（rebase 会话的第一条消息）、`review`（Code Review 会话的第一条消息：渲染后的 Code Review 提示词）、`verification`（验证会话的第一条消息：渲染后的验证提示词，见"接力与 Agent 验证"）。带 `origin` 的消息不是用户写的话（Web 怎么显示见 `kb/docs/web/workbench.md`「会话栏」）。`edited: true` 只在带 `origin` 的合并、rebase 第一条消息上：用户在弹层里改过 Server 拼的这条消息再发出（API 65），重试时照旧带着。 |
| `assistant_text` | `text` | claude 的文字，markdown。 |
| `tool_call` | `toolUseId`、`name`、`summary`、`state` | 一次工具调用。`summary` 是关键参数（文件路径、命令等），最长 200 字。`state`：`running`、`done`、`error`、`unfinished`（没有做完：回合结束、进程结束或会话中断时还没有结果，或者被用户打断）。 |
| `request` | `requestId`、`request`、`toolName`、`toolUseId`、`state`、`input`、`answer?`、`decision?`、`submission?`、`detached?`、`closedReason?`、`answerDelivery?` | Agent 的提问、Plan 请求或权限请求。`toolUseId`（API 41）是发起它的那次 `tool_call` 的 `toolUseId`，Dispatcher 没报告时（Reporter 交的 plan、没有 item 的 Codex 请求）为 null；Web 用它显示那次调用，见下面「用户处理过的请求，发起它的那次调用」。权限请求的 `decision` 是确认送达的 `{ allow, reason? }`，Server 自动允许的是 `{ allow: true, auto: true }`（API 43），见"权限请求"。`input` 保留原生输入。`state`：`pending` 等待中、`answered` 已回答、`cancelled` 已取消或已作废。`closedReason` 为 `user` 表示用户取消，`superseded` 表示被新提问取代，`continued` 用于权限请求和历史提问。`detached: true` 表示原生回调已丢失，有效期内的回答改为消息发送，不能仅凭 detached 判断仍可回答。提问的 `answer` 是确认送达的 `{ answers, comment? }`，未送达的提交保留在 `submission`。已回答却无 `answer` 表示内容未保存下来。Plan 的批注、整体意见和决定保存在 `issueItemVersionId` 指向的版本上。详见“提问的有效期”和“Issue 的 item”。 |
| `turn_end` | `outcome`、`subtype`、`durationMs?`、`numTurns?`、`errorText?`、`limit?`、`backgroundPending?` | 一个回合结束。`outcome`：`completed`、`interrupted`（用户打断）、`error`、`usage_limit`（额度用完，原文在 errorText，limit 为 { resetsAt: string 或 null, window: string 或 null }）。`backgroundPending: true`：回合正常结束时还有后台任务在跑，这个回合还没结算（见"回合结束后的后台任务"和 Reporter 上下文）。 |
| `session_started` | `resumed`、`model?`、`permissionMode?` | claude 就绪。`resumed` 为 true 表示这是一次恢复。 |
| `session_ended` | `reason`、`exitCode?`、`errorText?`、`errorMessage?`、`errorDetail?` | 进程结束。两种 Agent 的新条目独立保存 errorMessage / errorDetail，恢复不会覆盖；errorText 保留兼容值（detail 优先）。旧条目不回填未知原因。 |
| `interrupt` | `error?` | 用户点了打断。打断命令失败时带 `error`，是原始错误文本。 |
| `session_interrupted` | `reason?`、`pausedBy?`、`idleMinutes?` | 会话已中断：Dispatcher 正常退出时结束了它，被强制结束的 Dispatcher 重启后补报了它，或者 Dispatcher 重启后这个会话不在了。`reason`：`halted`（Claude 保护结束了它）、`paused`（Agent 不在工作，暂停连接，等用户的下一次操作）。`pausedBy`：进程已释放（见"空闲释放"），`idle` 是等你超过了时限（`idleMinutes` 是当时的时限，整分钟），`manual` 是你释放的；没有时是 Dispatcher 重启留下的。 |
| `background_stopped` | `reason`、`minutes?`、`tasks` | 设备的会话包停掉了这条会话的后台任务。`reason`：`orphan`（已结束的子 agent 留下的，主回合结束后立即停）、`timeout`（主回合结束后等满 `minutes` 分钟）。`tasks` 是 `{ taskId, description }[]`，`description` 取第一行。见"回合结束后的后台任务"。 |
| `compaction` | `state`、`trigger`、`preTokens`、`postTokens`、`durationMs`、`error?`、`hasSummary?` | 同一行随进度更新。`running` 正在压缩，`done` 完成，`failed` 失败。`trigger` 可为 `auto` 或 `manual`。缺失数字为 null。摘要可从条目详情的 `detail.summary` 读取。 |
| `context_cleared` | — | claude 的上下文在这里清空了（`/clear` 等，claude 的 `conversation_reset`，任何 `trigger`）：之后的回合不记得上面的内容。和会话就绪一样不算回合的内容。API 42 起有，旧会话不回填（修复前的会话恢复时确实回到了清空前的对话）。 |
| `unrenderable_event` | — | 收到一条可定位会话与 seq、但不合协议的事件，显示“有一条消息无法显示。”。只表示该位置的消息不可显示，不结束回合、不改变会话状态。条目不含原文或校验问题；新会话在设备库保留原始事件和校验问题，供诊断。 |

无效事件的原文、校验问题、提示条目和已接收 seq 在同一事务中保存，提交后推送 `session.item.created` 并确认事件。重发不重复生成条目，后续有效事件照常处理。仅对 2026-10-10 此变更之后新接收的无效事件生成提示；历史已保存的无效事件不回填、不因重发伪造新条目。

统一请求体 `request` 的 `kind` 是 question、plan、permission 或 other，`native` 表示是否有原生等待请求。question 的 questions 包含 id、header、question、options（label/description）、multiSelect、allowCustom、isBlocking；格式不支持时省略 questions，可带 previewQuestions 供只读显示。plan 的 plan 包含 plan 原文及可选 planFilePath。历史记录保留落库时的结构。

提交的回答或批注先保存为 submission，失败时保留，成功后移到已有的 answer 或 plan 版本并清除 submission。

已有的条目会被更新，`id` 不变：system/init 到达时 session_started 补上 model/permissionMode，工具结果到达时 `tool_call` 的 `state` 变化，请求被回答或作废时 `request` 的 `state` 变化，消息送达时 `user_message` 的 `delivery` 变化，打断失败时 `interrupt` 多出 `error`；打断后立刻发送、原生结束晚到时 `interrupt` 原位变为 `turn_end`，通过 `session.item.updated` 推送。客户端按 ID 替换完整条目，不能假定 kind 不变。原生事件的保存、seq 去重和分页 ID 均不改动。

回合结束、进程结束、会话中断时，这个会话里还是 `running` 的工具调用全部变为 `unfinished`，推送在 `turn_end`、`session_ended` 或 `session_interrupted` 之前。所以回合结束之后不会再有 `running` 的工具调用。会话随 Dispatcher 的重启中断时，还是 `pending` 的请求不作废，打上 `detached`（见"Dispatcher 重启之后"），推送在 `session_interrupted` 之前；进程自己结束、回合被打断或用户停止会话时，设备作废相应的提问和权限请求；原生 plan 转为 `detached`，仍可审阅。2026-09-30 这条规则之前随 Dispatcher 重启中断的会话里，请求已经是 `cancelled`，不会改回来。

用户打断时，claude 会给正在运行的工具一条出错的结果（"The user doesn't want to proceed with this tool use…"）。这不是工具出错，这次调用记为 `unfinished`，展开后仍能看到这段原文。

提问被用户带着整体想法回答时，claude 收到的是一条出错的工具结果（内容是驳回理由）。这同样不是工具出错，`AskUserQuestion` 的这次调用记为 `done`，展开后能看到 claude 收到的全文。

**用户处理过的请求，发起它的那次调用**（API 41，KI-13.4、KI-14.5）：执行 plan 时规划会话被停掉，`detached` 的请求的进程早就不在了，回答是另一条消息，所以用户处理过的提问和 plan，发起它的那次 `AskUserQuestion`、`ExitPlanMode` 常常没有结果，按上面的规则记为 `unfinished`。Server 不改这条 `tool_call`，也不推送它：Web 按请求条目的 `toolUseId` 找到它，由请求和 plan 版本的当前状态推出显示（`apps/web/src/lib/timeline.ts` 的 `handledCalls`、`toolCallState`），所以旧会话一样显示，请求改回等待中（停不掉规划会话、删除执行会话）时显示跟着回去。只有调用没有结果（`running`、`unfinished`）时才这样推，有结果的照结果显示：

| 请求 | 调用没有结果时显示 |
|---|---|
| 提问 `answered` | 已回答 |
| plan `answered`，版本 `executed` | 已执行 |
| plan `answered`，版本 `revised` | 已发送 |
| plan `answered`，版本 `closed` 或 Web 还没读到版本 | 已回答 |
| `pending`（含 `detached`）、`cancelled`（含 `closedReason: "continued"`），以及任何状态的权限请求 | 照旧：回合中等你回答或运行中，否则未完成 |

权限请求不算：放行只是让它做，那次调用本身没做完仍是未完成。

展开工具调用时请求 `GET /api/sessions/:id/items/:itemId`，得到的条目多一个字段：

```ts
detail: {
  input?: Record<string, unknown>;              // 工具的完整参数
  result?: { text: string; truncated: boolean } // 工具结果，超过 64 KiB 的部分截掉
  cleared?: true;                               // 过了保留期限，已清理，这时没有 input 和 result（API 203）
} | null
```

**旧步骤的输入输出**：会话停下（`endedAt`）满 `VIBENCH_STEP_DETAIL_RETENTION_DAYS` 天（默认 7，0 关闭）后，它的工具调用只留下条目本身：摘要、状态和时间都不变，`detail` 变成 `{ cleared: true }`。会提交代码的命令整条留着，工作报告照旧认得出提交。清理不推送事件，`updatedAt` 也不变，打开着的页面刷新后才看到。没停下的会话不清，停下后又接着用的从下一次停下重新算。无法恢复。升级到带这条规则的版本后，满一天才开始清。规则见 `dispatcher-internals.md`「到期清理」。

thinking、子 agent 内部的消息和 Claude 的系统消息可从设备的原生事件或 Agent 自己的会话记录查看。

### 原始事件

设备把驱动的原生事件保存在 `<state_dir>/sessions.sqlite`。Server 侧保留可展示的条目副本和业务通知。排查可用 `pnpm session:inspect` 读时间线，或在设备上带 `--device-db` 读原生事件（见 [Server 命令行](server-cli.md)）。升级前的原始事件需要从升级前备份里读取。

## Issue 的 item

Issue 的 item 列表有两种内容，每一份分版本。

- **plan**：Issue 的 plan，一个 Issue 一个，每次 claude 请求退出 plan mode 是它的一版（见下面"版本是怎么来的"）。
- **产物**（`artifact`）：Agent 当作产物交上来的文件（`--artifact`），按名字一个产物一个 item：后一次又交了同名的文件（比如 `mockup.html`），就是这个产物的下一版。每条产物提交指向它交的那一版的文件。验证和 Code Review 的报告、证据不是 item，只是提交里的文件。Reporter 之前验证会话交的文件有的存成了产物，它们同时是那次验证提交里的文件。见下面「提交」和「交产物」。

三张表：

- `issue_items`：每行记录一个 plan（`type = plan`）或一份产物（`type = artifact`）。`name` 是产物的名字，默认是文件名，回报时可以用 `--name` 另给一个；同一个 Issue 里同名的产物只有一个（唯一索引 `(issueId, type, name)`）。plan 的 `name` 是 null，2026-10-24 之前的 plan 由迁移补上 null。
- `issue_item_versions`：一行是它的一个版本，`version` 从 1 开始，同一个 item 里不重复、编了号不再变。全文在 `content` 里，存进去之后不变：plan 是 plan 的原文；产物版本的 `content` 是空字符串，文本文件的文字从文件读（`domain/files.ts` 的 `fileText`）。
- `files`：存下来的文件。产物的每一版和 Issue 的每个附件都经 `fileId` 指向一个文件；提交的文件经 `submission_files` 挂在提交上（见"提交"）。一个文件最多是一版、最多在一次提交里（产物的文件两边都在）。文件本身没有类型：`mime`（按扩展名定，下载时按它返回）、`size`（字节数）、`sha256`（十六进制）、不超过 1 MiB 时原样的字节（文本文件也存一份字节）、所在设备、交上来时的名字和在设备上的路径。plan 的版本没有文件，`fileId` 为 null。有文件的版本 `filePath` 存为 null，接口里也是 null：文件在设备上的位置是版本的 `file.path`，`file.id` 是下载它用的文件 id。

这几张表和指向它们的外键都不带 `ON DELETE CASCADE`。保存草稿时从 `issue_attachments` 去掉移除的附件。删除会话或命令行移除独立验证时，先删版本，再删没有剩余版本的 item。两条路径最后都回收这个 Issue 下没有附件、版本或提交指向的文件（`domain/files.ts` 的 `deleteUnreferencedFiles`）。会话删除保留草稿附件。

凡是对 plan 做的事（审阅、发回、执行、`/agent/v1/plan`、会话模板的 `planVersion`、Workbench 卡片的 plan 摘要、新的 plan 版本归到哪个 item）都只找 `type` 为 `plan` 的 item（`domain/issue-sessions/issue-items.ts` 的 `findPlanItem`），产物不影响 plan 的版本号。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/issues/:issueId/items` | — | `{ items: IssueItem[] }`，只列 plan 和产物，按创建时间从旧到新。附件只在 `issue.attachments` 中返回，只有描述附件的 Issue 返回空数组 |
| `GET /api/issues/:issueId/items/:itemId/versions/:version` | — | `{ version }`：`IssueItemVersion` 加 `content`（全文）。`:version` 是版本号。这一版的文件按 `file.id` 从 `GET /api/issues/:issueId/files/:fileId` 下载，见"提交" |
| `PUT /api/issues/:issueId/items/:itemId/versions/:version/review` | `Review` | `200 { version }`。整份替换这一版的草稿 |
| `POST /api/issues/:issueId/items/:itemId/versions/:version/revise` | `Review` | `200 { version }`。把批注发给 claude |
| `POST /api/issues/:issueId/items/:itemId/versions/:version/execute` | 可选 `{ agent?, model?, effort? }` | `200 { issue, startError, version }`。执行这一版 |
| `DELETE /api/issues/:issueId/items/:itemId` | — | `200 { issue }`。删除整份 plan，见"审阅 plan"里的"删除 plan" |
| `DELETE /api/issues/:issueId/items/:itemId/versions/:version` | — | `200 { issue, deleted: ItemRemoval }`（API 77）。只删 plan 的这一版，是最后一版时删整份，见"删除 plan" |

三个写接口见下面"审阅 plan"，它们响应里的 `version` 不带 `content`：全文不会变，读一次就够。它们只用于 plan 的版本：产物的版本没有请求，不等任何人，三个写接口对它一律返回 409 `version_not_pending`，什么都不改。

```ts
interface IssueItem {
  id: string;               // ii_…
  issueId: string;
  type: 'plan' | 'artifact';  // 要容忍不认识的值
  name: string | null;      // 产物的名字，在这个 Issue 的产物里唯一；plan 为 null
  createdAt: string;
  updatedAt: string;        // 它或它的任何一版每次变化都更新，同一毫秒里的两次变化也不相同
  versions: IssueItemVersion[];   // 从旧到新，不带 content
}

interface IssueItemVersion {
  id: string;               // iiv_…
  issueItemId: string;
  version: number;          // 第几版，地址和接口里用的是它。plan 的按 Issue 编号，产物的按它自己的 item 编号；只增不减，删掉的号不再用，所以会有空号
  filePath: string | null;  // claude 把 plan 写在哪个文件里，只用来显示；产物为 null，文件在哪里看 file.path
  sessionId: string | null; // 哪条会话产生的：产物是交上它的那条会话；plan 的版本在那条会话被删后为 null
  requestId: string | null; // 哪次 ExitPlanMode 请求带来的；产物为 null；plan 的版本在那条会话被删后为 null
  file: IssueItemFile | null;  // 产物这一版的文件（不带字节）；plan 为 null
  sessionReadOnly: boolean;  // 交这一版的会话只能看（API 94）：不能发回，可以执行
  via?: 'reporter';        // 只在 Reporter 交的 plan 上出现，从关联请求读取
  state: 'pending' | 'revised' | 'executed' | 'cancelled' | 'closed';
  annotations: Annotation[];  // 等待中时是草稿；发出之后是发出去的那一份
  comment?: string;         // 整体意见，规则同上；没有时不带这个字段
  decision: 'revise' | 'execute' | null;  // 用户对这一版做了什么
  decidedAt: string | null;
  executionSessionId: string | null;      // 执行它的那条会话
  artifactVersions?: Record<string, string>;  // 只在 plan 的版本上：交上时每个产物的最新版本，产物的 item id → 版本 id，见「记下产物的版本」；没有记录时不带
  createdAt: string;
  updatedAt: string;
}

interface IssueItemFile {
  id: string;               // fil_…，下载用 GET /api/issues/:issueId/files/:id
  path: string | null;      // 交上来时文件在设备上的绝对路径，只用来显示
  mime: string;             // 按扩展名定，下载时按它返回
  size: number;             // 字节数
  sha256: string;           // 十六进制
  stored: boolean;          // Server 存了字节
  deviceId: string | null;
  modifiedAt: string | null;
  width: number | null;     // 产物为 null
  height: number | null;
}
```

产物的版本里 plan 专用的字段都是空的：`state` 总是 `closed`（它不等任何人），`annotations` 是空数组，没有 `comment` 和 `artifactVersions`，`decision`、`decidedAt`、`executionSessionId` 是 null。读一版（`GET …/versions/:version`）时它们的 `content` 是空字符串，文件的文字和字节都按 `file.id` 从 `GET /api/issues/:issueId/files/:fileId` 读。

**新旧副本**：同一个 item 会从几条路到达浏览器（读取接口、推送的 `issue.item.updated`），先发出的可能后到。`updatedAt` 较早的副本比手里的旧，丢掉即可，做法与会话的 `updatedAt` 相同。

### 版本是怎么来的

claude 在 plan mode 里写完 plan、请求退出 plan mode（`ExitPlanMode`）时，时间线上出现一条 `state` 为 `pending` 的 `request`。这次请求的 `input.plan` 是字符串时，Server 在写这一条的同一个事务里：

1. 找这个 Issue 的 plan item（`type` 为 `plan` 的，产物不算），没有就建一个。一个 Issue 只有一个 plan，它所有会话里的请求都是这个 plan 的版本。
2. 加一个版本：版本号是 item 的 `lastVersion` 加 1，同一次写里把 `lastVersion` 改成它；`content` 是 `input.plan` 原文（与 claude 的 plan 文件逐字相同），`filePath` 是 `input.planFilePath`。
3. 时间线上这一条的 `issueItemVersionId` 指向它。

所以版本号按 Issue 递增：批注发回之后 claude 再次请求是下一版；作废的一版也占号；内容相同的重新提交也是新的一版；执行会话里又请求退出 plan mode，接着规划会话的号编。

**版本号不复用**（API 77，kb/plans/2026-11-24-delete-plan-version-and-artifact-batch.md）：`issue_items.lastVersion` 是这个 item 出现过的最大版本号，只增不减，plan 和产物的新版本都从它取。删掉一版（"删除 plan"里的单删、"删除一批产物"、删会话带走的产物版本）之后它不变，所以删了 V2 再交是 V3，版本号里会有空号。item 整个删掉时它跟着没了，再交是新 item，从 V1 开始。迁移 `20261124140140_item_last_version` 按当时库里的最大版本号回填；以前已经复用掉的号补不回来。Server 不读 plan 文件，每一版都是 claude 提交那一刻的快照，审阅和执行用的都是它。

`input.plan` 不是字符串的请求（读不出的 plan）不是版本：`issueItemVersionId` 为 null，请求的内容原样在条目的 `input` 里，三个写接口都用不上，用户只能发消息或打断。

没开 plan mode 的初始会话和用户新建的会话（`source` 为 `start` 或 `manual`；执行、Code Review、验证、合并会话不行）由 Reporter 提交 plan 文件（kb/plans/2026-11-11-plan-as-issue-data.md，以前只有用途为规划的会话）。回报正常结束且仍适用时，Server 创建 `requestId=plan_report_<reportId>`、`toolName=Plan`、`native=false`、`via=reporter` 的待审阅请求，和 Agent 的 plan 共用版本编号、审阅、发回、执行、作废流程。版本 `content` 是上传的 UTF-8 原文、`filePath` 是允许提交位置的绝对路径（工作目录或下述 plan 专用例外目录）；请求和版本视图均带可选的 `via: 'reporter'`。历史及 Agent 原生/非原生 plan 不补此字段，不能靠有无路径猜来源。文件之后改动不会改变版本快照。

生效时先推版本、再推请求，记录 `plan_version` 动态并拉起 `plan` 关注（包括推送和系统通知）。交了 plan 的回报不启动 Code Review 或验证，不管是哪种会话交的；规划会话没交 plan 就是 `turn_end`，即使 development=done。若回报包含已完成的验证，仍以验证结论优先。Claude 对非原生请求发回时用 `sessions.send` 提交批注、origin=plan_review，不发原生 deny，也不加断开引语。新回合不作废它：给交 plan 的会话接着发消息（`origin` 不是 `plan_review`、没发送失败的 `user_message`），这一版仍等审阅，只是这条会话不再因为它显示在等你（`domain/waiting.ts` 的 `continuedPlans`）。

**记下产物的版本**（API 48，kb/plans/2026-11-14-plan-artifact-links/artifact-links.md）：plan 的每一版建的时候（Agent 退出 plan mode、Codex 的 plan、Reporter 交的 plan，都经 `domain/issue-sessions/issue-items.ts` 的 `addPlanVersion`），Server 把这一刻这个 Issue 每个产物的最新版本记在这一版的 `artifactVersions` 上：产物的 item id（`ii_…`）→ 那一版的 id（`iiv_…`），Issue 没有产物时是 `{}`。附件不算。Reporter 的一次回报里产物先建、plan 后建，在同一个事务里，所以同一次回报交的产物也在里面；内容没变（sha256 相同）、没出新版本的产物指向它原来的最新版。记下之后不再改：产物又出了新版，交那一版的会话被删（版本跟着删，产物 item 空了也删），记录都照旧，指向已删除版本的 id 留着，没有外键。这个功能之前的 plan 版本没有记录（库里的列为 null，迁移 `20261115084837_plan_artifact_versions` 不回填），接口里不带这个字段。只给 Web 用：`/agent/v1/plan` 和 CLI 不带它。

### 版本的状态

`state` 存在版本自己身上（kb/plans/2026-11-11-plan-as-issue-data.md），不再从请求算：交它的会话删掉了，版本照样知道自己的状态。`decision` 是用户的决定，`endedAs`（库里的列，不在视图里）是没做决定就结束的那一种：

| `decision` | `endedAs` | 版本的 `state` | 含义 |
|---|---|---|---|
| `revise` | — | `revised` | 批注发给了 claude。`annotations`、`comment` 是发出去的那一份 |
| `execute` | — | `executed` | 执行了。`executionSessionId` 是执行会话 |
| null | `cancelled` | `cancelled` | 已作废：交上了更新的一版。草稿留着 |
| null | `closed` | `closed` | 回答送到 claude 时 Server 正在重启，内容没有保存下来 |
| null | null | `pending` | 等用户审阅：可以改草稿、发送、执行。请求带 `detached` 的、交它的会话结束了或删掉了的也是 |

产物的版本总是 `closed`。迁移（`20261111140846_plan_version_ended_as`）按当时请求的状态回填 `endedAs`：作废的是 `cancelled`，在等的留空，其余（已回答）是 `closed`，所以旧数据里打断、进程结束造成的「已作废」保留原值。

**作废只有一处**：交上新的一版时（`domain/issue-sessions/plans.ts`），同一 plan 里更早的、还在等的版本写 `endedAs = 'cancelled'`；它们的请求还在等的一并改成 `cancelled`，会话不再显示在等你。例外是进程真的在等回复的原生请求（没 detached、会话活着）：请求不动，只作废版本，用户打断或给它发消息就能解开。回合被打断、会话结束、用户停止会话、Issue 结束、`request_not_found`，都不作废 plan：原生的标 `detached`，Reporter 交的不动。

请求的生命周期（等待、已回答、已作废、`detached`）仍在时间线那一条上，提问和 plan 用同一套。版本或它的请求变了，这一版和它的 item 的 `updatedAt` 跟着更新，并推送 `issue.item.updated`。

删除执行会话而保留交 plan 的会话时，清除该版的执行决定和 `executionSessionId`，请求恢复 `pending` 并标 `detached`，可以重新执行。删除交 plan 的会话不删它的版本，只把版本的 `sessionId`、`requestId` 置空，见"删除会话与清空会话"。版本号不复用，见上面"版本是怎么来的"。

### 提交

一条会话在一个回合里为一件事交上来的东西是一次**提交**（`submissions` 表）。三种 `kind`：

- `verification`：验证。结论（`verdict`、`conclusion`、待确认项 `confirmItems`）、报告、证据。
- `review`：Code Review。结论、报告、证据，没有 verdict。
- `artifacts`：一次产物。标题（`title`）和交上来的产物文件。

只有生效的 Reporter 回报会写提交（`domain/issue-sessions/reports.ts`），一份回报每种 kind 最多一次，`reportId` 指回这份回报（Reporter 之前的提交为 null）。`number` 在 `(Issue, kind)` 内从 1 递增：验证和 Code Review 的 number 就是页面上的「第 N 次」，产物的 number 只是顺序，页面不显示。它不是版本：版本只有 item（plan、产物）才有。提交的 id 是 `sub_…`；Reporter 之前的提交是 `acs_…`（验证、Code Review）或 `aup_…`（产物）。删除会话会同时删掉它的提交，用户也能删掉一批产物（见"删除一批产物"）；下一次按剩下的最大 number 加一，允许复用删掉的 number（产物的 number 页面不显示，产物的版本号另由 item 的 `lastVersion` 递增，不复用）。

提交的文件在 `submission_files`：`(submissionId, fileId, role, position)`，`role` 是这个文件在这次提交里是什么：`report`（报告）、`evidence`（证据）、`artifact`（产物）、`verification_plan`（Reporter 之前单独交的验证方案，只有旧的验证有）；`position` 在同一个 role 里从 0 排。一个文件只在一次提交里（`fileId` 唯一）。报告和证据直接建文件挂上去，不是 item；产物仍按名字累加版本（`addArtifactVersion`，sha256 与最新一版相同的跳过，全部相同不建提交），再把那一版的文件挂上去。会话上的 `verification` 显示最近一次没作废的验证，`review` 显示最近一次 Code Review，`report` 显示回报状态、结论与时间。

| 接口 | 响应 |
|---|---|
| `GET /api/issues/:issueId/submissions` | `{ submissions: Submission[] }`：全部三种，从旧到新，同一时刻按写入先后（一份回报依次写产物、Code Review、验证）。Issue 不存在 404 |
| `DELETE /api/issues/:issueId/submissions/:submissionId` | `{ issue, deleted: ItemRemoval }`（API 77）：删掉一批产物，只认 kind `artifacts`，见"删除一批产物" |
| `GET /api/issues/:issueId/files/:fileId` | 文件的字节；文件不属于这个 Issue 或不存在 404 `not_found`。可选 `?view=page`：HTML 当页面看，见下面「页面」；`?view=embed`：HTML 当 plan 里的内嵌预览看，见下面「内嵌预览」 |
| `GET /api/issues/:issueId/files/:fileId/state` | `FileState`，见下面 |

`Submission` 按 `kind` 分三种（`packages/http/src/submissions.ts`），都有 `id`、`number`、`sessionId`、`submittedAt` 和 `files`：验证、Code Review 的 `files` 是证据（不含报告和验证方案），产物的是这次交的产物，都按交的顺序。验证另有 `verdict`、`conclusion`、`confirmItems`、`report`（只交了证据时为 null）、`verificationPlan`（旧的验证有就带，否则 null）和 `invalidatedAt`（非空表示提交已作废、结论没有生效，只有 Reporter 之前的验证会有；null 只表示没作废）；Code Review 另有 `conclusion` 和一定存在的 `report`；产物另有 `title`。每个文件是 `FileRef`：`id`（`fil_…`）、交上来时的 `name`、`mime`、提交时的 `size`、`stored`、`deviceId`、设备上的绝对路径 `path`，以及 `artifact: { itemId, version } | null`（这个文件同时是某个产物的第几版）。

**小文件快照，大文件原址读取**：不超过 1 MiB 的内容存进数据库，设备离线或原文件删除都不影响查看。超过阈值只存设备、绝对路径、大小、修改时间和 SHA-256；查看时从提交会话所在设备读。旧版本的大文件如果已被覆盖，显示现在的内容并标注变化，不保证历史快照。

状态接口返回 `{ state, size, modifiedAt, message? }`：存了字节为 `stored`；否则查询设备并核对哈希，返回 `same`、`changed`、`gone`、`offline` 或 `unreadable`。前两者的大小和修改时间是当前观测；失败时这两项为 null，message 是错误说明。状态接口返回 200，具体状态由调用方展示。

文件接口要登录，只按文件 id 读，文件必须属于地址里的 Issue，不能传任意路径。提交的文件、产物版本的文件和附件都走它（`domain/file-serving.ts` 的 `FileServer`）。大文件先查询元数据并算当前 SHA-256，再按需分块读取；取消响应后不继续请求块，途中大小或修改时间变化、读取失败则中止流并记 warn。设备离线返回 503 `device_offline`，文件不在返回 410 `file_gone`，其他读取失败为 502 `file_unreadable`。

响应支持单段 `Range: bytes=a-b`、`bytes=a-` 和后缀 `bytes=-n`，成功为 206，带 `Content-Range`；非法、多段、越界返回 416。`ETag` 是当前字节 SHA-256 的引号字符串，`If-None-Match` 匹配返回 304，不再读取文件块。存储快照的缓存为 `private, max-age=31536000, immutable`；设备文件为 `private, no-cache`，哈希和提交时不同另带 `X-File-Changed: 1`。

**页面（`?view=page`，API 29）**：本机页面的查看器框和「新标签页打开」都用这个地址看 HTML 产物，「下载」不带它。只对 `text/html` 的文件起作用，判断看文件开头 1024 字节（`@vibench/connection/artifact-page` 的 `isPageFragment`）：去掉 BOM、空白和注释后开头不是 `<!doctype` 也不是 `<html`，就是页面片段（设计 skill 的格式）；读到的范围里注释没结束算完整文档。

| 文件 | 响应 |
|---|---|
| 页面片段，存了字节 | 200，正文是 `PAGE_SKELETON`（doctype、charset、viewport、设计 skill 的基础样式，只是前缀）加文件，文件开头的 BOM 去掉。`Content-Length` 按补过的算。`Range` 忽略，总回 200 和全文，不回 206、416；`Accept-Ranges: none`。`ETag` 是外壳和文件 SHA-256 合起来再算的 SHA-256，`If-None-Match` 对上回 304。`Cache-Control: private, no-cache`：升级 Claude Code 后外壳可能变，地址不变，所以每次都问 |
| 页面片段，从设备读（超过 1 MiB） | 同上。先查状态，再读开头 1024 字节判断，然后从那里接着按块读，开头不重读；304 只读了判断用的那一块。文件改过带 `X-File-Changed: 1`，按现在的内容补。读不到时的错误和不带参数一样（410、503、502） |
| 完整文档（`<!doctype`、`<html` 开头） | 和不带参数完全一样：原样的字节、ETag、缓存，支持 Range |
| 别的类型（SVG、文本、图片等） | 和不带参数完全一样 |

`view` 只认 `page`、`embed`（API 49）和 `mark`（API 195），别的值 400 `invalid_request`。其余响应头（类型、`Content-Disposition`、CSP、`X-Frame-Options`、`nosniff`）不变。托管页面不用这个参数，读进原文件后在页面里补出逐字相同的内容（`kb/docs/web/hosted.md`「文件的预览和下载」）。

**内嵌预览（`?view=embed`，API 49）**：plan 审阅页里嵌在 plan 正文中的 HTML 产物预览框用这个地址（`kb/plans/2026-11-14-plan-artifact-links/inline-preview.md`）。只对 `text/html` 的文件起作用，别的类型和不带参数完全一样（原样的字节、ETag、缓存，支持 Range）。HTML 文件读完整个再拼，正文是 `@vibench/connection/artifact-page` 的 `embedDocument`：按 UTF-8 读成文本，去掉开头的 BOM；页面片段（和 `?view=page` 同样的判断）前面补 `PAGE_SKELETON`，完整的文档不补；去掉页面自带的 CSP（含 Report-Only）和 refresh meta（会挡住或换掉追加的脚本）；末尾追加量尺寸的脚本 `PAGE_MEASURE_SCRIPT`。

| 文件 | 响应 |
|---|---|
| 不超过 10 MiB（`EMBED_LIMIT`） | 200，正文如上，`Content-Length` 按拼好的算。存了字节的直接拼；从设备读的先查状态，再从头按块读完（不另读判断用的开头），途中大小或修改时间变了 502 `file_unreadable`，读不到时的错误和不带参数一样（410、503、502），文件改过带 `X-File-Changed: 1`、按现在的内容拼。`Range` 忽略，总回 200 和全文；`Accept-Ranges: none`。`ETag` 是外壳、脚本和文件 SHA-256 合起来再算的 SHA-256（和 `?view=page`、原文件的都不同），`If-None-Match` 对上回 304，设备上的文件一块也不读。`Cache-Control: private, no-cache` |
| 超过 10 MiB | 413 `file_too_large`，`message` 写明上限；只查了状态，一块也不读。`?view=page` 和不带参数不受这个上限限制 |

量尺寸的脚本在页面加载时、`html` 或 `body` 尺寸变了时、框改了尺寸时（窗口 `resize`），给父窗口发 `{vibenchPageSize: {w, h, vw, vh}}`（目标源 `*`：沙箱里的页面没有自己的源），尺寸和视口都不变不重发。框每改一次都会带着新视口报一次，量的已经是新视口下的页面（高度跟着视口走的页面，这一条就是新高度），页面高度没变也报；它在改框后的下一帧到（实测 Chromium、WebKit 1–25 毫秒，WebKit 刚启动后打开的第一个页面 70–150 毫秒），比页面之后自己长高的报告早。`w` 是 `html`、`body` 里更大的 `scrollWidth`；`h` 在有东西比视口高时（`html` 或自己滚动的 `body`）是 `scrollHeight`，否则是文档的实际高度（`html` 的 `getBoundingClientRect().height` 向上取整，`body` 的内容溢出它时取 `body.scrollHeight`），可以小于视口；`vw`、`vh` 是框的视口。收的一方用 `readPageSize` 认（四个数都是有限的非负数）。超出 `html` 盒子、又没让它变高的内容（矮页面下方的绝对定位块）不算；没有 doctype 的完整文档在怪异模式下 `h` 是视口高。响应头和 `?view=page` 一样（`sandbox allow-scripts; frame-ancestors 'self'` 等）。托管页面不用这个参数，读进原文件后用同一个 `embedDocument` 拼（`kb/docs/web/hosted.md`）。

**能标注的页面（`?view=mark`，API 195）**：Coordinator 的查看器用这个地址看 HTML。正文和 `?view=page` 一样，只是去掉页面自带的 CSP 和 refresh meta，从 API 221 起在 `<!doctype>` 后加上标注脚本，没有声明时放开头（`@vibench/connection/mark-document` 的 `markDocument`）。脚本也会放进允许脚本的 `srcdoc`，查看器说开始标注才接管操作，消息见 `packages/connection/AGENTS.md`。读法、响应头、`ETag` 的算法和 `?view=embed` 一样，超过 10 MiB（`MARK_LIMIT`）的不报错，和 `?view=page` 完全相同，那时不能标注。只对 `text/html` 起作用。

类型按扩展名识别，不区分大小写；未知扩展名和无扩展名的文件按 `application/octet-stream` 存储和返回，`Content-Disposition: attachment` 强制下载，Web 只显示文件名和下载入口，不预览。已知类型带 `Content-Disposition: inline`，`text/*` 加 UTF-8。所有文件带 `Content-Length` 和 `X-Content-Type-Options: nosniff`。文件名非 ASCII 时另外使用 RFC 6266 的 `filename*`。HTML、SVG 的 CSP 是 `sandbox allow-scripts; frame-ancestors 'self'`，并带 `X-Frame-Options: SAMEORIGIN`；其余类型保持 `sandbox`。Web 怎么嵌入见 `kb/docs/web/follow-ups.md`「产物」。新标签页仍受响应 CSP 约束。live 浏览器入口的默认 `DENY` 只补给没有这个响应头的响应（`deployment.md`「浏览器入口做了什么」）。响应头在 `http/file-headers.ts`。

### 交产物

产物由 Reporter 的 `/agent/v1/reports` 通过 artifacts 与 title 字段交上。交上的回报先暂存，Reporter 正常结束应用时才原子创建提交和版本；无效或被替换的暂存不留版本。旧写接口 `POST /agent/v1/artifacts` 返回 410。产物与验证结论彼此独立，调研回合也可交产物。

标题不能为空、不能换行、最多 80 个 Unicode 字符，原样保存（`checkArtifactTitle`）。一次提交最多 20 个文件（报告不算），单个不超过 50 MiB，不限制扩展名；报告仍必须为 Markdown、最多 1 MiB。文件必须位于会话工作目录内；名字、数量、大小的校验证据和产物共用（`domain/issue-sessions/submissions.ts` 的 `checkSubmittedFiles`）。证据和产物不能用 verification-list.md、verification-report.md、review-report.md 三个保留名。文件名也不能是 `.` 或 `..`：`vibench artifact` 按名字读时名字是 URL 的一个路径段，这两个会被规整掉（`%2e` 也一样），所以交的时候就拒绝。同名产物按 hash 去重，内容相同跳过，全部相同不建空提交。

产物提交和别的提交一起在 `GET /api/issues/:issueId/submissions` 里（`kind: 'artifacts'`）。应用时记录 artifacts_submitted 活动，推送 issue.item.updated、issue.updated、issue.activity.updated；最终关注由同一回报决定，它的 `reportId` 指向这份回报，会话的 `report.submissions` 列出这次的产物提交。删除独立验证时，同一个产物 item 上其他会话交的版本和提交保留。

### 删除一批产物

`DELETE /api/issues/:issueId/submissions/:submissionId`（API 77，kb/plans/2026-11-24-delete-plan-version-and-artifact-batch.md）：删掉 Agent 交的一批产物（一条 kind 为 `artifacts` 的提交），成功返回 `200 { issue, deleted: ItemRemoval }`，`ItemRemoval` 见"删除 plan"。不向 Dispatcher 发命令，设备上的文件、代码和会话都不动。

- 提交不存在或不属于这个 Issue：404 `not_found`；kind 不是 `artifacts`（验证、Code Review）：422 `invalid_request`「只能删除产物批次」，它们影响结论和关注，删验证另有 `remove-verification`。Issue 已结束：409 `issue_ended`。
- 删掉的：这批的 `submission_files` 和 `submissions` 这一行；产物版本里文件在这批中的那些；全部版本都在这批里的产物 item（删光了，之后同名再交从 V1 开始）；`data.submissionId` 是它的 `artifacts_submitted`（`attentionActivityId` 指向它就置空）；然后是没人指向的文件（`deleteUnreferencedFiles`），读它们返回 404 `not_found`。没删光的产物退回剩下的最新一版，`lastVersion` 不动。记一条 `artifacts_deleted { submissionId, title, count }`，`count` 是这批的文件数。
- `deleted.itemIds` 是删光的产物，`deleted.versionIds` 是没删光的产物被删掉的版本。
- 推送：`issue.item.versions.deleted`（有没删光的产物时）；每个删光的 item 一条 `issue.item.deleted`；其余受影响的 item 各一条 `issue.item.updated`；交这批的会话一条 `session.updated`（它的 `report.submissions` 少了这批）；活动；`issue.updated`。实现在 `domain/issue-sessions/submission-removal.ts`，删光的 item 和删会话用同一个计算。



### 审阅 plan

#### 执行 plan 遇到主分支被占用

执行请求可带 `queue?: boolean`、`switchToWorktree?: boolean` 或 `acknowledgeMainBusy?: boolean`。版本待审阅、规划会话可达与 `main_session_busy` 先检查，其次是 `issue_device_locked`，再检查占用。Agent 配置预检之后复查占用。被挡住时：带 `queue` 就排队（任意一次被挡住都算），什么都没带返回 409 `main_branch_busy`，`issues` 是挡住它的 `BranchHolder[]`，都不停止会话、不决定版本、不发准备命令。谁持有目录、排队怎么准入见「主分支持有与排队」：Issue 持有到结束、Agent 验证通过或用户释放，停下来等人不放开。

`acknowledgeMainBusy` 跳过占用判断；`switchToWorktree` 为主分支 Issue 建 worktree 后执行，已是 worktree 时无作用。创建在 Agent 配置预检之后、停止规划之前；切换后再核对版本、规划与主会话，核对失败保留切换，plan 仍待审阅。此入口已说明未提交改动不会带过去，不再要求 dirty 确认。`switchToWorktree` 和 `queue` 同时带时按切换处理。


用户在审阅页上批注一版 plan，然后二选一：把批注发给 claude，它改 plan 后再次请求退出 plan mode（新的一条 `request`，新的一版）；或者执行这一版。三个写接口的对象是版本，Server 由版本找到它的请求（`sessionId`、`requestId`），发给 claude 的内容落到那条会话的那次请求上。

**plan 里的产物**：审阅页把 plan 正文里指向这个 Issue 产物的链接和行内代码路径显示成产物标签，点开时打开 plan 说的那一版，按这一版的 `artifactVersions` 找：记下的版本还在就打开它，产物之后又出了新版时写明已有第几版；记下的版本已被删除，或这一版没有记录、记录里没有这个产物，就打开产物现在的最新版，前一种写明原版本已删除。认引用的规则和界面都在 Web（`kb/docs/web/workbench.md`「审阅页」），Server 不读 plan 的文字。

**交这一版的会话删掉了**（版本的 `sessionId`、`requestId` 为 null）：存草稿照常；发送返回 409 `plan_source_removed`；执行时没有交它的会话可停，执行会话接在主会话后面（`previousSessionId` 是主会话，设备默认是主会话的），主会话在工作返回 `main_session_busy`，空闲就先停掉它；Issue 一条会话都没有时返回 409 `issue_not_startable`。第一条消息不带会话记录那一句。

```ts
interface Annotation {
  id: string;        // Web 生成，这一版里不重复
  quote: string;     // 选中的文字，页面上显示的原样
  start: number;     // 在可标注文本里的字符偏移，Server 不检查它和 plan 的对应
  end: number;       // end > start
  comment: string;   // 用户的评论
  createdAt: string; // ISO 8601
  updatedAt: string;
}

interface Review {
  annotations: Annotation[];
  comment?: string;  // 整体意见，不写就不要带
}
```

- **存草稿**（`PUT …/review`，请求是 `Review`）：整份替换这一版的 `annotations` 和 `comment`，推送 `issue.item.updated`。`annotations` 可以是空数组。什么都不发给 Dispatcher，Dispatcher 不在线也能存。时间线上的请求不变。
- **发送**（`POST …/revise`，请求是 `Review`）：驳回这一版的请求，理由由 Server 拼（`@vibench/prompts` 的 `composeReply`，零件在 `src/blocks/plan-review.ts`，规则写在它开头的注释里；快照 `packages/prompts/test/messages/revision.txt`），回合继续：整体意见原文在最前面，空一行，然后按 `start` 从小到大每条批注是引用块（`quote` 每行前面加 `> `）加下一行评论原文，条与条之间空一行。发的是请求里的内容，不是存着的草稿。成功后这一版的 `annotations`、`comment` 换成提交的内容，`decision` 为 `revise`，`state` 是 `revised`；时间线上的请求变为 `answered`，别的不变。claude 收到的是一条出错的工具结果（内容就是理由），这次 `ExitPlanMode` 调用记为 `done`。
- **执行**（`POST …/execute`）：相当于终端的 "Yes, clear context and bypass permissions"。请求体可省略，也可给 `{ agent?: "claude" | "codex" | "agy", model?: string, effort?: string | null }`。Agent 配置默认取执行配置（Issue 自选 → 账号执行默认 → 内置默认）；切换 Agent 必须显式选择新模型，切换 Agent 或模型不会继承旧 effort，而是重新解析目录默认值或要求选择。先在主设备上校验执行配置。全部完成后重新校验待审阅版本和规划会话（规划会话是旧会话时也再查一次主会话，见下面）。失败时保留待审阅版本、规划会话和批注，不停止进程。校验通过后，先记下 `decision` 为 `execute`、请求为 `answered`，再停掉规划会话（它变为 `ended`，`endReason` 为 `stopped`），然后给同一个 Issue 新建一条会话并启动，同时把它记到这一版的 `executionSessionId` 上。新会话保留主设备和目录，不修改 Issue 的 Agent 配置。worktree Issue 的执行会话在 Issue 的 worktree 里，带 worktree 的系统说明，见"worktree Issue 的 worktree"。新会话不是 plan mode，使用默认执行提示词时，第一条消息的开头与终端逐字相同：开头一句、空一行、这一版的 content 原文、空一行、一句指向规划会话的 claude 会话记录；之后空一行，是 Vibench 加的结尾要求（API 76，见"提示词"）（`@vibench/prompts` 的 `src/sessions/execute.ts`；逐字的样子见快照 `packages/prompts/test/messages/execute.txt`）。

  会话记录的路径取规划会话副本里设备报告的值，值为空时，省略最后一句和它前面的空行。原文的首尾空白保留（`follow-up/execute-other-device.txt`）。响应是 `{ issue, startError, version }`：`issue`、`startError` 与"启动的结果"相同，`version` 是这一版。没发出的草稿留在这一版上，不删。

  规划会话被停掉，那次 `ExitPlanMode` 调用没有结果，记为 `unfinished`；Web 由这一版的 `executed` 把它显示成「已执行」，停不掉规划会话、请求改回等待中时跟着回去（见"会话视图"里「用户处理过的请求，发起它的那次调用」）。

  `executionSessionId` 比 `decision` 晚一步：执行会话要等规划会话停掉之后才建。所以规划会话正在停的那一小段时间里，这一版是 `executed` 而 `executionSessionId` 为 null，先后推送两次 `issue.item.updated`。接口成功返回时它总是有值。

  旧会话交上的 plan 同样可以发送和执行。执行要等主会话不在工作：主会话在工作时返回 409 `main_session_busy`（「主会话正在进行，想要执行，先停止主会话」），不能带 `interrupt`；不在工作时先停掉主会话，再停掉交上 plan 的那条会话（见"会话"里的"主会话与旧会话"）。

**这一版的请求是 `detached` 时**（claude 已不在等它，见"Dispatcher 重启之后"）版本仍是 `pending`，三个写接口照常可用：

- 存草稿不变。
- 发送：批注作为一条用户消息发给 claude（经 `sessions.send` 提交，进程不在时带着批注恢复，仍是 plan mode）。消息开头是 Server 的一句说明（这是对中断前提交的那份 plan 的意见，改完再调用 `ExitPlanMode`；快照 `packages/prompts/test/messages/revision.txt`），空一行，然后是和驳回理由相同的内容。时间线上这条 `user_message` 的 `origin` 为 `plan_review`。成功后这一版同样是 `revised`，请求是 `answered`，`detached` 留着。
- 执行：会话进程在（已经恢复）就先停掉它，不在（暂停连接）就直接另起执行会话。第一条消息的会话记录路径取规划会话副本报告的路径。
- 会话正在恢复（`starting`）时，发送和执行均可能返回 409 `session_starting`，可以在恢复落定后重试。

规则，不符合时返回 400 `invalid_request`，`message` 里写明是哪一处（例如 `→ at annotations[1].comment`），几处不对时一起列出：

- `id` 不重复；`quote` 不能为空或只有空白；`start`、`end` 是非负整数，`end > start`；`comment` 不能为空或只有空白，判断规则见"约定"。
- 整体意见不写就不要带；带了就不能只有空白。
- 每条 `comment`、整体意见各不超过 8192 个字符；拼出来的驳回理由不超过 64 KiB（UTF-8）。Claude Code 对驳回理由有没有上限没有测过，这只是先挡住。
- 发送时至少要有一条批注或者整体意见；草稿可以什么都没有。
- 通过的内容原样保存、原样发送，不裁剪首尾空白。

结果：

| 情况 | 响应 | 版本和请求 |
|---|---|---|
| Issue、item、版本不存在，item 不属于这个 Issue，版本号不是正整数 | 404 `not_found` | — |
| 这一版不在等待（已发回、已执行、已作废、`closed`），或者正在发送、正在执行 | 409 `version_not_pending` | 不变。同时发送两次、或者发送和执行同时，只有先到的一次发出去 |
| 会话的进程不在了 | 能恢复的会话可带着批注恢复；不能恢复时发送返回 409 `session_not_running`。执行可以直接另起执行会话。 | 拒绝发送时仍是 `pending` |
| Dispatcher 不在线、超时、答复出错（发送） | 503 `dispatcher_offline`、504 `command_timeout`、502 等 | 仍是 `pending`，草稿还在（是存着的那一份，不是这次提交的），可以再发 |
| Dispatcher 那边已经没有这个请求（发送） | 409 `request_not_found` | 设备仍能恢复源会话时，批注改为消息发送 |
| 交这一版的会话已删除（发送） | 409 `plan_source_removed` | 仍是 `pending`，可以执行 |
| 交这一版的会话已删除，Issue 也没有会话了（执行） | 409 `issue_not_startable` | 仍是 `pending` |
| 批注作为消息发出（detached 的 plan、Codex 的 plan），同一会话里权限决定正在提交 | 409 `answer_submitting` | 仍是 `pending`，草稿不动，权限决定有了结果之后可以再发 |
| 批注要带着恢复发出，恢复前检查 Agent 没得到答复，又没有上次的回答（发送） | 503 `agent_check_unanswered`（API 51，KI-122） | 仍是 `pending`，什么都没发，可以再发 |
| 执行配置预检失败 | 返回原错误码及诊断 | 仍是 `pending`，规划会话未停止，Issue 默认值和草稿不动 |
| 非主设备的执行请求或旧会话 | 409 `issue_device_locked` | 仍是 `pending`，规划会话未停止 |
| worktree Issue 的目录不在了（发送、执行） | 409 `worktree_missing` | 仍是 `pending`，规划会话未停止 |
| 执行配置预检期间规划会话恢复 | 预检完成后重新校验版本和会话；仍在恢复时返回 `409 session_starting`，已恢复时先停止规划进程再启动执行会话 | 拒绝执行时仍是 `pending`，可以稍后重试 |
| 停不掉规划会话（执行） | 停止失败的原因（504、502 等） | 请求改回 `pending`，`decision`、`decidedAt`、`executionSessionId` 改回 null，草稿不动；不启动新会话 |
| Dispatcher 说规划会话已经不在了（执行） | 照常 | 当作已经停了，照常启动新会话 |
| 新会话启动失败（执行） | 200，`startError` 不为 null | 仍是 `executed`。新会话 `failed`、Issue `error`，可以重试（重试的是新会话，见"会话"）；规划会话不会回去 |

检查的顺序：对象是否存在 → 是否还在等待 → 提交的内容 → 会话和 Dispatcher 是否在。所以对一版已经作废的 plan，不管提交什么都是 409。提问的回答接口仍用 `request_not_pending`。

执行期间 Issue 一直是 `running`。

#### 删除 plan

plan 走偏了想重来时可以删掉，两种删法（kb/plans/2026-11-11-plan-as-issue-data.md、kb/plans/2026-11-24-delete-plan-version-and-artifact-batch.md）。都不向 Dispatcher 发命令；Issue 已结束返回 409 `issue_ended`。

**删除整份**：`DELETE /api/issues/:issueId/items/:itemId`，成功返回 `200 { issue }`。

- item 不存在或不属于这个 Issue：404 `not_found`；不是 plan：422 `invalid_request`「只能删除 plan」。
- 有会话的进程还在等其中一版的回复（原生、没 detached、会话活着）：409 `plan_busy`「有会话还在等这一版 plan 的回复，先打断它」；其中一版正在发回或执行：409 `plan_busy`「正在发回或执行其中一版，等它结束再删除」。都什么也不改。
- 删掉全部版本和 item。时间线上指向它们的请求 `issueItemVersionId` 置空（Web 不再给它们出卡片），还在等的改成 `cancelled`；plan 的 `plan_version`、`plan_executed` 活动删掉，记一条 `plan_deleted { itemId, versions }`；关注是 `plan` 时清除，搁置的原因是 plan 时去掉搁置；`verificationPlanVersionId` 指向它们的旧会话置空。执行过某一版的会话不动，它的第一条消息里有那一版的全文。之后再交的 plan 是新的 item，从 V1 开始。
- 推送：先 `issue.item.deleted { issueId, itemId }`，再是请求条目、活动和 `issue.updated`。实现在 `domain/issue-sessions/plan-removal.ts`。

**只删一版**（API 77）：`DELETE /api/issues/:issueId/items/:itemId/versions/:version`，成功返回 `200 { issue, deleted }`，`deleted` 是 `ItemRemoval { itemIds, versionIds }`（`packages/http/src/items.ts`）：`versionIds` 是删掉的、所在 item 还在的版本，`itemIds` 是整个删掉的 item。地址的解析同发回、执行。

- item 或版本不存在、不属于这个 Issue：404 `not_found`；不是 plan：422 `invalid_request`「只能删除 plan」。
- 只看这一版：它的原生请求还在等、会话活着，409 `plan_busy`「有会话还在等这一版 plan 的回复，先打断它」；它正在发回或执行，409 `plan_busy`「正在发回或执行这一版，等它结束再删除」。别的版本在等不妨碍删这一版。都什么也不改。
- 这是最后一版：照"删除整份"处理，`deleted` 是 `{ itemIds: [plan item], versionIds: [] }`，推送同上。不会留下没有版本的 plan item。
- 否则只删这一版，其余版本和它们的号不变：它的请求 `issueItemVersionId` 置空，还在等的改成 `cancelled`；`data.versionId` 是它的 `plan_version`、`plan_executed` 删掉，`attentionActivityId` 指向它们的置空；作废之后主会话不再等 plan（`domain/waiting.ts` 的 `waitingForSessions`）时，关注是 `plan` 的清除、搁置原因是 plan 的去掉搁置；`verificationPlanVersionId` 指向它的置空；删掉版本行，推后 item 的 `updatedAt`，`lastVersion` 不动；记一条 `plan_version_deleted { itemId, versionId, version }`。已执行的一版也能单删，执行会话不动。
- 推送顺序：`issue.item.versions.deleted { issueId, versionIds }`、plan item 的 `issue.item.updated`、请求条目、会话、活动、`issue.updated`。

`plan_deleted`、`plan_version_deleted` 是用户操作的记录，之后再删整份 plan 或删某条会话都不跟着删，删光会话、Issue 回到草稿时一起清掉；快照里的 id 不随删除改写（`domain/removal-references.ts`）。

## 接力与 Agent 验证

普通会话只工作、写报告并结束回合。主会话是 coding、非 plan mode、来源为 start/execute/manual/review/verification（以及带 toMergeAt 标记的 merge），正常结束且空闲、没有后台任务及待回答请求，并且这段工作有工具调用时，Server 标记 report.status=reporting 并启动 Reporter。这段工作通常就是这一回合；前面有结束时后台任务还在跑、没有结算的回合时连它们一起算（范围见下面 Reporter 上下文）。无工具调用的直接出 turn_end，不进整理中；Claude 和 Codex 都按持久化的 tool_call 判断，已经结算的回合的工具不算。首回合无工具不会补标题，等后续有工具的回合再补。等待提问/plan、没有待合并标记的中途合并保持原关注规则。

做事会话（start、execute、manual）的 Reporter 启动前，Server 核验命令行文件后向会话所在设备发送 `repo.changes`。时间从本回合首条记录的 createdAt 向下取整到秒，到末条 turn_end 的 createdAt 向上取整到秒。最多列 30 个提交、每个提交及未提交改动各 40 个文件，附省略数量。查询失败或等待超过 10 秒时，把原因写进说明；按原规则再次确认这次回报仍有效后启动。

Reporter 首次失败自动重试一次：超时、未交回报、错误结束、启动失败、Dispatcher 重启/断线、Claude 暂停均适用。离线或保护未解除时保持整理中，重连或保护恢复后再启动；shutdown 等下一次 hello，避免向正在退出的 Dispatcher 启动。缺失 CLI 地址或 `fs.stat` 回 `path_not_found`（设备上没有命令行文件）直接失败，不重试。设备上的 Claude 没登录或没装（订阅方式）同样直接失败，`report.error` 写明原因和怎么办：Reporter 只能用 Claude（#127）。重试期间不发失败关注或推送；重试仍失败才置 failed 并发一次 turn_end，成功则按正常回报处理。新输入、会话被接替、Issue 结束会取消等待中的重试。手动重新回报开启一次新尝试，也有一次自动重试额度。

重试预算沿用持久化的 reportError：reporting 且有 error 表示已记录首次失败；等待时 reporterSessionId 为 null，重试启动后指向新 side 会话。成功应用清 error，最终失败保存最后一次原因；Server 重启不重置额度。有当前回合回报状态的空闲主会话被 Claude 保护中断时保留暂停连接；整理中不提前发 resume_needed，最终失败后仍可手动重新回报；保护解除只重跑 Reporter，不恢复做事会话。

Reporter 预检 Claude 保护状态、设备连接、模型和 CLI 文件，在独立受限会话中用 `/agent/v1/reports` 回报事实。HTTP 成功只是暂存；Reporter 正常结束后应用最后一次成功交上的回报。错误、停止、超时（300 秒）或没交就结束按上面的单次重试规则处理；最终失败写 report.status=failed、error 原因，在主会话仍有效空闲时出 turn_end。新输入（包括发送失败后已留下的 user_message）、接替、Issue 结束与删除取消旧回报，迟到结果不会创建提交或关注。

### Reporter 对合并会话的回报

带待合并标记的 merge 主会话适用 Reporter，也支持空闲时重新回报。提示词中的 sessionKind 是 merge session；结论记合并会话声称的结果、rebase 冲突及文件、重新验证的范围。Reporter 不执行工作，也不决定是否已并入；需要背景时用 CLI 的 `submission verification [--number N]` 读取报告与证据，并检查 invalidatedAt。

只有解决冲突后验证行为才交 `--verification done --verdict pass|fail|needs_user`，附报告或证据；只跑仓库检查交 `--verification none`，不交 development。交上的报告和证据同样形成一次验证提交。回报生效时不运行普通接力决策，不自动开 Review / 验证，也不先发 turn_end；提交后由合并结算查 git，按「合并」一节决定。无工具调用或等待回答的回合不启动 Reporter。

### 下一步与一轮开发

由 report-decision.ts 决定，Dispatcher 不做业务判断。Code Review 缺少报告时优先报 review_missing，其余验证 done 的结论优先：pass / needs_user 使 Issue 进入 pending_acceptance 和 in_review，分别出 verification_passed / verification_needs_user；fail 保持 running/in_progress，出 verification_failed。needs_user 必须至少一条 confirmItems。仅有截图也算已做验证，报告可以为空。

开发完成且没有验证结论时，按当前 autoReview 和 verificationMode 选择 Review、验证或 development_done。一轮从最近的 start/execute/manual 开始，首条消息 origin 为 review/verification 才算自动开过，各最多一次；Review 缺报告为 review_missing，验证未给结论为 verification_missing。unfinished/none 普通回报出 turn_end。不验证（off）只影响自动启动，已有自我验证结论仍生效。

后续工作持久化在 applied 回报的 followUp/followUpAt。预检后再次核对主会话、输入边界与当前设置，再停止原会话、事务认领并创建新会话，重复调用不重复创建。Server 重启恢复未认领任务；新会话启动失败保留正常失败状态供重试。配置变化只影响之后的新会话。

### 后续会话的配置与文字

`GET /api/follow-up-agent-settings` 返回 `{ settings: { execute: AgentSelection | null, review: AgentSelection | null, verification: AgentSelection | null, merge: AgentSelection | null } }`；`PUT` 接收 `{ kind: 'execute' | 'review' | 'verification' | 'merge', selection: AgentSelection | null }`，null 清除该环节账号默认值。选择顺序为 Issue 覆盖 → 账号默认 → 执行配置；快照固定在创建时。与原会话在同一设备、目录运行，包括子设备。

首条消息由 review/verification 提示词渲染，origin 为相应来源，previousSessionId 指向前一会话。名字在认领建会话的事务里按"自动 Name"起，和手动开的同类会话一起编号（`verification`、`verification-1`…；Code Review 同样，API 74）。Review 写 Markdown 审查报告；验证以用户确认的行为和范围逐项检查，操作步骤不是验证目标，不能验证的列为待你确认。两者都不调用旧写命令，直接结束回合，由 Reporter 交结论与证据。普通系统说明仍只有背景和读取命令。

### 用户处理与历史

用户 accept 时，worktree 若尚未进入 To Merge 且仍有待合并工作，先进入 pending_merge；其余按结束规则进入 done，cancel 为 cancelled。不要求 Agent 已给 pass。To Merge 合并回报生效后，Server 根据新鲜 git 观测与验证结论决定自动完成或继续待合并，见「合并」一节。用户继续发消息清关注并回 running；返工按用户原文新建会话。历史验证方案、提交和旧 source=summary 仍可读取，新的流程不再创建验证方案登记、followUpRequest 或自我验证提示词。旧七个写接口统一 410，详见「Agent 命令行」。


## 提示词

提示词页的默认 Agent 经 `GET /api/follow-up-agent-settings` 读取 `{ settings: { execute, review, verification, merge } }`，每项为完整 `{ agent, model, effort }` 或 null。`PUT /api/follow-up-agent-settings` 接受 `{ kind: 'execute' | 'review' | 'verification' | 'merge', selection }`；selection 为 null 则删除该默认。Issue 三项全 null 时跟随它，否则使用 Issue 覆盖；没有账号默认时回退执行配置；执行自身没有账号默认时取内置值。合并默认仅决定之后的合并预览／新会话，不改变旧会话快照。

Reporter 上下文的 `turnMessages`、`lastReplies`、`recentTools` 都限定到最近完成的这段工作：最近一条 `turn_end` 之前、往前第一条不带 `backgroundPending` 的 `turn_end` 之后（没有就从会话开头算），和上面判断有没有工具调用是同一个范围（`domain/queries.ts` 的 `turnBounds`）。回合正常结束（`completed`）时还有后台任务在跑，它的 `turn_end` 条目 data 带 `backgroundPending: true`：这个回合的工作还没结算，Claude 等任务完成后自己接着做的回合回报时把它一起算进去。任务没了、10 秒的空闲复查之后这个回合自己结算了（启动 Reporter 或出 turn_end），去掉这个标记，之后的回合从它之后算起。2026-11-12 之前的条目没有标记，每个回合单算。回复最多三条、工具最多四十次，截断工具调用时在开头给出总数和按用户消息序号定位本回合的 CLI 命令，要求判没有开发之前读完。默认提示词只按本回合事实判断开发和验证，无开发动作的回合回报 `development=none`（有工具但只读或执行简单命令仍可能属于此类）；交回报必须用完整 CLI 路径直接运行单条命令，文件路径写全。

账号共用提示词包括 planning、design、execute、merge、rebase、session_note、rework、reporter、review、verification；界面按用途分组。默认内容的唯一来源是 `@vibench/prompts` 中相应 *_PROMPT_DEFAULT 常量（提示词页按 `CATALOG` 列出）；自我验证和 summary_locator 已移除。用户内容原样保存，恢复默认删除覆盖行。Reporter 模型设置见「会话的总结」。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/prompts` | — | `PromptList { prompts: PromptView[] }` |
| `PUT /api/prompts/:key` | `SavePromptInput { content }`，strict | `{ prompt: PromptView }` |
| `DELETE /api/prompts/:key` | — | `{ prompt: PromptView }`，回到默认值；没改过也是 200 |
| `POST /api/prompts/:key/preview` | `PromptPreviewInput { content, issueId? }`，strict | `PromptPreview { text }` |

```ts
interface PromptView {
  key: 'planning' | 'design' | 'execute' | 'merge' | 'rebase' | 'session_note' | 'rework' | 'reporter' | 'review' | 'verification';  // 要容忍不认识的值
  title: string;              // 合并、Rebase、会话说明、返工、Reporter、Code Review、验证
  purpose: string;            // 什么时候使用
  content: string;            // 现在用的内容：用户保存的，或者默认值
  defaultContent: string;
  customized: boolean;        // 用户保存过自己的版本
  updatedAt: string | null;   // 用户最后一次保存的时间；用默认值时为 null
  variables: { name: string; description: string }[];
}
```

- 变量写成 `{{name}}`，括号里可以有空格（`{{ target }}`）。名字由字母、数字和下划线组成，不以数字开头；别的花括号（`{{.Name}}`、`{{}}`、`{{ two words }}`）是普通文字，原样保留。
- 渲染只替换一遍：代入的值不再被替换，Issue 描述里写的 `{{branch}}` 原样出现。一般变量为空时渲染为空字符串；Reporter、Code Review 和验证提示词中的额外验收要求为空时为 `None.`；Reporter 和验证的 plan 版本号为空时也为 `None.`。
- 保存和预览做同样的检查：内容为空或只有空白返回 400 `invalid_request`；用了不存在的变量返回 400 `invalid_request`，`message` 列出每一个，例如 `提示词里有不存在的变量：{{targetBranch}}、{{nope}}`。不存在的 `key` 返回 404 `not_found`。
- 预览不保存。不带 `issueId` 时用示例值；带了就用这个 Issue 的值，Issue 不存在 404。合并、Rebase 提示词的取法和合并预览、Rebase 预览相同，没有 worktree 409 `no_worktree`；会话说明按这个 Issue 现在新开一条会话时的取值（在主会话所在的设备上，前面是它现有的全部会话），name 和 title 用示例值 `rework`、`修正登录失败时的返回码`；返工的取法和渲染会话模板相同（见下面"会话模板"），还没启动过的 Issue 也可以；Reporter 按这个 Issue 的主会话取值，没有主会话时 `cwd` 是项目目录、`sessionTitle` 为空、另外两个是没有时的写法；验证按这个 Issue 的主会话现在触发验证时的取值，没有主会话时申请会话的四个变量和 `workdir` 为空。

规划和设计使用会话模板的变量（见下），必含 `{{issueDescription}}`；执行必含 `{{plan}}`。设计另有 `{{pageFormat}}`（页面怎么写，不是必填）：值由 Server 按这条会话带不带设计 skill 代入，提示词页改不了；示例值是带 skill 的一句，选了 Issue 时按它的 Agent 和 `designSkills`。设计提示词用于所有设计初始会话的首条消息，带不带设计 skill、用哪个 Agent 都一样；也是新建会话「设计」模板的草稿（见"会话模板"）。保存和预览缺必填变量返回 400 `invalid_request`，例如「提示词里必须有 {{issueDescription}}」。规划提示词用于关闭 plan mode 的初始规划首条消息和手动规划模板的草稿；开启 plan mode 时仍发用户原文。手动新会话发送请求里的最终文本，Server 不二次渲染，也不加 origin。

执行变量为 `plan`、`planTranscriptNote`、`planTranscript`、`issueId`、`issueNumber`、`issueTitle`。默认内容在 `@vibench/prompts` 的 `src/defaults/execute.ts`：有规划记录路径时，planTranscriptNote 包含两个换行、固定的记录说明和路径；无路径时为空。之后是一个空行和固定的一段，要 Agent 结束时在最后一条回复里交代跑了什么检查、结果如何，没验证什么，工作在哪个提交（或者没提交）；有没有记录路径都带（API 76）。编辑器预览选了 Issue 时用最新 plan 及其来源会话的记录路径。实际执行用用户选择的那一版，首条消息标 `origin: 'execute'`。

合并提示词的变量：

| 变量 | 值 |
|---|---|
| `issueId` | Issue 的 ID |
| `issueNumber` | Issue 的项目内序号 |
| `phase` | `merge` |
| `issueTitle`、`issueDescription`、`extraRequirements` | Issue 的标题、描述、额外验收要求，原样；没有额外验收要求时为空 |
| `branch`、`target` | 任务分支、目标分支 |
| `workdir` | Issue 的工作目录，即 worktree 的路径 |
| `projectPath` | 项目目录 |
| `previousTranscript` | 当前会话（合并会话接替的那条）的记录路径，没有时为空 |

Rebase 提示词（`rebase`）的变量和合并的完全相同，只是 `phase` 是 `rebase`、`previousTranscript` 是 rebase 会话接替的那条的记录路径（`domain/prompt-inputs.ts` 的 `rebaseInput`，和 `mergeInput` 共用取值）。默认内容在 `@vibench/prompts` 的 `src/defaults/rebase.ts`：待在 worktree 里，先提交未提交的改动，`git rebase {{target}}`，有冲突时按原需求解决、只验证冲突涉及的部分，不合并、不强推、不删分支，最后汇报新的基点；之后在 worktree 里接着做。

会话说明的变量（取法见"会话"里的"会话说明"）：

| 变量 | 值 |
|---|---|
| `issueId`、`issueNumber`、`issueTitle` | Issue 的 ID、项目内序号、标题 |
| `projectName` | Issue 所在项目的名字 |
| `sessionIndex` | 这条会话是 Issue 的第几条会话，从 1 开始 |
| `sessionName` | 这条会话的 name |
| `sessionTitle` | 这条会话的 title；没有时按"标题回退"：Goal 的前 100 个字符（一行），再没有是第一条消息的第一个非空行 |
| `previousSessions` | 前面的每条会话一行：`session #序号 name — title — 记录文件的路径`；第一条会话时写明前面没有会话 |
| `issueMaterials` | 会话创建时 Issue 的材料树（附件、plan 各版、各批产物、各次验证和 Code Review，末层只写数量）；没有材料时是一行说明。预览选了 Issue 时是它现在的材料，不选是示例树 |
| `cliUsage` | `vibench` 命令行的用法：这条会话能用时是它在设备上的绝对路径、点名命令的用法和查阅其他命令的入口，不能用时是一句说明（见"Agent 命令行"）。不带 `issueId` 预览时是示例路径 `/Users/me/.vibench/bin/vibench` 的用法；带了就看主会话所在的设备能不能用 |

Reporter 的变量（取被回报会话，`domain/prompt-inputs.ts` 的 `reporterInput`）：

| 变量 | 值 |
|---|---|
| `cwd` | 会话的工作目录，总结文件的路径相对于它 |
| `sessionTitle` | 会话的 title；没有时按"标题回退"取 Goal 或第一条消息（同会话说明的 `sessionTitle`） |
| `sessionGoal` | 会话的 Goal 原文；没有时是 `None.`。默认内容在 `Session:` 那行之后写 `Session goal: {{sessionGoal}}`，并要求有 Goal 时依据它写 `--session-title`：抓住用户要做的，比 Goal 更短更清楚（API 74） |
| `hasSessionTitle` | 会话已有 title 时为 `true`，没有时为 `false`；不看 Goal 和首条消息的回退值 |
| `lastReplies` | 最后 3 段 `assistant_text`，旧的在前，每段写成 `<reply>`、正文、`</reply>` 三行，段与段之间换行；一段超过 4000 个字符时只留最后 4000 个，前面加 `…`（文件名通常在回复的结尾）。没有回复时是 `(no replies)` |
| `recentTools` | 最近 40 个工具调用，旧的在前，每个一行：工具名、空格、时间线上的那行摘要（没有摘要就只有工具名）。超过 40 次时附总数及读全本回合的命令；没有时是 `(no tool calls)` |
| `turnChanges` | 做事会话的回合时间范围、git 提交与文件、未提交改动和归属判断规则，查询失败时给原因；Code Review、验证、合并会话为空 |

Reporter 另有 issueId/issueNumber/issueTitle/issueDescription/extraRequirements/planVersion、sessionKind/sessionName/transcriptPath、firstMessage、turnMessages、cli、reportUsage。turnMessages 是刚结束回合中的用户消息原文；firstMessage 是首条原文。reportUsage 按来源限制 development/review-report；命令后接一段说明，由用途补充和交 plan 规则拼成：能交 plan 的会话（初始会话或新建会话，没开 plan mode）增加 `--plan` 和同一条交 plan 规则（`packages/prompts/src/blocks/report-usage.ts` 的 `PLAN_RULE`），不分用途；设计会话在规则前接交设计稿的一句（`DESIGN_FILES`），能交 plan 的规划会话接「plan 是首条消息让写的那个文件」（`PLANNING_PLAN_FILE`）。规则的六项和各部分什么时候出现见 `kb/docs/agent-messages.md`「命令拒绝时的说明」。回报命令还包含 `[--name <path>=<name>]...`。末尾提醒 Reporter 只有需要正文没点名的读命令时，才用 `<cli> skill` 查用法或 `<cli> --help` 查全部命令和选项。

默认 Reporter 提示词要求只整理事实、不判断证据正确性、不执行验证；区分开发、验证、产物与总结，用报告和关键截图回报，不把所有证据目录文件上传。它以 CLI report 提交，不以 JSON 回答作为回报；按 `hasSessionTitle` 判断：为 `false` 时，即使没有总结文件，也必须用 `--session-title` 补一句描述会话所做工作的标题，最多 80 个字符，语言与会话回复一致；为 `true` 时省略此参数，保留已有标题。正文见 REPORTER_PROMPT_DEFAULT。

默认合并提示词（英文）让 Agent 待在 worktree 里，不 `cd` 进项目目录，对项目目录的命令一律写成 `git -C "<项目目录>" …`；然后：提交剩下的改动；`git rebase <target>`，冲突按两边的意图解决，拿不准就提问；有冲突时先用 `vibench issue`、`vibench plan`、`vibench submission verification` 了解原需求和有效的验证，只验证冲突涉及的功能并保存报告和关键截图；纯文档、锁文件、生成文件冲突不影响行为时可说明理由跳过；无冲突不重验。按仓库说明跑检查；检查或验证失败就停下，不合并，只剩真人确认项时可以合并并列明这些项；确认项目目录在目标分支上（`symbolic-ref`），目标分支在 rebase 之后没动（`git -C "<worktree>" merge-base --is-ancestor <target> <branch>`，不依赖当前目录），然后 `git -C "<项目目录>" merge --no-ff --no-edit <branch>`；项目目录不在目标分支上、或未提交的改动挡住合并时停下来问用户，不暂存、不提交、不丢弃这些改动；除了合并不改项目目录，不强推，不删分支，不碰其他 worktree，不删自己所在的 worktree；最后汇报。合并之后用户在这条会话里接着要的改动，回到 worktree 里做、提交到任务分支，不在项目目录或目标分支上提交，下一次合并再带进目标分支。逐字的样子见 `apps/server/test/fixtures/worktree/merge-prompt.txt`。

Code Review 提示词变量包括 `issueNumber`、`issueId`、`issueTitle`、`issueDescription`、`extraRequirements`、`requesterName`、`requesterTitle`、`requesterTranscript`、`requesterSummary`、`workdir`、`baseCommit`、`reviewNumber`。`reviewNumber` 是这个 Issue 已有 review 来源会话数加 1；`baseCommit` 在 worktree Issue 上取建 worktree 的提交，主分支 Issue 为空。默认提示词要求阅读需求、plan、申请会话记录与总结，审查改动，只修有把握的问题并测试提交，再写 Markdown 报告，说明发现、已修和未修项，直接结束回合供 Reporter 整理。主分支的范围从申请记录和 git log 判断。审查范围包括改动的行为有没有一条「没有这次改动就会失败」的测试，报告先说有没有；每条发现标 must fix、minor 或 pre-existing，pre-existing 是这次改动之前就有的问题，只报告、不修、不算在这次改动头上（API 76）。分级只在报告正文里，回报和卡片的结构不变。

验证的变量（取触发验证的那条会话的，`domain/prompt-inputs.ts` 的 `verificationInput`）：

| 变量 | 值 |
|---|---|
| `issueId`、`issueNumber`、`issueTitle`、`issueDescription`、`extraRequirements` | Issue 的 ID、项目内序号、标题、描述、额外验收要求，原样 |
| `planVersion` | 最新一版 plan 的版本号（如 `version 2`），没有时为 `None.` |
| `requesterName` | 触发验证的那条会话的 name |
| `requesterTitle` | 它的 title；没有时按"标题回退"取 Goal 或第一条消息的首个非空行（同会话说明的 `sessionTitle`） |
| `requesterTranscript` | 它的记录文件路径；还没有记录时为空 |
| `requesterSummary` | 它的总结文件：工作目录加上总结的 `path`。尚未找到时为 not found yet. 或附 CLI 读取提示。requesterReport 另提供最近一次已生效回报结论 |
| `workdir` | 它的工作目录，验证会话也在这里运行 |
| `verificationNumber` | 这是 Issue 的第几次验证：已经交过的验证次数加一 |

默认验证提示词按 Issue 描述、额外要求与 plan 验证范围检查用户行为；操作步骤本身不是验证目标。报告最开头写验的是哪个提交（`git rev-parse --short HEAD`）和工作目录有没有未提交的改动（API 76），然后列检查项，逐项写满足、不满足或需真人确认，以及证据和保存位置；这个 Issue 的改动里删掉、跳过、放宽的测试和测试配置的改动单独列出，各写理由站不站得住，这一列本身不改变结论（API 76）；只有全部满足才 pass，有明确不满足是 fail，无法验证的列 needs_user。只用亲自查看的证据，可复用最终代码的有效检查；不另起 Agent、不改代码（授权的范围外 known-issues 记录例外），写完直接结束回合，不调用旧上传命令。用户自定义提示词不自动覆盖。取值见 `prompt-inputs.ts`，拼法见 `@vibench/prompts` 的 `src/sessions/verification.ts`，测试见 prompts.test.ts。

### 会话模板

新建会话的弹层用模板起草第一条消息（见"会话"里的"新建会话"）：选一个模板，Server 按这个 Issue 填好变量，给出新会话默认的 name 和第一条消息的草稿，用户改过之后发出去的就是框里的文字，算作用户写的，不带 `origin`。模板分内置和用户自建：

- **内置的「规划」**：id/name 为 `planning`，内容来自规划提示词；返回 `purpose: planning`、`planMode: true`，selection 为 Issue 初始配置。表单默认 plan mode 开、空草稿，关闭时使用返回的 text 起草；用户可修改草稿和开关，发送的最终文字原样且不带 origin。模板不能改删，修改内容到提示词页。
- **内置的「设计」**（API 34）：id/name 为 `design`，排在规划后面，内容来自设计提示词；返回 `purpose: design`、`planMode: false`，selection 为 Issue 初始配置，`designSkills` 是 Issue 的设计 skill 设置，`designTexts: { skills, plain }` 是带设计 skill 和不带两份渲染结果（只有 `{{pageFormat}}` 不同），`text` 是按 selection 的 Agent 和 `designSkills` 挑的那份（Claude 且开着是 `skills`，否则 `plain`）。表单按开关和 Agent 在本地换草稿，不再请求；用户可修改草稿，发送的最终文字原样且不带 origin（初始设计会话的 `origin: design` 不变）。模板不能改删，修改内容到提示词页的「设计」。
- **内置的「返工」**：就是提示词 `rework`。id 是 `rework`，模板名「返工」，默认的会话 name 是 `rework`，都不能改。内容和其他提示词一样在 `PUT /api/prompts/rework` 修改、`DELETE /api/prompts/rework` 恢复默认、`POST /api/prompts/rework/preview` 预览。对它调用模板的修改和删除接口返回 409 `template_builtin`。
- **内置的「验证」「Code Review」**：id、默认 name 分别为 `verification`、`review`，内容和变量来自对应提示词。通过 `/api/prompts/:key` 修改、恢复和预览；模板接口不能改删，返回 409 `template_builtin`。
- **用户自己的模板**：存在 `session_templates` 表里，id 是 `stp_…`，只有自己看得到、改得了，别人的模板一律 404。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/session-templates` | — | `SessionTemplateList { templates }`：规划、设计、返工、验证、Code Review 在前，然后是自己的，按新建的顺序 |
| `POST /api/session-templates` | `SaveSessionTemplateInput { title, sessionName, content }`，strict | `201 { template: SessionTemplate }` |
| `PUT /api/session-templates/:id` | 同上，三项都要带上 | `{ template: SessionTemplate }` |
| `DELETE /api/session-templates/:id` | — | 204 |
| `POST /api/issues/:issueId/session-templates/:id/render` | 空请求或 `{}`，严格拒绝其他字段 | `RenderedTemplate { name, text, segments, variables, kind?, title?, selection?, purpose?, planMode?, designSkills?, designTexts?, designSegments? }`。`segments` 是 `text` 分成的段（模板文字和各变量代入的值，拼起来一字不差），`variables` 是这个模板的变量和说明，设计模板的 `designSegments` 是 `designTexts` 两份各自的段（API 65），给新建会话弹层的编辑器显示变量标签 |

```ts
interface SessionTemplate {
  id: string;               // 内置的是 planning / design / rework / verification / review，自己的是 stp_…
  builtin: boolean;
  title: string;            // 模板名
  sessionName: string;      // 用它新建、没填 name 的会话的基名（见"自动 Name"）
  content: string;          // 内置的是对应提示词的现行内容（用户保存的，或者默认值）
  variables: { name: string; description: string }[]; // 内置的用对应提示词的变量，自己的用返工变量
  updatedAt: string | null; // 最后一次保存的时间；内置的用默认值时为 null
}
```

- **保存的检查**：
  - `content` 原样保存，检查和提示词相同：为空或只有空白、用了不存在的变量，返回 400 `invalid_request`。
  - `title` 不能为空或只有空白，一行，最多 100 个字符；`sessionName` 的规则和新建会话的 `name` 相同：不能为空或只有空白，一行，最多 24 个字符。不合要求返回 400 `invalid_request`，`message` 写明是哪个字段。两项都原样保存。
  - 模板名在自己的模板里不能重名，五个内置标题「规划」「设计」「返工」「验证」「Code Review」也算：和别的模板一字不差时返回 409 `template_title_taken`。修改时保留自己原来的名字可以。
  - 不存在的模板（含别人的）404 `not_found`。
- **渲染**：用模板现在的内容和这个 Issue 现在的值替换一遍，规则和提示词相同（只替换一遍，值为空时代入空字符串）。`name` 是模板的 `sessionName`。不改任何数据。Issue 或模板不存在 404。返工和自己的模板不论 Issue 状态都能渲染：还没启动过的 Issue 没有主会话，相关的变量为空。验证 / Code Review 模板必须有主会话，否则返回 409 `nothing_to_check`，文字为「Issue 还没有会话，没有可以验证的工作」。渲染不新建会话、不占用验证次数。
  - 验证 / Code Review 用主会话作 requester，分别用 `verificationInput` / `reviewInput` 取值、`composeDraft` 渲染，包含它的记录、总结、工作目录和第几次（`verificationNumber` / `reviewNumber`）；总结还没找到且该设备有可用 CLI 时给出查询命令，否则为 `not found yet.`。
  - 两者额外返回 `kind`（`verification` / `review`）、`title`（「按需求和 plan 验证」/「Code Review」）和 `selection: { agent, model, effort }`。配置经 `followUpSelection` 依次取 Issue 对应覆盖、账号对应配置、执行配置；历史配置模型未知时返回空串，供表单保持未选择状态，不补造默认模型；渲染不预检，提交新建时才预检。返工和自建模板只返回 `name`、`text`。
- **编辑时的预览**：自己的模板变量和检查都和返工相同，编辑自己的模板时，未保存的内容用 `POST /api/prompts/rework/preview { content, issueId? }` 预览，结果和保存后渲染的相同。
- **生效时机**：渲染时取模板当时的内容。已经新建的会话不受之后的修改影响，它们的第一条消息是当时发出的原文。

返工和用户自建模板的变量（`domain/prompt-inputs.ts` 的 `templateFacts`）：

| 变量 | 值 |
|---|---|
| `issueId`、`issueNumber`、`issueTitle`、`issueDescription`、`extraRequirements` | Issue 的 ID、项目内序号、标题、描述、额外验收要求，原样；没有额外验收要求时为空 |
| `planVersion` | Issue 的 plan 最新一版（版本号最大的，不论状态），值如 `version 2`；没有 plan 时为空 |
| `mainSessionName` | 主会话的 name，也就是新会话将要接替的那条；没有主会话时为空 |
| `mainSessionTitle` | 主会话的 title；没有 title 时取法和会话说明的 `sessionTitle` 相同（Goal 的前 100 个字符，再没有是第一条消息的第一个非空行） |
| `mainTranscript` | 主会话的记录文件路径；还没有记录时为空 |
| `workdir` | 主会话的工作目录，新会话也在这里运行：主分支 Issue 是项目目录，worktree Issue 是 worktree 的路径；没有主会话时为空 |
| `projectPath` | 项目目录 |
| `lastVerificationReport` | 最近一次 Agent 验证交上的报告原文（`number` 最大的那次的报告文件；没交报告时是它的结论），不论通过没有；还没有验证交过结论时为空 |
| `reworkNumber` | 这是 Issue 的第几次返工：Issue 里用返工模板开的会话数加一（正要开的这一条），从 1 开始；按会话记的 `templateId` 认（和"自动 Name"的编号同一个判断），API 74 之前没记模板的会话不计。还没保存的 Issue 是 1（API 76） |

默认的返工内容（英文）：告诉 Agent 这个 Issue 的工作还没达到要求，这是第几次返工（`{{reworkNumber}}`，API 76）；消息末尾有 `Goal:` 段时它定下这条会话的范围（五个内置模板共用的一句，`GOAL_SCOPE`）；先读上一条会话的记录（name、title、路径）和 plan 文件，再读消息末尾的 Goal 和下面附的最近一次验证的报告；Goal 没点明问题时，自己从最近一次验证（`vibench submission verification`：结论、说明、待确认项、报告和证据）和上一条会话的 Reporter 结论（`vibench session <n>`）判断要改什么；先复现每个问题、找到原因再改，能用测试表现的先写失败的测试；第三次返工起先写出前几次各改了什么、为什么问题还在，找到它们漏掉的原因才继续，否则不再试修，报告卡在哪、要用户决定什么（这段每次都在，Agent 按次数判断，API 76）；在 `workdir` 里修正；对照 Issue 的描述、plan 和额外验收要求检查整体结果（额外验收要求原样跟在后面）；最后汇报怎么复现的、原因、改动和怎么检查的。然后是 `The report of the latest verification, if there is one:` 和 `{{lastVerificationReport}}`，正文到此为止（API 74 起去掉了最后的 `Problems:` 行）；这次要修的问题写在 Web 接在末尾的 `Goal:` 段里，不经新的接口。逐字的内容见 `REWORK_PROMPT_DEFAULT`。

实现在 `apps/server/src/domain/session-templates.ts`（`SessionTemplateService`）。

## Agent 命令行

会话里的 Agent 用命令行工具 `vibench`（`apps/cli`）读同一项目里按序号指定的任意 Issue：描述、额外验收要求、plan 的每一版和批注、前面的会话、验证和 Code Review 记录、产物与动态。它直接调用 Server 的 `/agent/v1`，不经过 Dispatcher，也不用登录 cookie。做事会话可给同项目任意 Issue 写评论（`vibench comment`），还可通过 `/api` 在本项目建草稿（见「命令行客户端」）；当前 Reporter 可通过 `POST /agent/v1/reports` 暂存回报。已停用的写接口返回 410。文本用 `Issue #12 (iss_…): 标题`、`Session #n` 区分两种序号；读会话或 plan 的文本前也打印所属 Issue，JSON 原样。shell 中序号写 `12`，带 `#` 时要引用。旧会话的说明和用户保存的提示词不改写；新默认说明包含 `issue #N`。命令的规则见 `apps/cli/AGENTS.md`，输出和实现细节见 [命令行实现说明](cli-internals.md)，产品规则见 `kb/plans/2026-10-23-session-naming-and-acceptance/agent-cli-and-summary.md`。

### 客户端身份

未带 `X-Vibench-Session` 时，直连的命令行客户端可带 `Authorization: Bearer <token>` 和 `X-Vibench-Project: <项目 id>` 读取该项目。缺项目头或缺 Issue 序号返回 400 `invalid_request`，项目不存在返回 404 `not_found`。带会话头时始终验证该会话自己的凭据。两种身份的响应都带 `X-Vibench-Cli-Version`（Server 能确定版本时）。

客户端用 `GET /agent/v1/issues` 列出项目的 Issue，用 `/agent/v1/issues/:number` 下的读取接口查详情；Issue 和会话的 `current` 都是 false。会话和客户端读取的 Issue 列表都带 `attention`（关注原因或 null）和 `updatedAt`。客户端的 plan 总是返回 `downloadPath: null`，会话按调用设备计算下载位置。附件和提交文件仍投递到主机上在线的 Dispatcher，返回的路径在主机上；离线时路径为 null，附件的 `error` 或提交文件的 `unavailable` 说明原因。`write` 和 `start` 客户端可 POST `/agent/v1/issues/:number/comments`，用同一个项目头指定项目。只读客户端写评论、任何客户端交回报均返回 403 `client_not_allowed`。

### 会话的环境变量

Server 在打开会话时按设备能否使用命令行决定 `launch.cliEnv`。Issue 会话和 Coordinator 的 Worker 用同一条件，Coordinator 主会话不带。开启时，Server 经 `sessions.open` 把凭据交给设备。设备每次启动 Agent 进程都按这条会话保存的设置和凭据生成以下三个环境变量。升级前开的 Worker 恢复原会话仍没有这三个变量，另开 Worker 或换新会话才会重新判断。

| 变量 | 值 |
|---|---|
| `VIBENCH_URL` | Server 的地址，见下 |
| `VIBENCH_SESSION` | 会话 ID |
| `VIBENCH_SESSION_AUTH` | 这条会话的凭据：`base64url(HMAC-SHA256(Agent 密钥, 'vibench-cli:' + 会话 ID))` |

- **凭据由 Server 推出**。Agent 密钥是 `VIBENCH_AGENT_KEY`（安装版，`config.toml` 的 `secrets.agent_key`），没设时用 `VIBENCH_DISPATCHER_SECRET`（dev、`pnpm stack`、e2e、live worktree），两个都没有 Server 不启动。凭据不过期，换了密钥之后旧凭据失效。从 `live.env` 导入时 `secrets.agent_key` 沿用旧的共享密钥，进行中的会话凭据不变。
- **权限按会话归属区分**。Server 核对凭据后先查 `sessions`。Issue 会话可读所属项目的任意 Issue，做事会话可给其中任意 Issue 写评论，并经主机入口建本项目草稿。Reporter 只给所属 Issue 交回报。查不到 Issue 会话再按 `crd_worker_sessions` 找所属 Coordinator 和 Worker。Worker 凭据不授予任何 Issue 权限，主会话的登记不能用于命令行认证。
- **名字里没有 KEY、SECRET、TOKEN**：用户的 Codex 配置启用 `shell_environment_policy` 的默认过滤时，带这些词的变量会被滤掉。
- **地址按设备怎么连进来决定**，在 WebSocket 连接建立时记下（`http/loopback.ts` 的 `fromThisMachine`），在握手中把适合该设备的 Server 地址传给设备：
  - 设备的 Dispatcher 在 Server 这台机器上：`http://127.0.0.1:<Server 监听的端口>`。本机访问自己的 tailnet 地址会超时，所以主设备不用公开地址。
  - 其他设备：`VIBENCH_PUBLIC_URL`，去掉结尾的 `/`。没有配置公开地址时不带 `env`，会话说明写明这条会话不能用命令行。
  - "在这台机器上"要三条都成立：连接来自回环地址；升级请求的 Host 是回环的名字（`localhost`、`*.localhost`、`127.x.x.x`、`[::1]`）；没有 `X-Forwarded-For`，或者里面全是回环地址。这是选择连接地址和本机 Dispatcher 的启发式判断。请求头不能证明客户端在哪台机器上，凭据单独校验。
- 设备能否使用命令行和会话凭据校验见 `apps/server/src/domain/agent-access.ts`，进程环境变量见 `packages/sessions/src/lane.ts`。行为测试在 `apps/server/test/agent-api.test.ts` 和 `coordinator-flow.test.ts`。

### 会话说明里的用法

会话说明的变量 `{{cliUsage}}`（见"会话"里的"会话说明"）：这条会话能用命令行时，开头给出它在设备上的绝对路径（设备上报的 Vibench 根目录下的 `bin/vibench`；旧 Dispatcher 没报根目录时是上报的 HOME 加 `/.vibench/bin/vibench`，连 HOME 也没报时写 `~/.vibench/bin/vibench`；见「设备」里的「设备的 Vibench 根目录」）。本项目的 Issue 相关操作都用这个命令行，说明中点名的命令直接用。第一段之后、写评论的命令之前，点名回溯要用的四条读命令：`<cli> issue`（Issue 现在的情况：状态、描述、额外验收要求）、`<cli> sessions`（各条会话的状态和总结）、`<cli> session <n>`（第 n 条会话的第一条消息和最后一个回合：用户的消息和 Agent 的回复）、`<cli> session <n> --transcript`（它的完整对话，一个回合一个回合地列；`--tools` 逐个列出工具调用，`--turns N-M` 只要其中几个回合）、`<cli> tree`（这个 Issue 现在的材料，`--type` 只看一种，`--full` 列出每批的文件；每种材料用哪条命令读：附件 `issue`、plan `plan show --version N`、产物 `artifact --version N -- <name>`（`--` 之后的名字像选项或像 `upload` 也照样读）、验证和 Code Review `submission verification|review --number N`），再加一行：`sessions`、`session`、`tree` 加 `--issue N`（或 `issue N`）读另一个 Issue。Agent 不用先跑一次 `skill` 才知道这些命令（`@vibench/prompts` 的 `src/blocks/cli-usage.ts`）。只有需要其他命令时才用 `<cli> skill` 查用法或 `<cli> --help` 查全部命令和选项。不能用时是一句说明，说这台设备没有能连上的 Server 地址，后面补一句：回溯前面的会话只能读上面列出的记录文件（测试 `packages/prompts/test/system.test.ts`）。能不能用的规则和上面注入 `env` 的相同，在会话创建时定下，随会话说明保存，恢复和重试沿用。做事、Code Review、验证和合并会话的说明都给出写评论的命令 `comment --issue N --text <text>` 和一句什么时候写：工作影响到本项目别的 Issue 时（改了它依赖的决定、做掉了它的一部分、有该它接手的事）去那边留评论，不必等用户要求。接着给出 `issue create` 的标题、描述、附件参数及图片帮助入口。用户要求时建草稿；自己发现的范围外工作先在回复里提出，用户同意后再建，建完报序号。Issue 有评论时，命令之后另有一句写明条数和最近一条的时间（ISO），让它开工前先用 `comments` 读；不带评论原文（别的会话写的内容不进系统说明）。这句只在会话创建时算，之后来的评论不更新已存的说明，已经在运行的会话收不到。开启 plan mode 的会话保留一句：plan 由 Vibench 保存，用户没要求时不要在 plan 里增加存进项目的步骤。能交 plan 的会话（初始会话或新建会话，没开 plan mode），只要 Issue 已有 plan，就另有一行写明最新版本号和它的状态：已执行的写用户已批准、在第几条会话执行（序号和会话说明的列表相同，执行会话还没建好时不写），并让它用 `plan show` 读；等审阅的写在等审阅；其余只写版本号。接着写只有用户要求时才改 plan：用 `plan download` 下载、修改下载的文件，并在可以审阅时结束回合，由 Vibench 交成下一版；不带来源路径，也不要求原文件在工作目录内（`domain/prompt-inputs.ts` 的 `followUpUsage`）；这一行只在会话创建时写，之后别的会话交了新版不会更新。Reporter 的 `reportUsage` 只放在 Reporter 提示词里，给出回报命令、规则和按需查阅其他读命令的入口。完整读命令表 `READ_COMMANDS` 供 CLI 的 `skill` 和 `--help` 使用。实现见 `domain/agent-access.ts`。

### `/agent/v1`

| 接口 | 响应 | 命令 |
|---|---|---|
| `GET /agent/v1/issues` | `{ issues: AgentIssueListItem[] }`，按序号递增；`{ number, title, status, current }` | `vibench issues` |
| `GET /agent/v1/issues/:number` | `{ issue: AgentIssue }`；附件投递到调用者设备 | `vibench issue N` |
| `GET /agent/v1/issues/:number/sessions` | `{ sessions: AgentSessionSummary[] }` | `vibench sessions --issue N` |
| `GET /agent/v1/issues/:number/sessions/:index` | `{ session: AgentSessionDetail }` | `vibench session <n> --issue N` |
| `GET /agent/v1/issues/:number/sessions/:index/messages?last=N` | `{ messages: AgentMessage[] }` | `vibench session <n> --issue N --messages N` |
| `GET /agent/v1/issues/:number/sessions/:index/transcript` | `{ turns: AgentTurn[] }`（API 67） | `vibench session <n> --issue N --transcript` |
| `GET /agent/v1/issues/:number/plan?version=N` | `{ plan: AgentPlan }` | `vibench plan [show|download] --issue N [--version N]`（download 可加 `--force`） |
| `GET /agent/v1/issue` | `{ issue: AgentIssue }`；当场投递附件（见"附件的投递"） | `vibench issue` |
| `GET /agent/v1/sessions` | `{ sessions: AgentSessionSummary[] }` | `vibench sessions` |
| `GET /agent/v1/sessions/:index` | `{ session: AgentSessionDetail }` | `vibench session <n>` |
| `GET /agent/v1/sessions/:index/messages?last=N` | `{ messages: AgentMessage[] }` | `vibench session <n> --messages N` |
| `GET /agent/v1/sessions/:index/transcript` | `{ turns: AgentTurn[] }`（API 67） | `vibench session <n> --transcript [--turns N-M] [--tools]`（`--turns`、`--tools` 由命令行处理，请求不带参数） |
| `GET /agent/v1/plan?version=N` | `{ plan: AgentPlan }` | `vibench plan [show|download] [--version N]`（download 可加 `--force`） |
| `GET /agent/v1/submissions/:kind?number=N` | `{ submission: AgentSubmission \| null }`；kind 为 verification 或 review | `vibench submission verification\|review [--number N]`（`record … [--version N]` 是命令行的隐藏别名） |
| `GET /agent/v1/artifacts` | `{ artifacts: AgentArtifact[] }`，每个产物的最新版 | `vibench artifacts` |
| `GET /agent/v1/artifacts/:name?version=N` | `{ artifact: AgentArtifact \| null }`；名字做 URL 编码 | `vibench artifact [--version N] [--] <name>` |
| `GET /agent/v1/activity?last=N` | `{ activity: AgentActivity[] }`，默认最近 50 条，最多 200 条，旧到新 | `vibench activity [--last N]` |
| `GET /agent/v1/tree?full=1&type=T`、`GET /agent/v1/issues/:number/tree` | `{ tree: AgentIssueTree }`（API 72）：Issue 现在的材料；两个参数都可省 | `vibench tree [--full] [--type T] [--issue N]` |
| `GET /agent/v1/comments`、`GET /agent/v1/issues/:number/comments` | `{ comments: AgentComment[] }`，旧到新 | `vibench comments [--issue N]` |
| `POST /agent/v1/issues/:number/comments`（也有不带序号的 `/agent/v1/comments`） | JSON `AgentCommentInput { text }`，strict；`{ comment: AgentComment }` | `vibench comment --issue N --text <text>` |
| `POST /agent/v1/reports` | `AgentReportResult { report: { id, staged: true }, message }`；见下文 | `vibench report` |
| `POST /agent/v1/handoff`、`/submissions`、`/reviews`、`/artifacts` | 认证后直接 410 `command_retired`，不读请求体 | 旧写命令已停用 |

新读接口也有 `/agent/v1/issues/:number/submissions/:kind`、`/artifacts`、`/artifacts/:name`、`/activity`、`/tree` 五条对应后缀，CLI 加 `--issue N` 使用。Server 没有 `/records/:kind`；命令行连到还没有 `/submissions/:kind` 的旧 Server 时收到「接口不存在」的 404，改请求旧路由并把字段换成新名字（`apps/cli/AGENTS.md`）。所有读命令支持 `--json`。

类型在 `packages/http` 的 `src/agent.ts`。

`--plan` 只接受没开 plan mode 的初始会话和新建会话（`source` 为 `start` 或 `manual`，`domain/issue-sessions/report-decision.ts` 的 `canSubmitPlan`），执行、Code Review、验证、合并会话或 plan mode 开启时为 422 `invalid_report`；同时交 `--development done` 或 `unfinished` 也是 422（「交 plan 的回合 development 应为 none」）；同一个文件（按工作目录解析后的路径比较）同时出现在 `--plan` 和 `--artifact` 里也是 422（「plan 只能作为 --plan 交，不要同时作为 --artifact 交」）。路径与显示名必须以 `.md` 结尾（不区分大小写），最多 1 MiB，必须上传合法 UTF-8、非空白的完整内容，大小与哈希匹配。路径通常在工作目录内；仅 plan 还允许会话设备的 `<Vibench 根目录>/issues/<本 Issue ID>/` 与 `<HOME>/.claude/plans/` 下的文件，别的 Issue 目录、整个 Vibench 根目录和 `.claude` 的其他位置都不放开。根目录按设备上报值取，旧 Dispatcher 只有 HOME 时用 `<HOME>/.vibench`，都缺失时不提供第一条例外；缺 HOME 时不提供第二条。报告、证据、产物和总结仍只能在工作目录内；这些语义校验失败同样是 422 `invalid_report`。multipart 清单或 part 不匹配仍为 `file_manifest_mismatch`。plan 不当产物，不要求 title。文件按 report → reviewReport → plan → evidence → artifacts 解析，暂存期间不生成请求或版本；正常回报结束后才生效，同回合以最后一次有效暂存为准，失败、被替换或新输入作废的回报不产生版本。

`reports` 接收 multipart/form-data：`manifest` 是 `AgentReportManifest` 的 JSON 字符串，`content` 是重复文件部分，filename 为清单里的绝对路径。清单字段包括 `development?`、`verification`、`verdict?`、`confirmItems?`、`conclusion`、`title?`、`sessionTitle?`、`summary?`、`report?`、`reviewReport?`、`plan?`、`evidence?`、`artifacts?`。每个文件条目包含 `path/name/size/sha256/modifiedAt`；不超过 1 MiB 的文件必须上传完整内容，大文件只交元信息。文件存在性和元信息通过 Dispatcher 的 `fs.stat` 核验，Server 不读设备磁盘。拒绝未知字段、路径越界、内容或 hash 不匹配。普通会话在读体前拒绝为 403 `not_reporter`；已被替换或关闭的 Reporter 为 409 `report_closed`。

成功响应的 `message` 为「已收下。Reporter 正常结束回合后生效；要改就再交一次，以最后一次为准。」当前接口只暂存；应用与后续会话启动由 Reporter 生命周期处理。七个停用接口的错误文字统一为「这条命令已停用，直接结束回合，Vibench 会整理这一回合的结果」。

- **认证**：每个请求带 `X-Vibench-Session: <会话 ID>` 和 `Authorization: Bearer <凭据>`。没带、凭据不对、会话不存在或属于 Coordinator 主会话，一律 401 `invalid_agent_credential`。有效的 Worker 凭据在 `/agent/v1` 下统一返回 403 `coordinator_worker_use_issue_tools`，读写 Issue 请用 Coordinator 的 Issue 工具。`/agent/v1` 不认登录 cookie。做事会话调用 `/api` 的范围见「命令行客户端」。
- **范围**：旧读路径默认仍是凭据所属会话的 Issue；按 `number` 读取同项目的任意 Issue，不能跨项目。按号的写路径只有评论；其余写路径（回报）只作用于凭据所属 Issue。凭据仍由所属会话校验，不绑定被读取的 Issue。
- **评论**（`domain/issues/comments.ts`，`SessionService.comment`）：只有 `role = 'coding'` 的会话能写（做事、执行、合并、手动、验证、Code Review，Claude 和 Codex 都算），Reporter 等 side 会话 403 `comment_not_allowed`。规则同 Web：不能只有空白、不超过 8192 个字符，原样保存，不合规 400 `invalid_request`。可以写自己的 Issue、草稿和已结束的 Issue；项目内没有该序号 404 `issue_not_found`。记成目标 Issue 的 `comment` 活动，作者快照包含会话所属 Issue 的 id 和序号、会话的 id 和 name，或客户端的 id 和名字，并推 `issue.activity.updated`；不改状态、类别、关注，不发通知。`vibench activity` 原样给出活动的 `data`，评论也在里面。
- **版本头**：每个响应（包括出错的）带 `X-Vibench-Cli-Version`：设了 `VIBENCH_VERSION`（安装版，启动器从包的 `release.json` 读）就是它；没设时是这个 checkout 的 `apps/cli/package.json` 的 `version`，Server 每次请求时读这个文件，发布了新版本的命令行不用重启 Server，读不到时不带这个头。命令行按这个头决定要不要从 `/cli/download/darwin-arm64` 下载替换自己，规则见 `apps/cli/AGENTS.md`。命令行 0.15.0 起，参数读不懂时会先请求一次 `GET /agent/v1/issues`，只为读这个头，不看状态码，所以出错的响应也要带它。
- **序号**：`number` 是项目内 Issue 序号；`index` 从 1 开始，按 `issue.run.sessions` 的顺序（旧的在前），和会话说明的 `sessionIndex` 相同；Side Agent 的会话不在里面。最后一条是主会话（`main`），发请求的那条是 `current`，读其他 Issue 时全部为 false。
- **字段的取法**：
  - `AgentIssue`：含 `number` 和 `dependsOn: { number, title, status }[]`，`comments` 是评论条数（旧 Server 不发），标题、描述、额外验收要求原样，`status`、`workspace` 同 Issue；`worktree` 是任务分支、目标分支和 worktree 的路径，主分支 Issue 和还没建 worktree 的为 null，回收之后仍在。`attachments` 是 Issue 的附件（从旧到新，没有时是空数组）：`name`、`mime`、`size`，和这条会话的设备上的 `path`；投递失败的那个 `path` 为 null、`error` 是原因（Dispatcher 的 `detail`，没有时是 `message`），设备离线时每个都这样，整个请求不报错。描述里的 `![[名字]]` 照原文。
  - `AgentSessionSummary`：`title` 是会话的 title，没有时按"标题回退"取 Goal 或第一条消息的首个非空行（同会话说明的 `sessionTitle`）；`summaryFirstSentence` 是总结的第一句，和会话视图的 `summary.firstSentence` 出自同一个函数；`transcriptPath` 是 Agent 报告的记录路径。
  - `AgentSessionDetail`：再加 `report: { conclusion, at, development, verification, verdict } | null`（最近一次已生效的回报，按 appliedAt、id 倒序；不取 staged 回报。development 不适用时为 null；旧 Server 可以缺省 report 或三个事实字段，CLI 只显示实际收到的字段）、第一条消息原样（`prompt`）、`turns` 和 `lastTurn`（API 67，旧 Server 不发，CLI 只显示收到的）、`summary`（和会话视图的相同）、`cwd`、`createdAt`、`startedAt`、`endedAt`。`turns` 是回合数，`lastTurn` 是最后一个回合：`{ index, message, reply }`，`message` 是开始它的那条发给 Agent 的消息（和 `AgentMessage` 的 `user_message` 一样，带 `origin`），`reply` 是这条消息之后 Agent 最后写的一段文字 `{ text, at }`，还没有时为 null；一条消息也没发过时 `lastTurn` 为 null。这几个值用 `session_items` 的 `(sessionId, id)` 索引查（消息的条数、最后一条消息、它之后最后一条 `assistant_text`），不读整段对话。
  - `AgentMessage`：时间线上的 `user_message`（有 `origin` 就带上）、`assistant_text` 和 `tool_call`（名字和一行摘要），按时间线的顺序取最后 N 条，旧的在前；`at` 是条目的创建时间。回合结束、提问、打断这些条目不在里面。
  - `AgentTurn`（API 67）：`{ index, messages: AgentMessage[] }`，`index` 从 1 开始。**回合的规则只有一份**（`domain/issue-views/agent-api.ts` 的 `turnsOf`）：每条发给 Agent 的消息（`user_message`）开始一个新回合，回合里是这条消息和它后面 Agent 的文字、工具调用，直到下一条消息；第一条消息之前的条目（正常情况下没有）算进第 1 个回合；一条消息也没发过、但有别的条目时算 1 个回合。`turns`、`lastTurn` 和完整对话按同一条规则算，`apps/server/test/agent-api.test.ts` 的「回合」守着三者一致。完整对话（`agentTranscript`）取这条会话全部 `user_message`、`assistant_text`、`tool_call` 条目，同 `AgentMessage`，不设条数上限、不含 thinking，工具只有名字和一行摘要，不含完整输出；Claude、Codex 都一样，别的设备上的会话也能读。序号不对 400，不存在 404，同 `messages`。
  - `AgentComment`：`at`、原文 `text`、`author` 和随操作写的 `action`（`cancelled` 或 `shelved`）。`author` 是 `{ type: 'user' }`、`{ type: 'client', name }` 或 `{ type: 'agent', issueNumber, sessionName, sessionIndex }`：名字取写入时的快照，`sessionIndex` 在读的时候算，是那条会话在它所属 Issue 里的序号（`vibench session <n> --issue <N>`），会话已删时为 null。
  - `AgentPlan`：Issue 的 plan 的一版，不带 `version` 时取版本号最大的一版，不论状态；不返回来源 `filePath`。`downloadPath: string | null` 是调用会话所在设备的 `<Vibench 根目录>/issues/<被读 Issue ID>/plan.md`，不是来源路径；根目录优先用设备的 `vibenchHome`，其次 `home/.vibench`，两者都没有时为 null。`versions` 带每版正文 UTF-8 的 `sha256`，供 CLI 判断本地文件是否已交成版本；同时包含每一版（旧的在前，不带正文）的状态、交上它的会话的序号（`sessionIndex`，不是这个 Issue 的会话时为 null）、批注的引用和评论、整体意见、决定和决定时间。
- **出错**：项目内没有该 `number` 时 404 `issue_not_found`，消息为「这个项目没有 #N」；`number` 不是正安全整数时 400。`index`、`version` 不是从 1 开始的整数，`last` 没给或不在 1 到 200 之间，400 `invalid_request`。没有这条会话、这一版，或者 Issue 还没有 plan，404 `not_found`，`message` 写明是哪一个（例如「issue #12 没有第 4 条会话，一共 3 条」）；plan 的版本号可能有空号，所以列出现有的版本（「issue #4 的 plan 没有第 2 版，现有的版本：1、3」，API 77）。不存在的路径是路由自己的 404「接口不存在」，命令行据此提示 Server 版本较旧，所以上面这些 404 不用这句话。

新读命令的规则：

- 提交默认选 number 最大的那次，包括已作废的；`--number N` 对应页面的「第 N 次」，不按有效的重新编号。`submissions` 为这一种的全部提交的摘要，旧到新，包含 `invalidatedAt`。所选的那次含会话序号、名字和 `sessionSource`，合并会话是 `merge`。Code Review 的 verdict 为 null、confirmItems 为空。报告 content 是报告文件的文字（存了字节的文本文件才有，否则 null），原样，不裁剪；命令行只补缺少的末尾换行。`files` 是证据，不含报告和旧的验证方案。
- 没有提交或产物时分别返回 `submission: null`、`artifacts: []`、`artifact: null`，CLI 输出说明并退出 0。显式指定不存在的那次或版本返回 404 `not_found`（例如「verification 没有第 9 次，一共 3 次」；产物的版本列出现有的，「产物 a.txt 没有第 2 版，现有的版本：1、3」）。kind 不是 verification、review（包括 artifacts），number、version、last 不是正安全整数，返回 400。动态省略 last 时为 50，大于 200 截到 200；不改变原有 session messages 的必填 last 规则。
- 验证的 `verificationPlan`（API 72）是 Reporter 之前单独交的验证方案文件（`verification_plan` 角色，投递同报告），只有旧的验证有，其余和 Code Review 为 null；更早的 Server 不发这个字段。
- **材料树**（`domain/issue-materials.ts` 的 `issueTree`，API 72；产物文件分开文件名和产物名是 API 73）：只取问到的那几种，在一个事务里读，只读元数据（名字、序号、结论、文件数），不读文件字节、plan 正文，不投递文件。`AgentIssueTree` 是 `{ number, full, type, attachments, plan, artifacts, verifications, reviews }`，`type` 给了一种时其余为 null；各种都按旧到新。`attachments` 是描述附件的名字；`plan` 每版 `{ version, state }`，状态同 plan 审阅（`pending`、`revised`、`executed`、`cancelled`、`closed`），不带正文和来源路径；`artifacts.submissions` 是每次产物提交的 `number`、`title` 和它带来的文件，`unsubmitted` 是没有产物提交带来的产物版本（Reporter 之前的）；`verifications`、`reviews` 每次是 `{ number, verdict, invalidated, report, verificationPlan, evidence }`，Code Review 的 verdict 为 null。每组文件是 `{ count, listed }`：不带 `full` 时只有 `count`、`listed` 为 null（按 submission 和角色聚合计数）；`full=1` 时 `listed` 按提交里的 `position` 列出交上来时的文件名。产物文件是 `{ name, artifact }`：`name` 是文件名，`artifact` 是它现在是哪个产物的第几版 `{ name, version }`（不是任何产物版本的文件为 null），`artifact --version N -- <产物名>` 读到的就是这个文件。两个名字通常相同；迁移 `20261118101051_verification_history` 给和内置名字冲突的自建产物改过名，它的旧文件保留原来的文件名，树里写成 `文件名 (vN, read as 产物名)`。验证和 Code Review 的报告、验证方案、证据只写文件名。不带 `full` 时没有产物提交的版本也在 SQLite 里计数，不取名字。`full` 只能是 `1`，`type` 只能是 `attachment`、`plan`、`artifact`、`verification`、`review` 之一，各最多一次，否则 400 `invalid_request`；命令行客户端不带序号读当前 Issue 也是 400。会话说明的 `{{issueMaterials}}` 用同一个函数（每种、不展开）。
- 产物只读 `type=artifact`，不把附件混进来；versions 包含带来这一版的产物提交的标题 `submissionTitle`（没有产物提交带来的旧版本为 null）、会话序号和创建时间。不同版本的文件各有自己的目录。
- 动态按 createdAt、id 排序截取最近 N 条，再倒转为旧到新；`data` 保留数据库快照，CLI 用 JSON 值输出 `key=value`，不复制 Web 的显示文案。

#### 读命令的文件投递

`deliverFile`（`domain/attachment-delivery.ts`）经 Dispatcher 将报告、证据、产物快照投递到**发命令的会话设备**（Reporter 也一样），Server 不读设备磁盘。有 bytes 时沿用 `attachment.stat` / `attachment.write`，用文件 id 作 key，路径为 `<attachment_root>/<issueId>/<fileId>/<name>`。设备上按版本 id（`iiv_…`）命名的目录是更早的副本，不再读取，也不清理。再次读取只核对副本，不重复写入。描述附件也调用此函数，但仍用 item id 作 key，原路径及已有副本不变。

没有 bytes 的大文件只核对原路径：文件的 deviceId 与调用者相同，且 `fs.stat { hash: true }` 返回的大小、sha256 都相符，才给原路径。不在这台设备上时 `unavailable` 为「只有 <设备名> 上有这个文件」；文件变了或不在了为「文件已经改了或不在了」。不会从别的设备取回再转投。

每个文件返回 `AgentFile { name, mime, size, path, unavailable }`。设备离线或投递失败只影响该文件：path 为 null、unavailable 为 Dispatcher 的 detail 或 message，其余文件继续，整个请求仍为 200。报告的内嵌 content 仍能读。附件接口继续使用原 `error` 字段，新接口使用 `unavailable`。

实现：路由和认证在 `apps/server/src/http/agent.ts`，取数在 `apps/server/src/domain/issue-views/agent-api.ts`。行为测试在 `apps/server/test/agent-api.test.ts`。

### 命令行的下载和安装

- `GET /cli/download/<平台>`：下面先说主机自己的平台 `darwin-arm64`，别的平台见「设备访问授权与 Dispatcher 下载」的「别的平台的程序」。不用登录，返回 `application/octet-stream`，`X-Vibench-Cli-Version` 是上面那个版本号，`X-Vibench-Sha256` 是这次响应的字节的 SHA-256，`Cache-Control: no-store`。文件来自 `VIBENCH_CLI_BINARY`；没设时，安装版（设了 `VIBENCH_RESOURCE_DIR`）是包里的 `bin/vibench`，checkout 是 `apps/cli/dist/vibench`（`pnpm --filter @vibench/cli build` 的产物）；不存在 404 `cli_binary_missing`，读不到版本号 404 `cli_unavailable`（设了 `VIBENCH_VERSION` 时不读 `package.json`，安装版的包里也没有它）。版本号不是从二进制里读的，运维要让两者一致：checkout 里改了版本号没重新编译，命令行会下载到自报版本对不上的二进制，它核对后放弃，过一段时间再试（`apps/cli/AGENTS.md`）。
- `GET /dispatcher/install.sh`（见"设备访问授权与 Dispatcher 下载"）先下载、校验 Dispatcher 和命令行，都有结果之后才把它们放进 Vibench 根目录的 `bin/`（`$VIBENCH_HOME`，没设时 `$HOME/.vibench`），命令行是 `bin/vibench`、权限 755，然后才配对、装服务。命令行下载或校验失败时不替换已有的，Dispatcher 照样装好、配对，标准错误里写明之后怎么补装。
- 两个二进制放好之后，各在旁边写一个 `<二进制>.version`（一行，换行结尾）：Dispatcher 的取下载响应的 `X-Vibench-Version`，命令行的取 `X-Vibench-Cli-Version`。二进制的版本读这个文件（`kb/plans/2026-11-13-release-install/release-package.md` T3），所以提升过的包不用重新编译。头没有或不像版本号（含 `0-9A-Za-z.+-` 以外的字符）时不写，并删掉旧的那个，二进制回到自己编译时的版本。先放二进制再写它，中途失败只会让版本偏旧。
- 已经配对的设备补装：`curl -fsSL '<公开地址>/dispatcher/install.sh' | sh -s -- --cli-only`，只下载、校验、放好命令行，不碰 Dispatcher，不配对；失败时非零退出。主设备用 `pnpm --filter @vibench/cli install-local`。见 `kb/docs/multi-device.md`。

实现在 `apps/server/src/http/cli-download.ts`、`dispatcher-install.ts`，行为测试在 `apps/server/test/cli-install.test.ts`（运行安装脚本的几个只在 macOS arm64 上跑）和 `device-install.test.ts`（同一份脚本，配上假的 `uname`、`sysctl`、`id`、`systemctl` 等走 Intel Mac 和 Linux 的分支）。

## Coordinator 的 HTTP 接口（API 133）

API 225 起，`CoordinatorSummary`（含推送）和 `DeckCoordinatorRow` 带必填时间 `lastUserAt`。在创建时间、重新打开时间、按 seq 取的最后一条 `user.message` 和最后一条 `user.answer` 的时间中取最晚的。`GET /api/coordinators` 和 `GET /api/deck/coordinators` 里进行中的行按它倒排，同时间按 ID 升序。右侧时间仍取 `lastActivityAt`。已结束的顺序不变，Deck 按结束时间倒排。

API 227 起，`GET /api/deck/coordinators` 的行再带三个必填字段，侧栏按它们分组和排序（`kb/plans/2026-12-29-main-ui-redesign/index.md`）。

| 字段 | 含义 |
|---|---|
| `phase` | `{ kind, since }`，结束的为 `null`。按次序取第一个符合的：`waiting`（有等你处理的事，含 Router 停下和等你确认的广播，`since` 是最早一件的时间）、`working`（有 Worker 在工作，`since` 是其中最早的开工时间）、`idle`（`since` 是 `lastUserAt` 和 Worker 停下的时间里较晚的） |
| `unread` | 最后一次做完的回复（`settledReply`），这个账号还没读到。已读报告越过它时，推一次 `deck.changed`，只给这个账号的连接 |
| `progress` | Status 的 `summary` 前 280 个字符，没写过为 `null` |

Worker 停下的时间：在场的取会话的 `quietSince`，没有取 `endedAt`，已归档的取 Thread 里最后一条 `worker.turn_end`。不逐条查历史会话，开得久的 Coordinator 有几百条。

`GET /api/deck/layout` 返回 `{ pinned, projects, updatedAt }`，包括账号自己固定的 Coordinator 和项目的先后。表是 `list_layouts`，服务是 `domain/list-layout.ts`。

- API 228 起，项目从没有进行中的 Coordinator 变成有一个时排在最上，最后一个结束时清掉这个项目的位置。固定的也算进行中。新建和重新打开走同一条规则。会话变动和排序在同一事务里保存，提交后向各账号推自己的 `deck.layout.updated`。
- 以前存过的先后沿用。还没存过的账号按各项目仍在进行的 Coordinator 中最早一次开工或重新打开的时间倒排。同一项目有其他 Coordinator 开着时，结束、再开都不换位。响应把没有排位的项目按创建时间补在最后，供项目页列出。固定的 Coordinator 结束后仍在 `pinned` 里，重新打开时回到固定区原位。
- `PUT /api/deck/layout` 至少给 `pinned`、`projects` 之一，给了的整个换掉，ID 重复回 400。后到的为准，每次保存推 `deck.layout.updated`。

**全局工具确认（API 218）**

在发给 Router 的消息开头写 `/broadcast_model` 并附要求，原文保留，Thread 的 `user.message` 带 `broadcastModel: true`。工具 `broadcast_models` 只在当前批次接受这条指令。每次从主机当前全局文件生成副本，临时调整只替换点名的模型列表，恢复则原样使用。确认后一起替换所有开着的 Coordinator 的配置并预约换会话。旧 Worker、项目和全局文件不改。

- 只有已登录的真人网页能读取和决定。命令行、会话凭据、标记为 `agentCheck` 的登录无权操作。发起处的概况 `meta.toolConfirmations` 按截止时间排列，含一次性 key、工具、指令编号和原文、服务端时间和截止时间（ISO）、阶段（`pending` 等确认，`checking` 核对中）和预览。预览包括模式、汇总和逐处差异。没有请求时省略。Coordinator 列表、Deck 的 Coordinator 列表、概况和 `coordinator.updated` 的 `pendingToolConfirmations` 只计待确认，零时省略。变化时同时推送 `deck.changed`，推送不带 key 或预览，不计入普通未读或代答。
- `POST /api/coordinators/:id/tool-confirmations/:key` 只收 `{"decision":"approve"}` 或 `{"decision":"reject"}`，同源网页请求。200 `{"ok":true}` 只表示收到决定。格式错 400，网页登录或来源不符 403 `tool_confirmation_forbidden`，过期、已处理或与来源不符 409 `tool_confirmation_expired`，重读概况。预检和决定共用工具调用前 45 秒，复核至第 55 秒。等待只在内存中，刷新不续期，打断、断开请求或重启不补做。
- 原调用在核对全局文件、目标和影响后提交，结果见来源的 `router.call`。成功后配置带 `broadcast: {id, at, mode}`，模式为 `temporary` 或 `restore`。各处的 `switch_requested.broadcast` 只含本处的模型、角色与设置差异及换会话时机（`now` 请求立即重试，`next` 下批切换，`none` 首次使用），真正换过看 `session_switched`。主动整份重读后回到项目优先。

API 201：一个 Coordinator 有自己的几条 guidelines，一条一条加减（[规划](../plans/2026-12-24-autopilot/guidelines.md)）。

- **`meta.ownGuidelines`** 是字符串数组，没有就是 `[]`。它不在 `meta.preference` 里，也不来自文件：重新读取、换会话、重启、End 再 Reopen 都不动它，别的 Coordinator 看不到。和文件的 guidelines 冲突时以它为准。
- **`PUT /api/coordinators/:id/guidelines`** 交整个列表和用户改之前看到的列表，见下表。只有这一条路由和 Router 的 `set_preference` 能写它。
- **`set_preference`** 去掉了整段的 `guidelines`，新增 `guideline: { n?, text }`，一次一条：不带 `n` 加在末尾，带 `n` 换掉第 n 条，带 `n` 且 `text` 为空去掉第 n 条。可以和别的设置一起传，不能和 `reload` 一起传。以前整段换掉的（`overrides` 里的 `guidelines`）照旧有效，重新读取时换回文件里的。
- **`system.event guidelines_changed`** 见下文的记录。

API 232 的 autopilot 按主机时段或手动选择切换档位（[规划](../plans/2026-12-30-autopilot-levels/index.md)）。档位为 `off`、`low`、`mid`、`high`。未配置 `deputy.models` 时只用 `opus:high`，没有可用模型就不能开启。显式给出列表时，用列表里第一个可用的模型。

API 241 起三档都能开（[规划](../plans/2026-12-31-autopilot-launch/index.md)），去掉 API 237 的 `locked` 和 409 `autopilot_locked`。每个 Coordinator、每段休息默认都是 `off`。

- **读主机设置**用 `GET /api/autopilot`，返回 `{ day, timeZone, always, preferences, preferencesBy, coordinators, deputy }`。时区取自 Server。判断偏好是 Markdown 原文，默认空。最后修改者 `preferencesBy` 是 `{ by: 'user' | 'router', coordinatorId, at }` 或 `null`，用户改的没有 Coordinator ID。`coordinators` 只列手动尚未到期的 `{ id, title, level, until }`。任一进行中的 Coordinator 有 deputy 可用的模型时 `deputy.ready` 为真，否则 `deputy.reason` 说明原因。
- **改时段**用 `PUT /api/autopilot/day`，传 `{ day, was }`。一天至少一段，按起点从早到晚排列且不重复。每段 `{ from: 'HH:MM', rest }` 延续到下一段，最后一段跨午夜。`rest: null` 表示工作，其余是休息时的档位。相邻相同的段会合并。默认 09–13、15–23 工作，休息时也关着。保存后立即重算，手动的到期时间不变。
- **改判断偏好**用 `PUT /api/autopilot/preferences`，传 `{ text, was }`，最多 10,000 个 Unicode 码点。两种 PUT 都带打开时的原值 `was`，不匹配返回 409 `autopilot_day_changed` 或 `deputy_preferences_changed`。成功返回与 GET 相同的结构，有改动才推送 `autopilot.updated`。
- **看和改系统提示词**（API 241）用 `GET`、`PUT /api/autopilot/prompt`，都返回 `{ text, builtin, fixed, changedAt, outdated }`。`text` 是正在用的模板，`builtin` 是这一版 Vibench 内置的，`fixed` 是两段不能改的。`changedAt` 为 `null` 表示用内置的，`outdated` 表示用户改过以后内置的又更新过。PUT 传 `{ text, was }`，和内置的逐字相同就是恢复内置的。`was` 对不上返回 409 `deputy_prompt_changed`，空白或超过 20,000 个 Unicode 码点返回 400 `invalid_deputy_prompt`。有改动才推送 `autopilot.updated`，各 Coordinator 的 deputy 从下一次送题起换会话。
- **临时切换**用 `PATCH /api/coordinators/:id` 的 `autopilot: { level, minutes? }`，立即生效。可选 30、60、120 分钟，默认到本段结束。选回自动档或传 `{ follow: true }` 立即恢复自动。旧的 `on`、`reviewMinutes` 和非法参数返回 400。已结束返回 409 `coordinator_ended`，打开时没有模型返回 409 `deputy_unavailable`，同一请求的其他修改也不生效。
- **读当前档**看全貌的 `meta.autopilot`，其中 `level` 是当前档，`by` 是 `user` 或 `schedule`，`until` 是到期时刻，`part` 是 `work` 或 `rest`，`next` 是到期后的自动档。End 时关掉并清除手动选择，Reopen 按当下时段算。汇总和 Deck 的 `autopilot` 仍是布尔值。
- **换档时的题**。升档重算留下的题，缺判断的才交给 deputy。关掉或 End 时，在看的题变回等用户，保留重问的原题号，没通知过的补通知。已选过的保留，deputy 归档。
- **`questions[].deputy`**：`{ state, why, sure, entry, touches, missing, again? } | null`，规则见 [foundation/10](coordinator/foundation/10-components.md#deputy-先看)。`judging` 是还在 deputy 手里：题还是 `open`，能照常回答，不在 `attention` 里，不通知，判断结果是 `null`。`left` 是留给用户，`why`、`sure` 是它的判断，都是 `null` 的是没看成。`decided` 是它选了推荐的那一项，题是 `answered`、`answeredBy: "deputy"`，`entry` 是那条 `question_decided`。`null` 是它没有看过。用户自己答了以后原样留着，所以 `answered` 的题也可能是 `judging`：先看 `status` 和 `answeredBy`。
- **汇总的 `deputySeenSeq`、`deputyUnseen`**：读的这个用户看到哪一条，之后它又定了几道还没被改的。没看过的前者是 `null`，没有的后者是 0。共享的推送里两个都是 `null`。Deck 的行里有 `deputyUnseen`。
- **`PUT /api/coordinators/:id/deputy-seen`** 只往后推，见下表。
- **答题的 `change: true`**：改 deputy 选的题，End 之前随时能改，autopilot 关着也行。只动列出来的题，其余的原样，不算跳过。用户自己答过的不能再改。不带它时，没列出来的照旧算跳过，还在 deputy 手里的除外；列出来的题在提交前刚被 deputy 选了，也以用户的为准，算改。选了和 deputy 一样的，只把 `answeredBy` 换成用户，不记进 `changed`。什么都没答、没写整组补充，而只剩 deputy 手里的题时返回 400。
- **`user.answer` 的 `changed`**：`[{ n, from }]`，这次回答改掉了 deputy 选的哪几道、它原来选的是哪一项。没有就不写。
- **`meta.preference.deputy`**：`{ models }`，它的模型列表。文件里没写 `deputy` 的是内置的那份，以前存的快照没有这个字段。`set_preference` 可以传 `deputy`，和各个 role 一样写模型。`deputy` 是保留名：role 和 Worker 都不能叫它。
- **deputy 这个 Worker**：第一次有题或方案要看时出现在 `workers` 里，`role` 是 `deputy`，关掉且没有试答在看时归档，再打开还是它。不计入汇总的 `activeWorkerCount`、`workingWorkerCount`。接管、归档、打断、重新启用都拒绝，`interruptible` 总是 `false`。能换会话，能在它的会话里说话，归档以后都不能。它的回合记录带 `deputy: true`，`to` 和 `expects` 是 `null`。
- **记录**有 `autopilot_switched { level, by, until, reason? }`，End 关掉的 `by` 是 `system`，自动开不了的 `reason` 是 `deputy_unavailable`。Router 改判断偏好记 `deputy_preferences_changed { old, new }`。答题记 `question_decided { group, decided: [{ n, option, why, sure }], left: [n], returned?: [{ n, missing }] }`，没有代定或退回时 `to`、`expects` 是 `null`，只在 Thread 上。交给它判断的输入带 `origin: coordinator_questions`。
- **退回和开工**。退回的题用 `state: returned`、`cancelledBy: deputy`，`missing` 说明缺什么。文件的 `deputy` 按版记录 `{ state, since, version, choices }`，`looking` 在看，`done` 看过，`failed` 没看成。后两者都按 `file_reviewed { id, leave, failed? }` 的时间给 `started`，`leave` 只列要用户决定的项。自动休息的清单用 `autopilot_report { unsure, live, started, taken }`，其中 `started` 是文件版本，其余是题号。

API 235 加[答题标注和试答](../plans/2026-12-30-deputy-data/index.md)。API 236 在准确率明细里加题面和标题，API 238 是它和 237 的锁合在一起。以下题号和组号都是正整数，组号取 `askedEntry`。

| 接口 | 请求和返回 |
|---|---|
| `POST /api/coordinators/:id/questions/:group/look` | 无正文，返回 `{ questions }`。只给仍等回答、没有判断的题发一次，全部关闭后返回 409。 |
| `POST /api/coordinators/:id/questions/:n/shown` | 无正文，返回这道题。已有判断且还在等用户时记录首次查看时间，未完成时不算看过。 |
| `PATCH /api/coordinators/:id/questions/:n/feedback` | 传 `{ needless?, differs?, why?, deputy? }`，返回这道题。省略不动，`needless: false` 或其他字段传 `null` 清除。不能评价尚未看见的判断。 |
| `POST /api/autopilot/preferences/passages` | 传 `{ text, projectOnly, coordinatorId, question }`，追加原文和来源，限当前项目时附项目名。返回 `{ version }`。全文最多 10,000 个 Unicode 码点。 |
| `DELETE /api/autopilot/preferences/passages/:version` | 只撤回该段，成功返回 204。改过、找不到或无法确认是同一段时返回 409 `deputy_preferences_changed`。 |
| `PUT /api/autopilot/always` | 传 `{ on: boolean }`，返回主机设置。默认关，和档位无关，改动后推送 `autopilot.updated`。 |
| `GET /api/autopilot/accuracy` | 返回 `{ counted, since, levels }`。取最近 100 道盲答，API 241 起只算用现在这版系统提示词判断的，改过或换回内置的都从 0 开始。`since` 为其中最早的回答时间，没有时为 `null`。每档 `{ level, taken, differs, excused, questions }`，每道会代答的题含 `coordinatorId, n, result`。API 236 同时返回题面 `question` 和 Coordinator 标题 `title`（可为 `null`），已结束的 Coordinator 也保留，结果为 `same`、`differs` 或 `excused`。 |

整组提交 `answers[]` 可带 `needless: true`、`differs`（`advice`、`idea` 或 `unclear`）、`why`。题的 `feedback` 无内容时为 `null`，有时还可含评价 `deputy`（`right`、`wrong`）、来自本题的 `preferences[]`（`text, project, version`）及时间 `at`。只有「不该问我」和本题偏好原文随提交进入 `user.answer`，补标不重发。

试答的 `deputy` 带 `look`（`asked` 或 `always`）、`shown` 和 `ready`。正在看是 `looking`，完成是 `left`。用户提交或主动看过前只返回这四个字段。原始会话可能复述整组判断，有未揭晓的试答时，会话条目和上下文读取返回 404，暂停该会话的条目推送。试答不生成代答记录，也不把回合复述写入 Thread。计数规则见 [Question](coordinator/foundation/10-components.md#试答和标注这道题)。

API 224 把 Flag 是否挡着工作和用户能否动手分开。见 [Flag 搁置](../plans/2026-12-29-flag-attention/index.md)。

- 全貌的 `flags[]` 增加 `canActSince: string | null` 和 `shelved: { entry, at } | null`。开着、有 `canActSince`、没有 `reported` 和 `shelved` 才进 `attention`，`since` 取 `canActSince`。升级时只给开着且挡工作的 Flag 填原来的 `blockingSince`。
- `POST /api/coordinators/:id/messages` 可带 `shelve: { flag: "F13", on: true }`，只与 `text`、`sendId` 同用。空附言只记 `info`，有附言原样交给 Router。消息和搜索结果的 `shelved` 还带标题。未读时取消原消息，已读时发 `on: false`、空正文。用户取消延续等待时间，不通知。
- 不能混发或给取消加附言（400 `invalid_message`）。找不到是 404。已不在等用户或没搁置是 409 `flag_not_waiting` 或 `flag_not_shelved`。重复的 `sendId` 返回原消息。

API 199：用户能报告一个 Flag 已处理（[规划](../plans/2026-12-24-flag-handled/index.md)）。规则见 [foundation/10](coordinator/foundation/10-components.md#flag)。

- **发送**：发消息时带 `handled: "F13"`，只能和 `text`、`sendId` 一起给，带了别的返回 400 `invalid_message`。没有这个 Flag 返回 404 `not_found`。已经关闭或已经报告过的照收。`text` 是附言，原样保存，开头的 `@名字`、`/recap`、`/overview` 都不当命令。空的或只有空白时，存下的是默认的一句「请先验证一下，再决定要不要关。」（`@vibench/prompts` 的 `HANDLED_DEFAULT_NOTE`）。
- **`user.message`** 的内容增加 `handled?: { flag, title }`，`title` 是当时的标题。截短的预览和搜索命中也有，`links` 里有这个 Flag。
- **全貌的 `flags[]`** 增加 `reported: { entry, at, checking } | null`：`entry` 是报告它的消息，`checking` 为真是 Router 正在验证。`status` 和 `blocking` 不变。Router 读到报告之后关掉它、不带 `checking` 地更新它、两个回合都没处理它，或用户取消了那条消息，就变回 `null`。报告还在排队时 Router 对它的更新不算答复，标记留着。
- **关注**：有 `reported` 的 Flag 不列，不计入任何「等你」，没发出的通知不再发。变回 `null` 时仍开着、用户现在能做的重新列出，再通知一次。用户自己取消的不通知。
- **系统记录**增加 `flag_reminder`（`act`），`links` 是读了报告却没处理的 Flag，一次报告只记一条。

API 195：能在文件上标注（[规划](../plans/2026-12-23-viewer-annotation/index.md)）。

- **发送**：`refs` 增加 `{ to, spot, text, images? }`，`spot` 是文件上的一处（`CoordinatorSpot`）：
  - `file`：标在哪个附带文件上，写它在那一版 `files` 里的路径，主文件不带。`picture: { item, side }`：标在验收页或 plan 页哪一项的哪张图上，那一版要有这张图。
  - `element: { words, selector }`：网页上选中的元素的字和选择器，最多 120 和 300 个字符。图上没有。
  - `rect`：图上是占宽高的比例（0–1），网页上是相对元素左上角的 CSS 像素。`pageWidth` 是网页当时的宽度。API 221 起，标在 `srcdoc` 里面时用内层宽度，`element.selector` 在前面加上框的选择器，用 ` >>> ` 分隔，如 `iframe#view >>> button#title`。超过 300 个字符时从最外层起省去。
  - `shot`：截图是 `attachments` 里的第几个，从 0 数，规则和 `images` 相同，一张只能用一次。没截成是 `null`。
  - `text` 为空时要有 `images`，只有截图不算。不合规返回 400 `invalid_request`，整条不写入。
- **读取**：`GET …/artifacts/:key/annotations` 的每项和读一页的 `said` 每句增加 `spot`，不是标注的为 `null`。其中 `shot` 是那张图，结构同 `entry.attachments` 的一项。标在一项的图上时，`item` 也是那一项。
- **`?view=mark`**：HTML 当能标注的页面看，见「提交」里的「能标注的页面」。

API 193：对 Artifact 的意见能带图片（[规划](../plans/2026-12-23-viewer-annotation/index.md)）。

- **发送**：`refs` 里批注、对一项的意见、整体意见都增加可选的 `images`，1–20 个不重复的序号，指这条消息 `attachments` 里的第几个，从 0 数。必须是图片（按内容认的 PNG、JPEG、GIF、WebP），一张只能在一条意见里。有图时 `text` 可以为空。不合规返回 400 `invalid_request`，整条不写入，上传的文件还能再用。
- **读取**：`GET …/artifacts/:key/annotations` 的每项和读一页的 `said` 每句增加 `images`，是那条意见的图，结构同 `entry.attachments` 的一项，没有是空数组。这些图也照常列在 `entry.attachments` 里。

API 188：读一页的 `said` 每句多两个字段，意思和批注的同名字段相同（[规划](../plans/2026-12-22-plan-page/new-viewer.md)）：`quote` 是说的那一段在当时那一版里的原文，对一项、对整页说的是 `null`；`file` 是那一段在哪个附带文件里，写它在那一版里的路径，主文件或没有引文是 `null`。

API 187 新增 plan 页和附带文件上的批注（[规划](../plans/2026-12-22-plan-page/index.md)）。规则见 [foundation/10](coordinator/foundation/10-components.md#plan-页)。

- **`kind`**：`artifacts[].page` 和读一页的 `page` 都带 `"acceptance"` 或 `"plan"`。`artifacts[].page` 的项数增加 `planned`、`unsure`、`left_out`，那一种页没有的结论是 0。
- **读一页**：plan 页的 `page.plan` 是完整 plan 在这一版里的路径（如 `plan/index.md`），按 `artifacts[].files` 的 `path` 对上 `fileId`，或用 `tree/*` 读。plan 引用的文件也在 `plan/` 下，相对位置不变。各项用 `after`，没有 `now`。`checked` 是 `null`。`unmatched` 只有图，`side` 增加 `"after"`。
- **`tasks[].page`**：两种页都有时是验收页，只有 plan 页时是 plan 页。
- **附带文件上的批注**：`refs` 里带 `quote` 的一种增加可选的 `file`，是那份 Markdown 在这一版 `files` 里的路径，不带就是主文件。那一版没带这个文件、不是 Markdown，或写了 `file` 没写 `quote`，返回 400 `invalid_request`。`annotations` 的每项增加 `file`，写在主文件上和没有引文的是 `null`。任何带文件的 Artifact 都能用。
- **`worker.turn_end`** 的 `content.artifacts[].page` 增加可选的 `plan`（完整 plan 在设备上的绝对路径）和各项的 `after`。

API 186：验收页的读取 `GET /api/coordinators/:id/artifacts/:key/page` 增加 `unmatched: { item, side, kind }[]`，是程序没核对上的地方：`item` 是那一项的编号，`side` 是 `"before"` 或 `"now"`，`kind` 是 `"image"`（图最后一次改动之后没有打开看过）或 `"text"`（原文没有在工具的结果里出现过）。按页上的顺序。都对得上、没把握、交它的回合还没结束，或是核对上线之前交的，都是空数组。规则见 [foundation/10](coordinator/foundation/10-components.md#验收页)。

API 205 增加 `GET /api/coordinators/:id/cards`，列出一个 Coordinator 写成了的全部 Recap 或 Overview，给输入框下两个面板的历史用（[规划](../plans/2026-12-25-recap-overview-panel/index.md)），见下表。

API 183 让页面能回看问过的每一题（[规划](../plans/2026-12-22-question-history/index.md)）：全貌里每题带 `about`，另有按组的读取 `GET /api/coordinators/:id/question-groups/:group`。

- **`questions[].about`**：问的是哪项工作，`{ worker, task }`，按提问那时算，Worker 之后换了工作不跟着变。`worker` 是 `forWorker`；Coordinator 自己问的，取提问那一批里唯一一个有回复的 Worker，没有或不止一个是 `null`。`task` 是那个 Worker 当时手上的 Task，如 `T6`，算法和 Artifact 的 `about` 相同；没有是 `null`。Worker 提的题按提出的那一刻算。

API 182 新增验收页（[规划](../plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md)）。规则见 [foundation/10](coordinator/foundation/10-components.md#验收页)。

- **`artifacts[].page`**：这一版是验收页时，是各种结论的项数 `{ done, not_done, not_checked, needs_user }`，不是就是 `null`。
- **`tasks[].page`**：这个 Task 的页最新一版的编号，如 `A9-2`，没有是 `null`。
- **读一页**：`GET /api/coordinators/:id/artifacts/:key/page` 返回 `{ page, said, checked }`（API 186 加 `unmatched`，见上），不是验收页或版本不存在返回 404。内容清理之后照样读得到，图读不到。`page` 是文件的内容原样。`said` 是用户对之前各版说过、还没了结的话，旧的在前，每句 `{ entry, at, artifact, item: { id, title } | null, missing, quote, file, text, images, spot }`：`artifact` 是写在哪一版上，`item`、`quote` 和 `spot` 都为 `null` 是对整页说的，`quote`、`file` 见上面 API 188，`images` 见 API 193，`spot` 见 API 195，`missing` 是这一版没有那一项。`checked` 是 `{ by: "independent" | "self", worker, entry }`，`entry` 是说明怎么验的那条回复，那一回合没结束时为 `null`。
- **图**：`page` 里只有文件名，按 `artifacts[].files` 的 `path` 对上 `fileId`，或用 `tree/*` 读。
- **对一项提意见**：`refs` 增加 `{ to: "A9-2", item: "C5", text }`，编号要在那一版里，否则返回 400 `invalid_request`。长度同批注。`annotations` 的每项增加 `item`，不是对一项写的为 `null`。
- **`worker.turn_end`** 的 `content.artifacts[]` 增加可选的 `page`：`summary` 和各项的 `id`、`title`、`result`、`note`，`before`、`now` 只写是 `image` 还是 `text`。

API 214 的 `artifacts[]` 每版带报告类型和方案与结果的关系（[规划](../plans/2026-12-25-report-types/index.md)）。

- `kind` 是 `plan`（方案）、`result`（结果）或 `null`。plan 页和验收页从页面得出，普通文件取提交时的类型，`other` 和升级前的普通文件为 `null`。
- `follows` 是 `{ artifact, approved }` 或 `null`。只有验收页可在原文里用 `follows` 写明 plan 页版本（如 `A5-1`）。`approved` 表示用户对那份文件的这一版或更新的版本点过 LGTM，不看它后来的审阅状态。
- `followedBy` 是按交来先后列出的验收页编号，每份只看最新版，指向这份 plan 页任一版都算。其他文件为 `[]`。

API 212 新增「用户打开过没有」（[规划](../plans/2026-12-25-unreviewed-artifacts/index.md)）。规则见 [foundation/10](coordinator/foundation/10-components.md#没看过的文件)。

- **`artifacts[].unopened`**：这一版是交给用户看的文件（有 `page`、报告类型或 `forUser`）的最新版，用户没打开过，内容没清理。其余都是 `false`，旧版也是。
- **记下打开**：查看器显示哪一版就对哪一版调 `PUT …/artifacts/:n/versions/:version/opened`，见下表。
- **记录**：`file_check`，见「时钟的 `system.event`」一段。

API 178 新增请用户审阅文件（[规划](../plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md)）。规则见 [foundation/10](coordinator/foundation/10-components.md#请用户审阅)。

- **处理**：发消息时带 `review: [{ artifact: "A3-2", verdict: "lgtm" | "read" | "shelved" }]`，至少一项，一个文件最多一项，版本须存在，`text` 可以为空。只给 Router，限制同 `refs`。方案和无类型文件的 LGTM 要有请求且没撤回，搁置要文件仍在等。API 231 起，结果只能写意见或用 `read` 单独认可等用户看的最新版。类型按指定版本判断。`read` 混发正文、附件、`refs` 或其他表态，以及表态的类型用错，整条返回 400 `invalid_message`。已读只有在关联 Task 未 `done`、未 `dropped` 且同一请求没有别的文件在等时才记 `reply`，其余记 `info`。文件和版本必须满足上述审阅条件，否则整条返回 409 `review_not_open`。只搁置、没有话、意见和附件时 `expects` 是 `info`，不叫醒 Router。取消这条消息，文件回到之前的状态。
- **整体意见**：`refs` 里没有 `quote` 的 `{ to: "A3-2", text }`，任何文件都能写，长度同批注。读已发批注的接口里它的 `quote` 是 `null`。
- **全貌的 `reviews`**：请用户看过或用户提过意见的文件，按编号排，每个 `{ n, state, version, request: { entry, at, note } | null, entry, at, comments, reason, due, started }`（最后两个见上文 API 200）。`state` 是 `waiting`、`lgtm`、`read`、`comments`、`shelved`、`withdrawn`。`version` 在等的时候是请用户看的那一版，之后是处理或撤回的那一版，最新版看 `artifacts`。`entry`、`at` 是让它变成这样的那条记录，`comments` 是那条消息里对这个文件的意见条数。方案和无类型文件能不能 LGTM 看 `request` 是否为 `null` 和是否撤回。
- **`artifacts[]`** 增加 `forUser`（要用户看什么，Worker 原话）和 `about: { task, text } | null`：交它时 Worker 手上的 Task 和标题，没有 Task 时 `task` 为 `null`，`text` 是那一回合收到的第一句。
- **关注**：`{ kind: "review", entry, artifacts: [{ id, title, forUser, kind }], note, since, due }`，一次请求一条，只列还在等的文件的最新版。和 Question 按等待时间混排，在 Router 之后、Flag 之前。搁置的不计入任何「等你」。
- **其他**：`waitingFor` 增加 `review`（它交的文件在等，且没有替它问的题在等）。`write_overview` 的卡片带 `reviews`，是写卡片时在等和搁置的文件。搜索命中的 `user.message` 带 `review`。系统记录增加 `review_reminder`，`quiet` 带 `shelved`。用户认可的 Task，`evidence` 是标 `done` 之前用户给过 LGTM 或点过已读、为它交的每一份文件的那一版，分几次点也列全（见 [Task 的证据](coordinator/foundation/10-components.md#请用户审阅)）。

**顺便问（API 230）**　`POST /api/coordinators/:id/messages` 的 `text` 从第一个字符起匹配 `/^\/btw(?:\s|$)/i` 时，为这个问题新开一个只读 Worker。只有这里可带 `model?: CoordinatorModelChoice`，省略时用默认 Worker 配置。允许附件和回复引用。空问题、同时指定接收者、批注、裁定或模型不可用返回 `400 invalid_message`。

- 问题保留完整原文，`content.btw: true`，`expects: null`。在会话里接着问用 `to` 和 `via: "session"`，归档后自动启用，不能接管或交回。
- `worker.turn_end.content.btw.asked` 是问题的 `E:` 编号数组。成功时随下一批作参考（`info`），失败或中断只给用户。等额度自动恢复的回合先不带 `btw`。没有回合结束记录的失败用 `system.event` 的 `btw_failed`，带 `worker`、`asked`、`reason`（`start_failed`、`dead`、`ended`）和可选 `error`。
- 答完的问答等着随下一批送时，不算进 `router.pending.count`。
- 空闲 10 分钟后自动归档。走查可在 `VIBENCH_COORDINATOR_LIMITS` 里改 `btwArchiveMs`，不影响普通 Worker 的提醒。

**重复发送同一条消息**（API 185）：`POST /api/coordinators/:id/messages` 可带 `sendId`，调用方自己起，1–64 个字符，在一个 Coordinator 里不重复。没收到答复时用同一个 `sendId` 原样再发：已经存下就返回那一条（同样 201），不再写入，也不再检查附件、接管状态和 Coordinator 是否已结束，正文和第一次不同也不看。被拒绝的没有存下，同一个 `sendId` 可以再用。`user.message` 带着它（`entry.sendId`，截短的预览里也有），页面靠它认出推送来的是自己发的哪一条。不带 `sendId` 时每次都写一条新的。

API 175 给 `POST /api/coordinators/:id/messages` 和 `user.message` 的内容增加可选的 `refs`。空数组按省略处理。最多 50 项，按请求顺序保存，`entry.links` 按首次出现的顺序列出不重复的目标。

- 回复用 `{ to: "E:129" }`，目标须在当前 Coordinator 中且对 Router 可见。接管期间的私密消息、已取消的消息都按不存在处理。
- 批注用 `{ to: "A3-2", quote, text }`。须指定存在的版本。引文和批注都不能只有空白，分别最多 2,000 和 8,192 个字符（同旧版审阅，按 JS 字符串长度）。引文来自渲染后的页面，Server 不和文件比对。有批注时外层 `text` 可以传空串。发批注不回答或取消 Question。
- 有指向时只给 Router，不能带 `to`、`via`，正文也不能以合法的 `@名字` 开头，即使该 Worker 不存在。违反上述规则返回 400 `invalid_request`，整条不写入。

API 147 新增命令行公开标题的确认和收回。确认、收回、编辑标题和改写都只接受网页登录。三种命令行客户端令牌、Issue 会话、Coordinator 主会话和 Worker 的会话凭据在主端口调用这四个接口都返回 403。子设备入口沿用路径限制，返回 404。

确认按条生效。Server 在同一个事务中重新读取当前原文、标签和设备名，只记录文字完全一致且当前可以放出的条目。重复确认保留原确认时刻。修改文字或隐藏标题会清除该条确认。原文变化或需要检查时，公开版不再使用该标题。收回会清空该 Coordinator 的全部确认，包括原文已变化的记录，保留公开标题本身。

API 146 新增工作报告导出。网页登录和命令行客户端的读权限可指定 Coordinator ID。Worker 只能用 `current`，Server 按会话登记解析所属 Coordinator。指定其他 ID、主会话和 Issue 会话均返回 403。客户端另可读 `GET /api/coordinators`。

公开版只使用 `confirmedText` 与现有文字一致、原文未变、未隐藏且检查通过的标题。其余任务显示「未公开的任务」，角色只显示 Agent 种类，报告标题用「工作报告」。`titles` 按任务统计已放出、未确认、待检查、缺少和隐藏的数量。完整版原样保留内部标题、名字和时刻，不读确认记录，`titles` 为 null，文件名末尾带「（含内部标题）」。两版的统计使用主机当地时间。提交不可用时仍返回报告，`commits.reason` 说明原因。

模板默认取 `VIBENCH_WEB_DIST/export/work-report.html`。开发环境和 `pnpm stack up` 可用 `VIBENCH_WORK_REPORT_TEMPLATE` 指定模板文件的绝对路径。

API 143 支持工作报告公开标题。两条写接口都返回 `CoordinatorWorkReportLabels`（`{labels, rewrite}`），不存在的 Coordinator 返回 404。按 `coordinator`、`task:编号`、`role:原名` 保存，原文改变后旧标题失效。改写只处理缺项，同一原文的用户修改、隐藏和放行都保留。Agent 标了问号或超过 24 字的标题带 `check: true`。

读报告可查看 `rewrite`。无记录或全部成功为 null，否则含 `state`、补问次数 `asked`、`startedAt` 和 `error`。进行中为 `running`，补问两次仍缺部分为 `partial`，没有有效回复、设备离线、会话失败或超过 5 分钟为 `failed`，原因在 `error`。已经收到的标题保留。

API 142 单独读取工作报告的 Git 提交。按项目目录和 Worker 工作目录去重，忽略已删除的目录。任一仓库读取失败或超过 5000 条时整份提交不可用，工作报告仍可读。范围从创建到结束或本次读取，写成时间和标题相同只算一次。

归属按同一设备上全部会话的 Git 命令起止时间判断，两端各放宽 1 秒。直接提交读 `input.command` 或 Antigravity 的 `input.CommandLine`。先接上反斜杠续行，再按换行、`;`、`&` 和 `|` 分段，避免把 `git diff` 和后面命令里的 `merge` 拼成一次提交。这是启发式判断，没有解析完整的 shell 语法。

同一提交的任一副本在命令输出里出现哈希前七位，且只有一个候选会话有这样的输出时，优先归给它。旧清理规则保留的命令中，脚本名或参数提及 `commit`、`release` 的间接提交也可用这条证据。只在摘要或说明里提到提交，不能据此把提交归给它。

没有哈希证据时，只为本人写成的提交按时间认领。原来按摘要和整个输入匹配到多条会话的，排除其中一条也不能让另一条自动认领。原来只命中一个会话且它有直接提交命令时，新认出的命令如果写明了别的提交标题，或只做 `merge --ff-only`，保留原来的归属。其他情况下，直接提交命令只命中一条会话才能认领。

确认 Worker 后，按写成时刻找工作段，允许 5 秒时差，仍找不到时取此前最近一段。中途加派按生效时间算，最多取到段尾。认不出的只保留本人在有 Worker 工作时写成的提交，`worker` 和 `title` 为 null，`tasks` 为空，不计入成果。

API 141 新增工作报告。读取只查主机记录，设备离线也可用，不调用 Agent，不向 Thread 写记录。时间均为 ISO 时间。没有标题时 `title` 为空字符串。回放终点为 `endedAt ?? asOf`，Worker 的 `open` 和 `spans` 中 `to: null` 表示到该时刻仍未关闭或交回。`spans.tasks` 是开始时最近一次指派的全部 Task 编号，中途加派从各 Task 的 `assigned` 取生效时间，同一工作段只计一次。用户每次提交回答只记一条 `you`，不含消息和回答正文。

API 139 在概况的 `status` 部分加 `overviewCard.previous`，值为最近一次写成的 Overview 的 `{seq, at}` 或 `null`。Thread 的 `user.message` 可带 `overview: true`，`write_overview` 的 `router.call` 可带 `overview: CoordinatorOverviewCard`。其中 `returned` 表示要求补写的首稿，`raw` 保存无法归线的原文，`unplaced` 保留未归线编号。换会话原因增加 `overview`。

`GET /api/coordinators/:id` 返回 `{ rev, lastSeq, stableSeq, readSeq, digests, parts }`。概况分为 `summary`、`meta`、`router`、`status`（含 `recap`）、`tasks`、`decisions`、`flags`、`reminders`、`workers`、`workerStates`、`archivedWorkerStates`、`questions`、`artifacts`。两组 Worker 观测按是否归档分开，合起来按登记顺序显示。首次读取省略 `have`，返回全部。后续可以带 `?have=份名.摘要值,份名.摘要值`，`parts` 只返回没带或值不同的份，`digests` 始终返回所有份的摘要值（各自 JSON 的 SHA-256 前 128 位，十六进制）。忽略未知份名，格式错误返回 400。新建及 Deck 开工响应中的概况仍是合并后的形状。

Task 和 Flag 带 `checkMute: { until, reason } | null`（API 180）：Router 让系统在 `until` 之前不查它。响应时已经过期的给 `null`。页面开着时到期不推送，由页面自己按 `until` 收起。

所有概况里的 Task 只给正文开头最多 200 个 Unicode 码点的 `summary` 和最新备注 `latestNote: { by, at, text } | null`，保留其余字段。Worker 的 `lastMessage.text` 保留首个非空行，最多 200 个码点。完整消息仍在 Thread。

全貌的 `recap.last` 给上一条手动消息的 `seq`、`at`、`text` 和后续记录数 `after`，`earlier` 按从近到远给再往前两条，`previous` 给上次 `/recap` 的 `seq`、`at`。没有记录时分别为 `null`、`[]`、`null`。发送仍用原消息接口。Thread 的 `user.message.content.recap` 为 `true` 时代表请求，两个成功的 `router.call` 的 `content.recap` 为 `{from, until}`（含两端的编号），`write_recap` 的 `args` 是 `CoordinatorRecap`。通知用 `headline`，首页保留原 `settledReply`。

带标签开工时，首条 `user.message` 有 `deckStart: {firstSeq, prefixEnd, userTextStart, issues}`。每个标签按带入顺序返回 `{id, number, title}`，标题取读取时的 Issue 标题。之后修改 Issue 标题只更新标签显示，首条正文、两个位置和 Coordinator 初名不变。分页、截断预览和按 seq 取全文都给同一份元数据，两个位置是全文中自动句末尾和用户原文起点的 UTF-16 下标。无标签不带该字段。

在 `coordinator.yaml` 的 `coordinator` 段可写 `context_limit: 350000`（1,000 到 10,000,000 的整数，单位 token）。只影响 Router。详情的 `meta.preference.router.contextLimit` 是创建或重新读取时的文件值，文件未写或旧快照缺键时为 null。删键后重新读取恢复主机或内置默认值。`set_preference` 只可重新读取，不能直接设置此项。

同一段还可写 `checks`，管 Task、Flag 和文件的检查（规则见 [foundation/12](coordinator/foundation/12-sessions-clock-faults.md#时钟)）。

```yaml
coordinator:
  checks:
    task_after: 20m      # 一个 Task 没人做多久提醒 Coordinator，5 分钟到 24 小时
    flag_every: 3h       # 工作时段里隔多久看一遍开着的 Flag，1 到 24 小时
    file_every: 1h       # 工作时段里隔多久看一遍用户没打开过的文件，15 分钟到 24 小时
    mute_task_max: 24h   # 一个 Task 的检查一次最多静音多久，最长 30 天
    mute_flag_max: 7d    # 一个 Flag 的检查一次最多静音多久，最长 30 天
```

时长写成数字加 `m`、`h`、`d`。没写的取主机的默认值（上面这几个）。写错时整份文件不用，问题列进诊断。安装版确认升级后只搬一次 `work_hours`。主机还没有设置时沿用全局文件的工作时段，休息一律不自动开。项目的时段不搬。两处都去掉该项，保留注释和其他内容。以后请在「autopilot 和工作时段」设置，文件里再写会报错。dev 只读，不改文件。

`meta.preference.router.checks` 是 `{ taskAfterMs, flagEveryMs, fileEveryMs, muteTaskMaxMs, muteFlagMaxMs }`，`meta.preference.router.workHours` 是字符串数组。没写的是 null，旧快照没有这两项，或 `checks` 里没有 `flagEveryMs`、`fileEveryMs`。现在按什么在查看 `meta.checks`：`{ workHours, taskAfterMs, flagEveryMs, fileEveryMs, muteTaskMaxMs, muteFlagMaxMs, worktreeAfterMs }`（最后一项从 API 204 起），文件没写的已经换成默认值。`set_preference` 同样不能设置这两项。重新读取配置后，正在计时的 Task 按新值算。

顶层还可写 `quota_alerts`，额度剩得太少时把写好的要求交给 Coordinator（API 189，规则见 [foundation/12](coordinator/foundation/12-sessions-clock-faults.md#时钟)）：

```yaml
quota_alerts:
  - agent: claude          # claude、codex 或 agy
    below: 5               # 7 天的额度剩余不到百分之几时提醒，1 到 99 的整数
    instructions: |        # 原样交给 Coordinator，1 到 2000 字
      不再用 Opus 和 Fable 开新的 Worker，Sonnet 可以继续用。
```

最多 10 条。同一个 `agent` 可以写几条不同的线，`agent` 和 `below` 都相同的算写错。规则里有不认识的键（比如 `window`）也算写错。写错时整份文件不用，问题列进诊断。`meta.preference.quotaAlerts` 是 `{ agent, below, instructions }[]`，没写是空数组，旧快照没有这个键。`set_preference` 不能设置它，重新读取时取文件的新值。开关是 `meta.features.quota_alerts`，不来自文件，缺键算开，重新读取和改设置都不动它，经 `PATCH /api/coordinators/:id` 改。

顶层的 `worktrees` 管闲置提醒期限、从未派过 Worker 或有进程占用时的回收期限。其他已提交并合入的在最后一个 Worker 归档或 Coordinator 结束约 1 小时后回收（API 226，规则见 [foundation/12](coordinator/foundation/12-sessions-clock-faults.md#时钟)）：

```yaml
worktrees:
  recycle_after: 7d        # 1 小时到 90 天，写法和上面的时长一样
```

`meta.preference.worktrees` 是 `{ recycleAfterMs }`，没写是 null，旧快照没有这个键。`set_preference` 不能设置它。`meta.checks.worktreeAfterMs` 是实际生效的长时限。

`POST /api/coordinators` 和 Deck 开工可各自指定 `features.notify_router` 和 `features.worker_messages`，省略按 `coordinator.yaml` 的 `coordinator.notify`、`coordinator.worker_messages`。Worker 中途通知默认不接收，Worker 互发消息默认允许。`meta.features` 总是返回每一项的实际值，已有值保留，缺键按默认。`preference.router.notify`、`preference.router.workerMessages` 记录配置，单次覆盖记 `by: start`，重新读取时保留。中途调整只保证新开的 Worker 生效。

`worker.message` 的 `content.text` 为原文，`session`、`turn` 指发送方。`to: router` 的新通知为 `act`，旧通知仍为 `info`。互发为 `info`，`to` 指收件人，`inputSession` 指接收会话，输入来源 `coordinator_worker`。`input_failed` 或 `input_unknown` 只关联一条互发消息时带 `from`，并以 `act` 叫醒 Router。

所有入口使用登录 Cookie 与版本闸门。Issue 会话凭据得到 `403 session_not_allowed`，CLI 凭据得到 `403 client_not_allowed`。没有有效登录时得到 `401 unauthorized`。Coordinator 的 MCP 凭据用于下文的工具调用。

| 请求 | 成功响应 |
|---|---|
| `PUT /api/coordinators/:id/read`，正文 `{ seq: 12 }` | 200，`{ readSeq: 12 }`。同一用户在同一 Coordinator 的所有登录取最大值。已结束也能写。仅接受 1 至末条 seq 的整数，空 Thread 或越界返回 400 `invalid_request`，Coordinator 不存在返回 404 `not_found`。不增加 rev、不写 Thread、不唤醒 Router、不推送。 |
| `PUT /api/coordinators/:id/deputy-seen`（API 200），正文 `{ seq: 12 }` | 看过 deputy 替他选的题，到这一条为止。返回 200 `{ deputySeenSeq }`，规则同上一行：只往后推，超出 Thread 的范围返回 400，已结束的也能调，Coordinator 不存在返回 404。不改已读位置。 |
| `PUT /api/coordinators/:id/presence`（API 145），正文 `{ idleMs: 0 }` | 200，`{}`。距上次输入的毫秒数须为 0 到 600000 的整数，否则 400，Coordinator 不存在返回 404。用 Server 当前时间减去这个间隔，只推进本用户已有记录的 `active_at`。无已读记录时忽略，不改已读位置、rev 或 Thread，不唤醒 Router。 |
| `GET /api/coordinators` | 200，`{ rev, coordinators }`。先列 open，再列 ended。组内按最后一条 Thread entry 的时间倒排，空 Thread 用创建时间，同时间按 ID 排。只有出现过 `user.message` 才算 `started`。关注最多返回 20 条，需要用户处理的 Router 在前，其次为等待回答的 Question 组和等用户审阅的文件（API 178，两类按开始时间混排），再列打开、挡路、没有报告已处理的 Flag。同类按开始时间升序，`attentionCount` 是截断前的关注条数。每个仍有未答题的组占一条，`askedEntry` 为组标记，`n` 取最小的开放题号，`count` 只数该组还在等的题，标题和影响取其中第一题（API 190，以前已取消的也算）。汇总还带当前用户的 `readSeq`（没写过为 `null`，全貌顶层同值）和 `settledReply: { seq, at, preview } \| null`。后者取最近一次可信 Router 非空回复，结束时没有未完成 Task、在工作或等待的 Worker、开放题、待触发提醒、待处理输入或在途回复。仅整理空闲 Worker 的回合不覆盖。预览取首句，最多 160 个 Unicode 码点。历史不回推，读过仍保留，不计入关注。共享推送 `coordinator.updated` 的 `readSeq` 固定为 `null`，客户端保留同账号已有的较大值。 |
| `POST /api/coordinators`，正文 `{ projectId, provider?, routerMode?, routerModel?, features? }` | 201，全貌包含 `rev`、汇总、设置与模型快照（`meta.preference` 和 `meta.defaults`，见「Agent、Model 与 Effort」）、Status、Tasks、Decisions、Flags、Worker 登记与观测、Router 和 Thread 水位。`router.session` 是当前这条 Router session 的 `{ n, id, mode, choice }` 或 `null`。`mode` 和 `choice` 是开这条会话时的快照，`choice` 含 `{ agent, model, effort }`。新建和 `initial_instructions` 用设备的好答案，不等检查；按它没有 Coordinator 能用的模型时，等现场结果再决定拒不拒绝。新建时 `routerMode` 可取 `isolated` 或 `in-project`，省略时按配置文件的 `router.read_project`（内置值为 `isolated`）。|
| `GET /api/coordinators/:id?have=…` | 200，分份概况，见上文。 |
| `GET /api/coordinators/:id/work-report` | 200，`CoordinatorWorkReportResponse` 含 `report`、公开标题 `labels`、改写状态 `rewrite`、供公开标题检查的设备名和主机名 `checkNames`。Coordinator 不存在返回 404。 |
| `GET /api/coordinators/:id/work-report/export` | 200，`CoordinatorWorkReportExport`。默认公开版，`internal=1` 为完整版，其他值或重复参数返回 400。`html=0` 不读模板，`html` 为 null。没有 Worker 返回 409 `report_empty`，模板缺失或无效返回 503 `report_template_missing`。 |
| `PUT /api/coordinators/:id/work-report/confirmed` | `CoordinatorWorkReportConfirmationInput`，正文 `{labels: [{subject, text}]}`，text 是页面显示的字符串。跳过不符合条件的条目。200 返回更新后的 `CoordinatorWorkReportLabels`，格式错误返回 400。 |
| `DELETE /api/coordinators/:id/work-report/confirmed` | 无请求体。200 返回清空确认后的 `CoordinatorWorkReportLabels`。两个接口在 Coordinator 不存在时均返回 404。 |
| `POST /api/coordinators/:id/work-report/rewrite` | 无请求体。200，改写缺项，启动失败也看 `rewrite`。正在改写返回 409 `rewrite_running`。 |
| `PUT /api/coordinators/:id/work-report/labels` | `{labels: [{subject, text, hidden, allowed}]}`。200，批量保存为用户修改，清除检查标记。隐藏可传 null，否则须有单行文字。放行仅对已保存的相同文字有效。无效输入返回 400。 |
| `GET /api/coordinators/:id/work-report/commits` | 200，`CoordinatorWorkReportCommits`。有结果返回 `{state: 'ready', commits, elsewhere}`，`elsewhere` 只计其他会话的次数。无结果为 `{state: 'none'}`，设备离线、需升级或读取失败为 `{state: 'unavailable', reason}`。Coordinator 不存在返回 404。 |
| `GET /api/coordinators/:id/tasks/:n` | 200，单条完整 Task，含 `content` 和按写入顺序排列的全部 `notes`，Router 作者为 `null`。编号须为正整数，Task 不存在返回 404。 |
| `POST /api/coordinators/:id/preference/reload`，正文 `{}` | 200，`{ rev, summary, meta, dropped }`。保留启动选择，模型已不可用时回到文件。`dropped` 列出丢弃的覆盖路径。写 `preference_changed` 供 Router 下一批参考。两份都没有返回 404 `coordinator_preference_missing`，任一文件出错返回 422 `coordinator_preference_invalid`（中文提示只列出错文件和原因，格式错误标明行号），Router 无可用模型返回 422 `coordinator_model_unavailable`，已结束返回 409 `coordinator_ended`，离线返回 503 `dispatcher_offline`。失败保留原配置。 |
| `GET /api/coordinators/:id/question-groups/:group` | API 183。200，`{ askedAt, answer }`，打开一组的详情时才读。组标记是 `askedEntry`，待发的组也能读。`askedAt` 是发给用户的时间，从没发出是 `null`。`answer` 是提交回答的那条 `user.answer`，`{ seq, note }`，`note` 是整组补充，没写是 `null`；没提交过、全被取消是 `null`。组不存在返回 404。 |
| `POST /api/coordinators/:id/question-groups/:group/answer`，正文 `{ answers: [{ n, option?, text? }], note?: string, change?: true }`（`change` 见上文 API 200） | 200，`{ rev, questions, entry }`。组标记是提问时的 `askedEntry`，回执中的 `questions` 含该组所有题。每题可选一项、给自由文字或两样都给。整组补充 `note` 全为空白时省略，否则与逐题答案原样保存在同一条 `user.answer` 的 `content` 中，只唤醒一次 Router。请求内的题号必须来自该组且各出现一次，忽略非开放题的内容。漏填的开放题转成 `skipped`，允许提交空数组跳过全组。组不存在返回 404 `not_found`，没有开放题返回 409 `question_not_open`，已结束返回 409 `coordinator_ended`。 |
| `POST /api/coordinators/:id/question-groups/:group/cancel`，正文 `{ numbers: number[], reason?: string }` | API 220。按 `askedEntry` 一次取消 1 至 6 道已发出的开放题，包括 deputy 正在看的题。非本组、重复、非正整数或额外字段返回 400，组不存在返回 404，选中题已处理返回 409 `question_not_open`，整批不写。成功返回 200 `{ rev, questions, entry }`，含整组题和一条 `system.event`。`cancelledBy` 为 `user`，空白原因存 null，其余原样保留。未选题不变。 |
| `POST /api/coordinators/:id/messages`，正文 `{ text, sendId?, handled?, refs?, review?, attachments?, to?, via?, takenOver?, reactivate?, model? }` | 201，`{ rev, entry }`。逐字保存，`entry.to` 给出接收者。`sendId` 见「重复发送同一条消息」，`handled` 见上文 API 199。`to` 是 Worker 的名字，优先于开头的 `@名字`。`via` 只接受 `session`，表示在 Worker 的会话里发话，此时必须带页面显示的 `takenOver` 布尔值，归档时为 `false`。其他入口不带它。`reactivate` 为布尔值，明确给出 `to` 和 `reactivate: true` 才能重新启用归档的 Worker。`via` 和 `reactivate` 都须同时指定 `to`。Worker 会话中发送时用 `{ text, to: 名字, via: "session", takenOver, attachments }`；从 Router 输入框点名时用 `{ text: "@名字 …", attachments }`。遇到 `coordinator_worker_archived` 时保留草稿与上传 ID，用户确认后原样重发，补 `to` 和 `reactivate: true`。`attachments` 是 `POST /api/attachments` 的上传 ID（API 92）：最多 20 个、不重复、同一个登录上传的、没过期、名字不重复，否则整条 `409 attachments_invalid`、什么都不写；带了附件时 `text` 可以是空白。收下时上传的字节搬进 `coordinator_files`，entry 的 `placement.held` 是 `attachments`，附件放到设备上之后才放行（它和它后面的话都等着）；放不上去的记 `dropped` 和一条 `attachment_delivery_failed`，给 Worker 发的新记录带 `worker` 名字，在会话里发的还带 `via: "session"`。后面的话照常走。给 Worker 的话还可处于 `placement.held: "worker"`，表示在等同一 Worker 的先前输入或会话记录；真正交付后 `inputSession` 才指向接收输入的会话。见「Coordinator 的文件（API 92）」。 |
| `POST /api/coordinators/:id/messages/:seq/cancel`，正文 `{}`（API 121） | 200，`{ rev, entry }`。取消用户还没交给任何人的话：发给 Router 的 `placement.inBatch` 为空，且 `held` 为空或 `attachments`；发给 Worker 的 `held` 是 `attachments` 或 `worker`。entry 变成 `held: "dropped"`、`heldDetail: { kind: "cancelled", at }`，不再计入 `router.pending`，Router 和 Worker 读不到。重复取消返回同一条，`at` 不变。没有这条或不是 `user.message`，返回 404 `entry_not_found`。已结束返回 409 `coordinator_ended`。 |
| `PATCH /api/coordinators/:id`，正文 `{ title?, quotaAlerts?, autopilot?, noticeMute? }` | 200，`{ rev, summary, meta }`。至少给一项，未知键或空正文返回 400。`title` 去掉首尾空白后为非空单行，最多 80 个 Unicode 码点。`quotaAlerts`（API 189）是布尔值，打开或关闭这个 Coordinator 的额度提醒，和现在一样就什么都不记。`autopilot` 见上文 API 232。`noticeMute`（API 213）是 `{ until }` 或 `null`：不再提醒用户这个 Coordinator 的事，直到 `until`（带时区的 ISO 时间），`until` 为 `null` 是一直到取消；整个是 `null` 就是取消。时间由页面按用户那台设备的时区算好，不晚于现在的返回 400 `invalid_request`，几项里有一项不成就都不改。不写 Thread，不叫醒 Router，发 `coordinator.updated` 和 `deck.changed`。summary 里的 `noticeMute` 是 `{ until, since }` 或 `null`，`since` 是 Server 记下的设置时间；**过了期照原样给，到期也没有推送**，读的人自己和现在比。已结束返回 409 `coordinator_ended`。 |
| `PUT /api/coordinators/:id/guidelines`，正文 `{ lines, was }` | 200，和 `PATCH` 一样。`lines` 是改完后的整个列表，逐字保存，和现在一样就什么都不记。`was` 是用户开始改时看到的列表，和库里的不一样返回 409 `guidelines_changed`，什么都不写。超过 20 条、一共超过 4,000 个 Unicode 码点，或有一条只有空白，返回 400。已结束返回 409 `coordinator_ended`。 |
| `POST /api/coordinators/:id/end`、`…/reopen`，空正文 | 200，`{ rev, summary, meta, router }`。End 写入 `endedAt` 并请求停止 Router 和 active Worker，保留历史。Reopen 清除结束时间，恢复处理；没归档的 Worker 所在的 worktree 已经回收的，先在原处接回来，接不回来不影响这次请求（API 204）。Thread 上各记一条 `system.event`（`coordinator_ended`、`coordinator_reopened`）；程序自己结束的那条多带 `cause: 'system_upgrade'`（API 93），这个接口结束的不带。 |
| `POST /api/coordinators/:id/router/retry` | 200，`{ rev, summary, router }`。 |
| `POST /api/coordinators/:id/router/interrupt`，正文 `{ batch }`（API 192） | 200，`{ rev, summary, router }`。用户停下 Router 正在处理的这一批，`batch` 是页面上看到的块号（`router.currentBlock`）。那一批已经结束，或已经要求过，都什么都不改，返回最新状态。Router 停下、等额度或等设备时返回 409 `coordinator_router_not_processing`，已结束返回 409 `coordinator_ended`。规则见 `coordinator/foundation/08-thread.md`「打断 Router」。 |
| `POST /api/coordinators/:id/router/switch-threshold` | API 156。正文 `{ sessionId, expectedOverrideTokens, windowTokens, tokens }`，前三项取自开始编辑时的当前会话 ID、显式覆盖和窗口容量，后两种读数可以为 null。成功返回 200 和 `{ rev, summary, router }`。只更新当前会话的阈值，通过 `coordinator.updated` 通知补读，不发消息、不重试、不写 Thread。 |
| `POST /api/coordinators/:id/router/switch-model` | API 148。正文为 `{ model: { agent, model, effort } }` 或 `{ followFile: true }`。后者只采用文件中的 Coordinator 模型，移除这项覆盖。设置与换会话请求一起提交，返回同 switch-session。每次修改记一条 `switch_requested`，带 `model`，回到文件时另带 `followsFile: true`。相同选择不写入。不可用 422，离线 503，已结束 409，不存在 404。 |
| `POST /api/coordinators/:id/router/switch-session` | 200，`{ rev, summary, router, switched }`。`none` 表示第一条会话尚未开。`next` 表示已记下要求，等下一批输入且会话满足切换条件时换；第一次记下时 Thread 末尾多一条 `switch_requested`（API 113），已经要求过的不再多。`now` 表示 Router 停在未处理完的批次上，已当场发起一次新会话的尝试：新会话开不出来（例如隔离目录给不出）时，响应里 `router.switchRequested` 仍是真、`router.reason.code` 是 `start_failed`，要求留到之后第一条开出来的会话，Web 据此说没换成。 |
| `POST /api/coordinators/:id/workers/:name/switch-session` | 200，`{ rev }`。给已开启 `full_context` 的活跃 Worker 记下换会话的请求，在它空着且收到下一条输入时生效。 |
| `POST /api/coordinators/:id/workers/:name/interrupt` | 200，`{ rev, entry }`。记下 `interrupt_requested` 并请求打断当前回合。回合结果由后续的 `worker.turn_end` 给出。 |
| `POST /api/coordinators/:id/workers/:name/archive` | API 154。空请求体，200 返回 `{ rev, entry }`。用户归档 active Worker，停止当前会话，清除接管和置顶，保留历史与颜色。尚未送到的输入标为 `dropped`，原因是 `worker_archived`。同一事务记入唤醒 Router 的系统消息。 |
| `PATCH /api/coordinators/:id/workers/:name`，正文 `{ pinned?: boolean, color?: WorkerColor \| null }` | API 151。至少一项，200 返回 `{ worker }`。归档时置顶返回 409 `worker_archived`。未知颜色或空修改返回 400，找不到 Worker 返回 404。Coordinator 结束后仍可修改。只通知页面，不记入 Thread。 |
| `POST /api/coordinators/:id/workers/:name/take-over` | 200，`{ rev, entry }`。用户接管 active Worker，记 `taken_over`，不叫醒 Router。 |
| `POST /api/coordinators/:id/workers/:name/hand-back`，正文 `{ summary: boolean }` | 200，`{ rev, entry }`。结束接管。`false` 只记 `handed_back`（`summary: false`），不给 Worker 送输入。`true` 和旧记录一样，请 Worker 给 Router 写总结。现有会话收到的这条输入在 items 中带 `origin: 'coordinator_handback'`，换会话时并入带 `coordinator_brief` 的那条输入。 |
| `GET /api/coordinators/:id/thread` | 200，`{ rev, entries, blocks, hasBefore, hasAfter, lastSeq, stableSeq }`。互斥的 `after`、`before` 按 `seq` 排他翻页，`after=0` 从头读。默认取最新 50 条，`limit` 可在 1–200 之间，页内升序。块摘要包含页中所有引用的块与最近十次尝试。 |
| `GET /api/coordinators/:id/thread/:seq` | 200，`{ rev, entry, blocks }`。取全文和相关块。分页预览的 JSON 正文超过 64 KiB 时会裁短并标 `truncated: true`。 |
| `POST /api/coordinators/:id/search`，正文 `{ query, scope, before?, limit? }`（API 169） | 200，`{ hits, totals, before }`，没有 `rev`。在整个 Thread 和它的 Worker 会话里找，见下面「搜索 Thread」。只读，不推送，已结束也能搜。不存在返回 404 `not_found`。`query` 超过 256 个字符、`scope` 不认识、`limit` 不在 1–100、`before` 不是上一页给的游标，返回 400 `invalid_request`。 |
| `GET /api/coordinators/:id/cards?kind=recap\|overview`（API 205） | 200，`{ cards: [{ seq, at, headline }] }`，最新的在前，不分页，和 Thread 读到哪里无关，结束后也能读。`seq` 是写成它的那次调用，和 Thread 上卡片的位置相同。同一批写了两次只给后一次；被拒的、没写成的、被退回还在补写的 Overview 不给。`at` 对 Recap 是那一批最后一条 `/recap` 发出的时间，对 Overview 是写成的时间，和各自卡片上写的一致。`headline` 是 Markdown：Recap 的总结，Overview 最值得注意的那句，没有就是几条线的名字，再没有是原文第一行。缺 `kind`、值不对或多了别的参数返回 400。 |
| `GET /api/coordinators/:id/blocks/:n` | 200，`{ rev, block, attempts }`。最外层的 `attempts` 给出全部尝试。 |
| `GET /api/coordinators/:id/workers/:name/items` | 200，`ItemPage` 加实际 `sessionId`。省略 `session` 查当前登记，指定登记序号可查历史。 |
| `GET /api/sessions/:sessionId/items`、`…/items/:itemId` | 支持实际 `as_` 会话 ID。校验会话包的 owner 和 Coordinator 的登记，按实际会话读 `ItemPage`（含 `turnsBefore`）或 `{ item: ItemWithDetail }`。其余通用会话路由仍由 Issue 会话服务处理。 |

Worker 专用分页、通用分页、单条详情和 `session.item.created`、`session.item.updated` 都带实际 `as_` 条目的持久化 `turn`。有回合号时是数字，未分配时是 `null`。旧 Issue 会话条目省略 `turn`。`turnsBefore` 仍随分页返回，含义见「会话视图」。

API 172 起，Question 按编号升序在全貌中返回，状态为 `proposed`（还没发给你）、`open`、`answered`、`skipped`、`cancelled`。`proposedEntry` 为 Worker 提题的 `worker.call` 编号，Router 自写题和历史数据为 `null`。待发时 `askedEntry` 暂用 `proposedEntry`，不可回答、没有通知或关注。`worker.turn_end` 可带 `proposed` 题号数组。批次结束仍待发的题号放在 `proposal_reminder` 的 `links` 里。放行或新写后 `askedEntry` 是 `ask_user` 的编号，同组 1 到 6 题，只能回答 `open` 的题。等待从放行或新写起算。`links` 优先指向提题的可见回合，缺失时取提问时最近送达的 Worker 回复。`sources` 由读取时计算，列出有正文的回复 ID（`E:n`）。优先取 `links` 指向的 Worker 回复，没指定就按序取唤醒这轮 Router 的同批 Worker 回复（`inBatch` 等于提问的 `byBatch`），最后加上这轮 Router 已经写出的回复。全貌和回答结果都给出该字段，原文按 seq 读单条 entry。答题提交在同一事务收束组里全部开放题，记录登录账号，写一条 `user.answer` 并交给 Router。Entry 的 `content.answers` 按题号排序，每项为 `{ n, option?, text? }` 或 `{ n, skipped: true }`，`links` 含提交前仍开放的题。旧 entry 的 `{ option?, text? }` 仍可读。

API 173 起，全貌和单条 Task 都带 `approval`。仅 `done` 返回对象，其余为 `null`。`kind` 是 `independent`、`user`、`self` 或 `coordinator`（见 [Task 的认可规则](coordinator/foundation/09-task.md#status)）。`by` 是认可回合的 Worker 名，没有则为 `null`。`approvalEntry` 指向认可记录，`staleSince` 指向认可后第一个对 Router 可见的实现者交回记录，两者都是 Thread 序号，没有时为 `null`。后续交回会更新全貌的 Task 摘要指纹，不要求 Task 自身的 `updatedAt` 变化。`evidence` 是 Artifact 版本编号的列表：Worker 的回合认可的，是那个回合交的；用户认可的，是用户给过 LGTM 或点过已读的那几份（见 [Task 的证据](coordinator/foundation/10-components.md#请用户审阅)）。

全貌和返回 `router` 的命令响应带 `router.authSource`、`router.authMismatch`。全貌的 `workerStates[]` 也带这两个字段，按 `name` 对应 `workers[]`。来源为当前会话本次运行观测到的字符串。没有当前会话或未观测到时是 `null`、`false`。历史 Provider 未知时不判不一致。Router 与 Worker 的历史 `auth_mismatch` 条目都可按实际会话 ID 从通用会话 items 路径读取，Worker 也可按原专用路径读取。

API 176 起，全貌和返回 `router` 的命令响应带 `router.retrying`，`workerStates[]` 和 `archivedWorkerStates[]` 每项带 `retrying`，含义同会话视图的 `retrying`，看的是当前会话，没有当前会话时为 `null`。它变化时照常推 `coordinator.updated`，反复重试而内容不变时，读到的那一份也不变。

全貌及返回 `router` 的命令响应都带 `router.sessions`，每项为 `{ n, id }`，按序号 `n` 升序返回本 Coordinator 的全部 Router 登记。无登记时为空数组。当前登记仍由 `router.session` 指出。首轮未在 Thread 写输出就失败的 Router 被替换后，其登记仍在列表中，可用该 `id` 读取原认证项。列表和 `coordinator.updated` 的 `summary.router` 沿用原有摘要字段。

`router.session` 除了 `n`、`id`、`mode` 和打开时的 `choice`，还有当前的实际情况（API 122）：

| 字段 | 含义 |
|---|---|
| `startedAt` | 会话登记的时间。空闲释放后进程再起来，它不变 |
| `lastActivityAt` | 最近一次输出、交给它输入、回合开始或回合结束，取最晚的。什么都没有时是 null |
| `observedEffort` | Agent 说它实际用的 effort，每次启动时记一次。`choice.effort` 是 null 时，用哪一档由 Agent 定，只有这里知道。Agent 没说、或会话从协议 v33 之前一直跑到现在，是 null |
| `contextUsage` | 形状和 Worker 观测里的一样，还没有数据时是 null |
| `contextSwitch` | API 156。本 Coordinator 的默认值 `defaultTokens`、本条会话的显式覆盖 `overrideTokens`（跟随默认时为 null）、生效值 `tokens` 和当前用量是否实测 `measured`。用量未知或只有估算时为 false。无当前会话时 `session` 仍是 null。 |

自动换会话只比较实测的 `contextUsage.usedTokens > contextSwitch.tokens`。会话覆盖优先，其次按配置快照、主机、内置 300,000 token 的顺序取默认值。保存后，下次空闲投递或可复用会话的重试按新值判断，已经开始的投递不变。重新读取配置、空闲释放和重启保留本条登记的覆盖。本 Coordinator 的默认值后来与覆盖相等时，覆盖仍然存在。换到下一条登记就跟随本 Coordinator 的默认值。Worker 的阈值不受影响。

`switch-threshold` 的 `tokens` 传正整数倍的 1,000，须严格小于窗口容量。合法值恰等于默认时清除覆盖。传 null 直接恢复默认，即使默认不是整 K、超出窗口、窗口未知或已变化也可恢复。所有数字都须为安全整数。字段、步长或范围不合法返回 400 `invalid_request`。Coordinator 不存在返回 404，已结束返回 409 `coordinator_ended`。当前会话或原覆盖不符、已要求换会话或换模型、非空目标的窗口未知或与提交值不同，均返回 409 `router_threshold_changed`，客户端补读后再编辑。单纯的用量更新不构成冲突。

API 204 起，每个 Worker 带 `worktree: { name, branch, target, state, ahead, dirty, integrated, observedAt } | null`，只有会话开在一个有记录的 worktree 里时不是 `null`。`state` 是 `active`、`missing`（目录不见了）或 `recycled`。后四项是最近一次查 git 的结果，还没查过或 git 答不出来的是 `null`；还没有自己的提交时 `integrated` 也是 `null`。

API 161 起，`workerStates[]` 和 `archivedWorkerStates[]` 必带 `observedEffort: string | null`，值为当前会话最近一次启动时 Agent 回报的推理强度。没有当前会话、没有观测或本次启动未回报时为 `null`。恢复时以新的回报为准，换会话不沿用旧值。`workers[].effort` 仍是启动配置。

API 155 起，`workerStates[]` 和 `archivedWorkerStates[]` 带 `lastActivityAt`，取当前会话最近一次输出、收到输入、回合开始或结束的时间。没有当前会话或没有观测时为 `null`。换会话后只看新会话，和正在阅读的记录无关。

`router.needsUser` 在 Coordinator 开着，且 Router 已放弃自动重试（`reason.final` 为真）或需要用户处理额度（`reason.code` 为 `usage_limit` 且 `reason.manual` 为真）时为真。列表和推送的 Router 关注项使用同一个判断。`router.autoRetries` 是当前批次已用的自动重试次数，没有处理中批次时为 0。`router.switchRequested` 为真表示用户的换会话请求正在等待生效。自动换会话沿用旧会话的 `mode`。

API 192 起，`router.interrupting` 为真表示用户要求停下当前这一批，它还没停下；停下、做完或结束 Coordinator 后为假。`router.holdUntil` 是打断之后等用户说话等到什么时候，这期间别的 entry 都排着，没有在等是 `null`。被打断的块 `state` 是 `interrupted`，它最后一次尝试的 `outcome` 也是 `interrupted`，没有 `replySeq`，不重试。Thread 上的 `router_interrupted` 带 `{ batch, words, calls, left }`，后三项都是 entry 编号：被打断的用户的话、已经生效的写调用、还没处理的别的 entry。它不计入 `router.pending`。

Worker 登记的 `switchRequested` 表示正在等待换会话。`sessions[].endedReason` 给出历史会话被换掉的原因，当前会话或因归档结束的会话返回 `null`。`workerStates[]` 的 `failStreak` 是下一条输入会看到的连续失败次数：已记的，加上当前会话已能从会话事实读出、事件还没到的那次死亡或出错退出（还有回合没进 Thread 时不加，那时输入也不按它判断）；读取不记账。`failing` 表示活跃 Worker 按这个次数已达到连续失败上限，Router 的发话会被拒（`worker_failing`）。用户的发话和交回在接受时清零连续失败次数。

API 151 起，Worker 登记含 `pinnedAt`（ISO 时间或空）、`color`（蓝 blue、青 teal、绿 green、紫 violet、品红 magenta，空为默认）和 `contextSwitch`。只有 `fullContext` 的 Worker 返回 `{ tokens, cacheTokens }`，分别取实际用量线和缓存过期后的用量线，其他 Worker 为 null。归档会清除置顶时间，保留颜色。

API 165 起，Thread 的 `system.event` 增加 `models_changed`：设备的模型目录和上一次不同时，这台设备上每个开着的 Coordinator 重新解析配置里的别名，有变化的各写一条，没有变化的不写。`moved` 是 `{ alias, from, to }[]`，`alias` 不含 Agent 和 effort（Pi 的带着前缀，如 `pi/opus`），`from` 为 null 表示原来不能用。`skipped` 是 `{ text, problem, model, usedBy }[]`，列出原来能用、现在不能用的项：`problem` 取值同 `preference` 里的，`model` 在 `unsupported_effort` 时是别名现在指向的型号，其余是原来的型号，`usedBy` 是原来正用着它、现在改用别项的 `router`、`default` 或 role 名，备用项为空数组。`preference` 是更新后的完整配置。`expects` 为 `info`，不唤醒 Router，随下一批送达。之后新开的 Worker 和 Router 会话用新型号，开着的会话不变。已结束的不跟随，Reopen 时补一次。Router 会没有可用模型时整次不生效。Agent 没登录、没安装或没答上来时，它的项保留原来的型号。

API 163 起，Worker 登记含 `archivedAt`：最近一次归档的时间（ISO），活跃的 Worker 为 null，重新启用时清空。Web 的「已归档」组按它由近到远排列。

`workerStates[].nextInputSwitch` 预测现在 Router 派活或用户在 Router 栏 `@名字` 时会因何换会话，取 `dead`、`moved`（API 207，Project 换了文件夹）、`requested`、`cache_expired`、`tokens` 或 `null`。API 114 起，在 Worker 会话里直接说话和交回时的总结忽略 `tokens`，页面用 `contextUsage` 提示用量。缓存过期和用量同时满足换会话条件时返回 `cache_expired`，直聊也会换。

`workerStates[].takeover` 是 `{ since, talked }` 或 `null`。`since` 为接管时间，`talked` 表示此后用户在会话里说过话。`takeoverAsked` 在首次成功发话或接管时置真。`interruptible` 表示用户现在能否请求打断。归档时 `takeover` 为空，`interruptible` 为假。空闲的已接管 Worker 是 `waiting_user` / `conversation`，其他等待回答的是 `waiting_user` / `question`。

Thread 的 `user.message` 在 Worker 的会话里发出时带 `content.via: 'session'`，新记录不写 `opens`。未接管时 `expects` 是 `info`，接管时为空且自动取消替它问的 Question。混有私密输入、同时会送给 Router 的 Worker 回合带 `content.userTalked: true`。Thread 里的 `taken_over`、`questions_cancelled`、`handed_back`、`worker_reactivated`、`worker_archived`、`interrupt_requested` 均为 `system.event`，内容带 `worker`。`questions_cancelled` 还带 `questions`（Question 短 ID 数组）。发话、打断、接管、交回、归档成功后均通过现有的 `coordinator.updated` 刷新。

用户手动归档产生一条 `worker_archived`，`to: 'router'`、`expects: 'act'`，`links` 依次为 Worker 名、未结束的 Task 和仍开放的 Question 的短 ID。提交后立即唤醒空闲 Router，忙时排到下一批。此消息不受 Worker 中途通知开关影响。Router 自己调用 `archive_worker` 仍只记工具调用。重复归档或其他拒绝均不记系统消息。

API 99 起每条 entry 带 `inputSession`：这条 entry 的话实际进了 Worker 的哪条会话，`{ n, id }`（登记序号和 `as_` 会话 ID），话本身引起换会话的写新的那条，之后再换也不变。有它的是给 Worker 的 `user.message`（会话里说的和 `@名字`）以及 Router 的 `open_worker`、`message_worker` 调用；别的 entry 和没送进会话的话是 `null`。Web 的「看这段对话」按它打开那条会话，不跟着当前会话走。

`workerStates[].stalled` 是 `{ line, since }` 或 `null`。`silent` 从最近一次动静算（包括 Codex 查看命令），`turn` 只用于回合已结束、仅剩后台任务的 Worker：最老的后台任务过了第一次等待检查的时间才有，`since` 是那个任务的开始时间（API 177，之前从回合结束算 60 分钟）；这时没有 `silent`。`longTurnSince` 是仍在跑且超过总时长阈值的回合开始时间，否则为 `null`。两者独立。当前步骤优先显示最晚开始且仍在运行的调用，全部完成后保留最后完成的一条。全貌的 `reminders` 是待触发的 `{ id, dueAt, text, createdAt }[]`，按到点时间升序，同一时间按提醒编号升序，`id` 为 `R<n>`。已触发和已取消的提醒不在其中。两个字段都由 Coordinator 包计算。

Thread 的分页与单条读取会带回九种时钟的 `system.event`：`reminder_due` 的 `reminders` 包含 `{ id, text, dueAt }`。`worker_stalled` 带 `worker`、会话编号 `session`、`line`、`count`、`since`、`lastOutputAt`、`activity`、`usedTokens`、`tasks` 和 `backgroundOnly`（API 177 起只有旧记录为真）。`worker_wait_check`（API 177，`expects` 为 `info`）带 `worker`、`session`、`count`（这次等待里的第几次，从 1 起）、`oldestSince`、`tasks` 和 `backgroundTaskDetails`，它的 `inputSession` 是收到检查的会话，那条输入在 items 中带 `origin: 'coordinator_wait_check'`。`worker_idle` 和 `conversation_idle`（接管时等待用户）带 `worker`、`since`、`tasks`。`quiet` 带 `count`、`tasks: { id, status }[]` 和 `workers: { name, state }[]`。`task_check`（API 180，`expects` 为 `act`）带 `tasks: { id, status, since, count, workers, assigned, dependsOn }[]`：`since` 是最后一次有人管它的时刻，`count` 是从那以后第几次提（从 1 起），`workers` 是分派到它的在用 Worker 和状态（`idle`、`error`，或 `waiting`：在等后台任务而没应系统的检查），`assigned` 为假是从没分派过，`dependsOn` 是它依赖的、都已做完的 Task。`flag_check`（API 184，`expects` 为 `act`）带 `everyMs`（当时隔多久看一遍）和 `flags: { id, openedAt, updatedAt, stale, finished }[]`：`stale` 是满 `everyMs` 的工作时间没有更新，`finished` 是 `{ id, status }[]`，它写明的 Task 全都结束了才列，否则是空的。`file_check`（API 212，`expects` 为 `act`）带 `everyMs`（交了多久没打开才列）和 `files: { id, page, task, submittedAt, dealt }[]`：`id` 带版本，`page` 同 `artifacts[].page`，`task` 是交它时手上的 Task 和当时的状态 `{ id, status }`，没有是 `null`，`dealt` 是用户最近处理过的旧版 `{ id, state }`（`lgtm`、`read` 或 `comments`），没有是 `null`。这些记录不计入关注。

主会话明确报 `usage_limit` 且有可接手的模型时，Server 在原批次登记新尝试。`session_switched` 的 `who` 为 `router`，`reason` 为 `usage_limit`，`fromModel`、`toModel` 各带 `agent`、`model` 和 `effort`。`to` 和 `expects` 在条目外层均为空。切换不增加 `autoRetries`，不发 `router_waiting`。`router.session.choice` 是接手模型，`meta.defaults.router` 仍是配置首选。手选覆盖时，`preference.router.fileModels` 保存覆盖前的有序列表。旧手选缺少此字段时需重新读取配置才能自动切换。

额度提醒另有三种 `system.event`（API 189），`window` 是额度窗口的名字，和设备额度里的相同：

- `quota_alert`（`expects` 为 `info`）带 `agent`、`window`、`left`（剩余的整数百分比，取整和额度面板一样）、`below`、`resetsAt`（不知道是 `null`）和 `instructions`。
- `quota_recovered`（`expects` 为 `info`）带 `agent`、`window`、`below` 和 `alertSeq`（当初那条提醒的 `seq`）。
- `quota_alerts_switched` 带 `on`、`by`（用户 ID）和 `inForce: { agent, window, below, alertSeq }[]`。`inForce` 是关掉时还没恢复的提醒，打开时总是空的。关掉而它不空时发给 Router（`to` 为 `router`，`expects` 为 `info`），别的情况 `to` 和 `expects` 都是 `null`，只在 Thread 上显示。

worktree 有三种 `system.event`（API 204）：

- `worktree_recycled`（`expects` 为 `info`）：系统回收了一个。带 `name`、`path`、`branch`、`target`、`branchDeleted`、`preservedPath`（`tmp/` 存到哪，没有是 `null`）和 `since`（从什么时候起没人用）。
- `worktree_idle`（`expects` 为 `act`）：没人用满了时间、但有东西没合入或没提交，系统没有回收。API 226 增加 `madeBy: { id, title } | null`，提醒其他 Coordinator 时注明创建者，旧事件可缺省。带 `name`、`path`、`branch`、`target`、`since` 和 `seen: { exists, branchExists, ahead, dirty, integrated }`（git 答不出来的是 `null`）。
- `worktree_restore_failed`（`expects` 为 `act`）：重新打开时没能接回来。带 `name`、`path`、`workers`（会话开在里面的 Worker）和 `problem`。

`guidelines_changed`（API 201）带 `by`（`user` 或 `router`）、改完后的 `lines` 和 `changes: { kind, n, text, from? }[]`。`kind` 是 `added`、`changed`、`removed`，`n` 是第几条（去掉的写它原来的编号），`from` 是改之前的文字。用户改的发给 Router（`expects` 为 `info`）；Router 自己改的 `to` 和 `expects` 都是 `null`，只在 Thread 上显示，工具的返回里已经有整个列表。

API 132 起，`worker.turn_end` 和 `worker_stalled` 可带 `backgroundTaskDetails` 数组（`worker_wait_check` 一定带），每项是 `{ description: string | null, startedAt: string, timedOut: boolean }`。描述限首行 200 个字符，接管期间或 Worker 收过私聊附件时为 `null`。开始时间是 ISO 字符串，包含转入后台之前的前台运行时间。只有确认从前台超时转入才标 `timedOut: true`。API 179 起每项还可以有 `taskType`（claude 的 `task_type`）、`command`（命令首行，200 个字符）、`outputPath`（设备上的输出文件）、`outputBytes` 和 `outputAt`（写记录时文件的大小和最后变长的时间，`outputBytes` 为 0 时没有 `outputAt`），不知道的缺省，`description` 为 `null` 时没有 `command` 和 `outputPath`。页面不显示它们。旧记录没有该字段。Thread 在只剩后台任务的提醒里追加前五个任务的可见描述，另报剩余数量。

走查和调阈值可在 Server 启动时设置 `VIBENCH_COORDINATOR_LIMITS`。它接受一个 JSON 对象，Router 与有完整上下文的 Worker 共用的主机阈值键为 `contextLimit`，有完整上下文的 Worker 的缓存阈值键为 `advisorCacheContextLimit`（默认 30,000，必须小于主机阈值）。不指定主机阈值时，有完整上下文的 Worker 默认 400,000。其他键见[选项表](../plans/coordinator/clocks-and-recovery.md#方案)、等待检查的 `waitCheckMs`（默认 1200000）和 `waitRepeatMs`（默认 1800000，要短于会话缓存的寿命）、Task 检查的 `taskCheckMs`（默认 1200000）、`muteTaskMaxMs`（默认 86400000）和 `muteFlagMaxMs`（默认 604800000，配置文件写了 `checks` 的以文件为准）、worktree 没人用多久算到期的 `worktreeRecycleMs`（默认 604800000，配置文件写了 `worktrees` 的以文件为准）和同一个多久看一次的 `worktreeLookMs`（默认 3600000）、隔多久看一次额度的 `quotaAlertEveryMs`（默认 60000）、deputy 多久没判断就算没看成的 `deputyJudgeMs`（默认 300000）、打断 Router 之后等用户说话的 `interruptHoldMs`（默认 300000）和停不下来多久换会话的 `interruptGraceMs`（默认 15000），以及通知的 `noticeGraceMs`（默认 5000，可为 0）、`noticePresenceMs`（默认 60000）、`noticeConfirmMs`（默认 60000），值为数，时间以毫秒计。省略的键采用 Coordinator 包的默认值。未知键、非数字或不满足包校验的值会使启动失败，错误会指出相应选项。live 保持未设置。

Thread 的 `router_stopped` 可带 `batch`、`attempt`。`session_switched` 带 `who`、`reason`、旧、新会话编号 `from`、`to`，可带旧会话的 `error`。API 126 起，Router 换会话时有实测用量就带 `usedTokens`，旧会话缺少回顾工具而换时 `reason` 为 `recap`。API 192 起，用户打断的回合没能停下而换时 `reason` 为 `interrupted`。API 207 起，Project 换了文件夹而换时 `reason` 为 `moved`。`switch_requested`（API 113）带 `who`（只会是 `router`）：用户要求换 Router 会话、要等下一批才生效时记的，`from: 'system'`、`expects` 为空，只给用户看（不送 Router、不进简报、不推送、不算等你处理），Agent 用工具读到的是一句英文；`now`、`none` 和有完整上下文的 Worker 的换会话不记。还没生效时页面在这一行后面接「· 下一批话生效」，看的是 `router.switchRequested`。内置工具的 `router.call` 带 `builtin: true`、`tool`、关键参数 `args`、原始调用时间 `at` 和会话条目编号 `item`。API 96 起，`worker.turn_end`、Worker 会话的系统记录和 `session_switched` 可带 `settlingRefused`（`E:seq` 列表）：这条会话的记录还在路上时被拒（`worker_settling`）的 `message_worker` 调用，只在之后第一条要 Router 处理或回复的记录上出现一次；带它的 `session_switched` 的 `expects` 是 `act`。Worker 换会话后，含简报的第一条输入在会话条目上带 `origin: 'coordinator_brief'`。Router 回合超时的原因码是 `turn_timeout`。

`router.reason.errorCode` 在底层提供错误码时返回，Thread 对应系统条目的 `content.reason` 也带此字段。恢复已有 API Worker 时如果凭证缺失或连接不受保护，本次输入失败，`workerStates[].state.reason.kind` 为 `recovery_failed`，`returnsOnMessage` 为 `true`。重复遇到同一个前置错误时，Thread 仍记录失败和输入引用，条目的 `expects` 为 `null`，避免再次唤醒 Router。前置条件恢复后，Router 再调用 `message_worker` 可以继续同一原生会话。错误种类变化或恢复成功后再遇到前置错误，会照常唤醒 Router。

Coordinator 的列表、全貌、Thread 读接口、命令响应和 `coordinator.updated` 共用进程递增的 `rev`。客户端在同一连接代次内比较。会话 item 沿用共享条目接口，以实际 `sessionId` 和 item ID 定位。空 Thread 的 `lastSeq`、`stableSeq` 为 `null`，非空 Thread 的 `stableSeq` 可能为 0。Thread entry 的 `session` 指向产生该条记录的登记，`placement` 描述输入、输出和尝试的归属。已结束的 Coordinator 可以照常读取。归档 Worker 的 `currentSession` 为空，历史登记仍可读。

`GET /api/stream` 向所有已认证流发送 `coordinator.updated { rev, summary }`。同一 Coordinator 的变化在 40 ms 窗口合并并尾发，只有详情变化时仍发送。它的会话只是多收了事件（`lastSeq`、`updatedAt` 变了），别的都没变时不发。会话 item 事件只发给订阅实际 `sessionId` 的流，工具详情经单条 GET 获取。

无效参数和空白正文返回 `400 invalid_request`。单条 Thread entry 不存在返回 `404 entry_not_found`。项目、Coordinator、块、Worker、会话或会话 item 不存在或归属不符时返回 `404 not_found`。已结束时写入返回 `409 coordinator_ended`，对 open 的 Coordinator 重开返回 `409 coordinator_not_ended`，Router 拒绝重试返回 `409 coordinator_retry_refused`。手动换 Worker 会话时，Worker 已归档或未开启 `full_context` 返回 `409 coordinator_switch_refused`，`message` 给出原因。找不到 Worker 的 `404 not_found` 指明是 Worker。

发话、取消发送、打断和交回的下列 409 拒绝均发生在发设备命令之前，Thread 不写入这次操作的记录。

| 错误码 | 原因 |
|---|---|
| `coordinator_worker_archived` | 重复归档，或发话的对象已归档且未明确指定 Worker 并确认重新启用。 |
| `coordinator_worker_last_implementer` | 归档会使进行中或待验收的 Task 失去唯一执行者。消息列出受影响的 Task，先安排其他执行者接手或结束这些 Task。 |
| `coordinator_worktree_unavailable` | 发话会重新启用一个归档的 Worker，它的会话开在 worktree 里，目录已经不在，也没能接回来。`message` 写明路径和原因，话没有发出。 |
| `coordinator_worker_settling` | 发话、重新启用或交回时，Worker 上一回合的记录还在路上。 |
| `coordinator_worker_not_working` | 打断时没有可打断的回合。`message` 说明只剩后台任务、没在工作或已归档。 |
| `coordinator_nothing_to_hand_back` | 现在没有接管这个 Worker。 |
| `coordinator_worker_taken_over` | 重复接管。与重复交回一样，刷新状态即可。 |
| `coordinator_takeover_changed` | 页面显示的接管状态已变，未保存或发送消息，刷新后再确认。 |
| `coordinator_message_already_sent` | 取消晚了一步：这句已经进了 Router 的一批，或写进了 Worker 的会话，照常处理。刷新 Thread 看最新状态。 |
| `coordinator_message_not_sent` | 要取消的话已经因为别的原因不会送出（附件送不过去，或 Worker 已归档）。 |

新建时按顺序确认主设备在线（`503 dispatcher_offline`）、经本机回环连接（`422 coordinator_device_not_local`）、根目录已知（`422 coordinator_device_home_unknown`），并行检查三家的登录和型号，按候选顺序选择。没有可用的主会话模型时返回 `422 coordinator_model_unavailable`，说明各候选的原因。显式指定尚不支持的 Agent 返回 `400 invalid_request`。Claude 的保护暂停只拦截 Claude。检查结束后再确认设备仍符合新建条件。每种拒绝都不写入 Coordinator。

### 搜索 Thread（API 169，会话文字 API 170）

`POST /api/coordinators/:id/search` 每次看这个 Coordinator 的全部条目，和页面读到哪里无关。有搜索词时还看 Worker 会话里的过程文字（见下面「会话文字」）。

**怎么算匹配**：`query` 按空白分成词（最多 8 个），每个词都要在同一条里原样出现，英文字母不分大小写。`query` 为空或只有空白时，列出范围内的全部。

| `scope` | 收什么 |
|---|---|
| `mine` | 用户对 Coordinator 和 Worker 说的话、对 Question 的回答。`/recap`、`/overview` 不算，接管 Worker 期间在它会话里说的话也不算 |
| `received` | Coordinator 的回复、Worker 的交回（有正文的），Worker 发给 Coordinator 的消息 |
| `all` | 上面两种，加上其余的用户的话、Worker 之间互发的消息，和 Coordinator、Worker 的操作里写下的文字（派活的话、Question、Task、Decision、Flag、评论等），再加会话文字 |

- 不搜：取消了的话，被拒绝的调用和内置工具调用，只有编号、状态、名字的操作（如归档、`read`），`system.event`。哪些工具收、取哪些字段，见 `packages/coordinator/src/search.ts` 的 `SEARCHED_CALLS`、`UNSEARCHED_CALLS`。
- `write_status` 只在有搜索词时收，空查询不列，也不计入 `totals.all`。
- Worker 提的题（`propose_questions`）和 `ask_user` 搜同样的字段。按编号放行的 `ask_user` 没有自己的文字，不收，所以一道题只列提的那一次。
- 带指向的用户的话只搜正文，批注和引文不搜。只有批注的那条 `text` 为空，`links` 里有它指向的版本。
- 回答按页面的拼法搜（`Q3 选项或文字`、`整组补充 …`），所以搜 `Q3` 能找到。
- 从 Deck 开始的第一句只搜用户写的那段，和 `deckStart.userTextStart` 的切法一致。
- `totals` 给出同一个查询在三个范围各有几条，问哪个范围都一样。

**会话文字**（`kind: 'session.text'`，API 170）：Worker 在会话里一段一段写的话，每个回合只有最后一段作为交回进了 Thread，这里搜其余的。读的是设备同步到 Server 的副本，设备离线期间新写的要等同步。

- 只在有搜索词时收，只算进 `all`。问的是别的范围时，`totals.all` 也含它。
- 不收和同一回合交回正文相同的那一段。工具调用的输入输出、Coordinator 自己的会话不搜。
- `key` 是 `S:<会话 ID>:<item ID>`，`from` 是 Worker 的名字，`session` 是 `{ worker, n, item, turn }`（第几条会话、哪个 item、第几个回合），`links` 是空的。
- `seq` 是同一条会话、同一回合的 `worker.turn_end`。它紧跟在那条交回后面。Thread 上没有那一回合的交回时（还没结束，或中途停掉了）`seq` 是 `null`，按它自己的时间排：在第一条比它晚的条目后面，没有更晚的就在最前面（API 171）。
- 那一回合只是用户和 Worker 直接谈时带 `viaSession: true`。
- 只给用户的搜索。Router 和有完整上下文的 Worker 的 `search` 工具没有这一种。

`hits` 从新到旧。Thread 条目的 `key` 是 `E:<seq>`。`before` 是取下一页的游标，原样传回来取更早的，没有更早的为 `null`。后面各页只看第一页时已有的条目，`totals` 也是（API 171），翻页时来了新的交回也不漏、不重复。有词时 `text` 从第一处命中前 20 个字起取 300 个字，没有词时取开头 300 个字，`cutStart`、`cutEnd` 说明两头有没有截掉。`hits[].hits` 是命中在 `text` 里的 `[起, 止)`，按 UTF-16 码元计，`hitCount` 是整条里的处数。`tool` 只有调用才有。`btw: true` 是顺便问的问题和对它的回答，问题（接着问的也算）进 `mine`。`viaSession: true` 表示在 Worker 会话里直接谈的：用户在那里说的话，和只由这些话引起的回合结束。`files` 是用户的话带了几个附件。

### Coordinator 的文件（API 92）

发给 Router 的图片与 Issue 共用「附件的投递」的原生附图条件。只附当前批次里收件人是 Router 的用户消息所带的图片，每批最多 20 张。下一条消息会超限时，它和后面的消息留到下一批。重试沿用上次的文字，从这批消息的附件记录恢复图片顺序。换会话简报和工具回读历史只给路径。发给 Worker 的附件仍按路径交付。详见 [Agent 消息](agent-messages.md)。

`kb/plans/coordinator/artifacts.md`「审阅之后的修订」、`coordinator-interactions.md` 9b。都只认登录 Cookie，不进命令行白名单、会话路由和子设备入口。

| 请求 | 成功响应 |
|---|---|
| `GET /api/coordinators/:id/artifacts/:key/annotations` | API 175。指定完整版本如 `A3-2`，版本不存在返回 404。200 返回 `{ annotations: { entry, at, quote, item, file, text, images, spot }[] }`，按 Thread 序号、消息内顺序列出对 Router 可见的批注。整体意见的 `quote` 是 `null`（API 178）。`item` 是验收页上那一项的编号，不是对一项写的为 `null`（API 182）。`images` 是带的图（API 193）。`spot` 是标在文件上的哪一处（API 195）。`entry` 是发批注的消息序号，`at` 是该消息时间。 |
| `GET /api/coordinators/:id/artifacts/:key/page` | API 182。读验收页或 plan 页的一版，见上文「读一页」。API 186 增加 `unmatched`，API 187 增加 `kind`、`plan` 和 `after`，API 188 给 `said` 增加 `quote` 和 `file`，API 193 增加 `images`，API 195 增加 `spot`。 |
| `PUT /api/coordinators/:id/artifacts/:n/versions/:version/opened` | API 212。用户打开了文件 `A<n>` 的这一版，没有正文。200，`{}`。只记第一次的时间，同时推送 `coordinator.updated`；再调什么都不改，也不推送。旧版也能记，已结束的 Coordinator 也能调。没有这一版或 Coordinator 不存在返回 404，编号不是正整数返回 400。不写 Thread，不唤醒 Router。 |
| `GET /api/coordinators/:id/artifacts/:key/tree/*` | API 174。`key` 必须带版本，如 `A3-2`。`*` 是主文件名或同组文件的相对路径，各段分别做 URL 编码。只查该 Coordinator 该版的快照，路径含 `..` 段、没有该文件或版本时返回 404。清理后返回 410。响应头、缓存和 `view` 与按 `fileId` 读取相同。 |
| `GET /api/coordinators/:id/files/:fileId` | 附件或 Artifact 的快照（`coordinator_files`，`cfl_…`，字节按 SHA-256 存在 `coordinator_file_bytes`，内容相同的只有一份），字节不变：`Cache-Control: private, max-age=31536000, immutable`，ETag 是 sha256，支持 Range、`If-None-Match`，`?view=page|embed|mark` 和 Issue 的文件一样（「页面视图」）。该版内容已清理时返回 410 `artifact_cleared`，不存在或属于别的 Coordinator 的 ID 返回 404 `not_found`。 |
| `GET /api/coordinators/:id/reply-files/:n` | Worker 回复里提到的第 `n` 个文件，设备上**现在**的样子，经 `fs.stat`、`fs.readBytes` 读；没有快照可比，不带 `X-File-Changed`。只认编号，绝对路径不进 URL；没登记的编号 404；不在了 410 `file_gone`，设备离线 503 `device_offline`，别的 502 `file_unreadable`。类型按扩展名。 |
| `GET /api/coordinators/:id/reply-files/:n/state` | 200，不带 hash 的 `fs.stat`：`{ state: 'live', size, modifiedAt }` 或 `{ state: 'gone' | 'offline' | 'unreadable' }`。 |

API 131 的 Artifact 编号按 Coordinator 和路径分配，跨 Worker 沿用。回合的 `artifacts[].id`、`materials`、`evidence`、`links` 和 Recap 的 `refs` 都带版本，从 `A5-1` 开始。旧程序字段中的 `A5` 固定指第一版，不迁移。用户文字里的 `A5` 指最新版，问题材料按提问时的版本确定。

Server 启动时和此后每 24 小时检查一次。Coordinator 结束满 `VIBENCH_ARTIFACT_RETENTION_DAYS` 天（默认 60，0 关闭）后，清掉它所有版本的主文件和同组文件的内容，保留编号、记录和文件清单，写入 `clearedAt`。用户附件、Issue 文件和 Worker 设备上的原文件不受影响。重新打开停止计时，再次结束重新起算。已清理的内容无法恢复，同一路径再交时沿用编号、增加版本，旧版清理时间不变。

读模型：全貌多 `artifacts`（各版按提交顺序，旧的在前：`n`、`version`（从 1 起）、`clearedAt`（清理时间，未清理为 `null`）、`title`、`worker`、`sessionNumber`、`turn`、`turnEndEntry`（回合没结束是 `null`）、`entry`（交它的 `worker.call`）、`path`、`name`、`mime`、`size`、`fileId`、`createdAt`、`files`）。`size` 是主文件大小，`files` 列出另带的文件（`path` 相对主文件目录、`fileId`、`name`、`mime`、`size`），旧版和单文件为 `[]`。存储统计将整组文件的字节及个数计入 Artifact。`questions[].materials` 是 Artifact 的 ID（按来源回合交的路径取提问时最新的一版，显式链接的回合即使没有正文也保留提交。题目、影响、选项名称和说明中指定了版本的路径以指定的为准，写了多个版本就都保留。只在 Worker 或 Router 回复正文中提到的编号不计入）；`tasks[].evidence` 是认可它的那条 Worker 回复交的 Artifact，用户认可的是用户给过 LGTM 或点过已读的那几份。Thread 的 entry：`placement.held`、`heldDetail`（`retrying`、`attachments_failed` 或 `worker_archived`，带 `code`、`at`，重试时另带 `tries`；`cancelled` 只带 `at`）；带附件的 `user.message` 在顶层有 `attachments`（`fileId`、`name`、`mime`、`size`、`width`、`height`、`delivered`），`content.attachments` 只是 ID；`worker.turn_end` 的 `content.artifacts` 是这一回合按路径保留最后一版、按提交顺序排列的 `{ id, title, path, files? }`（`files` 是另带的文件数，单文件省略），顶层有 `replyFiles`（`{ n, path, name, artifact, artifactVersion }`，后两个字段指回合结束前该路径的最新版，无提交时都为 `null`，查到是文件的才有）和 `replyFilesChecked`。回复的路径还没查完时 `stableSeq` 停在它前面。类型存法：附件沿用上传时认的。同组文件的 CSS 和 JS 分别用 `text/css`、`text/javascript`，供页面直接加载。其余 Artifact 文件先按内容认图片，再按扩展名（`FILE_TYPES`，另加 `.diff`、`.patch` 的 `text/x-diff` 和常见代码、配置后缀的 `text/plain`，只对 Coordinator 的文件），都不认得是 `application/octet-stream`。

### 检查上下文（API 157）

以下路径相对 `/api/coordinators/:id/context`，只允许网页登录。响应使用 `Cache-Control: no-store`，只读且不改已读、在线、接管或会话状态。每次按 Coordinator 登记、设备和 owner 核验会话。参数无效返回 400，会话或记录不属于该 Coordinator 返回 404。类型见 `packages/http/src/context.ts`。

| 方法和路径 | 内容 |
|---|---|
| GET 根路径 | 会话目录，按 Router 和 Worker 列出历史登记、归档和模型快照。 |
| GET `/sessions/:sid` | 末页摘要，页内正序。`before`、`after`、`around` 互斥，前两项用响应里的游标，后一项传记录 key。`limit` 默认 80，上限 100。另给首条输入定位、简报范围和原生事件的可用状态。 |
| GET `/sessions/:sid/records/:key` | 取正文。按 `next` 传 `cursor` 续读，位置、长度、简报结束点和命中均按 UTF-16 码元计。`omitted` 表示源记录或可显示字段有限，与续读无关。 |
| GET `/sessions/:sid/makeup` | API 216。这条会话的 context 花在哪，「会话详情」用（[方案](../plans/2026-12-26-session-inspect/index.md)）。见下。 |
| GET `/calls/:seq` | Thread 调用定位。只按内置条目 ID 或同会话、已知回合、服务和完整参数唯一匹配。歧义返回候选，引用不解成资源现值。 |
| POST `/search` | 正文传 `{sid, query, before?, briefOnly?}`。字面查找每条最多返回前 4096 处。按会话逐页扫描，方向、回合和工具等由页面筛选。 |

`makeup`（类型 `ContextMakeup`）每次请求都经协议 v57 的 `sessions.context` 让设备现算，Server 不缓存、不存结果，也不唤醒会话。Server 加上 `agent`、`model`、`effort`、`device`（`id`、`name`），其余照设备的回答转出。`effort` 是 Agent 回报的那一档，Coordinator 自己的会话没有回报时用会话创建时存的，都没有是 `null`。

- `state: "available"`：`usedTokens`、`windowTokens`（可为 `null`）、`start`（开工前占的，`tokens` 是合计，`parts` 为空表示只有合计；`loaded: false` 的现在不占、不计入）、`input`、`output`、`summary`、`tools`（按返回量从多到少，每个工具最多三次最大的调用）。`start.tokens`、`input`、`output`、`summary` 和各工具的 `tokens` 相加等于 `usedTokens`。
- 没有明细时也是 200，只有 `state` 和总数。设备答的：`missing`（设备上没有这条会话）、`expired`（记录已清理）、`empty`（还没有读数）、`compacted`（刚压缩完）、`unsupported`。Server 加的：`offline`（不发命令）、`timeout`（8 秒没答）、`failed`（设备报错，包括设备版本太旧），这三种的 `usedTokens`、`windowTokens` 都是 `null`。

设备通过协议 v45 的 `sessions.inspect` 读取保留事件。只展示可读字段，禁止把原始启动选项和私有事件载荷交给浏览器。设备不可用时仍能查副本，已丢失的字段无法补回。打开检查页不会重新执行工具。

## Coordinator 的 MCP

API 105 起，Thread entry 的短 ID 写成 `E:129`，冒号后是没有前导零的正安全整数。`#129` 留给项目里的 Issue。Router 用 `read E:129` 回读，用 `list` 的 `before: "E:129"` 往前翻，`around: "E:129"` 看它的前后，`search` 按字找。`record_decision.links`、`open_flag.links` 和 `set_task_status.approval_entry` 引用 entry 时用同一写法。接管期间的私有记录仍按不存在处理。

短 ID 只在一个 Coordinator 里有意义。`search`、`list`（只限 `entries`）和 `read`（只限 entry、Task、Decision、Question、Flag、Artifact）带 `coordinator: "crd_…"` 时，读的是同项目的另一个 Coordinator，编号也是它的。`read` 的 `id` 直接写 Coordinator 的 ID，读的是它的 Status、没完成的 Task 和在干活的 Worker，`list` 的 `coordinators` 列出同项目别的 Coordinator。`E:129` 的含义没有变，不另造带 Coordinator 的编号。别的项目的、不存在的 Coordinator 都答 `Unavailable to this call`。这些调用在 Thread 上的 `links` 只有本 Coordinator 的编号。

HTTP 返回的 Decision、Flag、Question 和 Thread entry 的 `links` 也遵守这个约定。entry 内容里的 `returned`、`inferred`、`failed`、`handed`、`inHistory`、`settlingRefused` 中的 entry 引用一同迁移。整数序号、调用的原始 `args` 和历史批次原文保留。

Router 和 Worker 从本机主端口发 `POST /mcp/:coordinatorId/router` 和 `POST /mcp/:coordinatorId/worker?name=<Worker 名字>`。浏览器入口和子设备入口返回 404，设备隧道拒绝该路径。Server 先检查方法，其他方法返回 405，带 `Allow: POST`。`Authorization: Bearer` 携带会话包签发的凭据，凭据缺失或无效时返回 401，响应不带 `WWW-Authenticate`。

请求体最多 1 MiB，超出返回 413。其余响应使用 JSON-RPC，支持批量请求和 `initialize`、`ping`、`tools/list`、`tools/call`。JSON 解析和请求格式错误分别是 `-32700` 和 `-32600`。会话身份来自凭据，Coordinator、Router 和 Worker 的归属由 Coordinator 包校验。有效凭据对应的会话如果不再有权限，`tools/call` 在 HTTP 200 的工具结果里给出原因，其他带请求 ID 的方法返回 JSON-RPC 错误。没有响应内容的通知返回 202。Server 记下每个成功的 `tools/list` 的会话、调用者和工具数量。`tools/call` 可能要等设备：`submit_artifact` 读文件最多 30 秒（claude 的默认时限是 60 秒，见 `claude-code-behavior.md` N12），一批 JSON-RPC 按先后一条一条执行；`notifications/cancelled` 不处理，打断之后照常提交。

`open_worker` 需要永久名字和非空白的第一段话（引用了条目时可以留空），可带已有的 Task，或用 `new_task_title` 和 `new_task_content` 一并新建，可附 `new_task_parent`、`new_task_depends_on`、`new_task_quote`。拒绝未知参数（包括旧的 `new_task` 对象），标题和正文必须成对给出。Thread 里存的参数中，`quote` 已展开进 `message`，`new_task` 建出的编号写在 `task`。归档会使 `doing` 或 `submitted` 的 Task 失去最后一位 active 实施者时，`archive_worker` 返回工具级拒绝。实施者按 role 计算，排除 `verify` 和 `review`。

Router 和所有 Worker都能读取本项目的 Issue、写评论、主动创建 Issue 和修改状态。Server 以 Coordinator 的项目 ID 和序号定位，其他项目独有的序号和不存在的序号同样回答本项目没有该 Issue，均不向设备发命令。Router 成功读取时只记录调用参数和返回的编号（`links` 和 `returned` 中的 `#N`），列出 Issue 时两处均为空数组。Worker 读取不记 Thread。

| MCP 工具 | 参数 | 结果 |
|---|---|---|
| `list_issues` | 可选 `status` 数组（open、done、dropped），匹配其中任一项 | 序号、标题、状态、等待用户的原因和更新时间 |
| `read_issue` | 正整数 `issue` | 属性、依赖及其状态、工作区、worktree、关联的开工与结束记录、外部状态变化、从旧到新的评论和材料目录，不含会话对话 |
| `read_issue_file` | `issue` 和目录里的完整 `path` | 只读这一份。路径没有精确匹配时提示用 `read_issue` 取目录 |
| `comment_issue` | 正整数 `issue` 和 `text` | 原样保存评论，拒绝空白或超过 8192 个字符的正文，不改状态 |
| `create_issue` | `title`、`description` 均必填且不能只有空白，只有 Worker 可选传设备路径数组 `attachments` | 在本项目创建打开的 Issue，返回序号，不启动、不自动关联。每条调用会话最多建 10 个 |
| `set_issue_state` | 正整数 `issue` 和 `state`（open、done 或 dropped） | 可直接修改本项目的任一 Issue，包括未关联的 Issue。关闭遵守同一准入规则，重复设置无变化，重开不启动 |

API 106 起，写入者的标题和 Worker 名字按当时的值保存。没有标题时 `title` 为 null，Router 的 `worker` 为 null。`vibench comments` 返回的 Coordinator 作者仅含 `type`、`title`、`worker`。写入成功且实际改变时推送动态，创建和改状态还推送 `issue.updated`。成功的 `router.call` 和 `worker.call` 在 `content.result` 记录回执，`links` 含 `#N`，Worker 名排在它前面。拒绝时只记录参数、工具名和拒绝原因，链接为空。

新建只写 Issue 自身和初始看板位置，首次保存执行配置或启动时才需要执行行。Worker 最多带 20 个附件，每个最多 16 MiB。相对路径从 Worker 的目录解析。所有文件共用 50 秒，读完后再核对会话和截止时间，暂存、绑定和写调用记录一起提交。同一会话同一回合内，标题、描述和按顺序排列的附件名及内容摘要相同，返回原序号，不重复写入或推送。

目录用 `attachments/<文件名>`、`plan/v<N>`、`artifacts/<批次号>/<文件名>`、`legacy-artifacts/v<N>/<文件名>`（无批次的旧产物）。验证和 Code Review 用 `verifications/<N>/`、`reviews/<N>/` 下的 `report` 和 `evidence/<文件名>`，旧验证还有 `verification-plan`。路径照抄，包含转义和同名后缀。

`read_issue` 和 `read_issue_file` 按整条返回文字计算，UTF-8 不超过 16 KiB 时直接返回，离线也能读。Claude Code 会把超过 50,000 字符的前台 MCP 文本结果转存成文件，isolated Router 只能看到预览。16 KiB 也给默认的 25,000 token 限制留出余量（见 [Claude Code 实测 N17](claude-code-behavior.md)）。

- `read_issue` 通常返回全部评论。超限时把全部评论按原顺序送到设备，返回评论总数、路径、放得下的最新几条完整评论，以及属性和材料目录。连属性、目录和路径都放不下时，整份 Issue 存成快照，返回路径。
- `read_issue_file` 对 HTML、图片和大文本返回设备路径。plan 的状态、批注和整体意见都计入上限。超限时送该版正文快照，文件名含版本 ID。路径加批注等仍超限时，快照包含整版 plan 和反馈。
- Router 把设备路径转交 Worker 打开。文件送不到时返回原因。

## 推送

Deck 同时订阅 `deck.changed`、`issue.updated`、`issue.activity.updated` 和 `coordinator.updated`。合并同一轮变更，按受影响的项目和全部项目重读。评论、关联变化不一定推进 Issue 版本，不能用版本相同来丢弃通知。重连收到 ready 后重读当前范围和打开的详情，补上断连期间的修改。

`GET /api/stream` 是一个 SSE 通道，用浏览器的 `EventSource` 连接。每条消息的 `data` 是一个 JSON 对象，用 `type` 区分：

| type | 内容 | 何时 |
|---|---|---|
| `ready` | `{ versions: VersionInfo, streamId: string }` | 连接建立的第一条消息，先于订阅产生的任何业务事件。`streamId`（API 91）指这一条连接，换订阅时用；浏览器自己重连是另一条连接，给新的 `streamId`。 |
| `deck.changed` | `{ projectId, issueIds?, coordinatorId? }` | 成功提交后广播。添加项目只带项目，创建、续发和修改 Coordinator 带其 ID，开工、结束及重开还带全部关联的 Issue ID（可为空数组）。Deck 修改 Issue 或 MCP 写入时带涉及的 Issue ID。拒绝、回滚、重复设置不发。个人已读不发，除非读到了最后一次做完的回复（API 227），只发给这个账号的连接。 |
| `deck.layout.updated` | `{ layout }` | 固定的 Coordinator 或项目的先后保存了（API 227）。`layout` 与 `GET /api/deck/layout` 的响应相同，是整份；只发给这个账号的连接。页面重连时重新读取。 |
| `deck.start_settings.updated` | `{ settings }` | 自动填日期的设置已保存（API 229）。`settings` 与 `GET /api/deck/start-settings` 的响应相同，只发给这个账号的连接。 |
| `device.updated` | `{ device }` | Dispatcher 上线、离线，设备属性、检查结果、Agent 快照或额度变化。`device` 是列表的结构，带 `agents`。 |
| `herdr.updated` | `{ device: HerdrDeviceView }` | herdr 快照、启用情况或设备在线情况变化；包含这台设备的整份目录和递增 revision。移除设备只发 device.updated。 |
| `update.changed` | `{}` | 更新的状态变了，重新 `GET /api/update`（API 197，见「稳定版更新」）。 |
| `setup_guide.updated` | `{}` | 设置向导依据的东西变了，重新 `GET /api/setup-guide`（API 136，见「设置向导」）。 |
| `appearance.updated` | `{ appearance }` | 外观设置保存了（包括恢复默认）。`appearance` 与 `GET /api/appearance` 的响应相同，是整份设置；发给所有连接。页面重连时重新读取，补上离线期间的改动。 |
| `notification_settings.updated` | `{ preferences }` | 通知类型和提示音保存了（API 209），或者录的提示音加了、改名了、删了（API 210）。`preferences` 与 `GET /api/notification-settings` 的响应相同，是整份设置；只发给这个账号的连接。页面重连时重新读取。 |
| `notice` | `{ key, notice }` | Coordinator 的一条通知到了该投递的时候（API 208，见「页面提醒」），每条只发一次，只给开着这一类的账号（API 209）。`notice` 是 `CoordinatorPushNotice`。重连不补发。 |
| `issue.updated` | `{ issue }` | 推送完整的 Issue 视图，包含 `run`、`board` 和 `revision`。执行、看板或队列位置变化也可能触发推送。 |
| `issue.item.updated` | `{ issueId, item }` | Issue 的 item 变了：新建、多了一版、草稿保存、发送或执行（以及执行失败后改回）、某一版的请求状态变了，回报生效时交了产物（每个产物一条），交它的会话被删（版本的 `sessionId` 置空）。`item` 是整个 item 连同它的全部版本，不带 `content`。 |
| `issue.item.deleted` | `{ issueId, itemId }` | item 整个没了：用户删掉了整份 plan（或它的最后一版），或者删了一批产物之后这个产物没有版本了。先于同事务其他事件发出；客户端从 items 里去掉它，并记墓碑。 |
| `issue.item.versions.deleted` | `{ issueId, versionIds }` | API 77。用户删了 plan 的一版，或删了一批产物，这些版本没了、所在的 item 还在；先于同事务其他事件发出。客户端从 items 里滤掉它们，并记版本墓碑：之后到达的 `issue.item.updated`、重读都不再把它们带回来。 |
| `issue.activity.updated` | `{ issueId, activity }` | 活动新建、快照补记、关注区间或实时 subject 变化。所有连接都会收到，无须订阅会话；活动 updatedAt 单调推进，读接口也返回完整 subject。 |
| `session.updated` | `{ session }` | 会话的状态、`busy` 或 `waitingForUser` 等变化；请求到达、回答、取消及执行失败恢复 pending 在 busy 不变时也推送。 |
| `session.deleted` | `{ issueId, sessionIds: string[] }` | 删除事务成功后先于同事务其他事件发出，含附属总结 side 会话 ID；客户端清会话及版本缓存。 |
| `session.item.created` | `{ sessionId, item }` | 时间线新增一条。 |
| `session.item.updated` | `{ sessionId, item }` | 时间线上已有的一条变了。 |
| `ping` | — | 每 15 秒一条，没有别的内容。页面超过 45 秒什么消息都没收到，就可以认为连接已经断了，自己重连。 |

`item`、`issue`、`session`、`device` 与读取接口返回的结构相同（`issue.item.updated` 的 `item` 是 `IssueItem`，时间线两种消息的 `item` 是时间线条目）。

时间线的两种消息只推给订阅了该会话的连接，建立连接时用查询参数订阅，可以重复：`/api/stream?apiVersion=1&tunnelVersion=1&sessionId=ses_a&sessionId=ses_b`。其余消息所有连接都会收到。

**换订阅**（API 91）：`PUT /api/stream/:streamId/sessions`，正文 `{ "sessionIds": ["ses_a", "ses_b"] }`，把这条连接的订阅整个换成这些会话，连接不断。

- 正文是现在要看的全部会话，不是增减；空数组是一条都不看。成功返回 200 `{ "sessionIds": […] }`，是 Server 现在记着的集合（重复的合成一条，顺序照第一次出现）。
- 只影响之后的事件：换之前已经排进这条连接的事件照发，客户端按 `sessionId` 丢掉不要的。换订阅不补发任何内容，新加的会话要自己读时间线补齐；请求返回之前产生的事件不保证推下来。
- 404 `stream_not_found`：这条连接不在了（断开、读得太慢被关闭、Server 重启过），或者不是发请求的这个登录建的。客户端重新连接。
- 400 `invalid_request`：超过 32 条（按数组长度算），某一项不是 1–200 个字符的字符串，或正文有别的字段。订阅保持原样。
- 一条连接最多 32 条会话：建立连接时地址里带超过 32 个 `sessionId` 同样 400。
- 浏览器的 `EventSource` 自己重连时用的是建立连接时的地址，订阅回到地址里带的那些；换过订阅的客户端要在新的 `ready` 之后再换一次。
- 经设备隧道用法相同。它是一个普通请求，不占 SSE 的名额。命令行客户端和会话凭据不能调用。

回报生效会推送 `session.updated` 和 `issue.updated`，重新回报、取消和失败也经 `session.updated` 更新尝试状态。客户端在 `report.id`、`status`、`turnItemId`、`outcome` 或 `followUpAt` 变化时重读会话的回报列表，重连后也应补读。结束条目本身不携带回报。后续处理有时只写入 `followUpAt`，直接读列表可取到最新值。

同一件事引出的几条消息里，`issue.item.updated` 排在前面：新的 plan 请求到达时在 `session.item.created` 之前（条目指向的那一版已经在 item 里）；发送、执行、作废时在对应的 `session.item.updated` 之前；执行会话建好时在带着两条会话的 `issue.updated` 之前。存草稿只有 `issue.item.updated`。推送丢了、顺序反了时，页面找不到条目指向的版本，重新读取这个 Issue 的 items 即可。

**通道不保存历史。** 断线重连后客户端要自己补齐：重新读取当前页面用到的 Issue、它们的 items 和会话；已读的时间线从最新一页（`GET /api/sessions/:id/items?limit=200`）用 `before` 往前翻，翻到已读的最早一条为止。Web 的做法见 `kb/docs/web/data.md`「时间线」。

`ping` 同时让隧道不会因为空闲掐断连接。要容忍不认识的 `type`，忽略即可。

每条连接的待发事件最多 1 MiB；读得太慢的连接超出后被 Server 关闭并退订，按上面的步骤重连补拉。

## 设置向导（API 136）

从第一次登录到安装 App 的七步，规格见[设置向导 plan](../plans/2026-12-17-onboarding/setup-guide.md)，第 7 步见[安装 App](../plans/2026-12-25-install-app/index.md)（API 202）。只管 Server 所在的那台设备。类型是 `SetupGuide` 和 `SetupGuideAction`，服务在 `apps/server/src/domain/setup-guide/`。

| 接口 | 请求 | 响应 |
|---|---|---|
| `GET /api/setup-guide` | — | 七步的状态、还剩几步、要不要自动打开、要不要在首页显示卡片、设备、第一个 Coordinator、新配置文件的原文 |
| `POST /api/setup-guide` | 用户的一个决定，strict | 同上 |

- **步骤的状态每次现算**，不保存。表 `setup_guide` 只存用户的决定（跳过、确认默认配置、以后再说、关掉卡片、第一个 Coordinator 是哪个）、App 安装好的时间和向导完成的时间。完成以后不回退。
- 决定有 `skip`、`unskip`（只有 `permissions`、`phone`、`app` 三步能跳过）、`confirm_defaults`、`close`、`dismiss_card`、`start_first_run`（带 `coordinatorId`，再来一次换成新的）和 `app_installed`（App 安装好了，再发一次时间不变）。
- **第 1 步**（API 140）：从设备存着的授权报告计算，三项建议项（`full_disk_access`、`accessibility`、`screen_recording`）都为 `granted` 即算 `done`，设备离线后保留最后已知结果；还没查过时为 `todo`。
- **第 2 步**要有一个 Agent 既能运行 Coordinator，又登录好了。只有 Claude 的 API Key 不算。
- **第 3 步**要用户确认过，设备上的 `~/.agents/coordinator.yaml` 也还在。确认之后、向导完成之前，每次 GET 都去设备上看一眼，最多等 2 秒，没等到就保持原样。
- **第 6 步**要第一个 Coordinator 的 Worker 交了结果，Coordinator 又回了话。
- **第 7 步**（`app`）要有 `app_installed`。装没装只有浏览器知道，由网页报上来：只有本机入口的网页会报，手机和别的电脑上装的不算。
- **`confirm_defaults`**：设备上没有配置文件就用 `fs.create` 新建一个，已经有的不动，写错了的也不动。Claude 明确没登录或没装时，把「单独开的 Issue」的默认 Agent 设成能用的那个。用户自己选过的不动，Claude 没有答复时也不动。
- **错误**：`preference_unreadable`（422，文件在但读不了），`coordinator_model_unavailable`（422，没有 Coordinator 能用的模型），`dispatcher_offline`（503）。写文件失败时原样带回设备的错误。出错就不算确认。
- **推送**：`setup_guide.updated`，没有字段，收到后重新 GET。每次 POST 之后发。登记或撤销通行密钥、手机打开或关掉通知时也发。

## Agent 能力目录与 Codex 会话

`GET /api/devices/:id/coordinator-preference` 无需项目，只读取全局文件，缺省用内置配置。返回 `preference`（含文件诊断，不含原文）、按 `claude`、`codex`、`agy` 排列的 `agents` 和 `models`。Pi 不在这个名单里（设置向导不提它），配置里写了 `pi/…` 的结果看 `preference`。每家返回 `agent`、`canRunCoordinator` 和 `login`。支持主会话与登录独立。候选与登录使用同一次检查，已登录为 `ready`，未安装为 `not_installed`，未登录或只有 Claude API Key 为 `not_logged_in`，无答复或超时为 `unknown`，超过 60 秒的好答案仍算 `ready`。`models` 含 `coordinator`、`worker` 和按角色顺序补全退路的 `roles`（每项 `name`、`choice`）。选不出主会话时仍返回 200，`models` 为 null，原因见 `preference.router.models[].problem` 和登录状态。

`GET /api/devices/:id/agents`（需登录）返回 `{ agents: [...] }`，API 217 起有 `pi` 一项。每项包含 `agent`、`canRunCoordinator`、静态 `capabilities {planMode, questions, side}`（Pi 三个都是 false）、Claude 的 `latest`（API 191，`{ opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6' }`：不带版本号的名字现在各是哪个模型，按这一项自己的模型列表算，订阅和 API Key 各算各的，没有对应模型的名字不列，一个都没有就没有这个字段）、`inspection`（未取得时 null）、`checkedAt`、`stale`，刷新失败时另有 `error`。inspection 字段定义见协议的 agent.inspect。目录按设备 + Agent 缓存 60 秒，并发请求共享探测。超过 60 秒的，有好答案就立即返回它（`stale` 为 true，没有 `error`，`checkedAt` 是那次的时间），同时在后台探测，60 秒内探测过的（包括失败的）不再探测；没有好答案就等探测回来。**好答案**是这次 Server 启动以来这个 Agent 最后一次完整的回答，并且已安装、已登录、没有错误，跨 hello 保留。订阅和每个账号的 API Key 各记各的，换 Key 就作废。之后的回答说不能用，或者探测以错误结束（没有答复的 `command_timeout`、`agent_timeout`、`internal_error` 和连接断开除外），它就不再算。设备离线、Claude 保护暂停时不按它放行。**claude 的列表可能偏短**：它还没下载过模型目录时只报内置的几个，下次检查才是全的（[Claude 行为](claude-code-behavior.md) A19）。所以同一版本、同一登录的回答，比 Server 记得的上一次少了模型，就当场再问一次，以第二次为准（Dispatcher 也这样比，但它重启后没有上一次可比）；换了登录或版本后的第一份没有上一次可比，不算好答案，60 秒内照用，但离上次探测超过 5 秒就在后台再问。Server 重启后和 `device_agents` 里存的版本、账号比，一样就算有过上一次。后台探测失败只记日志，成功时照常写入、推送 `device.updated`。启动、新建 Coordinator、`initial_instructions`、两个 Coordinator 配置预览和不带 `refresh` 的这个接口都这样取。`refresh=1`、`preference/reload`、`set_preference` 的 `reload:true`、Router 改回跟随文件、设备的「重新检查」和 Agent 更新之后，总是等现场结果；任何一次探测得到的可用模型或 effort 与上一次不同，开着的 Coordinator 就立即跟随（`models_changed`），Server 不为此另发探测；设备每次 hello（包括重连）使该设备的 60 秒缓存和在途探测失效，下次来问时重新探测。每个 Agent 最后一次完整的回答不管好坏另外留在内存里，不随 hello 作废，供启动在检查没答上来时使用（见「Agent、Model 与 Effort」）。Claude 保护状态出现新快照（`state`、`reason`、`changedAt` 任一不同）时只作废 Claude 的目录和在途探测；Dispatcher 每次 ready 后重发的与上一份相同的快照不算变化，不会打断 hello 时已开始的自动恢复预检。检查失败时 `error` 是 Dispatcher 的原错误（例如 `agent_timeout`、`privacy_pending`），Server 日志记一条 `agent check failed`；设备离线时每项都标 stale，`error` 是 `dispatcher_offline`（API 45；之前没有 `error`）。旧连接探测晚到时不写回缓存、不让等待它的启动按旧结果放行；`?refresh=1` 强制刷新，成功探测将安装状态、版本、登录状态、账号及时间写入 device_agents。离线保留最近结果但标 stale；Server 重启后也能读取账号快照，但模型目录只在内存中保留，不从历史账号信息推造模型能力。可带 `agent=claude|codex|agy`，只检查这一家，不等别家（API 136），不认识的返回 400。可带 `projectId`：主设备或持有该主设备 authorized 授权的子设备可以读取；无授权或 revoking 返回 400，项目找不到返回 404。项目路径不改变目录。

Issue 表单和执行 Plan 弹层用设备目录来选择 Agent / Model / Effort（Web 怎么选、怎么显示，见 `kb/docs/web/agent-config.md`）。Codex 支持 plan mode 和其中的结构化提问，不支持 side；questions=true 表示已验证原生提问的处理能力，不承诺 default mode 一定提供这个工具。

Codex 的提问按稳定题目 ID 回答，常规回答必须全部填完；isOther 决定带选项时是否允许自填。填写整体想法时先打断等待中的回合，再发送包含整体想法和逐题回答的消息；用户写的部分不裁剪。打断取消原生请求后，已保存整体回答的提问保持 pending 并标记 detached；发送失败保留 submission，用户可在同一张卡片重试，消息送达后才变为 answered。打断命令被拒绝且请求未取消时，仍保留原生提问。其他已失效请求明确拒绝迟到回答。Dispatcher 重启留下的 detached 提问，以及整体回答发送失败后重试的提问，改用 Codex Adapter 的说明加回答正文发送。isBlocking=false 的题目不会把仍运行的会话显示成“等你回答”，也不会阻止重启后的自动继续。

completed plan item 仅是候选；同一回合成功结束、且会话处于 plan mode 时，才生成 native=false 的 plan 请求和现有 Issue plan 版本。失败或打断回合不生成待审阅版本。已经待审阅的文本 plan 在开始新回合、打断、主动停止或 Dispatcher 丢失、关闭后仍保留，同一 plan 交出新版本时才作废等待中的旧版本。批注作为普通消息发出（`composeReply` 的 `revision`，非原生，所以重启之后也不加 detached 的说明），执行沿用现有的新会话与版本关联规则，输入由执行提示词渲染，默认是开头一句和指定版本原文；仅同设备执行时提供规划记录路径。

模型改道（model/rerouted）会更新 observedModel 并在时间线显示改道原因，不修改启动快照。secret、命令 / 文件审批、MCP elicitation 和未知请求由 Server 明确拒绝或取消，并显示原因。

## Agent 的版本与更新

API 167 起，要设备协议 v47。实现在 `domain/agent-versions.ts`，类型在 `packages/http/src/agent-directory.ts`。全部只在 Server 内存里，重启后重新查。

`GET /api/devices/:id/agents/versions` 返回 `{ versions: AgentVersion[] }`，每个 Agent 一项，没安装的也有：

| 字段 | 含义 |
|---|---|
| `current` | 装着的版本。没安装，或 Server 启动后还没得到过答复，是 null。 |
| `latest` | 发布的最新版本。null 是查不到，原因在 `error`。可能比 `current` 旧，要按版本比较，不能只看是否相同。 |
| `checkedAt` | 设备答复的时间，没得到过答复是 null。 |
| `error` | 查不到最新版本的原因（`agent_latest_unsupported`、`agent_latest_unreachable`；API 181 起还有 `agent_update_unsupported`，见下），或这次没有问设备的原因（`dispatcher_offline`、`claude_halted`），或设备没有答上来的错误。后两种保留上一次的版本。 |
| `sessions` | 这台设备上这个 Agent 有进程在运行的会话数，取自最近一次进程采样，最多晚 30 秒。 |
| `update` | `{ state: 'idle' }`、`{ state: 'running', startedAt }` 或 `{ state: 'failed', at, output, error }`。 |

- **什么时候问设备**：答复留 10 分钟，带 `error` 的留 1 分钟，并发的读取共用一次检查。模型目录的检查在这之后看到了另一个版本（用户在终端里更新了），就立即重问。设备重连后作废。离线、Claude 保护暂停和正在更新时不问。
- 读取会等设备答复，最多约 20 秒。

`POST /api/devices/:id/agents/:agent/update` 让设备运行这个 Agent 自己的更新命令，立即返回 202 `{ version }`，其中 `update.state` 是 `running`。之后反复读上一条看进度，没有推送。

- **拒绝**：`dispatcher_offline`（503）、`claude_halted`（409）、`agent_update_running`（409，每台设备每个 Agent 同时一个）、Agent 名不认识（400 `invalid_request`）、设备不存在（404）。这些都不改变 `update`。
- **成功**：先重新检查这个 Agent 的模型目录（Claude 的订阅和这个用户的 API Key 两份），完成后才回到 `idle`，所以看到 `idle` 时模型和别名已经是新的（「Coordinator 的 `meta.preference`」）。更新前已经开始的检查不算数，会再查一次。没有单独的成功状态，`current` 没变就是本来已经是最新。
- **失败**：`output` 是更新命令输出的末尾，最多 4 KB，命令没跑起来时为空。`error` 是原因。版本会重新问一次。失败状态留到下一次更新。
- **应用自带的命令行**（`agent_update_unsupported`，API 181，要设备协议 v51）：命令行在某个应用的包里，由那个应用更新，比如 ChatGPT 应用自带的 codex，`message` 写明应用的名字。`latest` 是 null，页面不给更新按钮。仍然发起更新时，设备什么都不运行，`update` 以同一个错误码失败，`output` 为空。
- **结果不明**：`error.code` 是 `dispatcher_disconnected` 或 `command_timeout` 时，更新可能还在设备上继续。之后查到的版本和更新前不同，就算更新成功，回到 `idle`。
- 设备在更新中重启 Dispatcher，更新被结束，`error.code` 是 `shutting_down`。
- Server 不拦有会话在跑的更新，正在跑的会话不受影响。

## Claude 保护暂停

设备查询及 `device.updated` 的 `Device.claudeGuard` 提供 `{ state: "clear" | "stopping" | "halted", reason, changedAt }`，没有历史快照时为 null。离线仍保留最后状态，不能由离线推断已解除。

Server 已知设备正在停止或已暂停时，启动、恢复、发消息、回答、发回 Plan、执行目标为 Claude 的 Plan、新建 Claude 会话返回 `409 claude_halted`；能力目录中 Claude 返回 stale 和同名错误，不启动探测。门禁在异步预检后、实际发送命令前再次检查；在途命令遭 Dispatcher 拒绝仍沿用原有 startError/命令失败契约。保护快照变化时，Claude 的在途探测作废，等它的启动、恢复返回 `agent_directory_changed`；自动恢复因此失败时不重试，会话留在 interrupted。与上一份相同的快照（Dispatcher 连上后都会重发一次）不作废探测。

`halted` 会话为 interrupted，已有提问和 Plan 保持 pending、detached。不会自动 Continue，也不重发送达未知的消息；设备保护解除后仍须用户手动恢复。阅读、草稿、批注编辑和 Codex 操作继续可用。暂停期间不允许用 UI 清除暂停文件。

## 设备详情与检查清单

- `GET /api/devices/:id` 返回 `{ device: DeviceDetail }`，读取持久化快照，不触发探测；需登录，已移除或不存在为 404。
- `POST /api/devices/:id/check` 重新检查工具及 Claude Code、Codex、Antigravity，返回相同结构，同时问一次 Pi，不等它；离线返回 503 dispatcher_offline。并发检查共用一次执行。Claude 被保护暂停时不探测 Claude，保留旧账号并标 stale。
- 设备每次上线自动检查，welcome 不等检查完成。检查结果及 Agent 快照写入后发送 `device.updated`，其 device 是列表结构（带着 `agents`，没有 checks 和 access）；要详情就重新读 `GET /api/devices/:id`。

Device 增加 `readiness: {state: 'pending'|'ready'|'blocked', reasons: [{id,message}]}`。reasons.length 是阻塞数。没有检查和 Agent 快照为 pending。Pi 不算在内：只有 Pi 能用的设备仍是「没有可用的 Agent」，因为 Issue 不能用它。列表是设备级摘要：已有本机项目按主设备规则，无本机项目按子设备工具规则；摘要不保证能访问某个具体项目。

agents（详情和列表里的 Device 都有）为四项（API 217 起有 `pi`，没装的也列）`{agent, installed, version, authenticated, account, checkedAt, stale, quota}`。version、account、checkedAt 可以为 null；account 为 `{label, plan?}`，未知账号不表示未登录。离线或尚未得到本次连接的结果时标 stale。checks 为 `{id,title,status,detail?,fix?,checkedAt,stale}[]`，失败项的 fix 可复制或作为处理说明；时间为 Server 收到检查结果的时间。Claude 保护项的 checkedAt 同样使用最近检查报告的时间（无报告时 null），GET 不刷新时间；状态变化时间保留在 detail 的「状态变化于 …」中，原始快照仍在 claudeGuard.changedAt。离线、没有报告或报告早于本次连接时标 stale。工具安装后需重启 Dispatcher 以更新后台进程 PATH，再重新检查。

清单合并工具结果、Claude Code、Codex、Antigravity 的安装与登录（没有 Pi 的项，没装它不算问题）、Claude 保护状态；remote_login 仅在设备是某项目主设备且存在另一未移除设备时适用。远程登录是端口探测，不代表已授权。

设备就绪摘要检查在线状态和 Agent 可用性。没有登记项目的设备另查 Git、Git 身份、rsync 和 mise 或 uv。授权后的 SSH 和仓库检查结果在设备详情中单列。

形状定义见 packages/http/src/common.ts；行为与持久化测试见 apps/server/test/device-checks.test.ts、device-agent-persistence.test.ts。主设备检查通过独立 SSH config 执行，授权规则见下节。

## 设备系统授权（API 140）

给网页的设置向导第 1 步和设备页「系统授权」用，规格见[授权二期 plan](../plans/2026-12-17-onboarding/permissions.md)。类型在 `packages/http/src/permissions.ts`。

- `DeviceDetail.permissions`：没查过为 `null`，否则为 `{ holder: { name, path, bundleId }, screenLocked, items: [{ id, status }], checkedAt, stale }`。设备离线或 `checkedAt` 早于本次连接（`lastConnectedAt`）时 `stale: true`。设备每次上线自动查一次（与 `device.check` 互不影响），更新后发送 `device.updated`（不含 `permissions`，页面重读 `GET /api/devices/:id`）。
- `items` 里 `local_network` 的状态（API 166 起，要设备协议 v46）：`granted`、`denied`、`not_determined` 是系统记下的用户选择，读不到系统的记录时是 `unknown`。请求它时已允许回 `already_granted`，拒绝过回 `settings_opened`。以前恒为 `unknown`。`developer_tools` 仍恒为 `unknown`。
- `POST /api/devices/:id/permissions/check`：现查一次（绝不弹框），返回更新后的 `{ device: DeviceDetail }`；并发检查共享同一次执行。设备离线返回 503 `dispatcher_offline`，检查期间设备重连返回 409 `device_check_changed`，命令超时返回 504 `command_timeout`。
- `POST /api/devices/:id/permissions/:permission/request`：body 可为空或 strict `{ mode?: 'ask' | 'settings' }`，返回 `{ outcome }`（`already_granted` | `prompted` | `settings_opened` | `screen_locked` | `unavailable`）。`:permission` 接受协议的 7 个 ID（`full_disk_access`、`accessibility`、`screen_recording`、`automation_system_events`、`automation_finder`、`local_network`、`developer_tools`）和 `automation`。传 `automation` 时 Server 对 `automation_finder`、`automation_system_events` 中未允许的各发一次；`mode: 'settings'` 只开一次「自动化」设置页；收到 `screen_locked` 立即停止并返回。不认识的 ID 或非法 body 返回 400 `invalid_request`；离线、超时等沿用现有错误码（503 `dispatcher_offline`、502 `dispatcher_disconnected`、504 `command_timeout`）。


## 设备访问授权与 Dispatcher 下载

- PUT /api/devices/:subId/access/:masterId，无请求体，需登录；通行密钥登录要新近验证（「登录」的「敏感操作与补验」）。两设备必须存在且未移除、在线且不同，目标必须登记了项目、有 sshTarget，子设备须有 SSH 公钥。非法前提返回 400 invalid_request；离线 503 dispatcher_offline；待撤销 409 access_revoking。成功返回 {device: DeviceDetail}。先安装授权，再固定主机公钥、配置子设备并刷新检查；连接失败仍保留授权并在检查结果里说明，不谎报已连通。重复调用不重新接受主机身份。
- DELETE 同一路径，需登录，成功 204。先标 revoking 立即阻止新任务，在线主设备立即执行撤销，离线则下次重连补做。执行失败保留 revoking，接口返回命令错误，可再次撤销。
- DeviceDetail.access.subDevices 为 {deviceId,name,state:authorized|revoking,authorizedAt}[]。
- DeviceDetail.access.masters 包含其他每台项目主设备：{deviceId,name,state:unauthorized|authorized|revoking,connection:unchecked|connected|failed,detail?,checkedAt,stale}。授权与连通分开；离线结果仍显示且标 stale。只有 state 为 authorized 的主设备才进入 device.check 的 masters；其余的不探测，检查清单里用一项 `master:<id>:ssh`（status missing）代替它的两类检查：未授权时说「尚未获得该主设备的访问授权」，办法是点「授权访问」；撤销中说「对该主设备的授权正在撤销」，办法是等主设备上线或点「再次撤销」（这时授权会被 409 拒绝）。旧的 master:<id>:* 结果和 connection 的 detail 不再显示。就绪判断不看这一项，仍按授权状态给「尚未获得主设备授权」。
- 主设备 SSH 地址改变后重配所有在线授权子设备；离线子设备上线时重配。旧主机公钥不自动刷新，身份变化通过严格 SSH 检查报错。新增项目后同步 roots，主设备重连也同步。配置变化先废弃旧主设备检查，防止把旧成功当成新配置已连通。

GET /dispatcher/download/darwin-arm64 不经过 /api 登录鉴权，返回 application/octet-stream。X-Vibench-Version 是 `VIBENCH_VERSION`（安装版）；没设时是 Server checkout 里 `apps/dispatcher/package.json` 的版本，每次请求时读（不再编译进 Server，打成 bundle 后也不会被烤死），读不到返回 404 dispatcher_unavailable。X-Vibench-Protocol 为当前协议，X-Vibench-Sha256 是本次响应文件字节的 SHA-256；Cache-Control: no-store。运维必须让产物与 Server 同版本，Server 不执行下载文件读取版本。路径来自 VIBENCH_DISPATCHER_BINARY；没设时，安装版（设了 VIBENCH_RESOURCE_DIR）是包里的 bin/vibench-dispatcher，checkout 是 apps/dispatcher/dist/vibench-dispatcher；不存在返回 404 dispatcher_binary_missing，说明需先编译/配置。HEAD 返回和 GET 相同的头（含 Content-Length、X-Vibench-Sha256），没有正文；`/cli/download/darwin-arm64` 同样。安装脚本和自动升级由 G 接入。

**别的平台的程序**（`http/device-programs.ts`、`http/device-release.ts`，方案 `kb/plans/2026-12-22-device-pack.md` D3 和 `kb/plans/2026-12-24-continuous-release/device-programs.md`）：`GET`、`HEAD` `/dispatcher/download/<平台>` 和 `/cli/download/<平台>` 的平台可以是 `darwin-x64`、`linux-x64`、`linux-arm64`，按顺序：

1. `VIBENCH_DEVICE_BINARIES_DIR` 下有 `<平台>/vibench-dispatcher`（命令行是 `<平台>/vibench`）：200，头和主机自己的平台相同。
2. 主机是稳定版（`VIBENCH_CHANNEL=stable`），包里的 `devices.json` 列着这个平台：302 到 `<VIBENCH_DEVICE_DOWNLOAD_BASE>/v<版本>/vibench-dispatcher-<版本>-<平台>`（命令行是 `vibench-cli-…`）。版本、协议版本（只有 Dispatcher 有）和 `X-Vibench-Sha256` 在这个 302 的头里，SHA-256 读自 `devices.json`。取文件的一方只认这次回答的头，不认跳转之后的。
3. 主机是稳定版，包里没有列：读 `<VIBENCH_DEVICE_DOWNLOAD_BASE>/v<版本>/vibench-devices-<版本>-<平台>.json`，用里面的 SHA-256 照样 302。其他平台的程序由 GitHub 在公开之后打，这份 JSON 最后附加，它在就表示这个平台齐了。整个读取限 10 秒、16 KB，只跟 HTTPS 跳转；读到的留在内存里，没读到的每次重新问，同时来问的合成一次。
4. 都没有，按原因回答：

| 状态 | 错误码 | 什么时候 |
|---|---|---|
| 404 | `device_program_pending` | 包里没有 `devices.json`，GitHub 上也还没有这个平台的 JSON：过一会儿再来 |
| 503 | `device_program_unreachable` | 主机直连和换代理都连不上 GitHub、超时（25 秒），或者 GitHub 回的是别的错误 |
| 404 | `device_binary_missing` | 主机装的是本地构建的版本；或者包里的 `devices.json` 没列这个平台，GitHub 上也没有；或者 JSON 的格式、版本、平台对不上 |

名单（`@vibench/protocol` 的 `DEVICE_PLATFORMS`）之外的平台名是 404 `platform_unsupported`。测试在 `apps/server/test/device-programs.test.ts`。

## 设备 Agent 最近一次已知额度

设备的每项 `agents`（详情、列表和 `device.updated` 里都一样）增加 `quota: { offline, windows }`。`windows: []` 表示当前账号暂无数据，不代表零用量或满额。每个窗口包含：

| 字段 | 含义 |
|---|---|
| `window` | Claude 的窗口名（如 `five_hour`、`seven_day`），或 Codex 的 `<limitId>:<windowDurationMins>` |
| `usedPercent` | 已用百分数，0–100；未知为 null。Claude 的比例乘 100，Codex 使用原始 usedPercent |
| `status` | Claude 对 rateLimitType 指定窗口的原始状态；Codex 明确用满时为 rejected；其余为 null |
| `resetsAt`、`observedAt` | 重置时间（未知为 null）和事件采集时间，均为 ISO 时间 |
| `expired` | 读取详情时已到或超过重置时间 |
| `exhausted` | 尚未过期，且状态为 rejected 或明确已用 100% |

`expired` 时仍给观测到的数值，不改成零，也不当作已经恢复满额（页面怎么说见 `kb/docs/web/devices-and-worktrees.md`「设备页」）。`offline` 时保留数据并标出设备离线。只有观测时的账号标签与当前账号一致的窗口才会返回；账号未知时使用独立的空标签，不会把它归给之后发现的账号。套餐变化不等于账号变化。

数据只来自会话中已有的 Claude rate_limit_event、Codex account/rateLimits/updated，不发送查询命令、不另开会话、不定时采集、不回填历史。Claude 优先读 unifiedWindows 的所有窗口，再为缺失的当前窗口字段补顶层值；overageStatus 不作为订阅窗口状态。只有可识别的数值、重置时间或状态才算一次观测，空或损坏的窗口不会清掉旧结果。没有上报的窗口保留旧值。

每个设备、Agent、账号、窗口分别保存最新一条；先比较事件时间，时间相同时比较 seq，完全相同则保留已存数据。新事件与额度在同一个事务中保存，事务提交后发送一次 device.updated（列表结构，带着新的额度）。重发、被拒的旧观测和无额度消息不会额外推送设备更新。额度不汇总、不参与启动或就绪判断。

Claude 的会话 rateLimit 和设备额度共用原生解析。为保持 KI-84 自动继续行为，会话快照仍优先读顶层 utilization、只读顶层 resetsAt；设备详情读各窗口自己的字段。两种用途的优先级有意不同，自动继续不读取设备额度表。

### 设备升级视图

设备列表、详情及 device.updated 的 Device.upgrade 为 null，或 { state: 'upgrading' | 'incomplete', from: string, since: ISO时间, downloadFailed: 'direct' 或 'proxy' 或 null }。from 是第一次不匹配 hello 的 Dispatcher 版本（缺失时用其协议版本文本），since 是首次拒绝时间；重复拒绝不重置。autoUpdate=false 时立即为 incomplete，要按原来的方式手动更新；autoUpdate=true 时先为 upgrading，达到 10 分钟仍无兼容 hello 为 incomplete，要重跑安装命令。兼容 hello 清零。状态按读取时计算，到了 10 分钟也不推送，只等 device.updated 看不到超时（页面的做法见 `kb/docs/web/devices-and-worktrees.md`「设备页」）。

API 222 起，`Device.updateProxyAllowed` 是这台设备的长期许可，默认 false。可离线修改，重连不影响，移除时清除。重复提交相同许可不重置时间也不单独推送。兼容 hello 清空本次升级状态。版本不符时收到的 `downloadFailed` 立即使状态变为 incomplete，不等 10 分钟。唯一例外是自动升级且直连失败（direct）、已允许、有代理，升级开始与允许中较晚的时间起 10 分钟内仍为 upgrading。借用也失败（proxy）后，后续直连失败不覆盖它，取消许可则回到 direct。握手缺少该字段不清除已知失败。列表、详情和 device.updated 的含义相同。

GET /dispatcher/install.sh 返回 text/x-shellscript，Cache-Control: no-store。脚本先检查系统，不满足时以 1 退出，什么都不下载、不建目录：Mac 要 macOS 15 以上（读不出系统版本也算不满足），Intel 的还要主机有这个平台的程序，Rosetta 终端（`sysctl.proc_translated` 是 1）按 Apple Silicon 装；Linux 要普通用户（root 时打印怎么建一个用户）、内核 5.1 以上、glibc、需要的工具、systemd 240 以上并且这个用户的服务能用，还要主机有这个平台的程序（`--cli-only` 不查 systemd）。它接受一个配对码位置参数，下载并校验 Dispatcher 和 Agent 的命令行 `vibench`，安装后依次 pair 和 service install；连续 30 秒没有收到数据、跳转到不是 HTTPS 的地址（回环地址除外）都算下载失败；参数是 `--cli-only` 时只装命令行，给已经配对的设备补装（见"Agent 命令行"里的"CLI 的下载和安装"）。全部装在 Vibench 根目录下：执行脚本的环境里有 `VIBENCH_HOME` 就用它（绝对路径，或 `~/` 开头、按 HOME 展开），没有就是 `$HOME/.vibench`；两个二进制在它的 `bin/` 下，pair 和 service install 的环境里带 `VIBENCH_HOME=<根目录>`，结尾提示的日志在 `<根目录>/logs/`。`VIBENCH_HOME` 是别的写法（相对路径、单独的 `~`、`~user/…`）时，脚本在下载和建目录之前报错退出。脚本在用户的终端里运行，Server 不知道那台设备的根目录，所以由环境变量决定，不由 Server 填。没有登录 cookie 也可访问，但配对仍要有效码。操作说明见 [多设备接入](multi-device.md)。


## Issue 的执行设备

API 138 起，Issue 会话只在项目主设备上执行。创建或修改草稿时，旧请求的 `deviceId` 只能省略、为 null 或等于项目主设备，否则返回 400 `invalid_request`。执行 plan 指定其他设备返回 409 `issue_device_locked`。启动、看板移动和新建会话不接受 `deviceId`，不再提供项目执行设备列表。

历史子设备会话可以查看，原来的设备、目录、系统说明和分支交付记录保留。恢复、追加消息、接着新建会话或排队执行时拒绝跨设备继续，旧草稿启动返回 `startError.code = issue_device_locked`。


## Reporter 回报的数据规则

Reporter 的回报先暂存在数据库中，同一 Reporter 只保留最后一次成功交上的那份待生效。主会话被接替、有新消息、回合变化、重新忙起来或 Issue 已结束时，暂存作废，不创建产物或关注。有效回报在一个事务中保存文件和提交（产物、Code Review、验证各最多一次），并决定下一环。

产物按名字累加版本，与最新一版内容哈希相同的文件跳过；全部跳过时不建空提交。同一个文件不能既是 plan 又是产物：回报里 `plan` 和某个 `artifacts` 解析后是同一路径就拒收（422 `invalid_report`），按路径比较、不按哈希，归档到别处的同内容副本不算同一个文件。证据和报告只是提交里的文件，不是 item，重复名字不会把不同次的证据串成版本。仅有截图也可以形成一次验证，报告引用允许为空；待确认结论必须列出至少一个确认项，Issue 进入待验收。

plan 的目录例外只适用于 `--plan`，设备核验和事务内暂存都检查同一组允许目录；其他回报文件与总结仍限定在工作目录内。具体目录和缺失设备信息时的规则见「Agent 命令行」的 `--plan` 说明。

实现与行为测试见 `domain/issue-sessions/reports.ts`、`domain/issue-sessions/report-input.ts`、`domain/issue-sessions/plan-files.ts`、`domain/issue-sessions/report-decision.ts`、`test/reports.test.ts`。
