# 落地页是怎么搭的

给接着改 `site/` 的人：每一块演示由哪段代码画、改哪里会牵动别处、哪些地方和产品还不一样。方向和要求见 `../AGENTS.md`。

## 哪些是源文件，哪些会被覆盖

| 文件 | 说明 |
|---|---|
| `index.html`、`review.html`、`copy.md` | **生成的，手改会被下一次 `build.py` 覆盖** |
| `og.png` | 分享图（1200×630），由 `../og/render.py b` 生成，不要手改。head 里的 `og:image`、`twitter:image` 写在 `src/index.html`，替代文字是 `copy.toml` 的 `meta.image_alt`。拼站时放到站点根目录 |
| `copy.toml` | 全部文案，每条带意图。`[facts]` 是链接和安装命令，不写当前版本号 |
| `src/index.html` | 页面骨架。`copy="编号"` 填文案，`[[名字]]` 填 `facts` 和生成的内容 |
| `src/kit.js` | 演示的故事和产品部件，全部挂在 `K` 上，只拼 DOM |
| `src/page.js` | 把部件装进页面、记访客的回答、画轨道 |
| `src/kit.css` | 页面外壳（信号楼配色）和把产品样式装进来要的几条。**调查页也用它** |
| `src/page.css` | 这一页各站的排版 |
| `src/hero.css`、`src/hero.js` | 首屏：标题、按钮和 canvas 画的航母编队，见下面「首屏的航母编队」 |
| `src/dusk.svg` | 17:40 的画，`build.py` 直接嵌进页面。太阳、时钟和进度线由 `page.js` 的 `leave()` 跟着滚动改 |
| `src/review.css`、`src/review.js` | 只进校对页 |

产品演示用的是工作树里 `apps/web` 的样式。`build.py` 按 `PRODUCT_CSS` 里的顺序拼接 Coordinator 和 Deck 的样式，把 `working-ring.css` 嵌到原来导入它的位置，再从 `src/index.css` 取 `--crd-font` 和 `--crd-mono`。单页没有 Tailwind 主题和 Radix 定位脚本，共享控件沿用演示区的颜色，弹层以视口为可用范围。要调整演示里的外观，在 `kit.css` 或 `page.css` 里覆盖。

写文件前，脚本会检查首页和校对页。还有 `@import`，或 `var()` 引用的变量没有定义也没有备用值时，生成会停下并列出缺项。遇到这种情况，先检查产品样式是否拆了文件，在 `product_css()` 里补上对应的来源。检查按变量名匹配，也认页面脚本里用 `setProperty` 设置的变量。它不判断选择器的作用范围，重新生成后还要对照演示截图。

**未提交的产品改动也会一起进入页面。** 生成前先看 `git status apps/web/src/index.css apps/web/src/features`，提交前检查 `index.html` 的差异，确认没有夹带无关的样式。

## 故事和访客的回答

- `STORY`（`kit.js`）是整页共用的一件活：要说的话、四个 Worker、四个 Task、三道题。
- 访客的回答只有一份，是 `page.js` 里的 `A = { q1, q2, q3 }`，没答的按建议算（`big`、`yes`、`fill`）。答完调用 `settle()`，把后面每一站重画一遍。新加的一站要跟着回答变，就在 `settle()` 里加一行。
- `K.at(n, A)` 是纯函数，返回故事第 n 步时工作页的样子（0–8，含义写在函数上面）。09:13 依次播 0→4；18:52 的 Mac 用 6 和 7；夜里那一栏用 8。5 给 11:38 交完答案后的记录用。
- 产品界面上的日期（09:13 的 A1-1 查看器、08:30 的 Recap、18:52 的锁屏）由 `K.md()` 按访客浏览器的今天算（D61）：第一天是今天、第二天是明天，不带星期几。外层时间栏只写「第一天」「第二天」，在 `copy.toml`。口径见 `kb/docs/landing-copy.md`「演示日期口径」。
- `K.sync(box, items)` 按 key 更新一列：没变的不动，新的淡入。往 Thread 里加行时给稳定的 key，否则整列重新淡入。

## 每一站

