---
created: 2026-11-26
updated: 2026-12-25
tags:
  - coordinator
  - foundation
  - data-model
---

# 08 Thread

只给 Router 的消息以小写 `/overview` 开头且紧接空白或结尾时标 `overview: true`。它不算 Recap 的手动起点，单独一批的收尾也不进回顾材料。成功的 `write_overview` 在调用内容的 `overview` 存下卡片、全部 Task 的状态和 Worker，以及引用的 Question、Flag 状态。原文留在 `args`。简报过滤和当批重试沿用下方 Recap 规则，同批两个命令都写成才略去收尾。

只给 Router 的 `user.message` 在原话开头为小写 `/recap` 且紧接空白或结尾时标 `recap: true`。手动消息包括输入框里的 `@名字`，排除回顾请求、Question 回答、Worker 会话里的话、等待送达或丢弃的消息。取材料和写卡片均记 `router.call`，成功后 `content.recap` 存起止编号。读操作留编号，写操作留完整参数。

Thread 保留全部回顾记录。Router 简报在计算最近 30 条和省略数之前，排除带标记且没有其他文字或附件的单独 `/recap`，以及取材料、写卡片的调用（含拒绝）。输入只有单独命令的批次还排除内置工具调用，写成卡片且没调用其他有副作用的工具时才排除收尾。混合批次的回复、失败说明、用户后续消息与回答仍保留。只有 Router 能用 `read /recap` 读取最近写成的卡片。

Coordinator 的时间线：Router 的全部输入、动作和返回，加几种只给用户看的 entry。一个 Coordinator 一条，只追加，写入后内容不改。reopen 和 dump、load 都以它为依据。

**Thread 就是界面上显示的那条时间线，送给 Router 的是它的子集。** 用户要实时看到所有重要的动态；有的不必送给 Router。哪些不送见「存和送」。

## 短 ID

Coordinator 里的每个对象都有一个短 ID，每种各自从 1 数。它是给模型读写的，所以要短；看前缀就知道是什么。

| 对象 | ID | 对象 | ID |
|---|---|---|---|
| entry | `E:129` | Decision | `D12` |
| Task | `T3` | Flag | `F3` |
| Worker | 它的名字 | Question | `Q4` |
| Artifact | `A3-1` | | |

`#` 只表示 Vibench 的 Issue（`#123`），和界面上的写法一致；entry 是系统内部给模型用的编号，界面上不显示（D413）。

## entry 的字段

| 字段 | 说明 |
|---|---|
| `seq`、时间 | 序号（就是 entry 的 ID）；发生的时间 |
| `kind` | 哪一种，见下表 |
| `from` | `user`、`router`、`system`，或 Worker 的名字 |
| `to` | 给谁。默认是 Router；用户直通时是那个 Worker，另记 `via`：`router`（在 Router 的输入框里写 `@名字`）或 `session`（在那个 Worker 的 session 里说的） |
| `expects` | `reply`（要回应）、`act`（要处理）、`info`（参考）。Router 自己产生的 entry 没有；不送给 Router 的也没有：`worker.call`、接管期间私密的话与回合 |
| `links` | 关联对象的 ID |
| 内容 | 按 `kind` 定的结构，存全文 |
| 送达情况 | 第几个 batch 送的、Router 的第几条 session 收的。只有这一项在写入后补上 |

## kind

