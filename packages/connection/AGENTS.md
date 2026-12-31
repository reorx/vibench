# Connection 契约

浏览器与 Server 共用连接契约。版本入口 `src/version.ts` 从 `@vibench/connection/version` 导入；四字段 `VersionInfo` 类型属于 `@vibench/http`。API 与 tunnel 版本严格相等才放行业务，Dispatcher/build 仅诊断。解析未知形状抛错，不能猜升级方向。`compareVersions(client, server)` 返回主机相对网页的方向。

`src/contract.ts` 是仅开发时运行的 Node/TypeScript AST 工具，不在包 exports 中；不要从浏览器代码导入。固定 `typescript-ast` 版本保持指纹稳定，项目类型检查仍用 TypeScript 7。

改 HTTP 输出、推送、请求 schema 或路由契约时增加 `API_VERSION`，更新 Server 的 `src/http/api-contract.ts` 清单，再在根目录执行 `pnpm api:contract --record --base HEAD`。只追加 `contracts/api-history.json`，不重录/改写已提交版本。普通测试只读；CI 使用目标分支的 merge-base 显式传 `--base`，没有基准只能报告结构检查通过。字段含义和错误语义仍需人工审阅。完整规则见 `kb/plans/2026-10-29-hosted-pwa-relay/api-version.md` 与 `kb/docs/server-api.md`。

在本目录跑 `pnpm test` / `pnpm typecheck`。`pnpm test [test/<文件>]` 先 Vitest（中转和浏览器）再 `bun test`（Server、命令行、Dispatcher），同一批测试都须通过。`test/fixtures.ts` 是版本信封 fixture；指纹行为测试使用临时 Git 仓库覆盖追加、覆盖拒绝与历史保护。

不要把 relayProtocol、Dispatcher 协议或 Node/密码学实现放进 version 入口，不因增加 relay 外层格式修改 API 指纹或 TUNNEL_VERSION。

`@vibench/connection/relay` 是 relayProtocol=1 的外层契约：首消息、control、服务端消息分别校验。仅 text JSON；paired 后的不透明 binary record 上限 65535 bytes。先改 `fixtures/relay.ts` 与行为测试，再改 zod，最后 `pnpm gen:schema`；schema 在 `schema/relay.schema.json`。解析异常只在连接边界映射为去敏错误，不发送或记录异常正文。这个入口不含 Node/数据库/密码学依赖。

## 隧道

