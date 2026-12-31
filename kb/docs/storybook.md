---
created: 2026-09-29
updated: 2026-12-30
tags:
  - storybook
  - web
  - testing
---

# Storybook：核心页面的故事

写给改了 Web 核心页面、想看一眼或截图的人，包括 agent。回答：有哪些故事、怎么打开、怎么跑、怎么截图、写故事守哪几条规矩。

**界面测到什么程度**：核心页面能打开、关键内容在就够了。界面改动在 dev 组或故事里截图看一眼。别的测试写哪种见 `kb/docs/testing.md`。

## 有哪些故事

Signal Box 的六个页面共 21 个故事，放在 apps/web/src/pages/。**每页有上限，新增故事先替换同页已有的一个**：Signal Box 写在表里，其余页面见下面「每页最多几个」。Coordinator 的页面故事接应用路由和假 Server，组件故事使用演示数据。

| 文件 | 演什么 |
|---|---|
| `HomePage.stories.tsx` | 2 个。手机看轮到你和工作中的 Issue，桌面从新版首页切到 Signal Box、打开 Issue、返回并切回 Coordinator。 |
| `ProjectPage.stories.tsx` | 3 个。项目列表、按类别分列的看板、空项目。 |
| `IssuePage.stories.tsx` | 6 个。等回答、等审阅 plan、草稿、不是 git 仓库的草稿、已完成、做事与验证回报。工作中的那个只给人看。 |
| `IssueFormPage.stories.tsx` | 4 个。空表单、常用模型配置、上次选择排在后面时仍显示、修改可启动的草稿。表单只在项目主设备上启动，没有执行设备选项。 |
| `WorkbenchPage.stories.tsx` | 3 个。三栏布局、未选 Issue、写评论并在失败后重试。 |
| `PlanReviewPage.stories.tsx` | 3 个。手机等审阅、手机查看批注和整体意见、桌面分栏审阅。 |
| `pages/CoordinatorMobile.stories.tsx` | 手机的列表和工作屏走应用路由。手动走查从「01 · 从列表开始，自己走一遍」或「02 · 看进展」进入。场景 `scenes/coordinator-mobile.ts` 有全文搜索、发布流程、托管直连三条 Coordinator。覆盖同题号、取消首题、超过 20 件、只剩 F2、失效地址、权限撤回、离线重连、延迟回包、查看器逐层返回、旧回复分页、新开一个和重开。逐件处理用假 Server 模拟别处已回答和 Router 恢复，检查返回后只剩未解除的 F2。走查修复（2026-12-15）：Flag 卡片直达文字里点名的已归档 Worker、内容和从列表进去一样，Router 改了文字按钮跟着变、没有 Worker 时没有按钮；只有「已归档」一组时默认展开；从列表进现场点 X 回工作屏、再后退离开工作屏，面包屑、后退、Escape 一次一层；输入行：圆形「＋」（加附件）、输入框、发送等高，加图前后输入框同宽、不显示附件个数，缩略图在输入行上面一行横滑，四行字时按钮贴底；一行式缩略图的上传中、失败重试、未引用插入、看大图、看没发出的文字、移除，一次 21 个说明没有添加；视口高 400 时，Worker 的输入行在加 6 张图、再选 21 个文件被拒之后仍看得见，Router 的输入行在加 6 张图之后仍看得见；没有附件时多行草稿的输入框照旧最高 104 像素。只剩后台任务的 Worker：标签、列表和会话头部写「等后台任务」，标签里的状态不被截断。指向下一件的一行（2026-12-21）：点 ✕、撤销、再点 ✕；提示行 4 秒后消失和 1 小时后这一行自己回来在 `test/coordinator-next-dismiss.test.tsx`（假时钟，不真等）。 |
| `test/coordinator-mobile-viewport.test.tsx` | Chromium 改变窗口宽度，量 Worker 条和 Thread 阅读位置。767 → 768 → 767 检查同一个 Thread、草稿、连接数和读取次数。用假时钟、页面可见性和扣住回执检查后台、面板遮挡、跳过候选和读旧回复时出现新回复。 |
| `pages/CoordinatorMessages.stories.tsx` | Router 和 Worker 右侧的发送消息超过 2,048 字节或 40 行时，气泡保留开头两行和末尾最多 900 字节、15 行，中间渐隐。桌面同时展示带附件的消息和代码块，手机打开全文、返回会话，另有还在等附件的消息。独立滚动、复制原文、还原焦点和跨断点见 `test/coordinator-page-scroll.test.tsx`。 |
| `pages/CoordinatorMobileFlow.stories.tsx` | 手机处理。Journey 从「待处理」的第一件开始，在页面交两题和整组补充，跟进 F2，接管后说话并写总结交回，F2 解除后确认发布流程原批次恢复，回到列表没有等你处理的事。Remaining 答完一组后剩下的一组和 F2 依次直接显示，都处理完才出现「下一件」。另有长 Thread 回执、材料返回、全跳过、取消、失败留稿、两组草稿和 Router 再次停止、手动额度重试、打断、打断 Coordinator 和「立刻发送」（按钮高度不小于 36）、旧会话、交回失败、附件与归档确认、`@名字` 分流（输入框的读屏名称不说出收件人，KI-171）、列表读失败后重试、360 宽下接管状态和写总结的进度各只占一行、按钮在右侧。Worker 的总结和 Router 的实际回复由故事分步推送。 autopilot 有三个：列表从底部出来、改一道，deputy 在看时先答，还有一个自己走。 |
| `pages/CoordinatorPages.stories.tsx` | `/?new=1` 和工作页走应用的路由、数据层和假 Server（`fake-server/coordinators.ts`，场景 `scenes/coordinators.ts`）。首句进 Thread、接管、写总结交回与重新启用，完整旅程（首页 → 新建 → 说话 → Task 和 Worker → 改名 → End → 回首页 → Reopen，草稿还在）、从「等你处理」进去重试；漏推送后回到前台补上（别处新建的、Worker 旧条目的最后一次更新）、只靠推送读到别处的改动、两个会话的条目数字相同且换人时有晚到的回包、换五次 Worker 推送连接始终是同一条（只换订阅）且 Thread 不重读、往前翻位置不动、只载了历史时只提示不挪动、排着的消息跨着缺页时在组里读出中段；处理中点排着的话下面的「立刻发送」，停下后全部进下一轮、草稿不动；点「打断」后没说话，Worker 的回复排着、写明最多等几分钟，说了话一起送；发话、End 被拒，列表和单条读不到；系统升级时程序结束的那一条，Thread 上写明原因、能 Reopen；10a：Router 不再自动重试（红色「要你处理」，「换一条会话再试」当场换）、等额度要人来管（首页标红「Router 在等额度」、进去说读不出时间）、Worker 连着失败到线（列表和会话里的说明，没有换会话按钮）、有完整上下文的 Worker 换会话（头部按钮、之后状态下面的说明、下拉写换掉的原因）、标题菜单里「换一条会话」（新会话没开出来时菜单里写「没换成」，自动重试开出新会话后消失，之后别处再要求也不再出来，KI-159）；10b：Worker 下的 Task 连线（内容一到三行、Task 一到三个）、左栏子 Task 的连线（父 Task 有没有说明文字、一层和两层）、停滞的 Worker（列表第二行开头的「停滞」和琥珀色的时间、会话头部写多久没有输出、Thread 上那一句）、只剩后台任务的 Worker（写「等后台任务」，超过 60 分钟时间变琥珀色，任务结束后消失）、三个没到点的提醒（头部下面的信息条：最近的一个和「还有 2 个」，点开列出全部、再点收起，到点的从条上消失）、end 时还有没到点的提醒（条留着、写明先不触发和 Reopen 后会叫醒 Router，两行的提醒收起时接成一行、展开看全文，到点的记录下面写全文）；直通这一批（看得到）：Thread 上直接谈画成一行「你开始和〈名字〉直接谈」加「看这段对话」、会话里说的话和只由它引起的回合不画、交回打断重新启用和取消问题各一行、`@名字` 的气泡下写「直接发给了〈名字〉」；Workers 栏的「等你」两种第二行、会话头部「等你接着说，或者交回 Router」、会话气泡的「你直接说的」「交回时程序发的」、带 note 的 Task 小条点了在左栏定位（`?task=`）；直通这一批（做得了）：在 Worker 的会话里说两句（原样发出、气泡等推送带来）、点「交回」，状态行从「在直接谈」到「正在给 Router 写总结」再到没有；归档的 Worker 说话前先确认，取消不发、原稿留着，确认后带 `reactivate` 发出；在工作的 Worker 有「打断」，点了 Thread 上一行、停下后按钮消失；Router 输入框开头打 `@` 出候选（话中间的不出），上下键选、回车填进去不发送、Esc 关掉，填进去后输入框的读屏名称仍是「对 Router 说，或用 @名字 对某个 Worker 说」、不说出收件人（KI-171），发出后提示直接发给了谁、再打字去掉；在会话里说话被拒（`coordinator_worker_settling`），原稿留着、写明原因，替它问的问题会被取消的提示；审阅 B 的修正：从 Thread「看这段对话」进到那句话所在的旧会话，旧会话只读（没有输入框、交回、打断，有「去当前会话」），下拉选旧会话也一样；在会话里说话取消了替它问的问题，卡上用中文写原因；`@名字` 的回执晚于开始写下一句时不写「直接发给了」（假 Server 扣住回执）；给 Worker 的话带附件：在会话里带附件说话、只用「发送」按钮发附件（只有文字时没有这个按钮；发出后原稿和附件清掉，会话里只画文件名、悬停是设备上的路径），归档的带附件点「发送」也先确认，取消和被拒后原稿和附件都留着、确认后带着重新启用发出（同一个上传只传一次），Router 输入框 `@名字` 带附件用「发送」按钮照常发出，还在送、在等前一句、没送出的话在 Thread 上和 Worker 会话底部都看得到 |
| `pages/SidebarAtWork.stories.tsx` | 侧栏在工作页旁边（`coordinator-sidebar`）。连换几个时侧栏不重建、滚动不动、只有一处亮；切到 Coordinators 从最上面看起；待处理每次点标签从最上面看起、不为亮着的那件滚动；待处理点一件就到、处理完亮下一件、同一件再点又打开；从通知带着 Flag 进来；两边的窄条悬停、点开、放不下时收起另一边；新开的弹窗（默认项目、从组名旁边点、稿子、Esc 的层次、开工失败和成功、全程用键盘和搜项目，另有 16 个项目的「自己走一遍」）；结束打开着的那个（确认框不被侧栏裁掉，留在原页变只读）；快捷键；读不到待处理；单独开出来的窗口里没有侧栏，去了首页才有；深色。 |
| `pages/CoordinatorSwitcher.stories.tsx` | 切换到最近看过的 Coordinator（`coordinator-switcher`）。按一下就松开直接换、草稿和光标、回去时文件和 Worker 还开着；按住连按、到底回第一行、按着时数字变行不动、Esc 和失去焦点不换；鼠标；从首页开始和菜单里的「快捷键」；从网页文件里按、附件回来还开着；很长的名字，浅色深色各一张。等 0.15 秒用 `parameters.switcherTimer` 拨。 |
| `features/sidebar/Sidebar.stories.tsx` | 侧栏的两份列表，在首页旁边（`sidebar`）。两种分组和先后、收起的组带数字、固定和拖动（没存上就恢复）、拖项目时项目表跟着变、鼠标在列表上时行不动、悬停的卡片里点一件就去、结束和重新打开（只用键盘、先确认、读不到）、额度提醒、静音、待处理的分组和先后、搁置和撤销、宽度；深色各一张只给人看。拖动和悬停的动作在 `storybook/sidebar-parts.ts`。 |
| `features/sidebar/PhoneShell.stories.tsx` | 手机的主界面（`phone-shell`）。打开就是列表，换标签、分组和先后各写一句，进一个再回来都还在；待处理点一件进到它的 Coordinator，点标签从最上面看起，后退回原处；长按出菜单、松手不点进去、动了一下就不出，固定、静音、结束；按住项目名拖着换先后，松在标签栏上也算，拖着时来了新项目不换位，没存上就恢复，列表比屏幕长时自己滚；首页开工再逐级后退；项目、一个项目和它的设置；在列表里点笔从底部出弹窗；切回来还没读到最新的时顶上的灰线；没有项目；320 宽不超出；深色只给人看。手指按下、松开和拖动在 `storybook/phone-parts.ts`。 |
| `pages/CoordinatorThread.stories.tsx` | 手机和桌面 Thread 的 Worker 交回行（两种宽度排法不同，各一个），覆盖长分支、提交号、未提交改动、无 Git 信息，以及长名字的回合中消息和写操作。同一次重启的几条系统消息合成一条：写全 Worker 名字、丢了几个后台任务、谁没恢复，窄时折行。悬停和键盘聚焦在 Worker 名字上看 model、effort、Context，浮窗在名字下方左对齐；创建行写 model、effort；行内代码里的名字能点。 |
| `pages/CoordinatorCalls.stories.tsx` | 收起调用细节：头部的按钮、点开一处、界面设置里的同一个选项、End 之后、手机和深色。场景 `scenes/coordinator-calls.ts` 有每一种调用，块里的、交回上面的、块之间的。切换时的阅读位置、最底部、「上次看到这里」和头部在各种宽度下的样子见 `test/coordinator-call-fold.test.tsx`。 |
| `pages/CoordinatorSessionDetail.stories.tsx` | 「会话详情」（场景 `scenes/session-detail.ts`：Claude Code、压缩过的、Codex、Antigravity、归档已久的 Worker 各一个，加 Coordinator 自己的会话）。标题菜单和 Worker 卡片两处入口，打开卡片时没有明细也没有请求，展开、Esc 只关弹窗并把焦点还给按钮；会话在干活时重读，展开的行和滚动位置不动；看不到明细的每种原因、设备连回来自动读、读失败再读一次；只有合计、没报的项不占位；手机宽度和返回键。「自己走一遍」没有自动步骤，给人看样子。 |
| `pages/CoordinatorSessionPaging.stories.tsx` | 打开的 Worker 会话分段加载：先最新 20 条再自动补 30 条，往上滚自动接着读、正在看的那一行不动，读不到时等用户点重试，推送接不通也显示，点开的步骤不收起。用 `holdResponse` 扣住每一段，由故事逐段放行。 |
| `pages/CoordinatorQuota.stories.tsx` | 头部的额度按钮和面板：一到三种 Agent（含 Antigravity）、快用完、旧数字收到推送后恢复、离线、没有数字、Claude API、手机（只有图标）和深色。场景 `scenes/coordinator-quota.ts`。各种宽度下头部不溢出、面板不出窗口见 `test/coordinator-quota-width.test.tsx`。 |
| `pages/CoordinatorRecap.stories.tsx` | Recap：点按钮的面板（默认、选更早的、自己写、没发出去）、面板里的历史（返回、跳到更早的一张并展开）、输入框里的 `/` 提示、卡片的几种样子（正在整理、写好了、没写成、更早的收起、从时间开始、排着再取消），桌面、手机（从「命令」菜单打开）和深色。场景 `scenes/coordinator-recap.ts`，时间从现在往回数；历史和「自己走一遍」用 `scenes/coordinator-panel.ts`（四天里五张 Recap、四张 Overview）。 |
| `pages/CoordinatorBtw.stories.tsx` | 顺便问：打 `/btw`、点按钮换模型、没发出去、连着问四个、没答成再问一次、对归档的接着问、四个按钮放得下和放不下、深色、手机。「自己走一遍」里提问后 5 秒自动有演示回答（`world.btwAnswersIn`）。场景 `scenes/coordinator-btw.ts` |
| `pages/CoordinatorOverview.stories.tsx` | Overview：三个入口（按钮打开面板再开始，不碰草稿；`/` 提示；「重新整理」）、没发出去、卡片的各种样子（写好了、写好后变了、更早的收起、正在整理、被退回补写、没写成、排着时面板里的按钮变灰、还没归线、按原文显示），32 个和 108、111 个 Task 两种规模；窄桌面换成「命令」菜单；手机的「命令」菜单和卡片，深色。场景 `scenes/coordinator-overview.ts`，数据 `scenes/coordinator-overview-data.ts` 取自定稿 A36-3 的两份脱敏记录。 |
| `pages/CoordinatorIssues.stories.tsx` | Thread 上 Router 和 Worker 的 Issue 操作，跟随交回、排着、回合中、删除和拒绝。点操作行就地打开 Issue，手机验证相邻两行的点击区域。 |
| `pages/CoordinatorIssueDialog.stories.tsx` | 从 Thread 和 Worker 会话打开 Issue，定位早期评论，查看依赖、附件，逐层返回，保留编辑和评论，描述和评论按 Markdown 画、点描述改原文，描述引用的附件画在原处并能点开（托管页面经隧道读，太大的是标签），提到编号后聚焦 Router。跨 900、768 两个断点和常驻右栏见 `test/coordinator-issue-dialog.test.tsx`，弹窗只盖住侧栏右边见 `test/coordinator-dialog-place.test.tsx`。 |
| `features/setup-guide/SetupGuidePage.stories.tsx` | 设置向导的七步，照[视觉稿](../plans/2026-12-17-onboarding/design/setup-guide.html)和[第 7 步的视觉稿](../plans/2026-12-25-install-app/mockups/install-app.html)的框，桌面和手机。桌面：第 1 步系统授权的全部没有、全部允许（含本地网络）、等待中（完全磁盘访问「+」/⇧⌘G 与可复制路径、屏幕录制提前说明和刚允许后自动截屏再确认）、等本地网络的弹框（示意图的说明）、查不到的两项点过了（不等待）、没查过、锁屏、拒绝过（发 `mode=settings`）、查不到与没连局域网（`unavailable`）、后台没在运行及一项授权的全部状态；Agent 一家都没有、只有 API Key、没有答复和在等授权；默认配置的新建、已有、写错、没有能用的模型、写不进去；手机的等扫码、连上、没加入中转；第 5 步从最近用过里加、从窗口里选、再换一个；第一次运行的在跑、没跑起来、跑通了还剩最后一步、完成。第 7 步「安装 App」的 Chrome 能装、装好了、Safari、Chrome 不给框、局域网 IP，从第 6 步走到装好再回首页，框里点取消后跳过，Safari 装好后原来那一页自己变。浏览器的反应由 `world.install` 决定（`fake-server/install.ts`）。「Opens」从第一次登录自动进来，走「以后再说」回首页，留下卡片和菜单里的一行。「PermissionsLater」照第 1 步的那句提示走：回首页，菜单进「设备」，点这台 Mac，看到「系统授权」和「去打开」。场景在 `scenes/setup-guide.ts`。 |
| `features/deck/DeckPage.stories.tsx` | 首页和项目自己的页面：首页的 Issue 和统计、+ 把 Issue 放进输入框再拿出来、带 Issue 开工、读不到项目列表时首页说明而项目页照常记事和开工、空项目、没有项目、搜索 Issue，抽屉里描述和评论按 Markdown 画、点描述改原文，描述引用的附件画在原处并能点开。假数据在 `scenes/deck.ts`，和侧栏的故事共用。开工的「选项」有四条：写明来自哪份配置文件，改一项变蓝并提示、恢复后消失；选模型的弹层里打开「细选」，对话框盖在弹层上面，取消和选定后弹层还在；装了 Pi 的设备能选 Pi 的模型，「细选」里按供应商分组；配置文件写错、模型设备上没有时说明原因。 |
| `features/update/Update.stories.tsx` | 更新 Vibench，11 个，只留各种样子不同的画面：有新版的卡片和面板、不能从网页更新、询问、等重启（设置页一条、工作页一行）、没保存的提示词挡着刷新、没成功的全部说法（`Ends` 一个故事里逐个换过去）。别的状态写什么字、出哪几个按钮由 `test/update-view.test.ts` 逐条核对，不另加故事。每处该写什么在 `scenes/update.ts`，核对和「同时只有一处」在 `update-page.ts`。从下载走到自己刷新、打字时来了询问、没保存的提示词、各页的位置见 `test/update-pages.test.tsx`，每处没保存的编辑见 `test/unsaved-edits-places.test.tsx`。断线和重启用 `fake-server/update.ts` 的 `stopServer` / `startServer`，秒数用 `updateClock.pass`。 |
| `features/folder-picker/FolderPicker.stories.tsx` | 选文件夹的窗口走应用的路由、数据层和假 Server（`fake-server/folders.ts`，每台设备一块假的磁盘）。最近用过点一下就能加，一层一层点、筛选、新建文件夹、键盘，粘贴路径，换到另一台设备，系统选择器选好和不用了，macOS 在问时等着并自己接着走，手机。 |
| `features/projects/ProjectManagementPage.stories.tsx` | 项目页走应用的路由、数据层和假 Server（`fake-server/project-management.ts`）。电脑上是表格，手机上是列表，按名字、路径找；设置里改名、换文件夹、找不到文件夹时重新选；删除时清单中途变了要再点一次，然后恢复，设备已移除的不能恢复；手机上点一行进项目、设置是单独一页；从旧链接打开已删除项目的 Coordinator，和从那里来恢复。 |
| `pages/DevicePage.stories.tsx` | 2 个。设备页的进程面板走应用的路由、数据层和假 Server（场景 `scenes/device-processes.ts`：一个 Coordinator 和它的三个 Worker，加一条 Issue 会话）。最占 CPU 的 Worker 排在最前并写着命令；手机上命令截成一行、时间还在。 |
| `pages/StoragePage.stories.tsx` | 存储页走应用的路由、数据层和假 Server（`fake-server/storage.ts`，场景 `scenes/storage.ts`：运行 Server 的 Atlas 和子设备 node）。从菜单进来、切设备、展开分类、手机一列看完再打开 Coordinator；第一次计算、正在重新计算、超过 1 小时自动重算、重新计算失败、离线、离线且从没算过、有一类没算出来、还没有会话、第一天、7 天里缺一天。 |
| `pages/ModelsPage.stories.tsx` | 模型页面走应用的路由、数据层和假 Server（场景 `scenes/models.ts`）。桌面从菜单进来，Codex 是 ChatGPT 应用自带的、没有更新按钮，刷新 Claude 出两个新模型，切到离线的设备再切回来，说明还在；更新 Claude Code：确认、更新中离开再回来、完成后列出新模型。手机一页看 Claude 保护暂停、Codex 没登录也没更新成功、Antigravity 检查失败、Pi 没登录。Pi 另有一条：两家供应商各一段、可以收起，没装的设备、没登录的设备各说怎么办，登录后刷新出模型。320 到 640 宽时长的模型名、版本和 effort 都换行、整页不能左右滑动，由 `test/models-page-narrow.test.tsx` 检查。Thread 里别名变了的那一条在 `pages/CoordinatorThread.stories.tsx`。 |
| `pages/WorkReportPage.stories.tsx` | 工作报告页走应用的路由、数据层和假 Server（`fake-server/work-reports.ts`，场景 `scenes/work-report.ts`，数据 `data/work-report-release.json`、`work-report-optimize.json` 取自定稿设计的脱敏记录）。一天的「发布流程」和三天的「Coordinator 机制优化」（核对 150 个 Worker、同时最多 10 个、111/99、230/179、介入和答题的数、三张按天的卡片和「另外 N 个 Task」）；手机竖图；没有提交；提交先读不到、点「再读一次」读到；还没有工作；从标题菜单进来。 |
| `pages/WorkReportPublishPage.stories.tsx` | 准备公开走应用的路由、数据层和假 Server（场景 `scenes/work-report.ts` 的 `publishScene`，一天的记录配上设计稿的公开标题）。四组都有（T26 里有网址、T33 和 T34 请你看一眼、3 条没改写出来、T29 隐藏）：放行、改总标题后预览跟着变、隐藏和恢复，没放出的原文不在预览里；都看过后不再挡导出；手机分两页；正在改写、第一次进来先改写、一条都没成（自己写、再试一次）、提交读不到的提醒；从报告页进来再回去；导出（故事里用一份最小的模板代替真的，列出三个文件、各有下载、回去改标题）；命令行导出三种状态（`publishScene` 的 `done`、`confirmed`、`changed`）：一条都没确认，确认后每条标「已确认」再收回；全部确认过，改一条的字它就要重新确认；确认后新增两条、改了一条，再确认这 3 条。 |
| `features/work-report/publish/Publish.stories.tsx` | 准备公开组件接上导出回调：都看过了，「导出公开版」可以点。 |
| `features/work-report/WorkReport.stories.tsx` | 工作报告组件的公开版（不接 Server）：回放里换成「任务」「AI Agent」、不写 T 编号、没有链接；公开版的封面没有标题。 |
| `pages/CoordinatorModels.stories.tsx` | Coordinator 的配置走应用的路由、数据层和假 Server。项目文件写错时用全局文件，「重新读取」只报项目文件和行号；标题菜单写当前会话的模型、实际 effort、Context、Total 和每秒走的 Last，不知道的照实说，显示生效的配置，中途改的变蓝，重新读取后列出取消的改动；End 之后写最后一条会话，Total 停住；换成 Pi 的模型，菜单里有 Pi 的标志，Worker 那一行和对话里的记录写「Pi · …」 |
| `pages/CoordinatorQuestions.stories.tsx` | 成组提问和答题面板走应用的路由、数据层和假 Server（场景 `scenes/coordinator-questions.ts`：替一个 Worker 问的三题一组加 Router 自己的两题一组；另有 45 轮的长 Thread，早期的题在最新一页之前）。从「等你处理」直达面板，看提问时引的回复不进 Thread；逐题切换、选、写、跳过、改答，在核对页写整组补充，一次提交成一个气泡，组卡写每题结果且不能作答；两组换着答草稿各自留着，条的行和整张组卡打开面板；答题中途取消一题不挡提交，全部取消时说明原因后收起（等待用故事里的假时钟 `panelClock`）；提交失败留在面板上可再试，推送丢了而整组已取消时照实说；回执丢了只重读不重发；在途时换组换回仍是「正在提交」，前一组的晚回执不动后一组的面板和草稿；End 后没有面板和条、组卡点不开，Reopen 后草稿还在；在 Worker 的会话里开同一组，面板在那一栏下部；答过的历史单题从地址和回答气泡回到组卡、不开面板；没读到的段里问的单题；不在任何一块里的提问；答题中途程序取消（用户在 Worker 会话里说了话），面板用中文写原因 autopilot（场景 `scenes/coordinator-deputy.ts`，`playDeputy` 扮演 deputy 看完一组）：在看时不算等你、能先答，定了一题留了两题，「deputy 替你定了 N 题」的列表看过就没了，只改一道，写到一半被定了，没看成，关掉。手动走查从「autopilot · 隔了一夜回来，自己走一遍」进。 |
| `pages/CoordinatorAutopilot.stories.tsx` | 输入框下面的 Autopilot（场景 `scenes/coordinator-autopilot.ts` 的 `autopilotWorld`：早上、有一项留给你的方案、deputy 在看）：拖滑块用真实指针事件（`storybook/drag-slider.ts`），没有能用的模型，没存成，手机弹层，早上的 Thread。时间固定在正午附近。手动走查从「自己走一遍」进。 |
| `pages/AutopilotPage.stories.tsx` | 「autopilot 和工作时段」走应用的路由、数据层和假 Server（`fake-server/autopilot.ts`，时段的计算直接用真的 `day.ts`）：拖分界和档位，手动改过的回到自动，写偏好、没保存就关、同时被改。偏好都是编的，不放用户的原文。 |
| `pages/CoordinatorFlags.stories.tsx` | 报告 Flag 已处理（场景 `scenes/coordinator-flags.ts`：查看器那条线，F13 挡着工作，F15 不挡）。电脑：没发成功留着附言、再点只有一条、报告后左栏和详情变样、「看这条消息」、Coordinator 正在验证、写明还差一步后又能报。手机：卡片和弹出层、从「全局」打开的详情、320 宽。另有单独的详情、卡片和深色。 |
| `pages/CoordinatorSearch.stories.tsx` | 搜索消息走应用的路由、数据层和假 Server（场景 `scenes/coordinator-search.ts`：几天前搭文档站的一段，各种消息各有一条，后面接约两百条别的事，所以要找的话在打开时都没读到）。切到「全部消息」搜一个词，按 Enter 跳到长回复，字标黄并在看得见的地方；Worker 的交回下面浮出原文，Esc 收起，再打开还是刚才的范围、词和那一条，「回到最新」以后是空的；直接谈的话落到那次谈话的一行，能打开会话；折着的长消息展开、提交 Artifact 落到交回、搜到提问的选项时浮出原文；这个范围没有时换到「全部消息」；没有搜成；已 end 的也能搜；手机从标题菜单打开，标签回到结果、× 结束。 |
| `pages/CoordinatorArtifacts.stories.tsx` | Coordinator 的 Artifact 走应用的路由、数据层和假 Server（场景 `scenes/coordinator-artifacts.ts`：两个 Worker、九个 Artifact，含两版 HTML 设计稿、Markdown、截图、diff、zip、同一文件交了三次；版本的几个故事用同一文件里的 `versionsWorld`）。左栏一个文件一条、先显示 6 条和「显示其余 1 个」、一个图标来回换分组、都没有类型时只能选格式、长标题一行；按类型和格式筛（`Filters`，场景 `scenes/coordinator-unopened.ts`）：两样一起选、菜单里的个数、一个都不剩时「显示全部」、280 宽时不折行；版本：换 Worker 和以前分开编号的归在一起、编号按钮切换版本、旧版提示、文字里带版本和不带版本的编号、内容已清理（本机和托管页面都不读文件）、旧版已清理而新版还在、手机上的编号按钮；独立的查看页盖住侧栏右边的页面、「在新窗口打开」开的地址和大小；换文件、打开附带的文件时头部和按钮的位置不动；查看器头部写谁交的，原路径在「文件信息」里，同一回合交的几份各一个标签，点标签和左右键都能换，单独交的没有标签；页面、Markdown（排版）、zip（显示不了、能下载）、diff（着色）、图片各照类型显示，Esc 关掉后焦点回到那一条；Thread 上回复下面两个标签加「还有 1 个」、交的那次调用不成行、文字里的 `A1` 能点而没有这个编号的不是引用；答题面板的整组文件和完整消息入口排在题签上方，在查看器里各是一个标签，给一份写意见，发完就关上，选的那一项还在；没打开过的（同一个场景，十二个文件里五份没看过）：标「没看过」、和别的一起按时间排，在这里或别的窗口打开，标记没了而哪一行都不动，打开旧版不算，Thread 上的文件检查，手机上一样 |
| `pages/CoordinatorReply.stories.tsx` | 回复一条消息（场景 `scenes/coordinator-pointed.ts`：七十条记录，A3 有两版 plan）：桌面的 ↩、换一条、取消、发出后的小框，`@名字` 不能发，发送失败，原消息还没读到时先读再跳，手机点一下消息才出操作，End 之后没有。自己的消息（`ownWordsWorld`）：关于什么都是气泡上面的小框、按钮和时间在下面的右端、排着的只有「取消发送」，回复自己，手机上的操作；「样子」那个没有自动步骤，给截图用。 |
| `pages/CoordinatorReview.stories.tsx` | 请你审阅的文件（场景 `scenes/coordinator-review.ts`：等合入的结果、已完成的结果、结果和方案一起请看、一个无类型文件，三个文件一次请，这三个都处理完后又交了一回合，处理过的历史，很多文件和问题一起）。结果看完点已读，有意见时点 Send。对话框上方、左栏、Thread 的卡片和查看器一起变：方案和无类型文件点 LGTM 只是记下，点「Send」才发出一条消息，查看器关上；三份一起时 LGTM、意见、搁置各一份，Review 里看一遍，一次发走；点完 LGTM 到下一份、连点两下只记一份、先发一部分不关，停在没处理的那一份，全部处理完才关上，还有问题没答也关；当时只请你看了一份的没有标签，从左栏打开，发完就关上；处理完的三份从自己的地址、卡片、左栏点开还是那三个标签，补一条意见，发完就关上，手机上先点 Review；没请你审阅过的，旁边是同一回合交的几份，开着时又交的不进来，八份时左右滚动；有一份改过又单独请你审阅时，从卡片和从左栏点开各有哪几份；End 之后标签还在、没有操作；点「Send」时其中一份刚被撤回，查看器不关；从通知进来的独立页全部处理完回到 Coordinator，新窗口关掉窗口；没发就关掉时的提问；搁置附一句话、不附话、取消搁置；请你看之后又交新版；左栏四种状态和排序；和问题一起等时互相指路；Coordinator 撤回；`/overview` 的卡片跟着变。手机上只列等得最久的一个，其余从底部列出；从通知的地址进来，操作在底部、发送在 Review 里；搁置的小框。侧栏和手机的「待处理」。 |
| `pages/CoordinatorAnnotations.stories.tsx` | 在查看器里对一份 Artifact 写意见（场景 `scenes/coordinator-pointed.ts`）：批注选中、写、改、删，整体意见，发出就关上，一次放不下时留着接着发，关掉再开还在，标签和左栏的提醒，旧版和新版不串，发送失败和 `@名字`，取消发送后放回没发、改了再发，取消晚了一步仍是已发，手机上按钮跟着选区走，End 之后只能看和删。「留给真机手动试」没有自动步骤，长按、拖选区和键盘要在真机上看。 |
| `pages/CoordinatorMarks.stories.tsx` | 在查看器里标注（场景 `scenes/coordinator-marks.ts`：网页、图片、结果页、带图的 Markdown 一起请你看）。网页、图、结果页「现在」的图、Markdown 里的图各标一处，都带截图；一起发出后再打开，编号变蓝、只能看；取消发送后标注和截图放回原处。手机上从「写意见」里开始，底部栏换成提示、高度不变，写到一半按返回只退出标注。「自己走一遍」两个没有自动步骤，给真机试。网页里的选取和截图另由 `apps/web/test/build/page-marks-*.test.ts` 在 Chromium 和 WebKit 里测。 |
| `pages/CoordinatorAcceptancePage.stories.tsx` | 结果页（场景 `scenes/coordinator-acceptance-page.ts`：六页，没有要你看的、有要你看的、显示原文的、有没做到的、返工后有「你上次说」的、内容已清理的）。查看器、对话框上方、左栏、Thread 和 Task 详情一起看：各项的先后，一对图左右摆、上下摆、手机上切换，看大图，对两项各写一条一起发、取消后放回，点 LGTM。托管页面上图经隧道读，没读出来的能再试。 |
| `features/coordinator/CoordinatorWorkPage.stories.tsx` | 桌面三栏（宽屏）：一条已有的工作续一句话。互动在 fixture（`src/storybook/coordinator/work-demo.ts`）：说的话进「排着」，左下角「演示」逐步放出 Router 收下这一批建 Task、开 Worker、Worker 做完回复、Router 汇报；点 Worker 进它的 session（随演示更新），点「Workers」回列表。Router 处理中、有 Worker 在工作时 End（确认里列出在工作的 Worker，之后只读、菜单只剩 Reopen），Reopen 后被截断的一轮接着做。发送失败时原稿留在输入框里，同步抛错后同一稿能再发。「从头开始，自己走一遍」是手动走查的入口，不接 Server |

