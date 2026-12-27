# Vibench Web

移动优先，以 390 像素宽的手机为基准，桌面居中（列表类页面用宽页面 `Page wide`，和首页一样宽，顶栏默认铺满窗口）；桌面的 Workbench（`/v1/workbench`）和 1024 像素起的 Issue 页铺满窗口。界面是中文，主题有自动、浅色、深色。只经 Server 的 HTTP 接口和推送通道取数据。同一套代码另构建托管 Web（`app.vibench.dev`），经中转的加密隧道连主机。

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
| `src/lib/` | 与界面无关的规则、判断和说法，每个文件都有 `test/<同名>.test.ts`。`api/` 接口封装，`connection/` 版本闸门和刷新前草稿，`tunnel/` 托管页面的隧道，`pairing/` 配对。 |
| `src/app/` | 路由（`routes.tsx`、`paths.ts`，浏览器和页面故事共用）、数据 hooks（`queries.ts`）、只创建一次的全局对象（`runtime.ts`：QueryClient、接口、推送通道、`webauthn`、`push`）、页面一打开先发的请求（`first-reads.ts`）、托管页面的入口 `hosted-app.tsx`。 |
| `src/pages/`、`src/features/` | 页面；按区域分的组件。`features/workbench/` 的 Issue 栏和 Session 栏由 Workbench 和 Issue 页共用。 |
| `src/components/` | 面板的公共部件（`panel.tsx` 的 `TopBar`；灯、牌、故障框在不碰 runtime 的 `signals.tsx`）和按设计改过的 shadcn/ui（`ui/`）。 |
| `src/hosted/`、`build/` | 托管 Web 的入口、配对页和探测页；两种构建的参数、CSP、`build.json`。 |
| `sw/` | service worker（通知、托管页面的下载、托管构建的离线外壳 `shell.ts`），由 `vite.config.ts` 的 `serviceWorker()` 单独打成经典脚本 `sw.js`，托管构建时带着本构建的文件清单。 |
| `sandbox/` | 沙箱站点的壳（`frame.html`、`frame.ts`）：托管构建带 `VIBENCH_SANDBOX_ORIGIN` 时由 `build/sandbox-shell.ts` 打成经典脚本 `frame.js`，写进产物的 `sandbox/`。 |
| `src/storybook/`、`.storybook/` | 核心页面故事背后的假 Server 和数据（场景 `scenes.ts`、`fixtures.ts`），`.storybook/fake-runtime.ts` 把 `app/runtime.ts` 换成假的。逻辑测试也借用这些数据。 |
| `test/` | 逻辑测试（`*.test.ts`，Node）；几个只有浏览器里看得出的行为（`*.test.tsx`，Chromium：表单启动、滚动跟随、批注文本）；`stories.test.tsx` 把核心页面的每个故事变成一个测试；`test/build/` 真实构建两种产物。 |

开发模式下浏览器控制台里有 `window.vibench`（`stream`、`queryClient`、版本闸门 `version`），可以看推送通道、缓存和查到的版本。

## 界面与地址

Coordinator（新版）从 `/` 进入，Signal Box（旧版）从 `/v1` 进入。地址分别走 `app/paths.ts` 的 `paths` 和 `v1`，账号、连接、命令行批准等共用页从 `useInterfacePaths()` 取当前一边的地址。切换入口只放在菜单里。新版接手同名地址时删掉 `app/legacy-routes.ts` 的对应行，在 `routes.tsx` 登记页面，同步检查 `AppLayout` 的占位；旧书签改成去 `/v1` 或不再去时，同步改 `lib/theme.ts` 的 `paletteAt` 和 `index.html` 首帧脚本里同一个模式（配色按界面分，见 `home-and-projects.md`「两版的配色」）。见 `kb/docs/web/home-and-projects.md`。

## 容易弄错的规则

**数据**

