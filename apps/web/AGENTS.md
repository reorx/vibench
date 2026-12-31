# Vibench Web

中文、移动优先（390 像素），主题自动、浅色、深色。桌面居中，列表用首页宽度的 `Page wide`，顶栏默认铺满。桌面 Workbench（`/v1/workbench`）与 1024 像素起的 Issue 页铺满窗口。仅经 Server HTTP 与推送取数。托管 Web（`app.vibench.dev`）用同一代码构建，经中转加密隧道连主机。

- 接口、推送、各种状态的含义以 `kb/docs/server-api.md` 为准；核心页面的故事和截图见 `kb/docs/storybook.md`。
- 样式 `DESIGN.md`，产品背景 `PRODUCT.md`。

## 启动

- **连真实的 Server**：根目录的 `dev` 组，`https://vibench-dev.localhost`（直连 `http://127.0.0.1:4621`）。在根目录手动运行 `process-compose process restart web` 重新构建后，刷新浏览器加载新版本。单独运行带热更新的 `pnpm dev` 时，用 `--port` 选另一个端口。
- **看核心页面的故事**：`storybook` 组 `https://storybook.vibench-dev.localhost`，或这里 `pnpm storybook -p <端口>`。直连端口用 `localhost`，Storybook 拒绝 `127.0.0.1`。
- Vite 把 `/api` 代理到 Server，保持同源（cookie 和推送不跨域）。配置写在这里的 `.env`（照 `.env.example`，进程环境优先）：`VIBENCH_SERVER_URL`（默认 `http://127.0.0.1:4620`；连别的 Server 时先在那边 `pnpm user:set <用户名>`）、`VIBENCH_WEB_PORT`（默认 4621，托管 4623）、`TUNNEL_HOST`（经隧道访问时填主机名，不填 Vite 回 403）、`VIBENCH_TOP_BAR`（构建时的 flag：不填或 `full` 顶栏铺满窗口，`column` 跟着页面宽度走，别的值构建失败；改了要重启 web）。
- **两种构建**：`pnpm build` 出 `dist/`，正式部署由 Server 的浏览器入口提供（`VIBENCH_WEB_DIST`，见 `kb/docs/deployment.md`）；`pnpm build:hosted` 出 `dist-hosted/`，只读进程环境、不读 `.env`。`VIBENCH_BUILD_ID`（缺省 `dev`）嵌进页面。改托管壳用 `pnpm dev:hosted`（4623，没有 `/api` 代理），`pnpm preview:hosted` 在真实的 CSP 头下看产物。

## 开发

```bash
pnpm test                                # 逻辑测试（Node，test/*.test.ts，只用一半的核：vitest.config.ts 的 maxWorkers）；只跑一个文件：pnpm test test/board.test.ts
pnpm test:stories                        # 核心页面的故事和 test/*.test.tsx（Chromium）；STORIES=IssuePage 只跑匹配的故事，跳过其他浏览器测试
pnpm test:stories test/issue-form-start.test.tsx   # test/ 下的浏览器测试（*.test.tsx），改到它测的部分时跑
pnpm test:build                          # 改了构建配置、src/hosted/、sw/ 或 sandbox/：真实构建，Chromium 里查托管壳的请求、离线外壳和新版本，Chromium 和 WebKit 里查网页跟着 Mac 换，WebKit 里查加载提示，两个都查沙箱的壳
pnpm typecheck                           # tsconfig.json（DOM）和 tsconfig.sw.json（webworker，只含 sw/）两份
```