### 每页最多几个

整组故事在一个页面里一个接一个跑，**多一个故事，每次整组测试就多等半秒**。上限只算跑测试的，带 `!test` 的不算。到了上限就先合并或换掉一个，要提高上限，在提交说明里写为什么。

| 页面（文件名去掉 `.stories.tsx`） | 上限 |
|---|---|
| `CoordinatorPages` | 54 |
| `SetupGuidePage` | 37 |
| `CoordinatorMobile`、`CoordinatorQuestions` | 各 25 |
| `DeckPage`、`CoordinatorMobileFlow` | 各 24 |
| `CoordinatorReview` | 23 |
| `CoordinatorArtifacts` | 22 |
| `CoordinatorRecords` | 16 |
| `Sidebar`、`SidebarAtWork` | 各 14 |
| `CoordinatorRecap`、`WorkReportPublishPage` | 各 12 |
| `Update`、`CoordinatorAnnotations`、`CoordinatorModels`、`CoordinatorOverview` | 各 11 |
| `CoordinatorSearch`、`StoragePage` | 各 9 |
| `CoordinatorIssueDialog`、`ProjectManagementPage` | 各 8 |
| 其他和以后新加的页面 | 各 7 |

上限 20 以上的八页是以前攒下的，只减不加。

**加故事之前先问三句**：

