# Landing page 设计

这个目录放 `vibench.dev` 的网页：landing page 和它的设计过程，以及同站的文档、博客 `/blog` 和调查页 `/survey`。方向已定，完整页面在 `site/`，2026-12-17 起已在 `https://vibench.dev/` 公开，发过哪几版见下面「发布记录」。落地页的方案见 `kb/plans/2026-12-17-landing-page.md`，调查页和整站发布见 `kb/plans/2026-12-17-survey-page.md`。落地页只讲 Coordinator（含 Deck 和手机端），不提 Signal Box 和 Workbench。

## 要求

- 继承应用的 UI 风格和设计标准（`apps/web/DESIGN.md`，「信号楼」）。
- 把核心功能和使用方式做成可交互的：访客看到、操作到真正的产品界面，得到接近用过 demo 的体验。
- 首页让人感受产品，不是读文档：术语和概念（信号灯、分类……）不过度解释，也不开专门的区域讲。
- 不做「直接上手」的方向（页面几乎就是产品本身，比如满宽的 Workbench 沙盒）。
- 只做中文。文案由 neon 定稿，设计只写初稿：全部文字在 `site/copy.toml`，每条写明想传达什么。首屏定稿文案、精选备选与淘汰理由见 `kb/docs/landing-copy.md`，改首屏或对外文案前先读。
- 每次更新首页文案，都要对照 `site/copy.toml` 检查仓库根目录的 `README.md` 是否需要同步更新。
- 界面文字写 Coordinator 和 Worker，不写 Router。

## 现状

| 轮次 | 日期 | 产出 | 结论 |
|---|---|---|---|
| 第一轮 | 2026-11-15 | 三个整页粗稿，本地 HTML：A 口袋里的信号楼、B 登记簿、C 直接上手 | 2026-11-17 review 完：A 的首屏手机、审阅 plan、排队、连接、安装五段和 B 的验证一段改好存为素材，其余不用，原稿不再引用 |
| 第二轮 | 2026-11-16 | 三个整页粗稿（Design 画布，原稿不在仓库里）：A 一条推送、B 两端、C 一个 Issue 走完全程 | 三个整页都不满意；C 的交互留作素材，见 `materials/issue-walkthrough/` |
| 第三轮 | 2026-12-10 | 以 Coordinator 为中心的三个整页粗稿（原稿不在仓库里）：A 一句话开工、B 离开一小时、C 一张台面。配色和部件取自 Deck 信号楼主题（`kb/docs/coordinator/design/deck-signal/`） | 2026-12-10 review 完：A 的首屏、Tasks 和 Workers、换 session 三段，B 的手机，C 的 Router 分给 Worker 存为素材（A 的三段改过，见各自的 README），其余不用 |
| 第四轮 | 2026-12-17 | 三个整页粗稿，`round-4/pages/`，直接用浏览器打开：A 一天一条线、B 拨杆台、C 线路图。按现在的产品重画，没有用旧素材 | 2026-12-17 用户选 A，B、C 不用 |
| 完整页面 | 2026-12-17 | `site/index.html`，在 A 上改：轨道分成并排两条、手机旁边加同一时刻的 Mac、夜里加单独记着的进展和决定 | 文案已由 neon 定稿，2026-12-17 上线；之后的改动照常在 `site/` 里做，重新发布才会到线上 |

### 已经定的

- 方向是「一天一条线」。外壳用信号楼配色，里面的产品演示用产品现在的黑白灰。首屏标题 56 px、段落标题 34 px。
- 放在 `vibench.dev` 根域名，文档站同站（`/docs`），源码在 GitHub。
- 安装命令 `curl -fsSL https://vibench.dev/install.sh | sh`，升级用 `~/.vibench/bin/vibench upgrade`，稳定版放 GitHub Releases，从 1.0.0 开始（`kb/plans/2026-12-17-distribution/index.md`）。
- 首页链接到 `/survey`，不收邮箱。1.1.1 已开放官方中转准入码申请。只有符合条件的新版申请可以自动发码，旧申请保留人工核对。线上状态以发布记录为准。

### 还没定的事

- 前提写的是三家 Agent 登录任意一家，发布前要核对多 Agent 主会话有没有赶上。
- 首屏重做（T83，2026-12-18）：标题（D55）、副标题（Q172）、网页标题（Q174）和按钮下的一行事实都已放上，画面用代码版（D57），默认俯瞰、迎面只经 `?fleet=front`（D58），手机上的副标题把三家名字换成「各家 agents」（D59），2026-12-18 第六次发布上线（有框）。之后定为去框（D60）：海铺满页面宽、下沿化进页面底色，演示段入口文案和动态日期（D61）也已放上，两样 2026-12-18 一起第七次发布上线。