| 目录 | 内容 |
|---|---|
| `src/lib/` | 非 UI 规则、判断与说法，逐文件配 `test/<同名>.test.ts`。`api/` 封装接口，`connection/` 管版本闸门与刷新草稿，`tunnel/` 管托管隧道，`pairing/` 管配对 |
| `src/app/` | 浏览器和故事共用路由（`routes.tsx`、`paths.ts`），数据 hooks（`queries.ts`），单例 QueryClient、接口、推送、`webauthn`、`push`（`runtime.ts`），首批请求（`first-reads.ts`），托管入口 `hosted-app.tsx` |
| `src/pages/`、`src/features/` | 页面与分区组件。Workbench、Issue 页共用 `features/workbench/` 的 Issue、Session 栏 |
| `src/components/` | `panel.tsx` 的 `TopBar`，不引 runtime 的灯、牌和故障框（`signals.tsx`），定制 shadcn/ui（`ui/`） |
| `src/hosted/`、`build/` | 托管入口、配对、探测，两种构建的参数、CSP、`build.json` |
| `sw/` | 通知、托管下载和离线壳（`shell.ts`）。`vite.config.ts` 的 `serviceWorker()` 单独打包经典脚本 `sw.js`，托管版带构建清单 |
| `sandbox/` | `frame.html`、`frame.ts`。托管构建有 `VIBENCH_SANDBOX_ORIGIN` 时，`build/sandbox-shell.ts` 将经典脚本 `frame.js` 写入产物 `sandbox/` |
| `src/storybook/`、`.storybook/` | 核心故事的假 Server 与数据（`scenes.ts`、`fixtures.ts`），逻辑测试复用数据。`.storybook/fake-runtime.ts` 替换 `app/runtime.ts` |
| `test/` | Node 逻辑 `*.test.ts`，Chromium 交互 `*.test.tsx`（表单启动、滚动跟随、批注文本），`stories.test.tsx` 逐个测核心故事，`test/build/` 实构建两种产物 |

开发控制台用 `window.vibench` 查推送（`stream`）、缓存（`queryClient`）和版本闸门（`version`）。

## 界面与地址

Coordinator（新版）`/` 与 Signal Box（旧版）`/v1` 分用 `app/paths.ts` 的 `paths` 和 `v1`。账号、连接、命令行批准等共用页用 `useInterfacePaths()`。切换只放菜单。新版接手同名地址时删除 `app/legacy-routes.ts` 对应行、在 `routes.tsx` 登记并核对 `AppLayout` 占位。旧书签改去或不再去 `/v1` 时，同改 `lib/theme.ts` 的 `paletteAt` 和 `index.html` 首帧脚本的匹配模式，见 `kb/docs/web/home-and-projects.md`「两版的配色」。

## 容易弄错的规则

**数据**

- **缓存只经过 `src/lib/sync.ts` 写入**：推送、操作的响应、重新读取都走它，不直接写 QueryClient。Issue 按 `revision`（整份视图的版本，Issue 的 `updatedAt` 只记本体），会话、item 和版本各自按 `updatedAt` 留较新的。
- **Coordinator 页面的数据走 `sync.coordinators`**（`lib/coordinator-sync.ts`）：迟到的回答按连接代次丢掉，只重读页面正在看的，漏掉的推送靠补读。改它之前读 `kb/docs/web/data.md`「Coordinator 页面」。假 Server 的 Coordinator 投影（`storybook/coordinator/project.ts`）和 Server 的要一起改，样例在 `test/coordinator-fake-contract.test.ts`。Worker 的停滞属于 `workerStates` 的观测，提醒属于全貌。
- **时间线只由推送和显式读取更新**，不整体重读（会丢掉翻到的更早记录）。回合号从 Server 给的 `turnsBefore` 数起；改了哪些条目结束一块（`lib/timeline.ts` 的 `endsBlock`）或哪些不算内容（`lib/turns.ts` 的 `NOT_CONTENT`），Server 的 `TURN_ENDING_KINDS`、`NOT_CONTENT_KINDS` 和假 Server 的 `listItems` 要一起改，否则回合号会偏。
- **按钮是否可用看会话，不看 Issue 的状态**（`lib/session-state.ts`）。启动类接口（启动、执行 plan、合并、额度的继续、新建会话）返回 2xx 也要看 `startError`；`master_dirty` 是要用户确认的提示，等待额度（`usage_limited`）不是故障。
- **写完跳主会话从缓存取**。`sync.storeIssue` 后同步调用 `onCreated`、`onDeleted`、`onExecuted`，重绘前组件的 `issue.run.session` 仍旧。按 id 跳转（手机 `useNarrowIssueFrame`、会话页）用 `sync.currentIssue(issue)`。桌面 `selectSession(undefined)` 仅去掉 `?session=` 跟随主会话，不受影响。
- **一个 Issue 有多条会话**：会话只显示 Server 给的 `name`，认会话的种类看 `source`；待你处理、Agent 是否在工作只看最新的 `issue.run.session`。
- **plan 的状态在版本上**（`state`、批注、执行会话），不从时间线推断。仅 `lib/timeline.ts` 的 `handledCalls` 按请求（`toolUseId`）与当前版本状态推导工具调用显示。假 Server 只给请求条目加 `toolUseId`。答题与取消按请求共用 `question` key。权限决定与 plan 批注共用 `lib/mutation-keys.ts` 的 `sessionAnswer` key。用 `useIsMutating` 暂禁同会话发送和恢复，不用组件布尔值。
- **用户写的内容原样发送**，不裁剪；能否提交只由 `lib/forms.ts` 判断。发给 Agent 的文字由 Server 拼，Web 只交选了什么、写了什么和偏移。
- **判断和说法放在 `src/lib/` 的纯函数里**（例如 Issue 栏头部的 `issue-header.ts`、关注原因的 `attention.ts`），组件只负责显示，不另写判断。HTTP 类型从 `@vibench/http` 来（`lib/api/types.ts` 转出），Web 不另声明。
- **工作流状态统一看 `lib/workflow-state.ts`**：菜单和快捷入口共用可选操作；从没启动只看 `issue.run.session === null`。改状态的入口共用 `StateChangeConfirm`：启动、取消、搁置先确认（取消和搁置的弹层带评论框，`checkIssueComment`、`changeInput`、`refusedStep`）；确认通过、完成、重新打开直接发，要打断 Agent 或 Server 拒绝时才进弹层（`asksFirst`）；Backlog ↔ To Do 换列直接生效。改这些规则前读 `kb/docs/web/workbench.md`「头部」。