- 只是换了文字、数字、颜色或按钮？写成纯函数测试，不加故事。
- 只是手机和桌面换了视口？排法不同才各留一个，量宽度用 `test/*.test.tsx`。
- 没有 `play`，或只给人看一眼样子？打 `tags: ['!test']`，留在 Storybook 里，不进测试。用 `...别的故事` 展开它的，要自己写回 `tags: []`，否则会不声不响地不跑。

`test/interface-boundary.test.ts` 检查源码的地址引用，`test/coordinator-loading.test.tsx` 在两种宽度核对旧书签、菜单和页面链接。

浏览器测试（*.test.tsx）还覆盖 Issue 表单启动（issue-form-start）、生命周期（lifecycle）、模型配置（preset-picker）、设备还没查完时选模型（model-list-instant）、滚动跟随（follow-end）和批注文本（annotation-text）。Coordinator 工作页的窗口缩窄或变矮后贴底、往上读不被拉回、本人发送不跳（`coordinator-thread-follow`，离底 24 px 内才算在末尾）、页面带用户去组卡、停下的块、较早的回复或 Worker 会话里的回复后，滚动通知还没到就又重画一次，人留在到的地方（`coordinator-late-scroll`，扣住 scroll 事件，到位的那次提交一结束就重画）、Coordinator 工作页在 1440 到 768 宽时重试、换一条会话再试、输入框和 End 确认点得到，Worker 会话里的「交回」「打断」和输入框点得到，「搜索消息」只剩图标时点得开（`coordinator-narrow-desktop`）、有「等你回答」条时在窄和矮的窗口里重试、条、输入框和答题面板的按钮点得到、面板上面还看得见 Thread，键盘选答，Router 停下时快捷键和按钮都不能提交（`coordinator-question-narrow`）、答题面板按最高的一页定高、下沿贴着条、上面的 Thread 能读能滚，从 Worker 栏最大化到中栏再退出，刷新后选的还在，手机答题缩小窗口后仍能看到补充框和核对按钮、跨到桌面再回手机和重挂页面保留原稿，退出登录清掉（`coordinator-answer-panel`）、从首页回到读过的工作页定位到组卡和停下的块，缓存里还没有地址指的那题时读回来再打开面板（`coordinator-question-return`：像 `main.tsx` 那样在根上套 `StrictMode` 挂整个应用，故事套不出两遍 effect）、Coordinator 工作页往前翻和改窗口大小后看着的内容还在原处，包括更早的调用并进同一个工具行（`coordinator-page-scroll`）、手机定位到 Router 回复后项目的 Issue 列表才到或读不到，Issue 卡片不变高、回复不动（`coordinator-issue-card-late-list`，扣住 `listIssueRefs` 的回答再放行）、工作页的 Issue 卡片和 `#编号` 只读轻的列表，新建、改标题、删除之后照常更新（`coordinator-issue-refs`）、Coordinator 两个页面推送连不上时有提示、页面和读的位置、草稿都不动（`coordinator-disconnect`，假时钟走过提示的 2 秒）、连接提示盖在页面上不改布局、最多一条、可收起、结果未确认要点、菜单的连接区和连接页、Workbench 的细线和栏头按钮点得到（`connection-toast`）。