- **缓存只经过 `src/lib/sync.ts` 写入**：推送、操作的响应、重新读取都走它，不直接写 QueryClient。Issue 按 `revision`（整份视图的版本，Issue 的 `updatedAt` 只记本体），会话、item 和版本各自按 `updatedAt` 留较新的。
- **Coordinator 页面的数据走 `sync.coordinators`**（`lib/coordinator-sync.ts`）：迟到的回答按连接代次丢掉，只重读页面正在看的，漏掉的推送靠补读。改它之前读 `kb/docs/web/data.md`「Coordinator 页面」。假 Server 的 Coordinator 投影（`storybook/coordinator/project.ts`）和 Server 的要一起改，样例在 `test/coordinator-fake-contract.test.ts`。Worker 的停滞属于 `workerStates` 的观测，提醒属于全貌。
- **时间线只由推送和显式读取更新**，不整体重读（会丢掉翻到的更早记录）。回合号从 Server 给的 `turnsBefore` 数起；改了哪些条目结束一块（`lib/timeline.ts` 的 `endsBlock`）或哪些不算内容（`lib/turns.ts` 的 `NOT_CONTENT`），Server 的 `TURN_ENDING_KINDS`、`NOT_CONTENT_KINDS` 和假 Server 的 `listItems` 要一起改，否则回合号会偏。
- **按钮是否可用看会话，不看 Issue 的状态**（`lib/session-state.ts`）。启动类接口（启动、执行 plan、合并、额度的继续、新建会话）返回 2xx 也要看 `startError`；`master_dirty` 是要用户确认的提示，等待额度（`usage_limited`）不是故障。
- **写完马上要去主会话，主会话从缓存取**：操作的回调（`onCreated`、`onDeleted`、`onExecuted`）在 `sync.storeIssue` 之后同步执行，页面还没重新渲染，组件手里的 `issue.run.session` 还是旧的。要按 id 去主会话的地方（手机的 `useNarrowIssueFrame`、会话页）用 `sync.currentIssue(issue)` 读刚存进去的；桌面的 `selectSession(undefined)` 只去掉地址里的 `?session=`、跟随主会话，不受影响。
- **一个 Issue 有多条会话**：会话只显示 Server 给的 `name`，认会话的种类看 `source`；待你处理、Agent 是否在工作只看最新的 `issue.run.session`。
- **plan 的状态在版本上**（`state`、批注、执行它的会话），不从时间线条目推断。发起请求的那次工具调用怎么显示，也由请求（按 `toolUseId`）和版本当前的状态推出（`lib/timeline.ts` 的 `handledCalls`），只此一处：假 Server 不另写规则，只给请求条目带上 `toolUseId`。提问回答和取消按请求共用 `question` key。权限决定和 plan 批注共用 `lib/mutation-keys.ts` 的 `sessionAnswer` key，同一会话的发送和恢复靠 `useIsMutating` 暂时禁用，不用组件本地的布尔值。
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
- **托管 `index.html` 的首帧不能被挡住**：iPhone 的 WebKit 在 head 里的样式表、同步脚本没到时整页不画，`#root` 里的加载提示也不画。所以主题脚本是 async 的，样式表由构建改成 `media="print"` 加 preload、入口（`hosted/stylesheet.ts`）在 React 渲染前换成 all（下载失败就换个地址再要，拿到才渲染；WebKit 里失败的样式表 `sheet` 不是 null，要看有没有规则），加载提示用 opacity 淡入、不用 visibility。往 head 里加样式表或同步脚本、改加载提示的显示方式，都要过 `pnpm test:build` 的「加载提示」（含 WebKit）。

**界面**

