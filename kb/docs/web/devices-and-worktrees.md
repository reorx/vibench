---
created: 2026-11-04
updated: 2026-12-18
tags:
  - web
  - devices
  - worktree
  - placement
---

# 设备与 worktree：会话在哪台机器、哪个目录运行

给想知道会话在哪台 Mac、哪个目录里运行，worktree 怎么合回来，以及设备页显示什么的人。Server 的规则见 `kb/docs/server-api.md` 的设备几节、「Issue 的执行设备」「worktree Issue 的 worktree」；接入和排查设备见 `kb/docs/multi-device.md`。

## 设备页

设备页是设备列表和「添加设备」，点进一台是它的详情。新旧两版共用这两页（和账号页一样，`app/routes.tsx` 的 `shared`）：新版在 `/devices`，入口是菜单的「设备」（排在「存储」前，设置向导第 1 步指的就是这条路）；旧版在 `/v1/devices`，入口是菜单的「设备」和首页「设备与额度」的「管理」。页里设备之间的链接用所在界面的地址（`useInterfacePaths`），新版里点不回旧版；Agent 设置、Issue 会话的链接仍去旧版，新版还没有这两页。

- **添加设备时认的是配对码，不是列表**：生成配对码后，页面按这个码去问配对状态，而不是看列表里新出现了谁，所以同时有别的设备上线也不会认错。码被用过就是「已配对」，那台设备在列表里在线了才是「已连接」并打开它的详情。重新生成后几个码都会问，用了旧码的 Mac 也认得出。
- **升级**：升级中多久算「升级未完成」由 Server 在读取时算，不推送，所以页面按升级开始的时间定时重读。升级未完成时给的办法看这台设备是不是通过安装命令接入的：是就提示重跑安装命令，不是就提示按原来的方式更新。
- **设备的推送不带检查清单、系统授权和访问授权**，所以收到之后详情重读一次。
- **系统授权**：在「Agent」下面、「检查清单」上面有一节「系统授权」（`features/devices/PermissionsSection.tsx`），与设置向导第 1 步共用同一个面板（`PermissionRows.tsx`）和 hook（`useDevicePermissions`）。显示授权主体、检查时间（离线或早于本次连接时标明可能已过期），等待某项时每 2 秒复查最多 2 分钟，页面重挂不丢等待状态；报告里是 `unknown` 的项（开发者工具；读不到记录时的本地网络）点完直接是「点过了」，不等待；之前拒绝过的不会再弹框，去设置里打开时说明和示意图写系统设置里的开关；底部附通讯录、日历或照片的说明。
- **每台设备那一行都带额度**，写法和首页「设备与额度」一样（同一个组件 `features/devices/QuotaBars.tsx`）：每个已登录的 Agent 一行名字，每个额度窗口一根条，条和百分比都是**剩余**；离线的标「最近一次已知」，在线但超过 1 小时没有新数字的写「2 小时前更新」。额度块限制在约 28rem 宽，免得条拉满整行；离线设备的「几点断开」已经写在这一行里，额度块里不再重复。页面和首页一样宽（`Page wide`）。
- **额度写剩余，和 Coordinator 工作页的额度按钮同一套判断**（`lib/devices.ts` 的 `quotaView`，规则见 `kb/docs/coordinator/ui/02-work.md`「额度」）。「5 小时」「7 天」两行总在；没有数字的行不画条，写原因：「Claude 没有报告」「已经重置，Claude 下次回复后更新」「用量未知」。剩 10% 以下或 Claude 自己警告时写「快用完」，用完了写「用完了」，都带重置时间。超过 1 小时没更新或设备离线时条变淡，快用完和用完了的在线时不变淡。从来没有数字写「还没有收到过数字，不代表用完了」。页面自己走时间，到了重置时间不用等推送。
- **SSH 地址**：已保存的优先，其次预填 Server 建议的；没有建议就留空，不从显示名和项目路径猜。
- **检查清单**：处理办法是命令时可以复制，是中文说明时照文字显示。多数检查项共用的检查时间写在清单上方，时间不同的项单独注明。
- **授权访问**（让子设备经主设备读写仓库）：本机离线、主设备离线、主设备没有 SSH 地址时不能按，并说明原因；授权和连通分开显示。
- **移除**：主设备不能移除；有会话在运行的设备，移除前在对话框里提示。
- **设备列表的进程摘要**：每台设备一行「N 个进程 · X GB」，有不属于任何会话的进程时另起一行警示色的「M 个未归属」；还没有采样（`Device.processes` 为 null）时照旧写「N 个会话在运行」。列表页每 30 秒重读一次。

