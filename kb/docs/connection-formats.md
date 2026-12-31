---
created: 2026-12-27
updated: 2026-12-29
tags:
  - connection
---

# 连接契约的格式与兼容规则

路径相对 `packages/connection/`。改动顺序、版本和测试要求见[连接契约](../../packages/connection/AGENTS.md)。

## 隧道帧与流

`@vibench/connection/tunnel` 是设备隧道 v1 的帧，浏览器与 Server 共用，只依赖 zod；Noise 在 `@vibench/noise`，不在这里。一条 WS binary 消息是一条裸 Noise record，明文分两种：

- **版本发现**：Noise 握手后双方各发的第一条，UTF-8 JSON `{"kind":"versions","versions":VersionInfo}`，最大 1 KiB，用 `encodeDiscovery`/`decodeDiscovery`，永久固定、不随 TUNNEL_VERSION 变，所以版本不一致时也读得出对方版本。两边严格相等之前不发、不收任何业务帧。
- **业务帧**：uint32 BE 的 metadata 字节长度 + UTF-8 JSON metadata + 原始 bytes（只有 `body` 帧有，长度等于 `size`），整条 ≤48 KiB，metadata ≤8 KiB，body ≤32 KiB，长度都按字节算。用 `encodeFrame`/`decodeFrame`，失败一律抛 `invalid_frame`，调用方关闭整条隧道，不转发异常内容。字段与限额在 `src/tunnel.ts` 的 schema 和 `TUNNEL_LIMITS`。

流规则（Server 的 `apps/server/src/relay/http-tunnel.ts` 实现，Web 照此实现客户端）：只有设备发 `request`，id 每条隧道递增、不复用；顺序是 request → request body* → request end，response → response body* → response end（空正文也有 end，HEAD/204/304 没有 body）。每个方向初始 credit 为 0，收方消费后才补，未消费 ≤256 KiB；主机在 handler 读上传时授信，有 `content-length` 时未用额度低于 128 KiB 就补到 256 KiB，不超过声明的余量和正文上限加 1 字节。没声明长度或补足后通道预算会低于一半时仍一次给 32 KiB，用完才补。早于上传结束的响应在 response end 后跟一条 `cancel`，设备停止上传。`cancel` 结束双方向、不是回滚；`error`（`route_not_allowed`/`request_limit`/`timeout`/`internal_error`）结束该流，不冒充 HTTP 响应。完成或取消的流有 30 秒、最多 256 个的墓碑，吸收竞态中合法迟到的 credit、cancel 和被取消上传的余包；未来 id、重复 response/end、未授信 body、方向错误、超额 credit 关闭隧道。ping/pong 的 nonce 是 1–64 个可打印 ASCII，20 秒一次，60 秒没有匹配的 pong 关闭。

## 通行密钥

`@vibench/connection/passkey` 是通行密钥的 user handle（`passkeyUserHandle(hostId, userId)`，返回 canonical base64url），Server 注册、登录核对和托管网页判断被拒的钥匙是不是本主机的都用它，只依赖 Web Crypto。定义见 `src/passkey.ts`，`test/passkey.test.ts` 钉了一个值：改定义等于让所有已注册的钥匙失效，要迁移和新的 handle 域名标签。

## 推送

`@vibench/connection/push` 是 Web Push 的固定信封 `{ apiVersion, hostId, notice }`（类型 `PushNotice` 在 `@vibench/http`）：`readPushEnvelope` 读入最多 8 KiB（`PUSH_INPUT_LIMIT`），只认恰好这三个字段、`apiVersion` 正安全整数、`hostId` 为 `rh_` ID 或 null，`notice` 原样交出、不解读；`readPush` 在同一输入上限内也能读 `declarativePush` 生成的 Apple 声明式通知里的 `notification.data`。加声明式外壳前的信封 JSON 不超过 `PUSH_PAYLOAD_LIMIT`（3000 字节）。没有依赖，service worker 可以直接用。信封三个字段永远不改，业务字段的变化走 `notice` 和 API_VERSION。`fixtures/push.ts`（导出为 `@vibench/connection/fixtures/push`）是当前版本各类通知的本机和托管信封（含 herdr）、别的版本的信封和必须拒绝的文本，Server 的测试核对它实际发出的形状与这里一致。

## Issue 附件