## 文档站

源文件在 `docs/`，运行 `uv run landing-design/docs/build.py` 生成并提交 `docs/html/`。文案交 neon 定稿。下一版预备稿必须标明版本差异，发布前按 [docs/README.md](docs/README.md) 核对启用条件并更新版本和时态。

## 博客

写博客、改稿或画配图前先读 [写作与文案规范](blog/FORMAT.md)。收到审稿意见后，把能用于下一篇的偏好更新到同一份规范。

`vibench.dev/blog`，源文件在 `blog/`。写文章、预览草稿和生成页面见 [blog/README.md](blog/README.md)，方案见 `kb/plans/2026-12-22-blog-section.md`。2026-12-26 上线，经过见 `kb/plans/2026-12-24-blog-launch.md`。

- **没批准公开的文章不进 `blog/posts/`**：这个目录会随公开快照发到 GitHub。草稿放在 `tmp/`，用 `--post` 预览。
- **发官网的提交要含博客上线的那个提交** `40a439fa7`：不含的（比如从 1.6.1 或更早分出来的急修分支）发出去，博客会从官网消失，改过 Worker 代码或问卷的还会被拒绝。

## 调查页和发布

- **调查页**（`vibench.dev/survey`）单独放在 `survey/`。新版表单、同意说明与邮件模板以 `survey/form.json` 为准。
- **获取准入码**随问卷 v8 和中转一起发布。中转最多 300 台，满额暂停新申请。切换前后按[发布说明](publish/README.md)「获取准入码与容量」核对历史排位和通知。
- **整个 `vibench.dev` 由一个 Cloudflare Worker 发布**。首页、文档、博客和调查页一起拼站，提交、重发和投递等服务见 [发布说明](publish/README.md)。
- **只公开 `site/index.html`**，`review.html` 和 `copy.md` 是内部用的，不发布。
- 调查页会用到落地页的几样东西，改之前先看它会不会坏：`site/src/kit.css` 的外壳样式、`site/build.py` 的 `fonts_css()` 和 `strip_css()`、安装一段的锚点 `/#install`。

### 发布记录

**1.8.0 发布完以前**：master 上有还没上线的问卷和 Worker 改动（T308），别从 master 用 `site-deploy.yml` 的 `action=all` 发博客或文档。要单发，从线上页面的提交开分支，见[发布说明](publish/README.md)。1.8.0 发完删掉这一段。

`site/` 里提交了不等于上线，线上是最近一次发布时的样子。发布由私有仓库的 `site-deploy.yml` 做，见 [发布说明](publish/README.md)「自动发布」：Worker 代码合入 master 并推送后自动发，页面随稳定版发，也可以手动触发。手动发布和回滚都会改公开页面，先征得用户同意。线上来自哪个提交写在 Worker 版本的说明里，自动发布的不用在这里加行，只有手工发布的才加。

查 2026-12-17 至 22 日的版本、差异和回退点见[手工发布记录](../kb/docs/landing-releases.md)。新手工发布在此按日期、提交、Worker 版本和说明登记。

- **看线上是哪个提交**：`curl -s https://vibench.dev/` 的内容和那个提交里的 `site/index.html` 逐字节相同。刚发完的几秒内首页可能还回旧版，隔一会儿再查；对不上时也先看下载的大小全不全，页面有三百多 KB，超时会只拿到一部分。
- **回滚**：`cf workers versions list --worker vibench-site` 按上表的开头几位找到完整的版本 ID，再运行 `cf workers deployments create --worker vibench-site --strategy percentage --versions '[{"version_id":"<完整 ID>","percentage":100}]'`，先加 `--dry-run` 看一遍。命令照 `cf` 的帮助写，还没有实际回滚过。回滚只换页面和 Worker 代码，不动 D1 里的答卷；两版之间删过或改过 D1 绑定时 Cloudflare 会拒绝回滚。
- `cf` 说没有登录时，先看会话里有没有设 `XDG_CONFIG_HOME`，缺了它会找不到已有的登录。

## 目录

- `site/`：完整页面。`index.html`、`review.html`（每段标出编号和意图）、`copy.md`（文案清单）都是生成的，不要直接改。
  - 改文字或链接：改 `copy.toml`。改页面：改 `src/`。然后运行 `python3 landing-design/site/build.py`，三个文件一起提交。
  - 产品演示的样式和图标在生成时读 `apps/web`，产品改了样式重跑一次就跟上，改了结构要手工改 `src/kit.js`。
  - **动手改之前先读 `site/README.md`**：每一站由哪段代码画、改哪里会牵动别处、和产品还不一样的地方。改了结构或消掉一处差异，同一个提交里更新它。