| `kind` | 内容 | `links` | 叫醒 Router 吗 |
|---|---|---|---|
| `user.message` | 原话 `text`，可带 `attachments`、`via`。给 Router 或顺便问的话可带 `refs`，回复为 `{ to: "E:129" }`，批注为 `{ to: "A3-2", quote, text }`，没有 `quote` 的是整体意见。`review` 是结果的已读、方案或无类型文件的 LGTM 和搁置。只发意见或 `review` 时正文可空 | 去重的指向编号，按首次出现排序 | 给 Router 的叫醒，只搁置且没附话、已读但没有工作要继续的是 `info`；`@名字` 直接给 Worker 的是 `info`；会话内说的在接管时私密，其余是 `info` |
| `user.answer` | 一组 Question 的回答：每题答了什么，跳过的写没有回答（D301、D303） | 这一组的各个 Question | 叫醒，一组一条、只叫醒一次 |
| `worker.turn_end` | 最后一条回复；context 占用；git 的事实；这一回合动过的 Task；这一回合交的 Artifact；还在跑的后台任务数（有的话） | Worker、Task、引起这个回合的那条 entry | 正常结束的叫醒；被打断的是 `info`；记录时处于接管且输入全是会话发话的不送（`11-main-loop.md`「在 session 里和 Worker 直接谈」） |
| `worker.message` | 中途通知或互发消息 | Worker | 通知 `act`（历史为 `info`），互发 `info` |
| `worker.call` | Worker 的写操作：工具、参数、返回。现在有建 Task、标 `dropped`、交 Artifact、在 Issue 上留评论、建 Issue、改 Issue 状态。给 Task 加 note 不记（D293，`09-task.md`「notes」），读 Issue 不记 | Worker、动到的 Task 或 Issue（`#N`） | 不送 |
| `system.event` | 启动失败、恢复、context 过阈值、提醒到点、Worker 停滞、空闲的提醒、全局静默、有文件没请用户看（`review_reminder`）、用户报告已处理的 Flag 没人管（`flag_reminder`）、Question 没等到回答、用户打断、接管、交回或重新启用了一个 Worker、用户打断了 Router（`router_interrupted`）、程序取消了 Question、换了 session、重新读取了配置、end 和 reopen | 涉及的对象 | 要处理的叫醒，其余是 `info` |
| `router.call` | Router 的一次调用。MCP 工具：工具、参数、返回。内置工具（`in-project` 时）：工具名和关键参数（路径、命令），不存返回 | 动到的 Worker、Task、Issue（`#N`） | Router 自己产生的 |
| `router.turn_end` | Router 的返回，也就是它对用户说的话 | 它回应的那个 batch 里的 entry | Router 自己产生的 |

- **`worker.turn_end` 上的四样事实由程序附上**：git 的事实见 `03-sessions.md`；这一回合动过的 Task 是一行（ID 和动作，不带原因），兜住 Worker 漏写的情况，见 `09-task.md`；这一回合交的 Artifact 每个一行（ID、标题、原路径），Router 不靠 Worker 自己提就知道 ID，见 `10-components.md`「Artifact」；回复里提到的文件不在这条 entry 上，记在旁表里，见下面「回复里提到的文件」，只将可能漏交的文档提醒送给 Router；回合结束时它还有后台任务在跑，写明有几个、跑完它会自己接着做（D212）。
- **Router 的内置工具调用也进 Thread**，和 MCP 调用同样处理，这样显示和存储是一致的，Thread 上看得到它的工作过程。来源是 Router 的 session 报回的事件，不是 MCP 的入口；两条路的先后可能差一点，按发生的时间排。
- **对 Issue 的成功调用在界面上画成卡片**，不进工具行：「读了 #123」「读了 #123 的 plan/v1」「在 #123 留了评论」「建了 #130」，Worker 写的前面带它的名字，下面是 Issue 的标题，点了去那个 Issue；Issue 已删的卡片照样画、没有链接、写明已删除。项目的 Issue 列表还没读到或读不到时，标题那一行空着占位，卡片高度和读到后一样：手机先定位到回复、列表后到，高度一变就会把阅读位置往下推（`apps/web/test/coordinator-issue-card-late-list.test.tsx`）。序号只从成功调用的 `links` 取；被拒的调用和 `list_issues` 照旧是工具行（`apps/web/src/lib/coordinator-issue-card.ts`）。
- **被打断的回合不叫醒 Router**，不管是用户打断的还是 Router 自己打断的。

