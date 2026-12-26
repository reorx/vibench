# Connection 契约

浏览器与 Server 共用连接契约。运行时当前只有 `src/version.ts`，从 `@vibench/connection/version` 导入；四字段 `VersionInfo` 类型属于 `@vibench/http`。API 与 tunnel 版本严格相等才放行业务，Dispatcher/build 仅诊断。解析未知形状抛错，不能猜升级方向。`compareVersions(client, server)` 返回主机相对网页的方向。

`src/contract.ts` 是仅开发时运行的 Node/TypeScript AST 工具，不在包 exports 中；不要从浏览器代码导入。固定 `typescript-ast` 版本保持指纹稳定，项目类型检查仍用 TypeScript 7。

改 HTTP 输出、推送、请求 schema 或路由契约时增加 `API_VERSION`，更新 Server 的 `src/http/api-contract.ts` 清单，再在根目录执行 `pnpm api:contract --record --base HEAD`。只追加 `contracts/api-history.json`，不重录/改写已提交版本。普通测试只读；CI 使用目标分支的 merge-base 显式传 `--base`，没有基准只能报告结构检查通过。字段含义和错误语义仍需人工审阅。完整规则见 `kb/plans/2026-10-29-hosted-pwa-relay/api-version.md` 与 `kb/docs/server-api.md`。

`pnpm test` / `pnpm typecheck` 在本目录运行。`pnpm test [test/<文件>]` 先在 Vitest（代表中转和浏览器）、再在 `bun test`（代表 Server、命令行、Dispatcher）下跑同一批测试，两边都要过。`test/fixtures.ts` 是版本信封 fixture；指纹行为测试使用临时 Git 仓库覆盖追加、覆盖拒绝与历史保护。

不要把 relayProtocol、Dispatcher 协议或 Node/密码学实现放进 version 入口，不因增加 relay 外层格式修改 API 指纹或 TUNNEL_VERSION。

`@vibench/connection/relay` 是 relayProtocol=1 的外层契约：首消息、control、服务端消息分别校验。仅 text JSON；paired 后的不透明 binary record 上限 65535 bytes。先改 `fixtures/relay.ts` 与行为测试，再改 zod，最后 `pnpm gen:schema`；schema 在 `schema/relay.schema.json`。解析异常只在连接边界映射为去敏错误，不发送或记录异常正文。这个入口不含 Node/数据库/密码学依赖。

`@vibench/connection/tunnel` 是设备隧道 v1 的帧，浏览器与 Server 共用，只依赖 zod；Noise 在 `@vibench/noise`，不在这里。一条 WS binary 消息是一条裸 Noise record，明文分两种：

- **版本发现**：Noise 握手后双方各发的第一条，UTF-8 JSON `{"kind":"versions","versions":VersionInfo}`，最大 1 KiB，用 `encodeDiscovery`/`decodeDiscovery`，永久固定、不随 TUNNEL_VERSION 变，所以版本不一致时也读得出对方版本。两边严格相等之前不发、不收任何业务帧。
- **业务帧**：uint32 BE 的 metadata 字节长度 + UTF-8 JSON metadata + 原始 bytes（只有 `body` 帧有，长度等于 `size`），整条 ≤48 KiB，metadata ≤8 KiB，body ≤32 KiB，长度都按字节算。用 `encodeFrame`/`decodeFrame`，失败一律抛 `invalid_frame`，调用方关闭整条隧道，不转发异常内容。字段与限额在 `src/tunnel.ts` 的 schema 和 `TUNNEL_LIMITS`。

流规则（Server 的 `apps/server/src/relay/http-tunnel.ts` 实现，Web 照此实现客户端）：只有设备发 `request`，id 每条隧道递增、不复用；顺序是 request → request body* → request end，response → response body* → response end（空正文也有 end，HEAD/204/304 没有 body）。每个方向初始 credit 为 0，收方消费后才补，未消费 ≤256 KiB；主机在 handler 读上传时授信，有 `content-length` 时未用额度低于 128 KiB 就补到 256 KiB，不超过声明的余量和正文上限加 1 字节。没声明长度或补足后通道预算会低于一半时仍一次给 32 KiB，用完才补。早于上传结束的响应在 response end 后跟一条 `cancel`，设备停止上传。`cancel` 结束双方向、不是回滚；`error`（`route_not_allowed`/`request_limit`/`timeout`/`internal_error`）结束该流，不冒充 HTTP 响应。完成或取消的流有 30 秒、最多 256 个的墓碑，吸收竞态中合法迟到的 credit、cancel 和被取消上传的余包；未来 id、重复 response/end、未授信 body、方向错误、超额 credit 关闭隧道。ping/pong 的 nonce 是 1–64 个可打印 ASCII，20 秒一次，60 秒没有匹配的 pong 关闭。