### 进程

设备详情在「基本信息」下面、「Agent」上面有一块「进程」（`features/devices/ProcessPanel.tsx`），数据来自 Dispatcher 每 30 秒的采样（`kb/docs/server-api.md`「设备的进程与资源」）。页面每 30 秒重读，曲线每 60 秒；后台标签页不刷新。标题旁写「更新于 N 秒前」。

- **摘要**：Agent 进程的个数和合计内存、Dispatcher 自己的内存和运行时长、整机内存（已用 / 总量，加内存压力和一句说明：已用不含文件缓存，macOS 会把空闲内存拿去缓存和压缩，已用常年接近用满，要不要紧看内存压力。已用是活动监视器的 App + 联动 + 已压缩，比 `top` 的 used 小，`top` 把文件缓存也算进去了，`kb/docs/dispatcher-internals.md`「进程登记与监控（v18）」）、负载和核数、磁盘剩余。读不到的写「未知」，不当成零。
- **会话进程清单**：每个活着的会话一行，按 CPU 从高到低，还没有数的排在最后、它们之间按内存（`lib/monitor.ts` 的 `byCpu`）。Issue 的会话第一行是「项目 #编号 Issue 标题」，链到这条会话（宽屏是 Issue 页里的这条会话），下面是会话名和 Agent。Coordinator 的第一行是它的标题，链到工作页，下面写「Worker 名字」或「Coordinator」。再下面一行是这段时间里最占 CPU 的命令和它跑了多久，命令截成一行、悬停看全，都闲着时没有这一行。右边是状态（工作中，或者空闲多久、在等什么：回答、审阅、别的请求、你的回复）；最后一行是运行时长、内存、CPU（第一次采样写「—」）、进程数。所有宽度都是这样的几行，不排成表格：页面那一栏只有约 640px，表格会把 Issue 标题挤没。
- **【释放】**：只在 Issue 会话空闲的行上有。释放后会话转成暂停连接，你回复时自动恢复；不能释放（Issue 出错或在排队等）时在行下面说明原因。工作中的行没有按钮。
- **不属于任何会话的进程**：清单下面警示色的标题和数量，每行是 pid、Agent、为什么不属于（会话已经不在运行 / 退出的 Agent 留下的）、运行时长、内存、进程数和命令行。说明文字写明 Agent 放到后台运行的命令会离开进程组，这里看不到、也结束不了（KI-129），免得以为这里列全了。【结束】和【全部结束】都先在原地出一个确认框，说明会结束这一组里所有进程、结束后没办法恢复；全部结束是一个接一个地调。不用红色：红色只给危险操作的按钮本身。
- **离线**：显示最后一份采样，整块变淡，上面说明这是什么时候的，按钮都不能点。还没有采样时写「等待第一次采样」，Dispatcher 30 秒内会报。
- **三张变化曲线**（`features/devices/MonitorChart.tsx`，手写 SVG，没有图表库）：会话进程数（工作中、空闲两层堆叠）、机器负载（虚线是核数）、Agent 内存。可切 24 小时 / 7 天。横轴写起点、中点和「现在」：24 小时的刻度不在今天的带上日子（「昨天 14:47」，`lib/monitor.ts` 的 `chartClock`），指针下的时刻也一样；7 天写「11月9日」。每个桶画成平的一段，数量读出来就是当时的数；没有采样的地方断开，不连线也不补零，图下写明最近一段断开的起止时间。标题行直接写最近的值和这段时间的最高，不只放在指针下；指针悬停或按住时图下显示那一刻的值。数据不够一桶时写「数据收集中」。
- 设备页不是核心页面，没有故事；界面靠手动截图看。看的时候可以把 `tmp/2026-11-15-dispatcher-process-audit/pm-DevicePage.stories.tsx` 复制到 `apps/web/src/pages/` 临时用，不提交。