## 故事背后

页面照常调用 `src/app/runtime.ts`；在 Storybook 和故事测试里它被换成 `src/storybook/runtime.ts`（`.storybook/fake-runtime.ts`），接口和推送由内存里的假 Server 回答（`src/storybook/fake-server.ts`，按领域分在 `fake-server/`）。每个故事从自己的数据（`parameters.world`）开始，缓存、`sessionStorage`、记住的布局和外观、plan 内嵌预览记住的尺寸都清空（`.storybook/preview.tsx`）。模块里另存的状态没清，故事就会因为前面跑过哪个故事而走不同的路：新加这类状态时在这里一起清。现成的数据在 `src/storybook/scenes.ts`（会话、Issue、首页、Workbench、plan 的各种情况）和 `fixtures.ts`（`world`、`issue`、`session` 等，只写和默认不同的字段）。

## 打开

- `storybook` 组（`process-compose.yaml`）：`http://localhost:4610` 或 `https://storybook.vibench-dev.localhost`。
- 在 worktree 里或 4610 被占用：`cd apps/web && pnpm storybook -p <空闲端口>`。
- 地址用 `localhost`，不用 `127.0.0.1`：Storybook 10.6 的开发服务器发现主机名不是 `localhost` 就不加载预览。
- 默认是 390×844 的手机视口；故事的 `globals.viewport` 可以换成 `desktop`（1280×800）、`wide`（1440×900）等，列表在 `.storybook/preview.tsx`。工具栏的「主题」是自动、浅色、深色。