改帧格式或含义：先改 `fixtures/tunnel.ts`（合法样例和必须拒绝的 metadata/record）与 `test/tunnel.test.ts`，再改 zod，`pnpm gen:schema` 生成 `schema/tunnel.schema.json`，然后加 `TUNNEL_VERSION` 并在本目录运行 `pnpm tunnel:contract --record --base HEAD` 追加 `contracts/tunnel-history.json`。指纹只看生成的 schema、`TUNNEL_LAYOUT` 和 `TUNNEL_LIMITS`，重构源码不变指纹；普通测试只读校验。HTTP 语义另走 API_VERSION。

`@vibench/connection/passkey` 是通行密钥的 user handle（`passkeyUserHandle(hostId, userId)`，返回 canonical base64url），Server 注册、登录核对和托管网页判断被拒的钥匙是不是本主机的都用它，只依赖 Web Crypto。定义见 `src/passkey.ts`，`test/passkey.test.ts` 钉了一个值：改定义等于让所有已注册的钥匙失效，要迁移和新的 handle 域名标签。

`@vibench/connection/push` 是 Web Push 的固定信封 `{ apiVersion, hostId, notice }`（类型 `PushNotice` 在 `@vibench/http`）：`readPushEnvelope` 读入最多 8 KiB（`PUSH_INPUT_LIMIT`），只认恰好这三个字段、`apiVersion` 正安全整数、`hostId` 为 `rh_` ID 或 null，`notice` 原样交出、不解读；主机发出的最终 JSON 不超过 `PUSH_PAYLOAD_LIMIT`（3000 字节）。没有依赖，service worker 可以直接用。信封三个字段永远不改，业务字段的变化走 `notice` 和 API_VERSION。`fixtures/push.ts`（导出为 `@vibench/connection/fixtures/push`）是当前版本各类通知的本机和托管信封（含 herdr）、别的版本的信封和必须拒绝的文本，Server 的测试核对它实际发出的形状与这里一致。

`@vibench/connection/attachments` 是 Issue 附件的规则，Web 起名、写占位符，Server 上传时校验、启动时把占位符换成设备上的路径，都用它，没有依赖：上限 `ATTACHMENT_MAX_BYTES`（16 MiB，等于 Server 的认证请求体上限，Server 测试守着）和 `ATTACHMENTS_PER_ISSUE`（20）；`attachmentName` 把文件名规整成能当路径最后一段、能放进占位符的名字（替换 `/ \ [ ] |` 和控制字符，`.`/`..`/空变成 `file`，按码点截到 120 个字符、240 个 UTF-8 字节，保留扩展名，规整两次不变）；`uniqueAttachmentName` 重名时在扩展名前加 `-2`、`-3`；占位符是 `![[名字]]`，`findPlaceholders` 只认对得上附件名的，大小写敏感。改规则就是改已有附件名和占位符的含义，Web 与 Server 一起改、一起加 `API_VERSION`。

`@vibench/connection/notification-sounds` 是 Coordinator 通知的提示音：八个内置音的 ID（`BUILTIN_SOUND_IDS`）、六类通知各自的默认音（`DEFAULT_SOUNDS`）、没保存过设置时的整份默认值（`defaultNotificationSettings`），和用户录的音的上限（`CUSTOM_SOUND_LIMITS`）与文件格式（Web 用 `encodeWav` 写，Server 用 `readWavHeader` 核对，只认前者写得出的头；改格式要想好已经存着的怎么办）。没有依赖；音本身的参数在 Web（`apps/web/src/lib/notice-sound.ts`），两边的 ID 由它的类型核对。加、删内置音或改默认音就加 `API_VERSION`；删掉的音，已经选了它的设置播放时回到那一类的默认音；但设置是整份保存的，留着不认识的 ID 会让别的改动也被拒，所以删之前先写迁移把它换掉。

`@vibench/connection/issue-ref` 是引用一个 Issue 时显示的那几项（`issueRef`）和描述的摘要（`issueSummary`，最多 200 个 UTF-16 码元，按显示的字符切）。Server 列项目的引用、Web 从推送的 Issue 更新那一条都用它，改规则就加 `API_VERSION`。