- **本机页面要能在 `http://<局域网 IP>` 上用**：那里不是安全上下文，没有 `crypto.randomUUID`、`crypto.subtle`、`navigator.clipboard`、`navigator.serviceWorker` 和 Web Push，dev 和 live 平时的地址上都有，写错了看不出来。复制用 `lib/copy-text.ts` 的 `copyText`（失败时说 `COPY_FAILED`），页面里的本地 id 用 `lib/local-id.ts`，其余接口先判空。`test/insecure-context.test.ts` 和同名的 `.tsx` 守着。
- **顶栏只认面包屑**：除登录页和 Workbench 外都用 `TopBar({ crumbs, … })`，页面只给面包屑；顶栏不放返回键、状态牌和页面的操作。Signal Box 页右边固定放 ＋（新建 Issue，新建 Issue 页除外，按地址认）：由 `TopBar` 画（`features/issue-form/NewIssueButton.tsx`），默认是面包屑里标了 `project` 的那个项目，没有就按 `lib/quick-issue.ts` 的 `quickProject` 选，见 `kb/docs/web/workbench.md`「从顶栏新建」。新建 Issue 的项目只在 `ProjectPicker` 里选，它不抢输入框的焦点（iOS 的键盘不收），别换成 `<select>` 或挂到 body 的弹出层。
- **连接和推送通道的提示只由 `app/ConnectionSignals.tsx` 画**，页面不自己挂横条；什么时候说哪一条在 `lib/connection-signal.ts`。提示不占高度。没有 `TopBar` 的页面如果栏头超过一行，根元素加 `data-tall-headers`，别让浮层盖住栏头按钮。改之前读 `kb/docs/web/hosted.md`「连接状态」。
- **滚动位置由 `AppLayout` 的 `<ScrollRestoration />` 管**（必须在 `<Outlet />` 之前），页面不自己补「打开时回到顶部」，页面内换地址不想回顶部时加 `preventScrollReset`。Workbench、Issue 页和会话页滚自己的容器，不滚 window。Issue 栏的滚动和展开用 `app/entry-memory.ts` 的 `useEntryScroll`、`useEntryState` 按历史记录项记住，后退时恢复；新加的折叠想后退时保留，就用 `useEntryState`，name 带上它显示的东西的 id（`useEntryScroll` 要写在量容器的 hook 之前，layout effect 按声明顺序执行）；常驻的窗口（dock）用 `EntryMemoryOff` 包住。
- **弹层打开时焦点在弹层本身**（`components/ui/sheet.tsx` 的 `SheetContent`），不在第一个控件上：iOS 上被代码聚焦的 `<select>` 之后点了不弹出选项（执行 Plan 的 Agent 选择）。要别的起点就在自己的 `onOpenAutoFocus` 里给，或在文本框上 `autoFocus`；不要用代码聚焦 `<select>`。Chromium 复现不出点不开，真机现象要在 iPhone 或模拟器的 Safari 里点（`kb/notes/2026-11-07-ios-safari-select-focus.md`）。
- **Coordinator 页面上悬停打开的东西只用 `features/coordinator/HoverTip.tsx`**（提示 `HoverTip`，能点住的面板 `HoverPanel`），不写 `title`：外观和位置（元素下方、左对齐）只在那里和 `ui/tooltip.tsx` 的 `UNDER` 定。提示会盖住按钮所管的列表时，给 `HoverTip` 传 `side="top"`（鼠标一离开按钮就消失），现在只有「等你处理」的两个按钮这样。
- **传给 Thread 块的 props 和 context 要保持稳定**：`ThreadPiece`、`Rich`、`Markdown` 包了 `memo`，输入框只订阅自己的草稿（`use-draft-store.ts` 的 `useDraft`），`test/coordinator-redraw.test.tsx` 按次数守着。新加给块的回调用 `features/coordinator/stable.ts` 的 `useStable`，内容相同就该沿用的对象用 `useKept` 或 `useMemo`；Worker 的状态从 `LiveWorkers` 读，块只拿名单；`now` 这类一直在变的值不放进每个块都读的 context。
- **主题只看 `<html data-theme>`**，不写 `prefers-color-scheme`；偏好的键名和取值改了，`index.html` 里首帧前的内联脚本一起改。
- **首帧脚本还插账号的配色**：同一段内联脚本读 `vibench.signals.v1`（上一次生成的配色 CSS），非空就插 `<style id="vibench-signals">`。它和 `lib/theme.ts`、`lib/signal-cache.ts` 是两份写法，键名、style 的 id 改了要一起改（`test/signal-cache.test.ts` 在 Node 里跑这段脚本核对）。只能有这一段内联脚本：托管构建把它整段搬成 `assets/theme-<hash>.js`（async，最坏情况下加载提示那一帧是默认配色），所以托管页面没有第二份要同步。但不能指望它在 React 之前运行：WebKit 对在首次绘制前就下载好的 async 脚本，要等入口（module 脚本）运行完才运行，入口一直不来它就一直不运行；它下载慢了，React 也会先画。所以托管入口（`hosted/main.tsx`）在 React 渲染前自己调 `applyKeptSignalCss` 插一次，首帧脚本见到已经有 `#vibench-signals` 就不再插（否则 WebKit 里会有两份，之后改色只改第一份）。这两处都由 `pnpm test:build`「首帧的配色」守着（含 WebKit）。生成的 CSS 用 `:root:root`，不管插在样式表前后都盖得住；配色只经 `app/signal-scheme.ts` 的 `useAppliedSignals` 上到页面，组件按项取色，不读设置。
- **WebAuthn 只经过 runtime 的 `webauthn`**（只有 `app/webauthn.ts` 引入 `@simplewebauthn/browser`）；`webauthn.forget` 只能由登录页经 `lib/passkey.ts` 的 `forgetUnknownPasskey` 调，主机怎么回答都不能让浏览器忘掉别的主机的钥匙。
- **service worker 只在托管构建里缓存**：托管构建的是离线外壳（`sw/shell.ts`），只存一个构建清单里的文件（自己的，或配对的 Mac 那一对版本的），导航回缓存的 `index.html`；本机构建的清单是空的，什么都不缓存。`index.html` 在别的文件都存好之后才存，有它的缓存才算装完整：浏览器中途结束安装留下的半套缓存靠这个认出来，改装入流程要保住这一点。上一代按 worker 接管（activate）时记下的次序认，不按 Cache Storage 的创建顺序：回滚会复用早建的缓存，装完整的也可能没接管就被结束。清理和读取都只认接管过的（`test/sw-shell.test.ts`，浏览器里的回滚见 `test:build`）。`fetch` 另外只接管同源的 `/__download/<id>`。不要把它改成 Rollup 的第二个入口（共用模块会拆成 chunk）；`sw/` 能 import 的 `src/lib` 文件不能用 DOM，和页面共用的消息放在 `lib/shell-protocol.ts`。
- **旧网页会在新 worker 下运行 90 天**：和页面共用的消息（`lib/shell-protocol.ts`、下载协议）、worker 会读的存储、推送内容、页面沙箱的消息只能加，不能改含义或删。`test/fixtures/{shell-messages,old-pushes}.json` 是旧网页的样例，只往里加，不照新代码改。见 `kb/docs/web/hosted.md`「网页跟着 Mac 的版本走」。
- **沙箱的壳只认写死的本站源**：`sandbox/frame.ts` 的本站源是构建时写进去的（`__VIBENCH_APP_ORIGIN__`），不从地址或消息里取；它和页面之间的消息只在 `lib/page-sandbox.ts`（带 `v`，版本不认识就不渲染），壳只 import 这一个 `src/lib` 文件（它自己只引 `@vibench/connection/artifact-page` 的 `readPageSize`），不要带进 runtime 或别的页面模块（它被单独打包，越小越好）。放行给设计稿的 CSP 只在沙箱站点（`build/web-build.ts` 的 `sandboxCsp`），托管页面自己的 CSP 不跟着放宽；改壳、消息或这份 CSP 都要过 `pnpm test:build` 的「沙箱站点的壳在浏览器里」（Chromium 和 WebKit）。
- **导出的网页是单独打包的模板**：`features/work-report/export/page.tsx` 由 `build/work-report-template.ts` 打成内联脚本和样式的 `export/work-report.html`，导出时只往唯一的 JSON 占位里填公开数据。它带进去的只能是 `features/work-report/` 和 `lib/work-report/` 这类只收数据的模块，不能引 API client、路由、登录这些运行时模块；改 `features/work-report/` 或模板构建都要过 `pnpm test:build test/build/work-report-export.test.ts`（断网打开、记号不外泄、`</script>` 标题、横竖图一致，Chromium 和 WebKit）。
- **`@codemirror/commands` 钉在 6.11.1，带一处补丁**（根目录 `patches/README.md`：改了哪里、为什么、升级时怎么判断还要不要）。会话提示词编辑器靠它在撤销时把标签放回原处；提示词页的模板编辑器用的是同一份。不要把版本放宽成范围。改 `features/prompt-text/codemirror/tags.ts` 之前读 `kb/docs/web/workbench.md`「会话提示词编辑器」里的「编辑器的撤销」，改完跑一次大的随机序列检查：`PROMPT_UNDO_SEEDS=2000 PROMPT_UNDO_STEPS=40 pnpm test test/prompt-undo-model.test.ts`（约一分钟）。
- **编辑器里的值另有来源（表单字段写进标签、不进撤销记录的外部改写），先写清撤销语义再写代码**：撤销、重做在外部改写前后各该得到什么，写进计划或 `workbench.md`，做成 `prompt-undo-model.test.ts` 那样的模型检查，随机序列逐步对照全文、标签范围和发出的值；标签范围和当时的值记进撤销历史，不靠位置换算和边界规则推。只按审阅给的反例逐个补，每轮都会冒出新反例（Goal 标签审了四轮，`kb/notes/2026-11-23-goal-tag-undo-rework.md`）。
- 批注库 `@recogito/text-annotator` 的样式表没有加载，需要的几条规则在 `src/index.css`；库的实例只在 `features/plan-review/annotation-library.ts`（plan 审阅，库的脾气写在这里）和 `features/coordinator/annotation-marks.ts`（Artifact 的批注），升级后用 `STORIES=PlanReviewPage,CoordinatorAnnotations pnpm test:stories` 检查，再手动试选区和批注，手机上的用真机。
- Issue 栏里会话列表那块的 region 名是「Issue 的会话」，「会话」是会话栏的；测试里找部件时别弄混。