**接口版本**

- **每个请求和推送连接都过 runtime 的版本闸门**（`lib/connection/version-gate.ts`），不要绕过 `api` 直接 fetch `/api`。不一致时页面不动：查询暂停、保留已读的数据，写操作直接失败而不排队；本机页面只提示刷新。
- **刷新前交接草稿**：新加一种草稿就用 `app/use-reload-draft.ts` 的 `useReloadDraft` 登记一个 key。
- **只有 Signal Box 显示钉住的 Issue**：表单页和浮动窗口共用 `features/form-dock/draft-handle.ts` 的 handle；由 dock 接手的表单不再登记刷新草稿。`app/runtime.ts` 按主机隔离持久记录，退出登录和忘掉主机时清空。不要和 Workbench 用来选择会话的 `pinned` 混用；规则见 `kb/docs/web/workbench.md`「钉在右侧」。

**托管 Web**

- **`src/hosted/` 不能静态引入会带进 runtime 的模块**（`components/panel.tsx`、`app/queries.ts`、`app/VersionBanner.tsx`、`pages/LoginPage.tsx`），否则页面一打开就请求 `/api/version`；灯、牌、故障框从 `components/signals.tsx` 拿。引错了 `pnpm test:build` 会失败。
- `app/runtime.ts` 只创建对象、不碰网络，`startRuntime(mode)` 才启动；托管页面要先 `connection.start()` 再 `startRuntime`。
- **不信任主机给的内容**：托管页面不让 `<img>`、`<iframe>`、`<a>` 指向主机，主机上的文件经隧道读进来预览（只交出 `PREVIEW_TYPES` 里的类型，PDF 只能下载），下载只经 service worker 的 `/__download/<id>`，不能退回成整个文件的 blob。
- 隧道里的 Set-Cookie 只进连接自己的 jar，绝不写 `document.cookie`。写操作发出后没收齐回答是 `OutcomeUnknownError`，不自动重发。
- 两个入口最先 import `lib/zod-jitless.ts`，否则托管页面的严格 CSP 会报 `script-src eval`。
- **勿阻塞托管 `index.html` 首帧**。iPhone WebKit 会等 head 样式表和同步脚本才画 `#root` 加载提示。主题脚本用 async，构建把样式表改成 `media="print"` 加 preload，`hosted/stylesheet.ts` 在 React 渲染前换成 all。下载失败换地址重取，成功才渲染（WebKit 失败时 `sheet` 也非 null，须查规则）。提示用 opacity 淡入，不用 visibility。往 head 加样式表或同步脚本、改提示显示，须过 `pnpm test:build`「加载提示」（含 WebKit）。

**界面**