已有 worktree 仍显示它记录的分支和原目录。

## Issue 的执行设备

表单、看板、排队和执行 plan 都使用项目主设备。旧的子设备会话在会话配置里标为仅供查看，可以展开原有说明。

## worktree Issue 的 worktree

worktree 以 git 为准（根目录 `AGENTS.md`「worktree 以 git 为准」）：提交差异（↑↓）、改动、冲突、已并入都来自 Dispatcher 最近一次查 git 的结果，可能还没有，也可能是旧的；worktree 的状态由 Server 给，Web 不自己推。

- **worktree 那块**在 Issue 栏里 Issue 信息的上方，Workbench 和 Issue 页一样；在主分支上工作的 Issue 没有它。状态牌在块的标签上。主设备离线时照样显示上一次的结果并标明，刷新、合并、快进和 Rebase 不能按。提交那一行和 worktree 详情卡说法一样（`WorktreeLines`），每条一行，前面是标签上的符号：`↑3` 这个分支有 3 个提交，main 还没有；`↓2` main 有 2 个新提交，这个分支还没有；两边都没有是 `=` 和 main 一样，还没有新提交；已并入是 `✓` 已并入 main，没有要合并的提交，不写 `↓`（目标分支上 `--no-ff` 的合并提交不算）。没查看过、任务分支或目标分支不在了，各写一句。
- **打开时查看一次**：Issue 栏挂载时，worktree 在使用中、Issue 没结束、主设备在线，上次查看（`checkedAt`）和这个页面上次因打开而查看都超过 60 秒，就静默调一次刷新（`features/worktree/use-look-on-open.ts`）。失败不提示，查看失败照常写在卡片上。Server 的查看在只有 `checkedAt` 变了时不推进 Issue 的 `updatedAt`，按更新时间排的列表不会因为打开 Issue 跳动。
- **worktree 标签**（Issue #88）：项目的 Issue 列表（桌面表格、手机列表）、看板卡片、Workbench 侧栏卡片上，worktree Issue 都有这个标签，在标题下面的小字里、状态文字后面。分支图标后面像终端提示符那样写和目标分支的提交差异：`↑3` 这个分支有、目标分支没有的提交数，`↓2` 目标分支有、这个分支没有的，有没提交的改动末尾加 `*`。两边一样、已并入、还没查看过 git、分支不在了时只有图标（已并入后不写 `↓1`）。合并会冲突是琥珀色；目录丢失、回收失败是红色；还没创建（没启动的草稿）是虚线；已回收是淡色，这几种只有图标。说法和推导在 `lib/worktree.ts` 的 `worktreeTag`。
- **worktree 详情卡**：鼠标在标签上停一下就打开，离开标签和卡片就关；点一下（手机上点一下）打开并停住，再点、点外面或按 Esc 关，按 Esc 时焦点回到标签（`components/use-hover-open.ts`，`EnumInfo` 也用它）。卡片写「使用 worktree」和状态（使用中、目录丢失、回收中、已回收、回收失败、还没创建），任务分支和合并到的分支，提交差异（和 worktree 那块的提交行同一套），`*` 有几个文件改了还没提交，会冲突时一条琥珀色的「现在合并到 main 会冲突」；目录丢失、回收失败写红色的说明和去 Issue 页的 worktree 那块处理，已回收写目录删了、任务分支删了没有，还没创建写启动时会创建。底部「Mac mini 上次查看是 4 分钟前」，没查看过写「还没查看过」，主设备离线时写「Mac mini 离线，上次查看是…」。卡片只用来看，刷新、合并、快进、Rebase 还在 worktree 那块（`lib/worktree.ts` 的 `worktreeDetail`、`checkedText`）。
- **点标签不进 Issue**：列表行和看板卡片的标题链接盖住整行（`issue-summary.tsx` 的 `STRETCHED_LINK`），标签按钮浮在上面；点标签只开详情卡，按住标签不拖看板卡片（按钮拦下 dnd-kit 的 mousedown、touchstart），点行的其他地方照常进 Issue，中键、⌘ 点照常在新标签页打开。
- **重建、回收是 Server 在后台做的**：按下后响应的是当时的 Issue，结果靠推送。worktree 变化之前，卡片说「已开始…，完成后这里会更新」。强制回收先在卡片上确认。Agent 在工作时不能重建，按钮先置灰并说明。「重建」只给重新打开后没建回来的（Vibench 自己回收的目录）。
- 上次启动时 worktree 已经建好的草稿，表单里不能再改回主分支。
- 启动失败有中文的原因，见 `kb/docs/web/workbench.md`「启动的结果」。