## 文档

- `kb/docs/web/herdr.md` — 改 herdr 的列表、终端、输入与手势、分组排序、导航数字、设备页 herdr 情况或通知落点之前读。
- `kb/docs/ui-bench.md` — 改打开、站内切换、打字、列表或时间线的画法，或改操作计时时读。登录后的计时在 `lib/page-operations.ts`，只送路由模板、固定词表和数字。逐帧检查只在记录面板开启时运行。
- `kb/docs/web/data.md` — 改缓存的写入、时间线的分页和重连补齐、回合号、Coordinator 页面的读取和补读、接口版本闸门或刷新前的草稿交接之前读。
- `kb/docs/web/workbench.md` — 改 Workbench、Issue 页（桌面两栏和手机）、会话页、Issue 栏、会话列表、会话栏、会话的按钮和启动结果、等额度、新建会话、Issue 的草稿和设置页、提问或 plan 审阅之前读。
- `kb/docs/web/follow-ups.md` — 改 Issue 表单的初始会话（规划、设计、默认）或后续会话（执行、Code Review、验证、合并）、验证结论、Code Review 报告、验证记录和 Code Review 记录，或本机页面的文件查看（产物、报告、证据）之前读。
- `kb/docs/web/agent-config.md` — 改 Agent 选择组件、模型页面、preset、各处的默认 Agent、会话配置的显示、Claude 运行方式或提示词页的 Side Agent 和接力默认 Agent 之前读。
- `kb/docs/web/devices-and-worktrees.md` — 改设备页（含进程块和变化曲线）、选运行设备、从主设备取代码的确认、推回的分支、worktree 那块、合并或结束前没合并的确认之前读。
- `kb/docs/web/home-and-projects.md` — 改顶栏和面包屑、滚动位置、主题、首页、存储页、项目列表或看板之前读。
- `kb/docs/web/prompts.md` — 改提示词页或会话模板之前读。
- `kb/docs/web/login.md` — 改登录页、通行密钥、敏感操作前的补验、账号页的通行密钥和配对链接、命令行客户端（账号页那一栏和批准页）或退出登录之前读。
- `kb/docs/web/notifications.md` — 改 Workbench 的标签页标题和系统通知、Web Push 的开启和对账、通知的显示和点开，或 `sw/` 之前读。
- `kb/docs/web/hosted.md` — 改托管构建、`src/hosted/`、`src/lib/tunnel/`、`src/lib/pairing/`、托管页面的文件预览和下载、断开或托管页面的退出登录之前读。
