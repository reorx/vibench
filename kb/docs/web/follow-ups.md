---
created: 2026-11-04
updated: 2026-11-24
tags:
  - web
  - verification
  - review
  - follow-ups
  - initial-session
  - artifacts
---

# 初始会话与后续会话

给想知道一个 Issue 的第一条会话怎么开、之后哪些会话接着开（执行、Code Review、验证、合并），以及结果在 Web 上怎么看的人。Server 的规则见 `kb/docs/server-api.md`「接力与 Agent 验证」；开发时对着真实 claude 的验证走查是另一回事，见 `kb/docs/verification.md`。各个名字指什么见 `kb/docs/glossary.md`。

Issue 表单的「Agents」一块从上到下分三组：初始会话、后续会话、运行方式（运行方式见 `kb/docs/web/agent-config.md`「Claude 运行方式」）。

## 初始会话

启动 Issue 时开的第一条会话。三张卡片排成一行，新 Issue 沿用上次新建 Issue 时选的（连同 plan mode、设计 skill 和模型配置，见 `kb/docs/web/agent-config.md`「新 Issue 沿用上次的选择」），还没新建过时选「规划」：

| 卡片 | 卡上的一句 | 做什么 | 首条消息 |
|---|---|---|---|
| 规划 | 先出 plan 再执行 | Agent 先写 plan、不改代码；在审阅页批注、发回，满意了点「执行」另开一条执行会话 | 开 plan mode 时是描述原文，以 plan mode 启动；关了按「规划」提示词生成，描述原样代入 |
| 设计 | 出几版设计稿 | 出几版设计稿，交成产物给你挑，不改项目代码 | 按「设计」提示词生成，描述原样代入；带不带设计 skill 只决定提示词里「页面怎么写」那一句 |
| 默认 | 原样交给 Agent | 不加提示词和配置，由 Agent 自己决定直接开发还是先讨论 | 描述原文 |

- 卡片下面一句说明选中的这种做什么，再下面是「规划会话的配置」（按选中的种类叫）：「模型配置」一行选 Agent，种类自己的开关，「首条消息」一行。首条消息用到提示词时，那一行带去提示词页的链接，在新标签页打开。组标题旁的「提示词页」也在新标签页打开。
- **规划的 plan mode 默认开，可以关**。开关下面写开、关各是什么：开是 Agent 自己的 plan mode，交出 plan 后等你审阅；关了用「规划」提示词，Agent 把 plan 写成文件，由 Reporter 交上来，一样能批注、执行。关着时预览的头部写「按规划提示词生成」。
- **设备上的 Agent 没有 plan mode**（模型目录里它的 `capabilities.planMode` 是 false）时开关关着、不能打开，下面写「这个 Agent 不支持 plan mode，用「规划」提示词。」，照样能启动，发出去的是 plan mode 关。你原来选的值留在表单里，换回有 plan mode 的 Agent 开关回到原样（`planModeSent`）。
- **设计的设计 skill**：用 Claude 时有开关，默认开，下面写「开：这条会话带上 artifact-design、artifact-diagramming，按 skill 写页面。关：按「设计」提示词里写明的页面规范写。」。两种都用「设计」提示词，首条消息一行同样带去提示词页的链接。用 Codex 时没有开关，提醒框写「Codex 没有设计 skill，按「设计」提示词里写明的页面规范写。」
- 换种类时 plan mode 和设计 skill 各自保留值，换回来还是原样。
- 描述下面「发给 Agent 的内容」由 Server 渲染，Web 不自己代入；设计会话的预览头部一律写「按设计提示词生成」，开关设计 skill 或换 Agent 时预览里「页面怎么写」那一句跟着换。
- 启动前按「初始会话」这个名字检查模型，规划开着 plan mode 时才按 plan mode 检查，用不了写「不能启动：初始会话：…」。
- **已启动的 Issue** 初始会话只读：别的卡片变灰，配置写成一行（例如 `Claude Code · claude-opus-5-5 · xhigh · plan mode`），说明「第一条会话已按这里开出，启动后不能再改」。

## 后续会话

一张卡片里四行，从上到下是执行、Code Review、验证、合并，不编号，不分先后。每行是勾选框、名字和一行配置：勾上的写自选的配置，或「跟随提示词页 · 现在的值」；没勾的写不开意味着什么。

| 行 | 勾选 | 没勾时写 |
|---|---|---|
| 执行 | 始终勾上，不能取消，名字旁写「有 plan 时由你开始」 | — |
| Code Review | 自己勾，新 Issue 沿用上次，没有上次时不勾 | 不开。勾上后做完先审查改动，交一份报告 |
| 验证 | 自己勾，新 Issue 沿用上次，没有上次时勾上（勾上就是自动验证，以前的「自动 / 不验证」） | 不验证。开发完成后等你自己看 |
| 合并 | 跟随工作区，名字旁写「跟随工作区」：worktree 的 Issue 勾上，主分支的不勾、整行变灰 | 主分支的 Issue 不用合并 |