## 顺便问在 Thread 上

首问和追问都写 `user.message`，带 `btw: true`，原文可搜，Router 读不到这条输入。首问允许回复引用和附件，批注和裁定留给 Router。没有送出的首问取消时同时归档 Worker。

答完的 `worker.turn_end` 在 `btw.asked` 里列出问题编号。成功用 `info`，中断和失败用 `null`。等额度自动恢复时先不关联，恢复后的回合再答。没有结束回合的失败记成私密的 `btw_failed`，列出问题、Worker、原因和已有错误。结束 Coordinator 时给未答的问题记 `ended` 并归档。

## Question 在 Thread 上

Question 是 component，有自己的 ID 和 `status`，见 `10-components.md`。Router 一次放行或新写的 1 到 6 个 Question 是一组（Question group，D301）。Worker 的 `propose_questions` 记成 `worker.call`，不叫醒 Router。回合结束时 `worker.turn_end` 的 `proposed` 和 `links` 按提题顺序列出题号。批次结束仍未处理的题号合成一条 `proposal_reminder`（`act`），每批最多一次。放行后，`links` 指向 Question 的 ID：

- 放行或新写它们的那条 `router.call`（`ask_user`）：一次调用一条，`links` 是这一组的所有 Question。界面上在这个位置画组卡，不画能作答的答题卡（D302）。
- 取消其中一题的那条 `router.call`（按题取消）。程序取消的（用户接管了提问的 Worker 并在它的会话里说了话）是一条 `system.event`，一组都是替这个 Worker 问的，所以一起取消。
- 回答它们的 `user.answer`：用户把一组一起提交，一次一条，`links` 是提交时还 `open` 的那几题。每题答了什么，或者没有回答（D303）。回答先到 Router，Router 只醒一次，把回答和题号发给需要的 Worker。答案只在改变或结束已有 Decision 时才另记 Decision，整组补充里说了题目没问、后续要遵守的事也记（`10-components.md`「Decision」）。已经被取消的题不在这条回答里。

**材料是推出来的**（`brainstorm-11.md` D270，2026-12-15 按 Q31、Q35 调整）。Router 不用填写文件清单。

- `ask_user` 放行时优先用提题所在回合的可见回复。找不到，或 Router 自己替 Worker 提问时，把它最近一条送达 Router 的 `worker.turn_end` 记进 Question 的 `links`，之后不变。没有链接到具体回合时，取这一批里有回复正文的 Worker 回合。
- 每题先取这些回合提交的 Artifact（明确链接的回合即使没有正文也保留提交），再取题目、影响、选项名称和说明里写到的有效 Artifact ID。答题面板把整组的材料合并去重，没有文件就不显示这一行。
- 只在 Worker 或 Router 的回复正文里提到的 Artifact 不进入材料。仍可从「查看完整消息」读回复，点正文里的编号打开文件。

## 审阅请求在 Thread 上

请用户审阅的文件没有自己的 component，状态在表 `crd_reviews` 里，见 `10-components.md`「请用户审阅」。Thread 上的每一步都指向文件的版本：

- Router 的 `request_review`、`withdraw_review` 各是一条 `router.call`，`links` 是这几个文件。
- 用户的处理是一条 `user.message`：LGTM 和搁置在 `review`，意见在 `refs`，一条消息可以处理几个文件。结果的 `read` 单发。只有该文件关联的 Task 没完成也没放弃，且同一次请求没有其他文件在等，才记 `reply` 叫醒 Router。其余记 `info`，下批一起读。
- 一批处理完，有文件该请却没请时，程序写一条 `review_reminder`（`act`），同一版只提醒一次。三种情况：Worker 写了 `for_user`；用户提过意见的文件有了新版；`plan` 或 `design` role 的 Worker 交的，手上还有没做完的 Task，又没说要不要看。已经在等、已搁置、这一批里请过的不提醒，第三种在这一批里发过题或开了阻塞 Flag 的也不提醒。旧的 `approval_reminder` 照常能读，不再产生，页面上和 `review_reminder` 写成同一句话。