## 跑

```bash
cd apps/web
pnpm test:stories                                  # 所有页面的故事，另带 test/ 里几个浏览器测试
STORIES=IssuePage pnpm test:stories                # 只加载、只跑路径里含 IssuePage 的故事文件
STORIES=IssuePage pnpm test:stories -t 'Done '     # 再按导出名筛
pnpm test:stories test/issue-form-start.test.tsx   # test/ 下一个浏览器测试
```

故事和 test/ 下别的浏览器测试同时跑，但各用各的页面（`vitest.config.ts` 里 `stories` 的两个浏览器实例，日志里的前缀是 `stories (chromium)` 和 `browser tests (chromium)`）。别的测试用真鼠标，用完就停在页面里；故事用模拟的鼠标，和它同在一页时，面板正好在真鼠标下面打开就关不上（[笔记](../notes/2026-12-22-quota-panel-flaky.md)）。所以故事的 play 里不用 `vitest/browser` 的真鼠标，新的浏览器测试放进 `test/*.test.tsx` 就会分到另一边。要让两边一前一后跑，在命令前加 `VITEST_MAX_WORKERS=1`，故事在后。

**测试机定向对照**。默认仍由一页跑全部故事。只在测试机的独立副本里，进入 `apps/web` 后可以用下面的命令让三个页面分担同一批故事。一次只运行一条命令。