### 目录不见了

worktree 的目录不在了，这个 Issue 就进入故障状态：Server 挡住这个目录里的一切继续（恢复、重试、发消息、回答、发回批注、执行 plan、合并、新建会话），打断、取消、结束照常（`kb/docs/server-api.md`「结束、回收与重建」）。故障不另外保存，跟着最近一次查 git 的结果走，所以用户把目录恢复、重新检查之后自己就消失。

- **待你处理换成 worktree 那块**：标签「待你处理」，说明「worktree 目录不见了」，红色；原来在等的东西和按钮（「回复」「重试」这些点了也会被挡的）不显示。原位置的 worktree 块这时不重复出现。
- **头部**：那句话是红色的「worktree 目录不见了」，不写原来在等什么；确认通过、完成不给（不露出、不进「⋯」，状态菜单里 Done 不可选并写原因），取消 Issue、搁置照常。见 `workbench.md`「头部」。
- **会话栏、会话页**：输入框、「从头重试」都不显示（`availableActions` 把发消息（含带消息恢复）、重试、继续都关掉），换成一句「worktree 目录不见了，这期间会话不能继续。」和「到 Issue 页处理」，点了去 Issue 页，那里的待你处理写着怎么恢复。打断照常。Web 不知道一条会话在哪个目录里运行，所以切换到 worktree 之前在项目目录里的旧会话这时也一样不给写（Server 其实放行它们）。
- **被外部删掉的**（查 git 看到不在）：Vibench 不重建。卡片写「Vibench 不会自己重建这个目录，这期间会话不能继续。能找回来就放回原来的路径；找不回来，可以在终端里用 git 重新建出来，没有提交的改动找不回来。处理好后点「重新检查」。这个 Issue 不要了，可以直接取消。」任务分支还在时给一条能复制的命令 `git -C <项目目录> worktree prune && git -C <项目目录> worktree add <工作目录> <任务分支>`（目录被直接删掉时 git 还登记着它，不先 prune 会被拒绝）；分支也不在了写「任务分支 … 也不在了」。按钮只有「重新检查」（就是刷新）：还是不在时提示「还是没有找到目录」，目录回来了故障消失，原来在等的内容和按钮回来。
- **重新打开后还没建回来的**（Vibench 回收过）：写「重新打开后 worktree 还没建回来…」，有「重建」，重建失败的原因照常显示。
- worktree 标签和状态牌「目录丢失」是红色。被挡住的操作写 Server 的说法（两种，`lib/worktree.ts` 的 `FAULT_TEXT`），不写「先重建」。

### 落后：快进与 Rebase

任务分支落后目标分支（`behind > 0`，没并入）时，卡片上「合并」旁边多一个按钮，To Merge 里、草稿和已结束的 Issue 没有（合并会先 rebase）。规则在 `lib/worktree.ts`：