- **改完给用户核对**：自己截一两张图确认能用就行，不铺开做浏览器测试，细节由用户核对。然后运行 `python3 landing-design/site/preview.py start --at <改动处的 CSS 选择器>`。它起一个本地服务，在浏览器里打开一台 390 像素宽的手机，停在改动的地方。把它打印的两个地址和「看哪里、怎么操作」一起告诉用户，不要只给截图。服务开到用户说看完，再运行 `preview.py stop`。这一步不发布，发布见上面「发布记录」。
- `og/`：分享图（OpenGraph）的四个候选和生成脚本。用户选了 B（迎面的船队），`render.py b` 同时写出 `site/og.png`，首页 head 的 `og:image`、`twitter:image` 指向 `https://vibench.dev/og.png`，拼站时 `publish/assemble.py` 把它放到站点根目录。首屏的船队、标题改了要重画，见 `og/README.md`。
- `round-4/pages/`：第四轮三个粗稿的成品，只留作记录，源文件已经改成 `site/`。
- `materials/` 主要是前三轮的素材，画的是当时的产品，**只当参考，不能直接拼进页面**。`real-day/` 例外，是第四轮存的真实数据。
- `materials/<素材名>/`：一个素材一个目录，带 `README.md` 说明它是什么、从哪一轮来、改了什么、有什么简化。
- 第一轮的素材是 `index.html`，直接用浏览器打开，共用 `materials/shared/` 的令牌（`base.css`）、外壳和脚本。第二轮的是 Design 画布的组件格式，离开画布不能直接打开。第三轮的也是 `index.html`，共用 `materials/coordinator-kit/`（配色取自 Deck 信号楼主题，和 `shared/` 不是同一份）。

| 素材 | 来源 | 是什么 |
|---|---|---|
| `materials/phone-walkthrough/` | 第一轮 A 首屏 | 旁白卡加一部可操作的手机：推送 → 回答提问 → Agent 工作 → 确认通过 → 回到首页 |
| `materials/plan-review/` | 第一轮 A | 可划词批注的 plan，内容是对审阅 plan 这个功能的介绍，带一条已有的批注 |
| `materials/parallel-work/` | 第一轮 A，改 | 「几件事同时推进」：左边主分支排队，右边几个 worktree 并行工作 |
| `materials/verification/` | 第一轮 B，按实现重做 | 验证会话交上结论、报告和证据（可点开查看），确认通过后 Merge 到 Done |
| `materials/connection/` | 第一轮 A | Mac、中转、手机三框，点一下看每一段看到明文还是密文 |
| `materials/install/` | 第一轮 A | 安装三步，带复制按钮 |
| `materials/issue-walkthrough/` | 第二轮 C | 一个 Issue 从新建到合并的可操作登记簿 |
| `materials/coordinator-start/` | 第三轮 A 首屏，重做动画 | 工作页三栏：一句话发出去，Router 开 Worker、建 Task、问 Q1，答完两块并行 |
| `materials/tasks-workers/` | 第三轮 A，按设计改 | 左栏 Tasks 和 Workers 栏对照：交给了谁、手上的 Task，点名字进 session 看回复和 git 的事实 |
| `materials/router-new-session/` | 第三轮 A，改文案 | 长线大任务的上下文管理：context 涨到 78%，换一条 session 从简报接上 |
| `materials/phone-push-answer/` | 第三轮 B | 锁屏推送 → 在手机上答 Q2 → Worker 接着做 |
| `materials/router-tree/` | 第三轮 C | 用户的话、Router 和四个 Worker 连成的图，点一个看它交回来的话 |
| `materials/real-day/` | 第四轮 08:41 的另一个方案 | Vibench 自己 2026-12-17 真实一天的时间线，数据和画法分开，给以后做别的东西的人参考。草稿，没筛完，不上页面、不公开 |
| `materials/carrier-fleet/` | 2026-12-18 首屏改版的静态候选 | 四张航母编队图。首屏用了代码版（D57），这四张没有用，只留作参考 |


## 可参考的页面

- http://heydeer.ai/
- T3 Code 桌面版的首次启动页：一页做完设置：左列是分区名，右列是 Agents（Claude、Codex 显示 Ready）、Projects（从 Claude Code、Codex 的历史导入项目）、Phone（扫码装 App、登录同一账号），右下角一个主按钮。可以参考它的安装、连接手机一类内容怎么排。