## 回复里提到的文件

Worker 忘了交 Artifact 时的底线（D272）：它在回复里写了一个路径，用户不用去设备上找。

- 回合结束时，程序从回复的文字里取出像路径的片段，按这条 session 的目录解析，去设备上查它是不是一个文件；是的记在 `worker.turn_end` 旁边的表 `crd_reply_files` 里，不写进这条 entry。每条回复查找的路径数有上限。
- 界面上这些路径可以点，打开的是文件**现在**的样子，实时从设备读，写明不是快照；文件不在了、设备够不着，照实写。
- 它不是 Artifact：没有 ID，不进 Artifacts。原路径已经交成 Artifact 的，点了打开那个 Artifact。
- 给 Router 组 batch 时，这条回复和后续消息按顺序等文件查询，合计最多等 3 秒。离线、超时或出错照常放行，后台退避重查，不追加通知。重启时重新查询尚未查完的回复。
- Router 只收到可能漏交的文档提醒（Q87）。检查 `.md`、`.markdown`、`.html`、`.htm`、`.pdf`、`.docx`，忽略扩展名大小写。文件修改时间晚于同会话上次回合结束时间才算本回合写过，首回合用会话登记时间并给设备时钟留 2 秒余量。其他人同期写入也可能命中。
- 截至该回合结束，同一 Coordinator 已交同名同大小的 Artifact 就不提醒，即使目录不同。等长改写可能漏报。同路径有旧版时附上最近的编号。由 Router 判断是否让 Worker 补交，程序不代交。
- 界面只看「在不在」，不看是谁写的：截图、生成的页面、`git diff` 出来的文件都是命令产生的，不在 Agent 写文件的记录里。

## 附件

用户的话可以带附件（图片等文件），对 Router 说和对 Worker 说都可以。

- 字节存在 host 那里。程序把副本放到 Coordinator 所在的设备上，话里的占位符换成设备上的路径。做法沿用 Issue 的附件。
- entry 的内容里只记每个附件的 ID（entry 写入后不改，而路径要等文件送到设备上才有）。名字和设备上的路径在附件自己的记录里，送给 Agent 时由程序换进话里。
- 用户发给 Router 的图片随当批输入一起送，Router 直接看得到（2026-12-15）。超过一次能带的张数，后面的话留到下一批。简报和回读更早的 entry 只有路径。
- 别的文件给名字和路径。Router 打不开文件时（`isolated`，默认），文字文件的内容附在这句话末尾，回读这句话时也附（2026-12-25）：合计 16 KB 以内附全文，超过的每个附开头 2 KB 和结尾 6 KB，中间由 Worker 去读。写法见 `kb/docs/agent-messages.md`「附件」。
- 它把话交给 Worker 时，路径跟着文字走；有读文件工具的 Agent 自己打开看。

## 取消还没送出的话

用户能取消自己说过、但还没交给任何人的话（2026-12-16）。

- **能取消的**：发给 Router 的，还没进任何一批；发给 Worker 的，附件还在送，或在等同一个 Worker 前面的话。Coordinator 要打开着。
- **不能取消的**：Router 正在处理的一批（它停下、等额度或等设备时也一样），已经写进 Worker 会话的（设备离线时等着的也算），对 Question 的回答，交回请求，系统记录。
- 交出去和取消都是同一个库里的一个事务，两者只有一个成功。晚了一步就照常处理，告诉用户取消不了。
- 取消后 entry 留在 Thread 里，记成不会再送，原因是 `cancelled`。Router 和 Worker 完全看不到它：不进 batch、会话输入和简报，按 E 编号也读不到。因为别的原因没送出的话不隐藏。
- 说那句话时已经发生的事不撤销：重新启用的 Worker、因此取消的 Question、接管状态都照旧。接管后只说过一句、又取消了，算没谈过。
- 排在它后面的话照原来的顺序接着送。重复取消同一条不报错，时间不变。