`@vibench/connection/artifact-page` 是设计 skill 格式的页面（页面片段）怎么显示，Server 的 `GET …/files/:fileId?view=page` 和托管页面的查看器共用，没有依赖：`isPageFragment(head)` 只看文件开头 `PAGE_SNIFF_BYTES`（1024）字节，按 UTF-8 解码、去掉 BOM、空白和注释后开头不是 `<!doctype` 也不是 `<html` 就是片段，读到的范围里注释没结束算完整文档；片段前面加 `PAGE_SKELETON`（只是前缀，不加结尾），片段开头的 BOM 去掉（放在外壳后面会成为正文里的字符），完整文档原样显示。两边必须传原始字节、补出逐字相同的内容。`PAGE_SCRIPT_SOURCES`、`PAGE_STYLE_SOURCES`、`PAGE_FONT_SOURCES` 是页面规范的外部资源白名单（CSP 源表达式），「设计」提示词和托管沙箱的 CSP 都从这里取。外壳和白名单照 Claude Code 2.1.321 的 `artifact-design` 写，升级后按 `kb/docs/claude-code-behavior.md` 重读，有变化就改这里（改外壳等于改所有片段的显示，`test/artifact-page.test.ts` 钉着原文）。

plan 里的内嵌预览也用它（`kb/plans/2026-11-14-plan-artifact-links/inline-preview.md`）：`embedDocument(text)` 是 Server 的 `?view=embed` 和托管 Web 共用的拼接——去掉开头的 BOM，片段（判断和 `isPageFragment` 看原始字节的结论相同，所以文本要带着 BOM 传进来）补外壳，`stripPageMetas` 去掉页面自带的 CSP 和 refresh meta，末尾追加 `PAGE_MEASURE_SCRIPT`；对已经补过外壳的文本再拼结果不变。脚本在 `load` 时、`html` 或 `body` 变尺寸时、框改尺寸（窗口 `resize`）时给父窗口发 `{vibenchPageSize: {w, h, vw, vh}}`，同一组尺寸和视口只发一次：框每改一次都会带着新视口报一次，页面高度没变也报，收的一方靠它分清页面跟着框变还是自己长高。`h` 可以小于视口（规则写在常量的注释里，`test/artifact-page.test.ts` 用假的 window 运行它；改了要在 Chromium 和 WebKit 里各量一个比视口矮的页面，改了报告时机还要量一次改框之后的报告序列）。收的一方用 `readPageSize(data)`：只认四个有限的非负数，其他一律 undefined。`EMBED_LIMIT`（10 MiB）是两边读整篇的上限。

`@vibench/connection/page-marks` 是在 HTML 文件上标注时，查看器和页面里的脚本互相发的消息（类型、限额、`readViewerSaid`、`readPageSaid`），本机页面、托管页面和沙箱的壳都用它校验。页面是 Agent 写的，它发来的都不可信，只取认得出的字段。`@vibench/connection/mark-document` 把脚本放进页面（`markDocument`、`withMarks`），Server 的 `?view=mark` 和 Web 共用。`src/strokes.ts` 是画的线，页面里和图片上画的是同一套。

- 脚本的源码在 `page/`（在页面里运行，不进别的包）：`marks.ts` 管选取和消息，`place.ts` 管选中什么、怎么再找到，`overlay.ts` 画描边和编号，`capture.ts` 截图。改了就运行 `pnpm gen:page-marks`，打包成 `src/page-marks-script.gen.ts` 一起提交。忘了运行，`test/page-marks.test.ts` 会失败。
- 在真的 Chromium 和 WebKit 里测它的是 `apps/web/test/build/page-marks-*.test.ts`，在 `apps/web` 里用 `pnpm test:build test/build/<文件>` 跑。
- 外壳总是最新的，页面可能是旧的：只加新消息，不改已有的。

**property test**（`test/*.property.test.ts`，fast-check）：附件名与占位符、隧道帧编解码「对任何输入都成立」的规则用生成的输入来试，例子仍写在普通测试里。平时用固定种子（`test/support/property.ts`），每次输入相同，失败就是代码的问题。改 `src/attachments.ts` 或 `src/tunnel.ts` 时另跑一次 `VIBENCH_PROPERTY_RUNS=5000 pnpm test test/<文件>.property.test.ts`（新种子，几秒）；它打印出的反例写成普通测试里的一个例子，再把生成器放宽到固定种子也找得到。新增「再做一次不变」「编码再解码相同」「结果总在上限以内」这类规则时，加一条 property，并故意改坏一次代码确认它会失败。

中转与稳定版共用同一个外层协议。只加可选字段，不直接改 `RELAY_PROTOCOL`。稳定版会严格校验回复，不能给旧客户端发它不认识的字段。`fixtures/stable-relay.ts` 冻结现行稳定版的消息和回复解析规则，`stableVersion` 写它覆盖到哪一版。只在发布稳定版后更新：对照那一版的 `src/relay.ts` 补上新的消息和错误码，旧的保留，再改 `stableVersion`，`src/relay.ts` 从登记的版本以来变过又没登记时，`pnpm release prepare` 会拒绝发下一版。改协议时不动它，跑 `apps/relay/test/network.test.ts`。