| 站 | 容器 | 部件 | 对应的产品代码（`apps/web/src/`） |
|---|---|---|---|
| 首屏的航母编队 | `#fleet` | `hero.js` 自己画，不用产品部件 | 没有，是插画 |
| 首屏「各家 Agent」 | `#agents`、`#agents-note` | 桌面和手机共用 `hero.lead`。`build.py` 把 `{agents}` 换成带星号的按钮，悬停显示原生帮助光标。`page.js` 在点按时切换段末脚注，点外面或按 Esc 收起。`hero.css` 保留脚注行高，避免按钮移动 | 没有 |
| 首屏「开始使用」 | `#begin-steps` | `page.js` 把 `#install` 的前提和三步复制一份，点按钮就地展开、再点收起，不滚动。内容只改页尾那一份 | 没有 |
| 09:12 | `#say` | `K.startTools` | `features/deck/StartComposer.tsx` |
| 09:13 | `#work` | `K.Work`，滚到 40% 可见时自动播一次；`K.viewer` 打开 A1-1，`K.tips` 是整页共用的编号悬停卡 | `features/coordinator/ThreadColumn.tsx`、`WorkersColumn.tsx` |
| 11:38 | `#answer`、`#preview` | `K.answer`；旁边的设计稿是 `K.site` | `features/coordinator/AnswerPanel.tsx` |
| 14:20 | `#ways`，里面是 `#mention`、`#session` | `K.ways` 让两扇窗轮流到前面，`K.mention` 演 @ 直通，`K.session` 是 Worker 会话 | `ThreadColumn.tsx`、`WorkersColumn.tsx`、`lib/coordinator-mention.ts`、`lib/coordinator-talk.ts` |
| 17:40 | `#dusk` | `dusk.svg` | 没有，是插画 |
| 18:52 | `#phone`、`#mac` | `K.phone`、`K.Work`（深色） | `features/coordinator/mobile.css`、`ThreadColumn.tsx` |
| 夜里 | `.log`（静态）、`#kept` | `K.Work` 只要左栏（深色） | `features/coordinator/LeftColumn.tsx` |
| 08:30 | `#recap` | `K.recapPage`、`K.recap` | `RecapStart.tsx`、`RecapCard.tsx`、`lib/coordinator-recap.ts` |
| 08:41 | `#day` | `K.day`，数据在 `DAY`，滚到了从头扫一遍 | 没有，产品里没有这张图 |
| Deck | `#deck` | `K.deck`，自己记状态，不跟访客的回答 | `features/deck/*.tsx` |

要照产品画新的一块时，先在 Storybook 的 `CoordinatorWorkPage.stories.tsx` 里看实物。Artifact 打开后的界面是 `CoordinatorFileViewer.tsx`，`@名字` 直接跟 Worker 说话的输入是 `ThreadColumn.tsx` 加 `lib/coordinator-mention.ts`。

### 首屏的航母编队

- 首屏没有框（D60）：标题和按钮直接放在页面底色上，和其他段落左边对齐；下面 `.fleet` 是海，铺满页面宽（`hero.css` 里的负边距，`.hero` 用 `overflow-x: clip` 挡住横向滚动）。canvas 比 `.fleet` 往上伸 `--up`（给桅杆和连线）、往下伸 `--out`（给开出海的航母和它的影子），两个值写在 `hero.css`，`hero.js` 读它们。
- 航母是 Coordinator，护卫舰是 Agent。灯照产品的意思：蓝在干活、黄在等你、绿做完了；名牌（`.ftag`）是 HTML，跟着桅顶的灯走，贴边时收进画面里、小竖线斜过去指着灯。三家名牌宽窄都要全部看得见（D58）。名牌上的产品名写在 `hero.js` 的 `NAMES`，改动时一起核对 `copy.toml` 的脚注 `hero.agents.note`。
- 编队在 `FLEET`，镜头在 `SHOTS`（宽、窄两套，`.fleet` 窄于 700 px 用窄的）。每套的 `labels` 写三家名牌挂在第几艘船上（`FLEET` 的下标），改了镜头或编队要在 1440、768、390、360 宽下看一遍三块名牌和 Coordinator 不叠、不出边。镜头按 `.wrap`（文字区）的宽度取景，`.fleet` 比它宽出来的两边只是多露出一点海，名牌落点不受屏宽影响。海和别的船裁到 `.fleet` 的下沿，海的最下面一段由 `fadeSea()` 化进页面底色；只有航母不裁，从海里开出来，影子用 `destination-over` 垫在海下面，海化开的地方跟着显出来。页面往下滚，船队再往前冲一点（`push`），冲多远要和首屏下面的留白一起看，别压到「演示」的标题。
- 只在看得见首屏时画，每秒 30 帧；减少动态时只画到位的一帧。
- 标题后半句「打造一支自主工作团队」在手机上要放在一行里，所以窄于 560 px 时标题字号跟着屏宽走（`hero.css`），改了 `.wrap` 的左右留白要一起看那条公式。
- 默认俯瞰（`SHOTS.top`，D58）。网址带 `?fleet=front` 换成迎面，页面上没有入口，只给作者对比用。
- 本机预览（127.0.0.1）上有 `window.__hero`：`SHOTS` 可以在控制台改镜头，`restart()` 重播进场，`lamps()`、`tags()` 给出桅灯和名牌在 `.fleet` 里的坐标，用来量名牌有没有叠、有没有出边。线上没有它。