## 打断 Router

用户能停下 Router 正在做的那一批（2026-12-23，`kb/plans/2026-12-23-router-interrupt/index.md`）。界面上的「打断」和「立刻发送」是同一个命令。

- **打断是一批的第三种结局**：批记 `interrupted`，不重试，不算停下，不通知。请求之后会话丢了、出错、撞额度或结果不明，都按被打断收尾。抢在打断前面做完的照常是回复。
- **请求记下的那一刻起，这一批的写调用全部拒绝**，读取照常。不靠设备多快停下。之前生效的不撤回，已经发给 Worker 的话也不收回。被拒绝过写调用的一批，即使自己正常结束，也按被打断收尾。
- **命令带批号。** 那一批已经结束时什么都不改，不会停掉下一批。会话还在启动或设备够不着时先记着，能打断了再发。发出后 15 秒（只算设备够得着的时间）没停下，换一条会话，带着简报接着走。
- 停下时写一条 `router_interrupted`：`words` 是被打断的用户的话，`calls` 是这一批里已经生效的写调用，`left` 是这一批里还没处理的别的 entry。`left` 不为空时是 `act`，否则是 `info`。这一批的 entry 不放回队列，由这条记录告诉 Router 接着处理。连着打断两次，前一条的 `words` 和 `left` 并进后一条。
- **之后等不等用户**：排着用户给 Router 的话或回答，马上建下一批，排着的一起送。没有就等 5 分钟，这期间别的 entry 都排着。用户说话、回答 Question 就结束等待；静默已读、只搁置文件、`@名字` 和会话内的话不算。
- 界面不给这条记录单独画一行，也不算进「还排着 N 条」：被打断的那一块末尾写「你打断了这一轮」，后面接已经发给谁的话不会收回、还有几条会接着处理。

## 存和送

- 存全文。
- **不送的**有两种，给 Router 拼简报时也不带：
  - `worker.call`。Worker 对 Task 的操作，Router 从它回复里的纪要知道（带着原因），再自己去读 Task。一条条同步过来的状态不带原因，还会让 Router 看到建了一半的计划。交 Artifact 的那一条也不送：这一回合交了哪些，附在它的 `worker.turn_end` 上。不送，但 Router 和有完整上下文的 Worker 要找时搜得到、读得到（Q52，`04-mcp.md`）。
  - 接管期间的私密消息、私密回合及相关送达失败。Router 的工具也读不到它们。接管和交回各记一条 `info`，只有带总结的交回计入输入。
- 全文送给 Router 的：用户的话、`full_context` 的 Worker的回复。
- 别的 Worker 的回复：不超过上限就全文送。超过了就截断：末尾多留，开头少留，中间省略，并写明省略了多少字。上限按实测定。
- **Router 没有读全文的工具**，两种模式下都没有。截断后的内容不够它定下一步时：
  - 先追问写这段回复的那个 Worker。它有完整的 context，能提炼出结论，比把几千字倒进 Router 的 context 好。
  - 它已经归档、问不了，或者需要的是判断而不是复述，由 Router 按现有材料判断，必要时另派 Worker 核查。
  - `in-project` 的 Router 有 `Read` 和 Bash，Worker 把长报告写成文件时它自己读得到。不堵：意思是不提供这个工具，不是防止它读到。
- Router 读 Task、Worker、更早的 entry 时，返回的也是截断过的内容，加上关联对象的 ID，它顺着 ID 找回上下文。

已知的缺口：`verify` 的长报告经 Router 转给 `execute` 时可能丢细节。把一条回复的全文直接转给另一个 Worker 的做法在备选里，见 `../alternatives.md`。