- **执行**是用「执行」提示词开一条会话实施 plan（「执行 plan」和新建会话都从它开始），和初始会话用的模型无关。
- 勾上的行点「改」在下面展开选择组件，同时只展开一行，「收起」折起。手机上展开的组件不缩进，从勾选框那一列起占满整行（`FollowUpList.tsx` 里展开部分的容器）。跟随项写「跟随提示词页」，现在实际是什么写在下面的「当前：…」。
- **取值**：执行行是自选 → 提示词页执行的默认 → 内置默认（最新的 Opus · xhigh，模型没有 xhigh 时取它最高的一档）；另外三行是自选 → 提示词页各自的默认 → 执行行实际用的。见 `kb/docs/web/agent-config.md`。
- **检查**：执行行总要查；Code Review、验证勾上才查；合并只在 worktree 的 Issue 上查。用不了时底部写「不能启动：执行：…」这样带行名的原因，折起的行也在行下用提醒框说原因。跟随的行等提示词页的设置读到再查，读不到时写「读不到提示词页的默认配置：跟随的行先不检查，开会话时 Server 会检查」。
- 自动验证不表示每次都开验证会话：这一轮已经验证过时直接显示结论，不重复验证。
- 已启动的 Issue 在设置页改这四行，只影响之后的会话（`kb/docs/web/workbench.md`「草稿、启动和设置」）。合并怎么开、结果怎么算见 `kb/docs/web/devices-and-worktrees.md`「To Merge 与合并」。

## 做完之后

主会话正常回合结束后，Reporter 整理这一回合的事实、总结、结论、证据和产物，Server 按当前设置决定下一步。Web 只显示 Server 的结果，不推断开发是否完成或下一环何时开始。Reporter 进行中，会话行和 Issue 状态写「整理中」。不再有接力申请、登记标记和取消申请按钮。

## 结论和报告

验证结论是「通过 / 不通过 / 待你确认」；未知值原样显示。记录里的 `conclusion` 是 Reporter 整理的简短说明，`confirmItems` 是逐条待确认项。没有报告文件的验证照常显示结论和证据，不等待一个不存在的文件。Code Review 记录也显示它的结论文字，但不套用验证判定的颜色。

会话列表、展开的卡片和会话栏顶部都显示最近一次验证结论。展开卡片的元信息只列一行结论及记录入口，所属回合的报告和证据在回合回报里。自行完成验证的做事会话仍显示「自我验证」；这不是独立提示词或开关。已有报告和旧验证的方案都可打开，历史文件名原样保留。

「待你确认」是一句请求，只标 Issue 正在等的那次验证：引起当前关注的回报（`attention.reportId` 对上主会话的 `report.id`）交上的那次（`lib/submissions.ts` 的 `awaitedVerification`）。其余的 `needs_user` 只是记录（`pastNeedsUser`）：用户已经处理过（确认通过进了 To Merge、回复、返工），有了更新的验证，Issue 已经结束，或者关注没有记 reportId。过期的在会话列表那一行不标，状态列写进程状态；在展开的卡片、会话栏顶部和验证记录里文字不变，标记用灰色（`VerdictTag` 的 `past`）。「通过」「不通过」和不认识的结论当历史看，照旧显示、照旧着色。动态里的「做了验证：待你确认」带着时间，是历史，不改。

## 待你处理

| 情况 | 卡片上有什么 |
|---|---|
| 确认通过 | 结论、报告开头、证据和「确认通过」「返工」；也能继续回复 |
| 验证不通过 | 结论、报告开头、证据和「返工」 |
| 待你确认 | 「还有 N 项要你确认」、逐条待确认项、结论、报告和截图，「确认通过」「返工」；也能继续回复 |
| 开发完成，等你看 | Reporter 的结论、最后回复和结束或继续回复的操作 |
| Reporter 失败 | 「Reporter 没有回报：<原因>」、原回复和「重新回报」 |
| 验证或 Code Review 没有结果 | 请会话继续检查并写下结果，由 Reporter 整理 |

To Merge 里的四种卡片（等你合并、合并没有完成、合并后验证没通过、已合并还有项目要你确认）见 `kb/docs/web/workbench.md`「待你处理：To Merge 的四种卡片」；「返工」打开的弹层见同一文档「返工」。