```bash
VIBENCH_STORY_SHARDS=3 pnpm test:stories test/stories-{1,2,3}.test.tsx -t 'Coordinator/(审阅 Artifact|手机处理|页面)|故事的页面里没有'
VIBENCH_STORY_SHARDS=3 pnpm test:stories test/stories-2.test.tsx  # 只有第 2 页失败时，补跑这页
```

三个入口各有一个 Chromium 实例，共用 Vite。按完整故事文件路径排序，从第一页开始轮流分配，先分配再加载。全人工的文件也占位置，带 `!test` 的故事照旧不执行。加减文件可能改变分组，补跑要用同一份代码。每页的真鼠标检查也受 `-t` 筛选，做对照时保留示例中的最后一项。指定 `STORIES` 或 `VITEST_MAX_WORKERS=1` 时只用原故事入口，省略分组文件名。根目录的远程命令默认不开分组，`test:all` 维持单页。

失败那一刻的截图在 `apps/web/.vitest/attachments/`。每台机器第一次要装无头 Chromium：`pnpm exec playwright install --only-shell chromium`。

## 截图

```bash
ab(){ agent-browser --session <名字> "$@"; }
curl -s http://localhost:4610/index.json        # 每个故事的 id，例如 page-issue--working
ab set viewport 390 844 2
ab open "http://localhost:4610/iframe.html?id=page-issue--working&viewMode=story&globals=theme:dark"
ab screenshot "$OUT/01-issue-working.png"
```