- **「快进到 <目标分支>」**：分支没有自己的提交、也没有未提交的改动（`canFastForward`：`ahead === 0 && dirty === 0`）。按下直接调 `POST …/worktree/fast-forward`，不开会话、不打断等着 plan 审阅的规划会话；成功后卡片写「已快进到 main，跟上了 N 个提交。」，动态里记一条「快进」。Agent 在工作或 Reporter 在整理时置灰，写「…等它停下来再快进。」（同 Server 的 `worktree_busy`）。观测过旧、git 说分支其实有提交或改动（409 `worktree_not_fast_forward`、`worktree_dirty`）时，Web 静默再查看一次，改为打开 Rebase 弹层。
- **「Rebase」**：其余情况。打开 Rebase 弹层（`features/worktree/RebaseDialog.tsx`）：标题「Rebase 到 <目标分支>」，说明停下当前会话、在 worktree 里新开 rebase 会话、不占项目目录；等着审阅的 plan 留着，rebase 之后照样能执行。每次打开读一次 rebase 预览，提示词在会话提示词编辑器里（`kb/docs/web/workbench.md`「会话提示词编辑器」），可以只为这一次改，规则同合并弹层；Agent 默认是预览的 `selection`（合并那一行的取值顺序）。Agent 在工作时按钮是「打断并 rebase」，`issue_busy` 也转成打断。没有排队和主分支占用的问题。
- **顶部提示**：落后 ≥ 10 个提交（`BEHIND_NOTICE_MIN`）时，Issue 栏在其他提示之后、待你处理之前放一个琥珀色框「worktree 落后 main N 个提交」，建议先快进或 rebase 再执行 plan 或继续写代码，带同一个按钮和「先不」。「先不」只在这个页面上按 Issue 和落后数收起，落后更多会再出来。rebase 会话在工作时不提示；它停下后还落后就再提示。
- **执行 plan 弹层**里同样提示；能快进时带「快进到 <目标分支>」按钮，快进后提示消失，再确认执行；要 rebase 时只说先取消、到 worktree 卡片上 rebase。
- 头部的那句话：rebase 会话在工作时写「正在 rebase」。

### To Merge 与合并

- **确认通过或完成进 To Merge**：worktree Issue 确认通过（In Review 时）或完成（其他时候）时，git 显示还有没并入目标分支的工作（或者从来没查过），Issue 进 To Merge：状态「待合并」，会话停下但能恢复，worktree 留着，待你处理是「等你合并」。已经没有要合并的就直接 Done。在主分支上工作的 Issue 照旧直接 Done。两者都不弹确认，状态菜单里 Done 的说明和验证结论卡片写明这一点（「确认通过，有待合并的工作就进入 To Merge 等待合并，没有就直接完成」或「有待合并的工作就进入 To Merge 等待合并，没有就直接完成」），动态分别记「确认通过，进入 To Merge 等待合并」「完成，进入 To Merge 等待合并」。
- **Merge 从哪开**：待你处理的「等你合并」「合并没有完成」卡片、首页那一行的 Merge（就地打开，不跳页）、worktree 那块的「合并」、结束确认的「先合并」。打开的是同一个合并弹层。
- **合并弹层**每次打开读一次合并预览（`{ text, segments, variables, target, selection }`）；Agent 默认就是预览的 `selection`，顺序由 Server 定（`kb/docs/web/agent-config.md`）。
- **合并提示词可以只为这一次改**：提示词在会话提示词编辑器里（`kb/docs/web/workbench.md`「会话提示词编辑器」），代入的值收成变量标签，点开「展开改写」。没改时请求不带 `prompt`，Server 开始时照旧重新渲染；改了就带上编辑框里的全文（`prompt`），原样发出，时间线那一行标「你改过」，提示词页的模板不变。弹层底部一行写改了什么（没改：「没有改动：按提示词页的合并提示词发送。」；改了：「改了提示词的文字，改了 1 处变量。发出去的是你改过的全文。」和「全部还原」）；清空或只剩空白时写「提示词不能为空或只有空白，改好才能开始。」，「开始合并」置灰。排队的合并轮到时发的也是改过的全文。说明写「发给合并会话的第一条消息，可以只为这一次修改；要改以后每一次的，去「提示词」页。」读着时写「正在读取合并提示词…」，读不到是故障框「读不到合并提示词」和「再试一次」，没有「开始合并」。说明在 To Merge 里写「合并成功后 Issue 自动完成。」，别的时候写「合并由 Agent 完成，Issue 不会因此自动完成。」
- 当前会话在工作时按钮是「打断并合并」，规则和别处的打断一样；合并也是一次启动，结果照启动的结果处理（见 `kb/docs/web/workbench.md`「启动的结果」）：启动失败时合并会话已经建好，弹层关上，失败显示在新的主会话上，从那里重试。
- **To Merge 里合并**：Issue 留在 To Merge 列，头部写「正在合并」。结果由 Server 按 git 判断：合并成功自动 Done；没并入是「合并没有完成」，验证没通过是「合并后验证没通过」，合并了但验证还有项目要确认是「已合并，还有项目要你确认」（四种卡片见 `kb/docs/web/workbench.md`「待你处理：To Merge 的四种卡片」）。
- **离开 To Merge**：发消息、恢复、新建会话、执行 plan、重试这些让非合并会话接着工作的操作，都让 Issue 回到 In Progress。
- **中途合并**：In Progress 时从 worktree 那块合并，Issue 仍在 In Progress，不出合并相关的关注。
- **合并也占主分支**：合并最后在项目目录里 `git merge`，别的 Issue 持有项目目录时合并弹层问「排队 / 仍然合并」（`kb/docs/web/workbench.md`「主分支」）。排队时 Issue 仍在 To Merge。
- **自动合并**：后续会话里合并那一行有「进 To Merge 后自动合并」，默认不勾。勾上后点确认通过或完成进 To Merge 时就自动排队合并，目录空着马上开始，不出「等你合并」；Issue 信息里写「合并：自动」，没勾写「合并：点 Merge 开始」。
- 合并会话用哪个 Agent 见 `kb/docs/web/agent-config.md`，Issue 表单里的合并行见 `kb/docs/web/follow-ups.md`「在哪开」。