- **本机页支持 `http://<局域网 IP>`**。不安全上下文缺少 dev 和 live 常有的 `crypto.randomUUID`、`crypto.subtle`、`navigator.clipboard`、`navigator.serviceWorker`、Web Push。复制用 `lib/copy-text.ts` 的 `copyText`（失败提示 `COPY_FAILED`），本地 id 用 `lib/local-id.ts`，其余先判空。见 `test/insecure-context.test.ts` 和同名 `.tsx`。
- **顶栏只认面包屑**：除登录页和 Workbench 外都用 `TopBar({ crumbs, … })`，页面只给面包屑；顶栏不放返回键、状态牌和页面的操作。Signal Box 页右边固定放 ＋（新建 Issue，新建 Issue 页除外，按地址认）：由 `TopBar` 画（`features/issue-form/NewIssueButton.tsx`），默认是面包屑里标了 `project` 的那个项目，没有就按 `lib/quick-issue.ts` 的 `quickProject` 选，见 `kb/docs/web/workbench.md`「从顶栏新建」。新建 Issue 的项目只在 `ProjectPicker` 里选，它不抢输入框的焦点（iOS 的键盘不收），别换成 `<select>` 或挂到 body 的弹出层。
- **连接和推送通道的提示只由 `app/ConnectionSignals.tsx` 画**，页面不自己挂横条；什么时候说哪一条在 `lib/connection-signal.ts`。提示不占高度。没有 `TopBar` 的页面如果栏头超过一行，根元素加 `data-tall-headers`，别让浮层盖住栏头按钮。改之前读 `kb/docs/web/hosted.md`「连接状态」。
- **滚动由 `AppLayout` 的 `<ScrollRestoration />` 管**，放在 `<Outlet />` 前。页面不另设打开回顶，页内换址要保留位置用 `preventScrollReset`。Workbench、Issue 页、会话页滚容器，不滚 window。Issue 栏用 `app/entry-memory.ts` 的 `useEntryScroll`、`useEntryState` 按历史项记滚动与展开，后退恢复。新折叠要恢复用 `useEntryState`，name 含内容 id。layout effect 按声明顺序执行，`useEntryScroll` 放测量 hook 前。常驻 dock 包 `EntryMemoryOff`。
- **弹层打开时焦点在弹层本身**（`components/ui/sheet.tsx` 的 `SheetContent`），不在第一个控件上：iOS 上被代码聚焦的 `<select>` 之后点了不弹出选项（执行 Plan 的 Agent 选择）。要别的起点就在自己的 `onOpenAutoFocus` 里给，或在文本框上 `autoFocus`；不要用代码聚焦 `<select>`。Chromium 复现不出点不开，来历见 `kb/notes/2026-11-07-ios-safari-select-focus.md`。
- **Chromium 复现不出的 iPhone 现象**（`<select>`、键盘、长按拖动、装到主屏后打开）在 iOS 模拟器里用 `agent-device` 点，先读维护者本机的 `~/.claude/docs/IOS_SIMULATOR_TESTING.md`。不为此新建 XCUITest 工程或驱动，`tmp/` 里的旧驱动也不再沿用。
- **避开手机键盘只用 `components/use-keyboard-inset.ts`**：贴底的用 `useKeyboardInset()`，要可见高度用 `useVisibleArea()`，事件里现量用 `visible-area.ts` 的 `visibleArea()`。不拿 `window.innerHeight`、`visualViewport` 或 `100dvh` 自己算，iOS Safari 推页面时它们对不上（`kb/notes/2026-12-30-ios-keyboard-viewport.md`）。
- **Coordinator 页面上的弹窗只用 `features/coordinator/PageDialog.tsx`**（记录的详情用包着它的 `DetailDialog`），不直接用 Radix 的 `Dialog`：它只盖住侧栏右边的页面，侧栏照样能用；手机、单独窗口、窗口太窄时自己换成盖住整个窗口。查看器上面放大一张图的只用 `PictureDialog.tsx`：和查看器占同一块，最大化时跟着占满窗口。
- **Coordinator 页面上悬停打开的东西只用 `features/coordinator/HoverTip.tsx`**（提示 `HoverTip`，能点住的面板 `HoverPanel`），不写 `title`：外观和位置（元素下方、左对齐）只在那里和 `ui/tooltip.tsx` 的 `UNDER` 定。提示会盖住按钮所管的列表时，给 `HoverTip` 传 `side="top"`（鼠标一离开按钮就消失），如「等你处理」的两个按钮。Worker 互发消息的全文由同文件的 `PeerWords` 统一画，优先放在消息上方，靠右对齐，允许选字和滚动。
- **传给 Thread 块的 props 和 context 要保持稳定**：`ThreadPiece`、`Rich`、`Markdown` 包了 `memo`，输入框只订阅自己的草稿（`use-draft-store.ts` 的 `useDraft`），`test/coordinator-redraw.test.tsx` 按次数守着。新加给块的回调用 `features/coordinator/stable.ts` 的 `useStable`，内容相同就该沿用的对象用 `useKept` 或 `useMemo`；Worker 的状态从 `LiveWorkers` 读，块只拿名单；`now` 这类一直在变的值不放进每个块都读的 context。
- **Coordinator 查看器里看过的文件藏着不卸载**（`features/files/KeptFiles.tsx`，电脑 6 份、手机 3 份）：在正文里往 `document`、`window` 或查看器上挂监听、开弹层、量尺寸的，用 `FileShown` 判断自己是不是正在看的那份，藏起来时撤掉，再显示时重新量。测试里找正文的元素要排除藏着的：`:not([hidden] *)`。
- **主题只看 `<html data-theme>`**，不写 `prefers-color-scheme`；偏好的键名和取值改了，`index.html` 里首帧前的内联脚本一起改。
- **首帧脚本还插账号配色**。`index.html` 仅此一段内联脚本。`vibench.signals.v1` 缓存的上次配色 CSS 非空就插 `<style id="vibench-signals">`。键名、id 与 `lib/theme.ts`、`lib/signal-cache.ts` 同改（`test/signal-cache.test.ts` 在 Node 核对）。托管构建整段搬成 `assets/theme-<hash>.js`（async，无需另同步），加载提示可能先用默认色。WebKit 即使提前下载也可能等入口 module 执行，入口不到就不跑，下载慢也会晚于 React。`hosted/main.tsx` 渲染前先用 `applyKeptSignalCss`，首帧脚本遇 `#vibench-signals` 跳过，防 WebKit 重复插入后只更新第一份。两处须过 `pnpm test:build`「首帧的配色」（含 WebKit）。生成 CSS 用 `:root:root` 保证覆盖，与插入顺序无关。仅经 `app/signal-scheme.ts` 的 `useAppliedSignals` 应用，组件按项取色、不读设置。
- **WebAuthn 只经过 runtime 的 `webauthn`**（只有 `app/webauthn.ts` 引入 `@simplewebauthn/browser`）；`webauthn.forget` 只能由登录页经 `lib/passkey.ts` 的 `forgetUnknownPasskey` 调，主机怎么回答都不能让浏览器忘掉别的主机的钥匙。
- **service worker 只缓存托管离线壳**（`sw/shell.ts`）。本机清单空、不缓存。托管只存一份构建清单的文件（自身或配对 Mac 对应版本），导航读缓存 `index.html`。它必须最后存，作为识别安装完整的标志。清理和读取只认 activate 过的缓存，上一代按接管顺序判定，因回滚可复用旧缓存、安装完整也可能未接管（`test/sw-shell.test.ts`，浏览器回滚见 `test:build`）。`fetch` 另仅接管同源 `/__download/<id>`。别设 Rollup 第二入口，以免共享模块拆 chunk。`sw/` 导入的 `src/lib` 文件禁用 DOM，共用消息放 `lib/shell-protocol.ts`。
- **旧网页会在新 worker 下运行 90 天**：和页面共用的消息（`lib/shell-protocol.ts`、下载协议）、worker 会读的存储、推送内容、页面沙箱的消息只能加，不能改含义或删。`test/fixtures/{shell-messages,old-pushes}.json` 是旧网页的样例，只往里加，不照新代码改。见 `kb/docs/web/hosted.md`「网页跟着 Mac 的版本走」。
- **沙箱壳只认构建时的本站源**。`sandbox/frame.ts` 用 `__VIBENCH_APP_ORIGIN__`，不读地址或消息。与页面通信仅经 `lib/page-sandbox.ts`（带 `v`，未知版本不渲染），壳单独打包，`src/lib` 只引该文件，后者只引 `@vibench/connection/artifact-page` 的 `readPageSize`，禁带 runtime 和页面模块。仅沙箱站点的 `build/web-build.ts` `sandboxCsp` 放行设计稿资源，不放宽托管页 CSP。改壳、消息或 CSP 须过 `pnpm test:build`「沙箱站点的壳在浏览器里」（Chromium、WebKit）。
- **导出的网页是单独打包的模板**：`features/work-report/export/page.tsx` 由 `build/work-report-template.ts` 打成内联脚本和样式的 `export/work-report.html`，导出时只往唯一的 JSON 占位里填公开数据。它带进去的只能是 `features/work-report/` 和 `lib/work-report/` 这类只收数据的模块，不能引 API client、路由、登录这些运行时模块；改 `features/work-report/` 或模板构建都要过 `pnpm test:build test/build/work-report-export.test.ts`（断网打开、记号不外泄、`</script>` 标题、横竖图一致，Chromium 和 WebKit）。
- **`@codemirror/commands` 钉在 6.11.1，带一处补丁**（根目录 `patches/README.md`：改了哪里、为什么、升级时怎么判断还要不要）。会话提示词编辑器靠它在撤销时把标签放回原处；提示词页的模板编辑器用的是同一份。不要把版本放宽成范围。改 `features/prompt-text/codemirror/tags.ts` 之前读 `kb/docs/web/workbench.md`「会话提示词编辑器」里的「编辑器的撤销」，改完跑一次大的随机序列检查：`PROMPT_UNDO_SEEDS=2000 PROMPT_UNDO_STEPS=40 pnpm test test/prompt-undo-model.test.ts`（约一分钟）。
- **编辑器里的值另有来源（表单字段写进标签、不进撤销记录的外部改写），先写清撤销语义再写代码**：撤销、重做在外部改写前后各该得到什么，写进计划或 `workbench.md`，做成 `prompt-undo-model.test.ts` 那样的模型检查，随机序列逐步对照全文、标签范围和发出的值；标签范围和当时的值记进撤销历史，不靠位置换算和边界规则推。只按审阅给的反例逐个补，每轮都会冒出新反例（Goal 标签审了四轮，`kb/notes/2026-11-23-goal-tag-undo-rework.md`）。
- 批注库 `@recogito/text-annotator` 的样式表没有加载，需要的几条规则在 `src/index.css`；库的实例只在 `features/plan-review/annotation-library.ts`（plan 审阅，库的脾气写在这里）和 `features/coordinator/annotation-marks.ts`（Artifact 的批注），升级后用 `STORIES=PlanReviewPage,CoordinatorAnnotations pnpm test:stories` 检查，再手动试选区和批注，手机上的用真机。
- Issue 栏里会话列表那块的 region 名是「Issue 的会话」，「会话」是会话栏的；测试里找部件时别弄混。