### 08:30 的弹框和卡片

- `STARTS` 是两个能选的起点。只有手动发给 Coordinator 的话算起点，答题和直接跟 Worker 说的话不算，产品也这么算。间隔（「14 小时 50 分」）是手写的，改了时刻要一起改。
- `K.recap(A, key)` 返回卡片的 HTML。分区的次序照产品：等你处理、你该知道的、完成了、你定下的。
- `K.recapPage` 管输入栏、弹框和发出。窄于 768 px 时换成手机版：`hand()` 代替 `desk()`，弹框装进 `.rc-layer` 贴底。窗口宽度变了会自己换。
- 同一格里叠了两层 `.th`：`.ghost` 是看不见的整张卡片，先把高度占住；`.now` 是看得见的。发出之前 `.now` 显示 `before()` 拼的夜里记录，贴底对齐。改卡片或记录的高度时两层一起看。
- `play()` 在提示语露出 90% 后自动演一遍，访客动过手（`run` 不为 0）或已经发出过（`sent`）就不演。「重新播放」调 `play(true)`，从点 Recap 之前重来。
- 卡片里的出处点了走 `page.js` 的 `goSource()`：时刻在 `.log` 里按 `<time>` 的文字找，T 和 D 在 `#kept` 里按编号找，A4-1 是 `#log-report`。**改夜里的时刻，或者去掉哪个编号，这里会找不到元素而报错。**

### 14:20 的两扇窗

- 没人动手时两扇窗一直轮流。访客点了、按了键，自动演示就停，不会替他接着发。
- 答题的结果变了，`settle()` 调 `ways.reset()` 从头来；没变就不重画，访客说过的话还在。

### 08:41 的时间线

- 时刻和提交号写在 `DAY`，和前面每一站、`before()` 里夜里的记录是同一套。改一处要两处一起改。
- 访客的回答会改四次提交的标题，编号是 `final.c.*`。
- 画在页面的纸面上，不装进 `.win`，免得让人以为产品里有这张图。图角上注明是演示数据，不能去掉。
- 真实的一天存在 `../materials/real-day/`，仓库公开后再考虑放上来。

### 轨道

只有一条线，从 09:12 的灯走到底，滚到哪亮到哪。`measure()` 按各站 `.lamp` 的位置画线，各站高度变了会自己重量；改站的 `data-stop` 名字要同时改 `page.js` 里用到它的地方。11:38 没答题时灯一直是黄的，线照常往下走。没走到的灰线在 `.sky` 两段里底色够亮处会调深，底色暗处还是原来的灰；从哪里深到哪里写在两段的 `data-shade` 上（`src/index.html`），**改 `.dusk`、`.dawn` 的渐变色标要一起改它**，否则深线落在深底上会看不见。线的颜色改 `page.css` 里 `.rails stop` 两条。桌面上时间列的宽度（64 px）和 `.sky .wrap` 的列要一起改，`--rail` 是线离内容左沿的距离。