普通 Issue 摘要没有确认项数量时写「有项目待你确认」，不猜数量。待处理卡片读到这次验证后显示实际数量。重新回报只允许未结束 Issue 的空闲主会话，等待用户、plan mode、Reporter、旧找总结会话和正在整理时禁用；合并会话仅在 To Merge 可用。

## 验证记录和 Code Review 记录

两块在产物区之后、Issue 信息之前。每次一个标签，写「第 N 次」：序号按 Issue 和种类各自从 1 数，与文件的版本无关，页面上不写「版本 N」。默认跟最新，手动选过则保留选中的那次。每次显示结论、提交时间、待确认项、可选报告、证据和提交会话。Reporter 之前的验证有的带验证方案，方案排在报告前，可展开全文。

合并会话解决冲突后重新验证交上的那次，在结论旁标「合并时的验证」，提交会话是那条合并会话；做事会话、验证会话交的没有这个标记。

作废的那次标「未生效」，报告和证据保留；只有 Reporter 之前的验证会作废。验证记录、Code Review 记录和产物区读同一份提交列表（`GET /api/issues/:id/submissions`）：交上验证、Code Review 或产物的动态（还有历史里交验证方案的），会话最近一次结论的变化，`artifact` 推送和重连都让它重读。

## 产物

这一节讲本机页面怎么看产物和别的文件。托管页面不让页面元素直接指向主机，读法不同，见 `kb/docs/web/hosted.md`「文件的预览和下载」。

产物是供用户阅读的直接成果，在 Issue 产物区和交它的那次回报引起的待你处理里一批一批展示，每批是一条产物提交，写着 Agent 给的标题。验证和 Code Review 的报告和证据（截图、日志等）只在验证记录、Code Review 记录和待你处理里显示。它们都是文件，共用文件格子和查看器。

- 每个文件指的是交上时的那一份，读的时候只按文件 id（`GET /api/issues/:issueId/files/:fileId`），从不按路径；产物的文件另写着它是同名产物的第几版。
- 按类型看：
  - 图片（包括 SVG，作为图片显示时不跑脚本）是缩略图，点开放大；
  - 文本、日志和 CSV 点开等宽原样显示，只读开头 1 MB，更长时写明文件多大并给出下载；
  - HTML 在沙箱里打开：脚本照跑，但沙箱不给它和 Vibench 同源的权限，所以碰不到登录和接口。框和「新标签页打开」用 `api.pageUrl`（`…/files/:fileId?view=page`）：页面片段（设计 skill 的格式，没有 `<!doctype>`、`<html>`）由 Server 补上外壳再给，和发布成 Claude Artifact 后一样有 charset、viewport 和基础样式；完整的文档原样显示。「下载」用 `api.fileUrl`，得到交上来的原文件，片段下载后直接打开没有外壳，样式会和查看器里不同。设计稿跟随系统的浅色 / 深色，不跟随 Vibench 里选的主题；
  - PDF 在新标签页打开；
  - 别的类型只能下载。
  - 弹层里左右按钮（「上一个文件」「下一个文件」）和方向键在这一次提交的图片、文本、页面之间换。关上后焦点回到打开它的那一格（或 plan 里的标签、预览框的按钮），页面不跟着滚过去，停在原处。