## 文档

修改前按主题读以下文档。

- `kb/docs/web/herdr.md` — herdr 的列表、终端、输入与手势、分组排序、导航数字、设备页 herdr 情况或通知落点。
- `kb/docs/ui-bench.md` — 打开、站内切换、打字、列表或时间线的画法，或操作计时。登录后的计时在 `lib/page-operations.ts`，只送路由模板、固定词表和数字。逐帧检查只在记录面板开启时运行。
- `kb/docs/web/data.md` — 缓存的写入、时间线的分页和重连补齐、回合号、Coordinator 页面的读取和补读、接口版本闸门或刷新前的草稿交接。
- `kb/docs/web/workbench.md` — Workbench、Issue 页（桌面两栏和手机）、会话页、Issue 栏、会话列表、会话栏、会话的按钮和启动结果、等额度、新建会话、Issue 的草稿和设置页、提问或 plan 审阅。
- `kb/docs/web/follow-ups.md` — Issue 表单的初始会话（规划、设计、默认）或后续会话（执行、Code Review、验证、合并）、验证结论、Code Review 报告、验证记录和 Code Review 记录，或本机页面的文件查看（产物、报告、证据）。
- `kb/docs/web/agent-config.md` — Agent 选择组件、模型页面、preset、各处的默认 Agent、会话配置的显示、Claude 运行方式或提示词页的 Side Agent 和接力默认 Agent。
- `kb/docs/web/devices-and-worktrees.md` — 设备页（含进程块和变化曲线）、选运行设备、从主设备取代码的确认、推回的分支、worktree 那块、合并或结束前没合并的确认。
- `kb/docs/web/home-and-projects.md` — 顶栏和面包屑、滚动位置、主题、首页、存储页、项目列表或看板。
- `kb/docs/web/prompts.md` — 提示词页或会话模板。
- `kb/docs/web/login.md` — 登录页、通行密钥、敏感操作前的补验、账号页的通行密钥和配对链接、命令行客户端（账号页那一栏和批准页）或退出登录。
- `kb/docs/web/notifications.md` — Workbench 的标签页标题和系统通知、Web Push 的开启和对账、通知的显示和点开，或 `sw/`。
- `kb/docs/web/hosted.md` — 托管构建、`src/hosted/`、`src/lib/tunnel/`、`src/lib/pairing/`、托管页面的文件预览和下载、断开或托管页面的退出登录。
