---
created: 2026-11-04
updated: 2026-12-29
tags:
  - web
  - agents
  - presets
  - claude-runtime
---

# 会话用哪个 Agent：选择、默认与显示

会话配置包含 Agent、模型、effort 和 Claude 的 Provider。会话创建时存一份快照，重试和恢复沿用这份配置。取值顺序和预检见 [Server API](../server-api.md#agentmodel-与-effort)。

Claude 可选「Claude 订阅」和「Claude API」。账号的 API Key 在 Agents 页配置或测试。设备目录分别显示订阅和 API 的可用状态。最近使用的配置选了 API 时，缺 Key 仍会保留该选择并允许保存草稿，启动前要补齐 Key。设备连接需要满足凭证传送条件。Issue 会话配置和 Coordinator 的 Worker 头部显示启动时选的 Provider。只有实际认证来源与配置不一致时才写出来源并告警。恢复一致后告警消失，时间线保留历史告警。Router 的提示见[工作页](../coordinator/ui/02-work.md)。

## 一份配置从哪来

所有要选 Agent 的地方用同一个选择组件：标题行左边是名字，右边「全部 N」和「细选」；下面一行卡片放最近用过的 preset，最后一格「更多」；点「全部 N」或「更多」在这一行下面展开全部清单。规格见 `kb/plans/2026-11-12-model-picker-redesign/index.md`（2026-11-16 以前是一个下拉框加「细选」），卡片的字体和宽度见 `kb/plans/2026-11-17-picker-cards-compact/index.md`。手机上（视口窄于 640px）排法不同，见下面「手机上」（2026-11-17，Issue 80 的方案 A）；桌面不论组件多宽都照上面的排法。

- **preset**：账号存的几份常用配置（Agent、模型、effort 和 Claude 的 Provider）。每次打开选择组件都会重读。在一处存了新的或移除了，同页的选择组件也会更新。只列当前位置支持的 Agent。
- **一行卡片**（视口不窄于 640px）：按 Server 给的顺序放，最近用的在最左边，从没用过的在所有用过的后面、后存的在前（`kb/docs/server-api.md`「账号的 Agent presets」）。每张卡的宽度由它自己的内容定（2026-11-18 起；以前一行等分，每张至少 104px，窄的 80px）：卡片是等宽字体，名称那一行（logo 加名称）和第二行（档位条、effort、标签）取宽的，加上内边距和边框，按字符数算出来，不量页面。从左往右放到放不下为止，放不下的那张后面即使有更窄的也不越过去补；至少 1 张，有「跟随」时 2 张。「更多」在最后，宽 52px，组件窄于 480px 时 44px，卡片间距 6px。一行剩下的空间平分给露出的几张，每张最多放宽到自己宽度的 1.5 倍，再剩下的留在「更多」前面（只有两三个 preset 时）。所以张数随名称长短变：桌面上新 Issue 的「模型配置」宽 614px，约 5 张；合并对话框 640px，#87 截图里的 6 个 preset 露出 5 张、「更多」+1。后续会话行点「改」展开的组件在手机上（视口窄于 640px）不缩进，从勾选框那一列起占满整行；宽屏照常和行名对齐，约「跟随」加 4 张。「更多」下面写还有几个没露出来（`+6`），都露出来了只写「更多」。
- **手机上**（视口窄于 640px，看视口不看组件宽度；Issue 80 的方案 A，设计稿 `tmp/2026-11-17-model-picker-mobile/a-two-up.html`，不进仓库）：卡片排成两列两行，四格（有「跟随」时它占第一格，后面三张 preset），格宽一样、不按名称分宽，390 宽每张约 160px、320 宽约 127px。卡片和桌面一样是等宽字体的小卡（见「怎么写」），只是字号和内边距用宽的那档（模型名 12px），不随组件窄于 480px 变小。模型名只占一行、不折行，logo 和名字排在同一行；放不下时用省略号，悬停提示和读屏名字仍是全名。「更多」挪到卡片下面成一整条：左边「全部 preset 10」，右边「还有 6 个」（都露出来了写「展开」，展开时写「收起」）；标题行不再有「全部 N」，入口只有这一条。展开后清单挂在这一条下面，这一条就是清单的标题，清单里不另写标题和「收起」。清单每行固定两行：第一行 logo、模型名、「当前」或「设备没有」；第二行档位条、effort、模型 id（小字，放不下用省略号）；「移除」照旧在右边。占位、顶替最后一格、移除与撤销、键盘、细选的规则都和桌面一样，只是格数固定是 4。
- **外层的卡片在组件出现时定下来**：组件第一次读到 preset 时记下顺序，出现期间点来点去、再读一次都不换位置；别处新存的加在后面，移除的去掉，撤销的回到原位。在外层点卡片只是选中（不算用过），外层的卡片和位置都不变；打开、收起清单也不变。下次打开表单才按新的使用记录重排。
- **选中的总看得见**：选中的不在这一行的那几张里时，它顶替最后一张，前面的不动：打开时的值、从清单里选了靠后的、细选里选的或存的、「自定义」都是这样。占进最后一格的卡片之后一直留在那里，在外层点别的卡片（包括「跟随」）不会让它退回去，直到下一次选中的又不在这一行（从清单选了别的不在外层的 preset，或细选）。它被移除时最后一格还给后面的 preset，撤销后它回到最后一格。组件变窄、选中的被挤出这一行时，它顶替最后一张。它比被顶替的宽、放不下时，前面再让出一张（从紧挨它的那张起，「跟随」不让）；比被顶替的窄也不多放一张。全部 preset 都放得下、后面还有空时，它接在它们后面，不顶替。占最后一格的从 preset 和模型目录都读到以后才记：在那之前，新 Issue 的值还在跟着目录变（上次的模型在这台设备上用不了时往后退），途中的值不占位置。
- **全部清单**：标题「全部 preset N」和「收起」（手机上是那一整条，见「手机上」）；按 Agent 分组（Claude Code、Codex、Antigravity、Pi），组里按上面的顺序；每行写 logo 和模型名、模型 id、档位条和 effort，选中的标「当前」，设备上没有的标「设备没有」，右边常显「移除」；底部「细选」和「从设备的模型目录加一个」。不限高。点一行就选中它、清单收起；再点「全部」「更多」（手机上是那一整条）、清单的「收起」或按 Esc 收起，几种收法一样（撤销那一行也收掉，见下一条）；在弹层里按 Esc 只收清单，弹层不关。
- **移除与撤销**：「移除」只在清单里，点了马上生效（Server 打墓碑），清单不收起；下面一行「已移除 Opus 5.5 · max　撤销」，直到在这个组件里做下一件事（选卡片、展开收起、细选、再移除、存为 preset）之前都能撤销，撤销后它带着原来的使用记录回到原位。移除、撤销、存为 preset 一次只有一个在路上：没回答之前其余的都点不了，选卡片、展开收起、细选照常；回答到时如果其间做过别的事，就不再给撤销、不挪焦点，失败照样说。移除失败时清单下面写「没有移除 …」和原因，那一行还在。移除的正好是选中的：这一行的值不变，变成「自定义」卡；新 Issue 的「模型配置」还没选过时值是按最近用过的 preset 算出来的，所以移除前先把当前值交回给表单当成选了的，免得跟着变。已经存了这个组合的 Issue、提示词页设置、会话都不受影响，它们存的是组合，不是 preset。
- **细选**：打开对话框，从设备的模型目录里挑 Agent、模型和 effort，可以「存为 preset」，也可以「只用于这一行」。入口在标题行和清单底部。
- **自定义**：值不对应任何 preset（细选里「只用于这一行」、preset 被移除）时，它顶替最后一张，标「自定义」，下面一行「这个组合不在 preset 里。存为 preset」（模型在设备的模型目录里时才有按钮，存的显示名取目录的）。之后在外层点了别的卡片，「自定义」卡照「选中的总看得见」留在最后一格，点它又选回这个组合；存成 preset 以后它就是那个 preset 的卡片。
- **跟随**：有的地方第一张是「跟随」，下面小字写跟随谁（「提示词页」「与执行相同」「最新的 Opus」「最新的 Sonnet」），组件的值是空的；选它时下面另起一行「当前：Opus 5.5 · max」。
- **还没有 preset**：只有当前值一张卡片，没有「全部」和「更多」，下面一句「还没有 preset。按「细选」挑一个组合，存为 preset 后就排在这一行。」当前值是自定义、模型又在目录里时（包括刚把最后一个 preset 移除），改成「还没有 preset。把这个组合存为 preset，以后就排在这一行。」，「存为 preset」是按钮，不用再进细选。读取中写「正在读取 presets…」，读不到时写「读不到 presets，仍可细选」和「再试一次」。
- **键盘**：卡片和「更多」之间 ← → 移动，Enter 或空格选中（只有选中的卡片在 Tab 序列里）；清单里 ↑ ↓ 在各行之间移动，Enter 选中，Esc 收起、焦点回到「更多」（手机上是那一整条，← → 也会走到它）。卡片是 `radiogroup` 里的 `radio`，「全部」「更多」带 `aria-expanded`。
- 换模型时重新选 effort。不认识或已经失效的值保留并提示，不会悄悄换成别的。
- 选的在这台设备上不能启动时，选择组件下面说为什么，怎么说见下面「模型目录出了问题时」。

## 在哪选，默认是什么

| 在哪 | 默认 | 用了 preset 会不会记成最近使用 |
|---|---|---|
| 新 Issue 初始会话的「模型配置」 | 上次新建 Issue 时选的（见下面「新 Issue 沿用上次的选择」）；它在这台设备上用不了或没有时，最近用过的 preset（最近用的是 Pi 的，就取它之前用过的那个别家的，Issue 不能用 Pi）；再用不了或没有，设备又没登录或没装 Claude 时，是提示词页执行的默认（它在这台设备上能用才用，设置向导会替没登录 Claude 的人设好）；其余是第一张卡片「跟随 / 最新的 Opus」 | 会：存草稿、创建并启动时由 Server 记，再存草稿只在配置有变化时记（2026-11-16 起） |
| Issue 的执行行 | 新 Issue 是上次新建 Issue 时这一行的选择，没有时跟随提示词页；「当前」是提示词页执行的默认，那里也没设就是内置默认 | — |
| Issue 的 Code Review、验证、合并行 | 新 Issue 是上次新建 Issue 时这几行的选择，没有时跟随提示词页；「当前」是提示词页的设置，提示词页也没设就是执行行实际用的 | — |
| 已启动 Issue 的设置页 | 存的值；初始会话只读 | — |
| 执行 plan | Issue 的执行配置 | 会 |
| 新建会话 | 空白、返工与自建模板从 Issue 的执行配置开始；选验证 / Code Review 模板时换成对应配置，选规划模板时换成初始会话的配置 | 会 |
| 合并弹层 | 合并预览给的 `selection`：Issue 合并行的 → 提示词页的合并默认 → Issue 的执行配置（Server 定，Web 不另算） | 不会 |
| 提示词页执行的默认 | 跟随最新的 Opus（内置默认） | — |
| 提示词页的 Code Review、验证、合并默认 | 与执行相同 | — |
| 提示词页的 Reporter | 跟随最新的 Sonnet，不指定 effort；保存过则用保存值，能选回跟随 | — |
| 开工时 Coordinator 的模型（开工框的「选项」） | 跟随配置文件（`coordinator.yaml`）；没有文件时用内置配置。不读账号设置，不记上次的选择 | 不会 |

Worker 和各 role 的模型没有选择器，写在 coordinator.yaml 里，见 [Agent 和 Model](../coordinator/foundation/07-coordinator-worker.md#agent-和-model)。Coordinator 的选择器是弹层里的 `AgentPicker`（`features/coordinator/Models.tsx`），第一张是「跟随配置文件」，列设备上能运行 Coordinator 的 Agent（目录里的 `canRunCoordinator`）。Pi 只有装了才列，现在用的就是 Pi 时没装也列，免得「细选」里显示成别的 Agent。它带 `providerLocked`：Claude 的只列订阅的 preset，卡片、清单和「细选」里都不写 Provider，存的 preset 也是订阅的。选了就用，没有确认按钮，只管这一次开工。文件里的模型用不了时，按钮写原文和原因（`lib/start-preference.ts`、`lib/coordinator-models.ts`）。

配置文件里的别名（`opus`、`sonnet:high`）跟着设备的模型目录走：目录里有了更新的版本，开着的 Coordinator 之后开的会话就用新的，Thread 里记一条。在选择器里选的是带版本号的具体模型，不跟随。规则见同一节。选择器最下面有一行到模型页面的链接（见「模型页面」）。

- **新 Issue 沿用上次的选择**：新建表单打开时向 Server 重新读一次账号上次新建 Issue 时的选择（`GET /api/issue-choices`，规则见 `kb/docs/server-api.md`「新建 Issue 的上次选择」），读到之前只显示顶栏，读不到就按没有上次的选择开始。初始会话的种类、plan mode、设计 skill 和后续会话四行（勾选和各自配置）直接填进表单；模型配置不填，由上面一行的顺序决定，所以上次的模型在这台设备上用不了时自动往后退，换设备也跟着重算。上次的模型配置认得出是某个 preset 时（没写 effort 的按模型的默认档认），默认值直接用这个 preset 的组合，带明确的 effort，这样保存时 Server 能按全等把这个 preset 记成用过；只有这一处这样换，后续会话行、提示词页、已启动 Issue 里没写 effort 的仍表示「模型默认」。后续会话的自选配置用不了时照常提示「不能启动：…」，不悄悄改成跟随。工作区、设备、运行方式不沿用。草稿和已启动的 Issue 用它自己存的值。代码在 `IssueForm.tsx` 的 `IssueForm`、`lib/form-dock.ts` 的 `seedDraft` 和 `lib/agent-picker.ts` 的 `defaultExecution`。
- **Agent 没有 plan mode 时 plan mode 自动关掉**：初始会话选了规划、模型目录说这台设备上的 Agent 没有 plan mode，开关关着、不能打开，写明用「规划」提示词，发出 plan mode 关，不拦启动；用户选的值不丢，换回有 plan mode 的 Agent 就恢复（`kb/docs/web/follow-ups.md`「初始会话」）。Server 不替 Web 改这个值，只在 plan mode 真开着时查能力。
- **初始会话的配置和执行的配置是两份**。初始会话的配置只管第一条会话，启动后不能改；执行的配置是后续会话的执行行，管执行 plan 和新建会话的默认，已启动的设置页里也能改。以前的「执行行」就是现在初始会话的「模型配置」，改名后执行行另有自己的取值（见 `kb/docs/web/follow-ups.md`「后续会话」）。
- **跟随最新版本**（2026-12-23，`kb/plans/2026-12-23-issue-default-model/index.md`）：新 Issue 的「模型配置」、提示词页执行的默认和 Reporter 的模型，第一张卡片是「跟随最新的 Opus」或「跟随最新的 Sonnet」。选了它，存的是不带版本号的 `opus`、`sonnet`，Server 开会话时才换成设备上版本最高的那个，所以草稿放几周再启动用的是那时最新的，下次新建 Issue 仍然选中「跟随」，不变成现在正好相同的 preset。现在是哪个版本由目录的 `latest` 说（`modelOf`、`currentSelection`），Web 不自己比版本；目录读到之前写「最新的 Opus」，不写版本号。选了具体版本的（preset、细选、上次的选择、已有的草稿）不变。执行、合并、rebase、新建会话的弹层不加「跟随」卡：打开时把名字认成现在的模型，能认出对应的 preset，「细选」和存成的 preset 都写具体的模型。GPT 和 Gemini 没有这张卡片。
- **执行的内置默认**是最新的 Opus · xhigh，effort 按设备上这个模型有的档位调整（没有 xhigh 取最高一档，没有档位就不指定），设备的模型目录读到之前按 xhigh 写。只有这一份会调整，用户自己选的 effort 照旧严格检查。和 Server 的取值一致（`kb/docs/server-api.md`「Agent、Model 与 Effort」）。
- **执行 plan 和新建会话**等提示词页的设置和设备的模型目录都读到，才算出执行的配置填进去，之前「Agent 配置」处写「正在读取执行的配置…」，不能提交；提示词页的设置读不到时写「读不到执行的配置，先自己选 Agent」，可以再试，也可以直接自己选。
- 验证 / Code Review 模板由 Server 按 Issue 对应覆盖 → 提示词页默认 → 执行配置预填，之后照常可改；历史模型未知时保持未选，选好前不能新建。切回普通模板保留表单里当前的 Agent 配置。
- 执行行、开启的 Code Review 和自动验证行、worktree Issue 的合并行按它实际用的配置检查，跟随的要等提示词页的设置读到之后才查，见 `kb/docs/web/follow-ups.md`「后续会话」。

### 提示词页的附带设置

- **Reporter 的模型**在 Reporter 提示词的页面上，只能选 Claude：Codex 没有只读的辅助会话。effort 可以不指定，用模型自己的默认。跟随项是「跟随最新的 Sonnet」。
- **执行的默认 Agent** 在执行提示词的页面上，跟随项是「跟随最新的 Opus」，「当前」写它在看的这台设备上是哪个版本。Issue 执行行选「跟随提示词页」时用它。
- **Code Review、验证和合并的默认 Agent** 各在自己的提示词页面上，跟随项是「与执行相同」（执行行实际用的），选它就是删掉这一项设置。合并的默认用在 Issue 合并行选「跟随提示词页」时，也是合并弹层的默认（Issue 上单独选了的除外）。
- 提示词页不属于哪个项目，所以模型目录读一台设备自己的：默认是在线的项目主设备，有两台以上设备时可以换一台看。设置对所有设备通用。
- 所选模型在看的这台设备上没有时照常提醒，但仍能保存：Reporter 在要整理的会话所在的设备上运行，不一定是看的这台。
- 选的是盖在保存的设置上的草稿，和提示词一样保存或撤销，各自保存，不并进提示词正文的保存栏。还没有设备时只写明现在用的模型。

## 怎么写

- **选择组件的卡片**（2026-11-18 起是等宽字体的小卡，`kb/plans/2026-11-17-picker-cards-compact/index.md`）两行：第一行是模型名，第二行小字是档位条和 effort，不写 Agent 名（模型名前面有这家的 logo，见下一条）：preset 用存它时记下的显示名（`modelName`），自定义和跟随用设备模型目录里的显示名，都没有就写模型 id（`opus`、`sonnet` 写「最新的 Opus」「最新的 Sonnet」，各处都一样）。字体是 Overpass Mono（模型名是机器给的名字，等宽也让卡宽只看字符数）：模型名 12px 半粗，组件窄于 480px 时 11px（手机上两列两行的卡片除外）；effort 和标签（「自定义」「设备没有」）11px；「跟随」卡的「跟随」和下面的「提示词页」也是这两个字号。卡高 42px，名称不折行。桌面上名称超过 20 个字符（显示的是模型 id 时）卡宽按 20 个字符封顶，名称在卡里折行、不截断，同一行的卡片跟着一样高；手机上格宽是定的，名称放不下用省略号（见「手机上」）。选中的和「初始会话」的卡片一样：`accent` 底、墨色描边加 1px 内描边，悬停不变色；没选中的悬停时底色变浅。effort 没指定写「默认」，不画档位条；自定义的没写 effort 时按模型的默认档写。档位条 5 格，low 到 max 亮 1 到 5 格，不认识的 effort 不画；卡片上的档位条小一号（最高一格 10px），没亮的格用描边色，在选中的底色上也看得出（全部清单里的照旧）。完整的「Agent 名 · 模型 id · effort」（`Codex · gpt-6.1-sol · high`）是卡片的悬停提示和读屏名字，后面跟「，自定义」「，设备没有」。
- **Antigravity**：有标志（见下一条），不显示 Provider。选中后显示设备最近一次读到的 Gemini 5 小时、7 天剩余额度及重置时间。只列设备报告的 Gemini 模型。未安装时提示先安装 Antigravity CLI，未登录时提示在设备终端运行 `agy login`。
- **Pi**（2026-12-25）：只给 Coordinator 和它的 Worker 用，Issue 的各个选择器里没有（`AgentPicker`、`AgentSelector` 默认的名单是另外三家）。它跑的是别家的模型，名字和 Claude Code、Codex 的一样，所以到处要分得清：前面有标志的地方只写模型名，只有文字的地方写「Pi · Claude Opus 5.6」，手里只有 ID 时写「Pi · anthropic/claude-opus-5-6」，都用 `lib/labels.ts` 的 `modelInWords`。Worker 那一行写短名「Pi · opus-5-6」，完整的 ID 在 Worker 信息里。模型 ID 是「供应商/型号」，细选里按供应商用 `<optgroup>` 分组（`lib/pi-models.ts` 的 `byProvider`）。没装、没登录时说明怎么装、怎么用 `/login` 登录。它没有额度，额度按钮不列它。
- **Provider 的 logo**（2026-11-17）：卡片和全部清单的每一行，模型名前面是这家的 logo，Claude Code 是 Anthropic 的，Codex 是 OpenAI 的，Antigravity 是它自己的（2026-12-17），一眼分得出是谁家的模型。只给眼睛看（`aria-hidden`），读屏名字里已经有 Agent。logo 用名字的墨色，设备没有时跟着名字变淡，跟着主题走，不用品牌色；大小跟着字号（Anthropic 的和大写字母一样高，OpenAI 的圆形和 Antigravity 的拱形稍高），对齐第一行的大写字母（大写字母的中心在 Overpass 里比行中线高 0.167em，在卡片的 Overpass Mono 里高 0.1em，卡片用 `--logo-lift` 改）。桌面上它浮在名字前面，名字折行时（卡片上只在名称超过 20 个字符时）不会单独留在第一行，后面几行用满宽度；卡片的宽度把它算在内（`markWidth`：Anthropic 的 1em，OpenAI 的 0.8615em，Antigravity 的 0.8136em，Pi 的 0.7563em，后面空 0.3em）。手机上名字不折行，logo 是同一行里的一项（`ProviderLogo` 的 `inline`），清单里单独占一列，上下对齐。不认识的 Agent 不画。「跟随」卡、「当前：…」那一行和细选不加：「跟随」说的是跟谁，不是哪个模型；「当前」那一行是一句话，模型名已经看得出是谁家的；细选是原生下拉框，选项里放不进图形，Agent 另有一栏。图形取自 SVG Logos（CC0-1.0），Antigravity 的只取轮廓，和官网 favicon 的是同一个形状，写死在 `ProviderLogo.tsx`，不加依赖，也不在运行时从 Iconify 拉（托管 Web 要能离线）。Pi 的是自己画的一个简单的 π，不仿它的商标：说的是由 Pi 来跑，不是模型是谁家的。
- **「当前：…」「已移除 …」**写成「模型名 · effort」，例如「当前：Opus 5.5 · max」。
- **清单的一行**写模型名、模型 id（等宽字）、档位条和 effort。
- **提示词列表**的默认 Agent 写成「Agent 名 · 模型 id · effort」，例如 `Claude Code · claude-opus-5-5 · high`，effort 没指定写「默认」；没设过的执行写「最新的 Opus」，Reporter 在跟随时写「模型：最新的 Sonnet」。
- **会话列表的卡片、会话配置区和 Issue 信息**写成「Agent 名 · 模型 · Effort x」，不知道的写「模型未知」「未知」（Issue 信息里是「默认模型」「默认」）。Issue 信息的「Agent」一项是初始会话的配置，当前会话用的不一样时分两行「初始会话 …」「当前会话 …」；执行的配置写在「后续会话」一项的第一行。
- **Issue 表单的后续会话行**写「跟随提示词页 · Claude Code · claude-opus-5-5 · max」这样一行，跟随的后面是现在的值；已启动的 Issue 初始会话只读，写成一行配置，末尾带 `plan mode` 或 `设计 skill`。
- **会话显示的是创建时的快照**，加上实际观测到的模型。两者不同时明确提示「模型已变化：请求 …，实际观测 …」；历史上不知道的值显示成未知，不补造。

## 模型页面

新版界面的 `/models`，从右上角菜单「模型」进，桌面和手机是同一页。写每台设备上四个 Agent（设置向导的三个，加上 Pi）的版本、登录、能不能运行 Coordinator、模型和 effort，能重新检查其中一个，也能把它的命令行更新到最新版本。更新以后（在这里或在终端里），重新检查一次，别名就跟到新模型。样子和文字以 `kb/plans/2026-12-22-model-refresh/index.md`「界面」一段为准。

- **一个 Agent 一个请求**（`useDeviceAgents`，缓存键 `queryKeys.deviceAgent`）：先答的先显示，不等最慢的。打开页面就读一次：Server 手里有能用的结果就立即给，超过 60 秒的同时在后台重查，查完推送 `device.updated`，页面看到这个 Agent 的 `checkedAt` 变了就重读它（`sync.storeListedDevice`）。所以新模型常常在打开后几秒就出来了，这时点刷新会说「没有变化」。没有能用的结果时，Server 查完才回答。设备重新上线后自动再读。
- **打开时停在运行 Server 的设备**（设置向导接口给的 `device`），读不到就用第一台。
- **检查没成功时旧结果留着**：离线、失败和 Claude 保护暂停都保留上次的内容，时间后面写「旧结果」。没登录、没安装是检查成功的回答，不算失败。没登录的 Claude 仍可能报出模型，它跑不了，不列。
- **Server 重启后只剩版本和账号**，模型目录不落库，写「这里没有存下模型目录」，下次检查成功就有。
- **Claude API 那一段**只在账号存了 Key 时出现，和订阅的目录相同就收成一行。
- **Pi 每家供应商一段**，标题是供应商的 ID（配置文件里写的就是它），超过一家时每段可以收起，一开始都展开。没装、没登录各有一句怎么办。供应商之间有同名的模型，所以刷新的说明里写 ID。
- **刷新的说明最多写 8 个名字**，再多写「等 N 个」：Pi 多登录一家会多出几百个模型。
- **刷新**带 `refresh=1` 和 `agent`，直接写进缓存（`sync.storeDeviceAgent`），同一台设备的选择器随后重读。「这次新增」和说明是页面拿刷新前后两份目录比出来的，只留在页面里：切换设备还在，离开页面就没了。之前没有目录可比时只写「读到了模型目录」，不把全部模型标成新增。
- **版本**另走一个请求（`useAgentVersions`，四个 Agent 一起回答，最多等约 20 秒），没回来之前写「正在查最新版本…」。写什么、能不能更新都在 `lib/agent-versions.ts`：按版本大小比较，`latest` 比装着的旧（Claude Code 的 stable 频道）也是「已是最新」；查不到就写原因，照样能「运行更新」；离线、Claude 保护暂停、版本读不到时只写原因，没有按钮；应用自带的（`agent_update_unsupported`）写「随 ChatGPT 应用更新，不能在这里更新」，也没有按钮；没安装的没有这一格。当前版本取目录和版本两次检查里较晚的那次，因为用户可能刚在终端里更新过。
- **更新**先确认：在哪台设备运行哪条命令、从哪个版本到哪个版本、有几条会话的进程在运行（点开时重读一次）。只确认，不拦。
- **更新的状态在 Server**，页面只是每 2 秒重读一次（`running` 时才读），所以离开再回来、换一台设备看都还在。更新中不能刷新这个 Agent。命令跑完到目录查完之间 Server 手里没有版本，页面沿用之前的（`keepWhileRunning`）。
- **更新成功**：页面看到 `running` 变成 `idle` 时重读目录，和更新前的比较，写在刷新说明的同一个位置（`updateOutcome`）。版本没变时写「已经是最新」；已知还有更新的版本，或者是 Homebrew、npm 装的、应用自带的，只写「版本没有变」。
- **更新失败**留在 Server，直到下一次更新，所以重新打开页面还看得到；点 ✕ 只在这一页收起，装着的已经是最新版本时不再显示。`dispatcher_disconnected` 和 `command_timeout` 是结果不明，写「不知道更新有没有成功」，不写成失败。
- **哪些 Coordinator 的别名变了不在这里写**，只记在各自的 Thread：每个别名一行，用不了的写明谁在用、原因和现在用哪一项，末尾一行灰字说清正在跑的会话不变。文字在 `lib/coordinator-models.ts` 的 `modelsChangedLines`。

## 选择器什么时候读模型目录

所有选模型的地方和模型页面用同一种读法（`features/session/AgentSelector.tsx` 的 `useAgentDirectory`、`useDeviceDirectory`，2026-12-29 起，`kb/plans/2026-12-29-coordinator-startup/index.md`）。以前选择器每次打开都等设备现场查完，中位 4.5 秒。

- **打开就列出上次的结果**：读的时候不带 `refresh`，Server 立即回答，超过 60 秒的在后台重查。Server 重启后的头一次，或某个 Agent 上次查出不能用时，仍要等它查完，写「正在读取设备的 Agent 和模型…」。
- **查到新的自己更新**：推送里某个 Agent 的 `checkedAt` 变了，`sync.storeListedDevice` 让这台设备的选择器重读，半秒内的几次合成一次。已选的不变。重读不带 `refresh`，60 秒内查过的 Server 不再查，所以不会循环。
- **有些结果不推送**：Claude API 的、查出不能用的、没答上来的。答案里还有正在重查的，选择器在 10 秒和 30 秒各再读一次，之后不再读（`lib/agent-directory.ts` 的 `rereadWhileChecked`）。
- **只有手动才等现场**：「刷新模型目录」「再试一次」用 `recheck()`，带 `refresh=1`，期间写「正在刷新…」，结果经 `sync.storeAgentDirectory` 写进缓存。后台重读不算「正在刷新」，按钮看 `refreshing`，不看 `isFetching`。

## 模型目录出了问题时

选择组件按设备的模型目录（`GET /api/devices/:id/agents`，代码和 `server-api.md` 里叫 Agent 能力目录）检查选的能不能在这台设备上启动。检查失败的那一项带 `stale` 和 `error`：**先看 `error`，再看 `stale`**。2026-11-14 以前反过来，检查超时、在等隐私授权都显示成「设备离线或目录已过期」，被读成了设备离线、文件夹过期（`tmp/2026-11-13-release-install/ri-tcc-explore.md`）。现在每种都说清是什么问题、在哪台设备（设备名，不知道时说「设备」）、该做什么：

| 情况 | 说什么（例子里设备叫 Atlas） | 让用户做什么 |
|---|---|---|
| `privacy_pending` | 「Atlas 在等你允许 vibench 访问「iCloud 云盘」。」，下面一行一处列出卡住的位置 | 到 Atlas 屏幕前（或屏幕共享）在弹框上点「允许」，再点「刷新模型目录」；弹框不见了，在 Atlas 的系统设置 → 隐私与安全性 → 文件与文件夹里找到 vibench，打开它 |
| `privacy_denied` | 「Atlas 上的 vibench 没有访问「文稿」的权限。」，列出位置 | 在同一处设置里打开，再刷新模型目录 |
| `dispatcher_offline` | 「Atlas 离线。」 | 等它上线后再刷新模型目录 |
| `agent_timeout` | 「Atlas 上的 Claude Code 25 秒内没有答复。」（秒数取自 Dispatcher 的 message，旧 Dispatcher 没写时是「没有按时答复」） | 再刷新模型目录；一直这样，查看 Atlas 的 Dispatcher 日志。如果出错的是主机，在主机终端运行 `~/.vibench/bin/vibench logs dispatcher` |
| `command_timeout` | 「Atlas 没有按时答复。」 | 同上 |
| `internal_error` | 「Atlas 上出了意外错误（internal_error）。」，不显示 `detail` | 看 Dispatcher 的日志 |
| `claude_halted` | 「Claude 已暂停，等待保护解除后手动恢复」 | — |
| 其他错误码 | 「Atlas 上检查 Claude Code 失败（错误码）：原始 message」 | — |
| 只有 `stale`，选的模型在里面 | 不说，照常能选、能启动：上次能用，正在后台重查 | — |
| 只有 `stale`，选的模型不在里面 | 「正在核对这个模型…」，查完再说能不能用。卡片和清单上不标「设备没有」 | 等一会儿，一直没有结果就刷新模型目录 |

- **位置**：隐私授权的 `detail` 每行一处（格式见 `server-api.md`「错误」），位置名翻成中文：iCloud Drive → iCloud 云盘、cloud storage → 云存储、Desktop → 桌面、Documents → 文稿、Downloads → 下载、volumes → 外接卷；状态写「在等授权」「被拒绝」；路径原样，`->` 换成 `→`。不认识的行原样。同时有在等的和被拒的时，第一句只说在等的位置，两种都列出。
- **怎么做只在选的地方说**：选择组件下面（`AgentPicker`）和细选里（`AgentSelector`）说全；模型目录本身有问题（出错、没装、没登录、模型不在了或正在核对）时，选择组件下面还有「刷新模型目录」按钮，和细选里的一样。重复说这个问题的地方只说第一句：表单底部的「不能启动：…」、折起的后续会话行、对话框按钮旁的状态行。
- **界面上说 Agent 的模型清单一律写「模型目录」**，不单说「目录」（`kb/docs/glossary.md`「目录、模型目录、项目目录」），包括「模型目录检查时间」。
- **启动失败也这样说**：`startError` 是 `privacy_*` 时，操作区写「启动失败：开发机 在等你允许 vibench 访问「iCloud 云盘」」、列出位置、说在那台 Mac 上点允许再启动；`internal_error` 写「启动失败：开发机 上出了意外错误」，只显示 message，从不显示 `detail`（旧 Dispatcher 在那里放堆栈）；其他错误码照旧显示原始文本（`kb/docs/web/workbench.md`「启动的结果」）。启动和看板显示项目主设备，恢复和继续显示原会话设备，「立即开始」显示排队条目的设备。
- **命令被隐私授权挡住**（409 `privacy_*` 的 `ApiError`：添加项目、改成 worktree、合并，以及 worktree 卡片上记下的查看、重建、回收失败 `worktree.problem`）也这样说：「<哪个操作失败>：Atlas 在等你允许 vibench 访问「iCloud 云盘」」，列出位置，怎么做写全，「再…」说的是那里的按钮（「再点「添加」」「再点「刷新」」）。设备名：添加项目是所选的那台，worktree 的是 worktree 所在的主设备。故障框（`ApiFault`）和操作区的提示（`noticeOf`）对任何地方来的 `privacy_*` 都这样说，没传设备名的说「设备」、「再试一次」。别的错误码照旧显示 Server 的 message 和原始 detail。
- **待你处理的「自动恢复失败」**（Server 自己的恢复在预检时被拒，`resume_needed` 的 note 是错误码、原文在 Issue 的 `errorText`，KI-85）：设备自己的错误（上表的几种）第一句说「自动恢复失败：Atlas 在等你允许…」（设备是会话所在的那台），下面一段写怎么做（「再发一条消息」）。隐私授权摊开的是翻成中文的位置，不出现英文原文；`internal_error`、超时、离线的英文原文**不摊开**，和错误码一起收在「诊断信息」里，要排查时点开。其他错误码照旧：有中文原因的写原因，原始文本和错误码照样摊开（这些多半是 Server 自己的中文，例如 worktree 不在了时怎么办）。代码在 `lib/attention.ts` 的 `resumeRefusal`。
- **待你处理的「排队的任务没能开始」**（`queue_failed`，`QueueFailedTask`，`lib/main-branch.ts` 的 `queueFailure`）：设备是排队条目的 `Issue.queue.deviceId`。设备自己的错误写「排队等主分支的「启动」轮到了，但没能开始：MacBook Pro 在等你允许 vibench 访问「iCloud 云盘」。Issue 回到了排队之前的样子。」，下面写怎么做，「再…」是待你处理里那个按钮（「执行 Plan」「Merge」「重新启动」「新建会话」）。原文按「自动恢复失败」的规则：隐私授权摊开翻成中文的位置，`internal_error`、超时、离线收进「诊断信息」；其他错误码照旧摊开 Server 的 message 和 detail。
- **只有一行的地方也这样说「自动恢复失败」**（`lib/attention.ts` 的 `notResumedText`，和 `resumeRefusal` 共用说法）：Workbench 侧栏的卡片（`cardDetail`）、系统通知和 Web Push（`waitingDetail`）、Issue 的动态里那条「中断了」，设备自己的错误写「自动恢复失败：Atlas 在等你允许 vibench 访问「iCloud 云盘」」，和待你处理的第一句一样；其他错误码照旧（有专门说法的用启动失败时的说法，没有的用原文第一行）。设备名：卡片取 Issue 主会话所在的那台；动态取那条活动的会话所在的那台；Web Push 取 notice 里的 `session.deviceName`、`agent`（API 50，Server 只在 `resume_needed` 时填），没有的时候说「设备」。动态没有原文（Issue 的 `errorText` 只留最近一次的），所以隐私授权说「受保护的位置」，不说是哪几处。首页「待你处理」的行只写原因标签（「会话中断了，需要恢复」），不写这一句。
- 「文件与文件夹」里 vibench 那一项各开关的确切名字（尤其 iCloud 云盘）没有在真机上核对，文案按 macOS 的叫法写的位置名。

## Claude 运行方式

Claude 会话的运行方式（给不给 Artifact 工具、带不带 claude.ai 同步来的技能和插件、要不要 Claude Code 自己的 git 规则、哪些技能只能手动调用）有账号的一份和 Issue 的覆盖。

- **账号的一份**在 Agents 页（菜单里「提示词」后面）。恢复默认就是让 Server 用内置的默认，内置默认只在 Server 有，Web 不另存一份。
- **Issue 只记和 Agents 页不同的项**，在 Issue 表单「Agents」一块的「运行方式」里，是按 Agent 分的第一组「Claude」（现在只有这一组），和别的设置一起保存，只影响之后新开的 Claude 会话。没改的项跟着 Agents 页变，所以面板和行上的「已改」每次按现在的 Agents 页算，不存下来。只能手动调用的技能清单只在 Agents 页编辑，Issue 上只能选「不隐藏」。
- 调整面板里去 Agents 页的链接在新标签页打开，Issue 表单里没存的内容留在原页。
- **会话自己的运行方式是快照**，会话配置区照快照显示，不按现在的设置推算。Codex 会话和有这个功能之前的会话没有快照。
- 规则见 `kb/docs/server-api.md`「Claude 运行方式」。

## 代码在哪

- 选择组件：`apps/web/src/features/agents/AgentPicker.tsx`（标题行、一行卡片、移除和撤销、存为 preset），全部清单 `apps/web/src/features/agents/PresetList.tsx`，档位条 `apps/web/src/features/agents/EffortGauge.tsx`，Provider 的 logo `apps/web/src/features/agents/ProviderLogo.tsx`，细选的对话框 `apps/web/src/features/agents/AgentPickerDialog.tsx`，里面的设备模型目录 `apps/web/src/features/session/AgentSelector.tsx`。
- 模型页面：`apps/web/src/pages/ModelsPage.tsx`、`apps/web/src/features/models/`，卡片写什么和刷新前后的比较在 `apps/web/src/lib/agent-models.ts`，版本和更新在 `apps/web/src/lib/agent-versions.ts`；外框和设备页签用存储页的 `storage.css`。故事 `pages/ModelsPage.stories.tsx`，场景 `scenes/models.ts`；假 Server 刷新和更新后照真实规则让开着的 Coordinator 跟随（`World.foundOnRefresh`），更新多久结束、哪个失败由 `agentUpdateMs`、`failedUpdates` 定。
- 写法、判断和默认在 `apps/web/src/lib/agent-picker.ts`：哪个 preset（`presetOf`）、卡片上写什么（`cardFace`，卡片照它画）和多宽（`cardWidth`、`textWidth`、`markWidth`，尺寸和 `AgentPicker.tsx` 里 `Card` 的 class 一一对应，改一边要改另一边）、一行给卡片多宽（`rowRoom`、`moreWidth`；手机上四格，`rowFit`）、手机上「更多」那一整条右边写什么（`moreBarNote`）、外层画哪几张、还剩几个和谁占最后一格（`rowCards`，组件把它交回的 `pin` 存着下次再给它）、冻结的顺序（`stableOrder`、`inOrder`）、卡片上的模型名和写法（`modelLabel`、只有文字时的 `plainModel`、`shownEffort`、`shortText`、`currentText`、`followNote`）、档位条几格（`effortLevel`）、设备没有（`missingModel`）、新 Issue 的默认（`defaultExecution`）。测试在 `apps/web/test/agent-picker.test.ts`。
- 故事：`IssueFormPage.stories.tsx` 的「模型配置」（十个用过时间不同的 preset，`fixtures.ts` 的 `agentPresets`）和「上次的选择排得靠后」（上次新建 Issue 选的 Sonnet 5.5 没写 effort，认成排第 5 的 medium，顶替最后一张）；假 Server 的排序、移除、撤销照 Server 抄了一份（`storybook/fake-server/projects.ts` 的 `presetView`）。请求在路上时又做了别的事、移除最后一个、Esc 收起、点外层卡片外层不变、从清单选了靠后的留在最后一格、上次的选择存草稿时带明确 effort 的浏览器测试在 `apps/web/test/preset-picker.test.tsx`。
- 能不能启动、怎么说：`apps/web/src/lib/selection-problem.ts`（`selectionIssue`、`selectionProblem`）；设备报的错怎么说，模型目录、启动失败、被隐私授权挡住的命令和自动恢复失败共用：`apps/web/src/lib/device-error.ts`（`deviceErrorWords`、`startFault`、`privacyFault`）；只有一行的「自动恢复失败」：`apps/web/src/lib/attention.ts`（`notResumedText`），动态里按会话取设备名在 `apps/web/src/lib/activities.ts`（`activityTimeline`）；「排队的任务没能开始」：`apps/web/src/lib/main-branch.ts`（`queueFailure`），待你处理里的 `QueueFailedTask` 和自动恢复失败共用 `PendingAction.tsx` 的 `FailureText`。
- 各处的默认：`apps/web/src/lib/new-session.ts`（执行 plan、新建会话）、`apps/web/src/lib/follow-ups.ts`（执行行和它的内置默认 `builtInExecution`、接力行、合并行和请求体）、`apps/web/src/lib/initial-session.ts`（初始会话）；合并弹层直接用合并预览的 `selection`（`apps/web/src/features/worktree/MergeDialog.tsx`）。
- 会话的显示：`apps/web/src/features/session/SessionConfiguration.tsx`。
- 附带设置：`apps/web/src/features/prompts/SideAgentSettings.tsx`、`apps/web/src/features/prompts/FollowUpAgentSettings.tsx`、`apps/web/src/lib/side-agent.ts`。
- Claude 运行方式：`apps/web/src/lib/claude-runtime.ts`；故事的假 Server 抄了一份内置默认。
- 规格：`kb/plans/2026-11-03-claude-runtime-settings.md`、`kb/plans/2026-10-26-follow-up-sessions.md`、`kb/plans/2026-11-09-session-kinds/initial-and-follow-up-sessions.md`。Server 一侧见 `kb/docs/server-api.md`「账号的 Agent presets」「提示词页的接力 Agent 配置」「Side Agent 的会话」。