- **查看器按「文件来源」工作**（`features/files/source.ts`）：Issue 的文件经 `issueSource` 变成来源（地址、读文字、问设备的 key 都和以前一样），`FileDialog` 只是把文件变成来源再调 `SourceDialog`；Coordinator 的 Artifact 和附件用 `coordinatorSource`（存在 Server 上、不问设备、Markdown 排版和 diff 着色只对它开）。正文画什么由 `lib/file-view.ts` 的 `bodyOf` 定。这一处改动对 Issue 唯一看得见的变化：本机页面上读不到的图片从破图变成「读不到这个文件」和「再试一次」。`SourceDialog` 另有几处只给 Coordinator 用：标题旁边（`describe` 的 `beside`）、头部下面的提示（`notice`）和一行（`bar`）、手机上不放「新标签页打开」（`phoneNewTab={false}`）、来源带 `clearedAt` 时显示「已清理」而不读文件。Coordinator 那边的样子见 `kb/docs/coordinator/ui/02-work.md`「看文件：查看器」。
- **查看器占满窗口**（本机和托管页面共用 `FileViewer.tsx` 的 `FileDialog`，外框是 `viewer-place.tsx` 的 `ViewerDialog`；Coordinator 里的不一样，见 [02-work.md](../coordinator/ui/02-work.md#盖住哪里)）：没有边距、边框、圆角和灰底，上下留出安全区。Esc 或 × 关掉，回到点开它的地方。手机上（640px 以下）头部只有一行，文件名占按钮剩下的宽度、末尾截断，文件是某个产物的一版时名字后面写「第 N 版」（各种宽度都显示，不随名字截断），大小、类型和「第 N 个」只留给读屏；上一个文件 / 下一个文件、新标签页打开（Coordinator 的查看器不放）、下载、关闭都是 40px 的图标按钮，名字仍是它们的无障碍名称。托管页面下载中，「取消」是停止图标（不和旁边关闭的 × 混），进度在头部下面单占一行。640px 起文件名下面一行写大小和类型，按钮带文字。
- **超过 1 MB 的文件内容留在设备上**，每次打开先问状态（`…/files/:fileId/state`）：读着是占位；没变照常显示；改过了显示现在的内容并在上方提示；设备离线有「重试」；读不出是故障框和原始错误。缩略图读不出时是图标和名字。存了内容的文件不问设备。
- **删除一批产物**（API 77）：产物区和「全部产物」弹窗里，每批标题行末尾有「⋯」（`「标题」的更多操作`），里面只有「删除这批」；验证、Code Review 记录和回合结束卡片里的那批没有。确认用底部弹层「删除这批产物？」：标题和文件数，会从产物区整个消失的产物（它们只有这一批交过的版本，`lib/artifact-submissions.ts` 的 `batchRemoval` 用缓存里的 item 版本和这批文件的 `artifact` 算），其余产物退回剩下的最新一版，再写「设备上的文件、代码和会话都不动，删除后不能恢复」；拒绝或出错时原因留在弹层里（「没有删除」）。删完这批立刻从产物区、弹窗和回合结束卡片里消失，产物版本照「删除一版」的墓碑处理（`kb/docs/web/data.md`）。已经打开的查看器里，文件读到 404 `not_found` 时写「这个文件已经删除」，不是故障框（`lib/files.ts` 的 `fileDeleted`）。

## 时间线和动态上的说法

- 开始验证、开始 Code Review，动态写「系统 开始了验证」「系统 开始了 Code Review」。
- 交上结论的动态写明第几次验证。Reporter 之前的申请验证、交验证方案的动态照常显示。
- 回报里交了产物，动态写「Agent 交了产物「标题」（N 个文件）」；时间线不另加条目。删掉一批写「你 删除了一批产物「标题」（N 个文件）」，删掉 plan 的一版写「你 删除了 plan 的 Vn」。
- 接力会话的第一条消息是 Server 按提示词生成的，时间线和回合卡上写「按验证提示词生成的消息」「按 Code Review 提示词生成的消息」。设计会话、执行 plan 的会话、关了 plan mode 的初始规划会话同样写「按设计提示词生成的消息」「按执行提示词生成的消息」「按规划提示词生成的消息」。这些消息怎么拼、标什么来源，见 `kb/docs/agent-messages.md`。
- 改 Issue 的动态里，初始会话的种类和设计 skill 两项写作「初始会话」「设计 skill」。

## 代码在哪

- 表单：「Agents」一块 `apps/web/src/features/issue/SessionAgents.tsx`，三组各在 `InitialSession.tsx`、`FollowUpList.tsx` 和 `SessionAgents.tsx` 的运行方式，共用的标题、链接和说明在 `agents-parts.tsx`。
- 说法、默认和请求体：初始会话 `apps/web/src/lib/initial-session.ts`，后续会话 `apps/web/src/lib/follow-ups.ts`（行名、内置默认、取值、要检查哪些行）。
- 结论、报告和记录：`apps/web/src/features/submissions/`（`SessionVerification.tsx`、`SessionReview.tsx`、`SubmissionSection.tsx`、`verdict.tsx`），说法在 `apps/web/src/lib/submissions.ts`；待你处理的卡片在 `apps/web/src/features/workbench/PendingAction.tsx`；重读的时机在 `apps/web/src/lib/sync.ts`。
- 文件和产物：格子和查看器 `apps/web/src/features/files/FileViewer.tsx`，文件的类型、大小的说法在 `apps/web/src/lib/files.ts`；产物区、全部产物弹窗 `apps/web/src/features/artifacts/`，分组的规则 `apps/web/src/lib/artifact-submissions.ts`。
- 规格：`kb/plans/2026-11-09-session-kinds/initial-and-follow-up-sessions.md`、`kb/plans/2026-10-23-session-naming-and-acceptance/agent-acceptance.md`、`kb/plans/2026-10-26-follow-up-sessions.md`；表单的设计稿 `kb/plans/2026-11-09-session-kinds/mockups/agents-section.dc.html`（B2）。Server 一侧见 `kb/docs/server-api.md`「接力与 Agent 验证」「提交」。