`@vibench/connection/attachments` 是 Issue 附件的规则，Web 起名、写占位符，Server 上传时校验、启动时把占位符换成设备上的路径，都用它，没有依赖：上限 `ATTACHMENT_MAX_BYTES`（16 MiB，等于 Server 的认证请求体上限，Server 测试守着）和 `ATTACHMENTS_PER_ISSUE`（20）；`attachmentName` 把文件名规整成能当路径最后一段、能放进占位符的名字（替换 `/ \ [ ] |` 和控制字符，`.`/`..`/空变成 `file`，按码点截到 120 个字符、240 个 UTF-8 字节，保留扩展名，规整两次不变）；`uniqueAttachmentName` 重名时在扩展名前加 `-2`、`-3`；占位符是 `![[名字]]`，`findPlaceholders` 只认对得上附件名的，大小写敏感。改规则就是改已有附件名和占位符的含义，Web 与 Server 一起改、一起加 `API_VERSION`。

## 通知声音

`@vibench/connection/notification-sounds` 是 Coordinator 通知的提示音：八个内置音的 ID（`BUILTIN_SOUND_IDS`）、六类通知各自的默认音（`DEFAULT_SOUNDS`）、没保存过设置时的整份默认值（`defaultNotificationSettings`），和用户录的音的上限（`CUSTOM_SOUND_LIMITS`）与文件格式（Web 用 `encodeWav` 写，Server 用 `readWavHeader` 核对，只认前者写得出的头；改格式要想好已经存着的怎么办）。没有依赖；音本身的参数在 Web（`apps/web/src/lib/notice-sound.ts`），两边的 ID 由它的类型核对。加、删内置音或改默认音就加 `API_VERSION`；删掉的音，已经选了它的设置播放时回到那一类的默认音；但设置是整份保存的，留着不认识的 ID 会让别的改动也被拒，所以删之前先写迁移把它换掉。

## Issue 引用

`@vibench/connection/issue-ref` 是引用一个 Issue 时显示的那几项（`issueRef`）和描述的摘要（`issueSummary`，最多 200 个 UTF-16 码元，按显示的字符切）。Server 列项目的引用、Web 从推送的 Issue 更新那一条都用它，改规则就加 `API_VERSION`。

## 页面片段与内嵌预览

`@vibench/connection/artifact-page` 是设计 skill 格式的页面（页面片段）怎么显示，Server 的 `GET …/files/:fileId?view=page` 和托管页面的查看器共用，没有依赖：`isPageFragment(head)` 只看文件开头 `PAGE_SNIFF_BYTES`（1024）字节，按 UTF-8 解码、去掉 BOM、空白和注释后开头不是 `<!doctype` 也不是 `<html` 就是片段，读到的范围里注释没结束算完整文档；片段前面加 `PAGE_SKELETON`（只是前缀，不加结尾），片段开头的 BOM 去掉（放在外壳后面会成为正文里的字符），完整文档原样显示。两边必须传原始字节、补出逐字相同的内容。`PAGE_SCRIPT_SOURCES`、`PAGE_STYLE_SOURCES`、`PAGE_FONT_SOURCES` 是页面规范的外部资源白名单（CSP 源表达式），「设计」提示词和托管沙箱的 CSP 都从这里取。外壳和白名单照 Claude Code 2.1.321 的 `artifact-design` 写，升级后按 `kb/docs/claude-code-behavior.md` 重读，有变化就改这里（改外壳等于改所有片段的显示，`test/artifact-page.test.ts` 钉着原文）。

plan 里的内嵌预览也用它（`kb/plans/2026-11-14-plan-artifact-links/inline-preview.md`）：`embedDocument(text)` 是 Server 的 `?view=embed` 和托管 Web 共用的拼接——去掉开头的 BOM，片段（判断和 `isPageFragment` 看原始字节的结论相同，所以文本要带着 BOM 传进来）补外壳，`stripPageMetas` 去掉页面自带的 CSP 和 refresh meta，末尾追加 `PAGE_MEASURE_SCRIPT`；对已经补过外壳的文本再拼结果不变。脚本在 `load` 时、`html` 或 `body` 变尺寸时、框改尺寸（窗口 `resize`）时给父窗口发 `{vibenchPageSize: {w, h, vw, vh}}`，同一组尺寸和视口只发一次：框每改一次都会带着新视口报一次，页面高度没变也报，收的一方靠它分清页面跟着框变还是自己长高。`h` 可以小于视口（规则写在常量的注释里，`test/artifact-page.test.ts` 用假的 window 运行它；改了要在 Chromium 和 WebKit 里各量一个比视口矮的页面，改了报告时机还要量一次改框之后的报告序列）。收的一方用 `readPageSize(data)`：只认四个有限的非负数，其他一律 undefined。`EMBED_LIMIT`（10 MiB）是两边读整篇的上限。