### 结束前没合并

取消 Issue，或者在 To Merge 里点「完成」不经合并直接结束时，worktree 还有没并入的改动，Server 会拒绝。工作流状态的同一个确认弹层进入后续步骤，显示没合并的后果：「先合并」，或者「继续取消 Issue / 继续完成」。打断的确认和这个确认无论谁先出现，确认过的都会一起带上。

## 代码在哪

- 设备页：`apps/web/src/pages/DevicesPage.tsx`、`apps/web/src/pages/DevicePage.tsx`，说法在 `apps/web/src/lib/devices.ts`；设备变化的缓存处理在 `apps/web/src/lib/sync.ts`。
- worktree：`apps/web/src/features/worktree/`（Merge 按钮 `MergeButton.tsx`、合并弹层 `MergeDialog.tsx`（提示词那块和底部那一行在 `features/prompt-text/dialog-prompt.tsx`），快进 / Rebase 按钮和 `useRebase` 在 `RebaseButton.tsx`，Rebase 弹层 `RebaseDialog.tsx`，顶部和执行弹层里的落后提示 `BehindNotice.tsx`，打开时查看 `use-look-on-open.ts`），说法和规则在 `apps/web/src/lib/worktree.ts`（不能合并的原因 `mergeBlock`，能不能快进 `canFastForward`，不能快进或 rebase 的原因 `rebaseBlock`，顶部提示 `behindNotice`，故障 `worktreeFault`，手动建回的命令 `restoreCommand`）；故障时卡片挪到待你处理的位置在 `features/workbench/IssueColumn.tsx`；在不在 To Merge 看 `apps/web/src/lib/workflow-state.ts` 的 `inToMerge`；结束时的确认在 `apps/web/src/features/workbench/use-lifecycle.ts`。

## 执行 plan 时主分支被占用

同目录有别的 Issue 持有或在排队时，执行弹层逐项列出序号和标题，可以「排队」「改成 worktree 执行」或次要动作「仍然执行」；排队和别处一样，见 `kb/docs/web/workbench.md`「主分支」。改成 worktree 会保留 Agent 选择。

## 改成 worktree

已开始、没结束的主分支 Issue，在 Issue 信息的工作区行可点「改成 worktree」。Agent 工作、Reporter 整理、主设备离线或主会话在子设备时预先禁用，以 Server 的检查为准。弹层说明从当前分支创建、任务分支、旧会话留在原目录、新会话进入 worktree、不能改回，以及结束前要合并。

项目目录有未提交改动时，同一弹层提示这些改动不会带过去，选择「仍然改」才继续；其他失败留在弹层中展示。成功后更新 Issue，显示 worktree 区块和工作区变更活动。