- 直接打开 `iframe.html` 时 Storybook 不替你设视口，宽屏故事先 `ab set viewport 1440 900 2`。
- play 会在打开时自动跑一遍；play 抛异常时 Storybook 照样显示画面，断言过没过以 `pnpm test:stories` 为准，截图只看样子。
- 截图放在 `tmp/<日期>-<任务名>/`，用完 `ab close`。

## 写故事的规矩

- 页面故事写 `parameters.url`（用 `paths`），数据用现成的场景。
- Coordinator 页两边默认收成窄条。要在展开的栏里找东西的故事写 `parameters.rails`（`components` 是左栏，`workers` 是右栏）；浏览器测试用 `src/storybook/rails.ts` 的 `keepOpen`。1440 宽的窗口里两栏不能同时展开。侧栏的行和页面里的按钮可能同名，按区域找。
- play：先 `findBy…` 等主要内容出现，再写 1–3 条 `expect`。
- 不在 `waitFor` 里改 DOM（例如插元素量颜色）：会触发 MutationObserver 死循环，vitest 也不会超时。
- 菜单、弹层、文件查看器打开时从透明淡入：`findBy…` 拿到之后马上 `toBeVisible` 会落在透明度为 0 的第一帧。断言它可见用 `waitFor`（`IssuePage` 故事里的 `shown`）。
- 浏览器测试第一次打开的懒加载部件，在测试文件里直接 import：否则负载高时开发服务器送这个模块比 1 秒的默认等待还慢。
- 读「今天」或日期的故事固定在中午：`parameters: { world: atNoon(场景()) }` 加 `beforeEach: noonClock`（`src/storybook/clock.ts`），否则过了午夜就失败。
- 故事的 `name` 写中文，导出名用英文，导出名决定故事的 id。