改 `@vibench/connection/tunnel` 或两端实现前读[隧道帧与流](../../kb/docs/connection-formats.md#隧道帧与流)。版本发现永久固定，双方版本一致前禁止业务帧，解析失败关闭整条隧道。

改帧格式或含义：先改 `fixtures/tunnel.ts`（合法样例和必须拒绝的 metadata/record）与 `test/tunnel.test.ts`，再改 zod，`pnpm gen:schema` 生成 `schema/tunnel.schema.json`，然后加 `TUNNEL_VERSION` 并在本目录运行 `pnpm tunnel:contract --record --base HEAD` 追加 `contracts/tunnel-history.json`。指纹只看生成的 schema、`TUNNEL_LAYOUT` 和 `TUNNEL_LIMITS`，重构源码不变指纹；普通测试只读校验。HTTP 语义另走 API_VERSION。

## 共用格式

改下列入口或调用方前读[格式与兼容规则](../../kb/docs/connection-formats.md)对应节。

- `passkey` 改定义会让已注册钥匙失效，须迁移并换 handle 域名标签。
- `push` 固定信封不改，业务变化走 `notice` 和 API_VERSION。
- `attachments` 改规则影响既有附件名、占位符，Web 与 Server 同改并加 `API_VERSION`。改 `issue-ref` 规则也升版。
- `notification-sounds` 增删内置音、改默认音均升版，删前迁移已有选择，改录音格式要兼顾存量。
- `artifact-page` 两端按原始字节补相同外壳。升级 Claude Code 后按 `kb/docs/claude-code-behavior.md` 复核外壳和白名单。改测量脚本须按专文在 Chromium、WebKit 实测。

## 页面标注

`@vibench/connection/page-marks` 是在 HTML 文件上标注时，查看器和页面里的脚本互相发的消息（类型、限额、`readViewerSaid`、`readPageSaid`），本机页面、托管页面和沙箱的壳都用它校验。页面是 Agent 写的，它发来的都不可信，只取认得出的字段。`@vibench/connection/mark-document` 把脚本放进页面（`markDocument`、`withMarks`），Server 的 `?view=mark` 和 Web 共用。`src/strokes.ts` 是画的线，页面里和图片上画的是同一套。

- 脚本的源码在 `page/`（在页面里运行，不进别的包）：`marks.ts` 管选取和消息，`place.ts` 管选中什么、怎么再找到，`overlay.ts` 画描边和编号，`capture.ts` 截图，`errors.ts` 把页面没处理的报错告诉查看器（`failed`，`ready` 之后才说；WebKit 对沙箱里抛出的错只给「Script error.」），`text-size.ts` 不许 iPhone 的 Safari 自动放大字号（只有 iOS 能看出效果，Mac 上的 WebKit 不认这个属性），`history.ts` 把页面自己的步骤留在页面里、不进浏览器的历史（换成 `replaceState`，自己记账；`location.hash = …` 拦不住，编号，退到时发 `steppedBack`），`frames.ts` 在允许脚本的 `srcdoc` 里放同一段脚本，换算坐标、按层转达消息和索取画面。`src/insert-marks.ts` 把脚本插在 doctype 后，外层和内层共用。改了就运行 `pnpm gen:page-marks`，打包成 `src/page-marks-script.gen.ts` 一起提交。忘了运行，`test/page-marks.test.ts` 会失败。
- 在真的 Chromium 和 WebKit 里测它的是 `apps/web/test/build/page-marks-*.test.ts` 和 `page-steps-*.test.ts`（步骤和返回），在 `apps/web` 里用 `pnpm test:build test/build/<文件>` 跑。
- 每层只信自己直接嵌入的、已报告 `ready` 的 `srcdoc` 窗口。`anchor.frames` 从外到内最多 8 层，只在浏览器里保留。`whole` 要一层的画面，3 秒没回答按缺图处理；`spilled` 把拖出边界的框交给外层。
- 外壳总是最新的，页面可能是旧的：只加新消息，不改已有的。

## 测试与稳定版

**property test**（`test/*.property.test.ts`，fast-check）：附件名与占位符、隧道帧编解码「对任何输入都成立」的规则用生成的输入来试，例子仍写在普通测试里。平时用固定种子（`test/support/property.ts`），每次输入相同，失败就是代码的问题。改 `src/attachments.ts` 或 `src/tunnel.ts` 时另跑一次 `VIBENCH_PROPERTY_RUNS=5000 pnpm test test/<文件>.property.test.ts`（新种子，几秒）；它打印出的反例写成普通测试里的一个例子，再把生成器放宽到固定种子也找得到。新增「再做一次不变」「编码再解码相同」「结果总在上限以内」这类规则时，加一条 property，并故意改坏一次代码确认它会失败。

中转与稳定版共用同一个外层协议。只加可选字段，不直接改 `RELAY_PROTOCOL`。稳定版会严格校验回复，不能给旧客户端发它不认识的字段。`fixtures/stable-relay.ts` 冻结现行稳定版的消息和回复解析规则，`stableVersion` 写它覆盖到哪一版。只在发布稳定版后更新：对照那一版的 `src/relay.ts` 补上新的消息和错误码，旧的保留，再改 `stableVersion`，`src/relay.ts` 从登记的版本以来变过又没登记时，`pnpm release prepare` 会拒绝发下一版。改协议时不动它，跑 `apps/relay/test/network.test.ts`。