手机宽度下线单独占左边 30 像素（`--rail`、`--text`），**窗口和文字都不要伸进去**，否则线会被压断。

## 改之前要知道的

- **同一条文案用在几处。** `demo.say` 同时是 09:12 的输入、Thread 的第一条消息、Recap 的第二个起点；`night.1`、`night.4`、`night.4x`、`night.5` 和 `demo.sum`、`demo.next` 也出现在 08:30 卡片之前的记录里。改之前在 `kit.js` 里搜一下编号。Deck 列表里的文字写在 `DECK` 里，不在 `copy.toml`。
- **`build.py` 直接取了几条文案**：`slots()` 要 `demo.q1.big`、`install.contact`、`install.copied.link`、`hero.agents`，删掉或改名会生成失败。由脚本拼出编号的文案要登记在 `DYNAMIC`，否则会报「没有用到」。
- **点「复制」后的 Discord 提示有两份**：`#install` 第 1 步命令下面的 `.copied`，和首屏「开始使用」照它复制的那份。`kit.js` 的复制按钮只显示同一个 `li` 里的那份，复制失败也显示，不自动收起。文案是 `install.copied`，里面的 `{discord}` 由 `slots()` 拼成链接。所有 Discord 入口都写 `https://vibench.dev/discord`，换邀请只改 `../publish/_redirects`。
- **`T('编号')` 取不到就抛错**，后面的脚本全部不执行，而 `build.py` 不检查这一点。改完要在浏览器里打开看。
- `copy="编号"` 必须是标签的最后一个属性，标签里面留空。
- 图标由 `build.py` 按字面搜 `K.lu('名字'` 和 `data-lu="名字"` 收集，名字不能用变量拼。`K.ic('名字')` 用的是产品 CSS 里的图标。
- `.win` 会裁掉伸出去的东西。产品的浮层挂在 `body` 上，这里没有，要伸到窗口外面的说明、连线和悬停卡片得放在 `.win` 外面。
- `.win .crd .head` 关了鼠标事件，窗口顶栏里放按钮要单独打开。
- `.crd` 是尺寸容器，高度不跟内容走。要跟内容走，照 `.recap-box > .crd` 把 `container-type` 改成 `inline-size`。
- 深色是在 `.crd` 的外层元素上设 `data-theme="dark"`（`K.Work` 传 `dark: true`，`K.phone` 一直是深色）。
- 09:13 和 Deck 显示几栏只在打开页面时按 900 px 判断一次，拖窗口不会换，要刷新。

## 演示里的滚动区不能截住整页

产品样式给滚动区写了 `overscroll-behavior: contain`，鼠标停在上面时整页滚不动，没有内容可滚的也一样。`kit.css` 用一条规则统一放开：`.lp .crd, .lp .crd * { overscroll-behavior: auto !important }`，滚到底以后整页接着走。新加的演示只要在 `.crd` 里就生效；在 `.crd` 外面自己写滚动区时，不要写 `contain`，也不要拦滚轮事件。

## 和产品不一样的地方

2026-12-17 对着产品代码查的，还没改的有这些。

| 哪里 | 页面上 | 产品 |
|---|---|---|
| 08:30 弹框里「都不是？」的输入框 | 只是摆着，不能打字。**用户定的，不补** | 能写起点 |
| 18:52 手机的输入框 | 占位字「说要做的事…」。**用户定的，不改** | 「对 Coordinator 说…」 |
| 各处 Coordinator 的输入框 | 只读，Recap 和添加附件除 08:30 外都按不动 | 能用 |
| Thread 里的文件 | 只有 09:13 的 A1-1 点得开，别的点了没反应 | 点了打开文件 |
| 11:38 的答题面板 | 没答完不能提交；底栏写「选了不会发出去，最后一起交」 | 可以少答就提交；每题有「写一段话」「跳过这题」 |
| Deck 的「选项」和 Project 选择 | 按不动 | 能用 |

## 每次改完看什么

截一两张图确认能用就交给用户，桌面和手机宽度各看一眼改动的地方。**不要铺开做浏览器测试**，细节由用户在浏览器里核对（用户 2026-12-17 定的，为了缩短开发周期）。然后按 `../AGENTS.md`「改完给用户核对」把本地版开给用户。
