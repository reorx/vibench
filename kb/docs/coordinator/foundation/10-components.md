---
created: 2026-11-26
updated: 2026-12-25
tags:
  - coordinator
  - foundation
  - data-model
---

# 10 component

component（组件）是 Coordinator 运作中数据层面的一块：结构固定，Agent 用工具写。Panel 是 UI 的词，留到设计界面时用：每个 component 有它自己的 Panel 来展示。

## 六个 component

| component | 一条是什么 | 谁写 | Worker 能读吗 |
|---|---|---|---|
| Status | 整个 Coordinator 只有一条 | Router | 能 |
| Tasks | Task `T3`，见 `09-task.md` | 内容：Router，或开了 Task 开关的 Worker。`status`：Router。notes：Router，和手上有这个 Task 的 Worker（D292） | 能 |
| Decisions | Decision `D12` | Router | 能 |
| Flags | Flag `F3` | Router | 能 |
| Questions | Question `Q4` | Worker 提题；Router 放行、新写和取消；用户回答；程序在一种情况下取消 | 能。可列出所有题，每行带答案、有没有整组补充和关联它的 Decision，按题号读题目、选项、答案及整组补充。Status 分列 `proposed` 和 `open` 的题 |
| Artifacts | Artifact `A3-1` | Worker 交。交了不改 | 能 |

- **面向用户的面板由 Router 把关。** Worker 可以提题，不能放行，也不能写 Status、Decisions、Flags，也不能改 Task 的进展：Router 每个 turn 都在场，所有信息都经过它。Router 的每次写入是 Thread 上的一条 `router.call`，变化的过程自带历史。Artifacts 是例外，由 Worker 直接交：文件在 Worker 手里，Router 看不到文件的内容，把不了这个关。Task 的 notes 是另一个例外（D292）：做它的 Worker 能往上加一句进度，因为 Router 在 Worker 的回合中途看不到进度；note 只陈述、不判断，`status` 照旧只由 Router 改（`09-task.md`「notes」）。
- **这六个 component 是一块公共的信息板。** Worker 可以直接发消息协调，要知道用户定过什么、整体做到哪了、别人在动哪里，自己读，不用 Router 在话里转述。Router 的话可以写成「按 `D12` 来」。
- **读取分两级**：列出时每条一行，要看哪条再按短 ID 读全文。
- 提示词里只说有这些工具、需要时查，不要求一上来全读。Worker 看到别处的 Flag 可能顺手去修，只靠提示词，不加机制。

## Status

恢复工作或重新弄清现状时第一个看的东西，看完就知道全貌。一次读取有两部分：

- **写的**：`goal`（要做成什么、范围）、`summary`（做到哪了）、`next`（接下来是什么）。
- **现算的**：Tasks 每条一行（带最新一条 note）、`active` 的 Worker（名字、role、手上的 Task 的短 ID、目录、state）、`proposed` 和 `open` 的 Question、`open` 的 Flag、最近 20 条 Decision（`chose` 的全文，更早的只写条数）、最近几条 Artifact（ID、标题、谁交的）、最近若干条 entry。

同一份东西用在三处：Router 和 Worker 用工具读；新 session 的第一条输入以它开头；界面上是它的 Panel。

Router 读到的另有没到点的提醒、这次采用的配置和设备上能用的模型。

**Worker 读到的不带最近的 entry。** 那是给 Router 恢复工作用的：里面是 Router 和用户的对话、别的 Worker 的回复，对一个 Worker 又长又无关。

## Decision

用户用自己的话明确做出、后续工作要遵守的决定，由 Router 记下。来源有三种：

- **聊天**：关联那条用户消息。
- **答题时的整组补充**，说了题目没问的事：关联那次回答的 entry。
- **与 Worker 直聊**：接管期间的原话 Router 看不到，依据 Worker 的转述记，关联它看得到的那条回复。

聊天或整组补充改变了某道题的答案时，那道题也一起关联，从 Decision 能查到它推翻的是哪一题。

Question 自己保留用户的答案，不抄成 Decision。用户在单道题里自己写的回答也算答案。只有答案改变或结束已有 Decision 时才新记一条，说明变化，关联这个 Question 和旧的 Decision。旧记录保留。

这条由 `record_decision` 把关，不只靠提示词。`links` 里有题号或用户回答（`user.answer`）的 entry 时，还要有下面任一种，否则调用被拒绝：

- 已有的 Decision（`D` 编号）；
- 用户的聊天消息（`user.message`）；
- 带整组补充的那次回答。

程序只看关联指向什么，不判断内容有没有超出题目，那由 Router 判断。Worker 的转述不算用户自己的话，和题号一起关联时照样被拒绝。

`advisor` 的设计和工作安排不算用户决定，deputy 替用户答的题也不算：不能凭它记 Decision，不能凭它认可 Task 或文件。

字段：选了什么、为什么、谁定的、`links`。

## Flag

Router 认为用户迟早要知道、又不该埋在 Thread 里的事：瓶颈、没验的和延后的、范围外的发现、风险和限制。

字段：标题、影响、`blocking`（是不是正挡着工作）、现在怎样、`status`（`open`、`closed`）、`links`。

工作在等只有用户能做的操作时，Router 开 `blocking` Flag，在 `state` 写明具体步骤。用户答应做也要保留。用户说做好了或 Worker 查到已经生效后，Router 关闭 Flag。

**`blocking` 的 Flag 必须在 `links` 里写明它挡着哪个 Task**，否则工具拒绝（2026-12-22，T250）。写明的 Task 在 Flag 关闭之前不进 Task 的检查，见 `12-sessions-clock-faults.md`「时钟」。以前开的、没写 Task 的照旧开着，只是挡不住检查。开着的 Flag 不能改 `links`，要把没写 Task 的改成 `blocking`，关掉重开。

**用户能报告一个 Flag 已处理**（2026-12-24，[规划](../../../plans/2026-12-24-flag-handled/index.md)）。报告是发给 Router 的一条 `user.message`，`handled` 写明是哪个 Flag，可以带附言，没写就是默认的一句「请先验证一下，再决定要不要关。」。关不关仍由 Router 决定。

- Flag 上记下是哪条消息报告的（`reported`），不是新的 `status`。有它的 Flag 不等用户：不在「等你处理」里，不通知。挡着的 Task 照样挡着。
- Router 读到之后有三种做法：关掉；要验证就用 `update_flag` 的 `checking` 标明，每次更新都带着，直到有结果；写明用户还要做什么（不带 `checking` 的更新），这时 Flag 重新等用户，挡着工作的再通知一次。读到之前的更新不算答复。
- 读到报告的那个回合结束时什么都没做，记一条 `flag_reminder` 提醒 Router 一次。下一个回合还没做，就当作没报过，Flag 重新等用户，挡着工作的再通知一次。
- 正在验证的 Flag 等的是 Coordinator：它不拦 Task 的检查和全局静默，验证没了下文时由它们提醒 Router。
- 用户取消了还没读到的报告，当作没报过，不通知。已经关闭的 Flag 也能报告（别的页面可能还没更新），消息照发，不记在 Flag 上。

## Question

需要用户做决定或提供信息时，Worker 用 `propose_questions` 提 1 到 6 道 `proposed` 的题。只有 Router 能放行。用户接管期间拒绝提题，Worker 在回复里直接问。归档时仍待发或待答的题列给 Router 处理。

**一次提一组**（D301）：`ask_user` 一次放行或新写 1 到 6 题。`release[]` 只接受同一 Worker 提的待发题号，不能带 `for_worker`。放行不改题的内容。新写用 `questions[]`，这几题是一组（Question group）。一组替同一个 Worker 问，或者都不是替哪个 Worker 问的；相关的问题放在同一次里问。每题仍是一个 Question，有自己的短 ID（Q1、Q2…）、字段和 `status`；组不是新的 component，没有自己的状态，也没有 Router 能调的组操作。一组只通知用户一次（`prd.md` 5.8「通知」）。

字段：问题、影响（不答会怎样、现在挡着什么）、options、建议、替哪个 Worker 问的（`links`）、`status`（`proposed`、`open`、`answered`、`skipped`、`cancelled`）、回答、谁取消的和原因。一组提交时还可以带一段整组的补充，参与这次提交的题都读得到。列出问题时，答过的题直接显示答案，答过和跳过的题还标出有没有整组补充、有哪些 Decision 关联了它。读一道题也列出关联它的 Decision。这样从题这一头就能看到后来的决定，编号只表示有关联，是推翻还是引用要打开那条 Decision 看。替一个 Worker 问的，程序另在 `links` 里记下提题回合的回复，找不到时用最近已送达的回复：答题面板上的材料从这里推出来，Router 不用填，见 `08-thread.md`「Question 在 Thread 上」。Router 自己新写的题，程序在 `links` 里记下这一批里各个 Worker 的回复和题里写了编号的 Task：待答期间，这些 Task 和这些 Worker 手上的 Task 不进 Task 的检查。

- **题里写了设备上的路径时只提醒**。用户在答题面板里打不开它，所以工具返回里请先把文件交成 Artifact。题照常建，内容不改。已经问出去的题不会带上之后才交的 Artifact，所以给 Router 的提醒还请它在 Worker 交了之后取消仍待答的题，用带版本的编号代替路径重新问。程序不自动取消，也不自动补。
- **Router 能放行、新写、读和取消**。不能改；要换一个问法，就取消了重提。
- **取消**：后来的信息让这个问题不用答了，Router 取消它，写一句原因。按题取消，不取消整组；Question 不抹掉，`status` 变成 `cancelled`。
- **程序取消的只有一种**（D248，2026-12-16 收窄到接管期间）：用户接管了一个 Worker，又在它的 session 里对它说话时，与它有关的 `proposed` 和 `open` 的 Question 由程序取消，原因写用户直接去和它谈了，Thread 上记一条 `system.event`（`info`）。用户已经在和提问的那一个当面谈，这一组问题留着只会一遍遍通知用户。取消错了（用户说的是别的事）不要紧：Worker 会在对话里接着问。只点接管、没接管时在会话里说话、`@名字` 都不触发：回复照常到 Router，由它自己取消。
- **回答**（D301、D303）：用户在答题面板里逐题选一个 option，或者直接写一段话（也可以两样都交），选了不发出，一组最后一次提交。提交时没答的题不挡提交：程序把答了的记到各自的 Question 上，`status` 变成 `answered`；没答的变成 `skipped`，离开等待，不再通知，要不要再问由 Router 定。提交时已经 `cancelled` 的题不动。回答作为**一条** `user.answer` entry 先到 Router，里面每题一项，没答的写没有回答；Router 为这一组只被叫醒一次。
- **等回答的时钟在 Question 上**，不在 Worker 上：有的 Question 不是替哪个 Worker 问的。只有 `open` 计入等待，从放行或新写时算起。一个 Coordinator 共用一个再提醒时钟（D305）。

### deputy 先看

autopilot 开着时，要问用户的题先给 deputy 看（[规划](../../../plans/2026-12-24-autopilot/deputy.md)）。它只交两样判断，后果由程序按一条固定的线定：

- **能不能替用户选**（`leave`）：选了推荐的那一项，以后改得回来才能替。要公开、花钱、删除、批准文件、改变用户定过的事这类都不能。
- **有几成把握用户也会选推荐的那一项**（`sure`，0 到 100）。

能替而且不低于 70 的，当场选推荐的那一项。其余的留给用户，一直等，之后不再给 deputy 判断。它从不换成别的选项，也不自己写答案。

- `status` 不加新值，另有一个字段 `deputy`：`judging`（在它手里，还是 `open`，不算在等用户，也不通知）、`left`（留给用户，带理由和把握；没看成的两样都是空）、`decided`（`answered`，`answeredBy` 是 `deputy`）。
- 一组里没有 `judging` 的题了，才为留给用户的题通知一次，时间从这一刻算。打开 autopilot 之前就问了、通知还没发完的也一样：先停下，看完改成只说留给用户的那几题。已经发出或看过的不再发。
- **用户的回答优先**。它看的时候用户答了，它之后的判断不起作用，`deputy` 停在 `judging`，留作比较。用户提交了同组别的题，还在它手里的不算跳过。
- **改**：它选的题，End 之前用户随时能改（提交时带 `change`）。没列出来的题不动。回答的记录里写着原来选的是哪一项（`changed`），Router 让 Worker 把照原来做的部分改过来。
- **没看成**：5 分钟没有判断、它的回合没交判断就结束了、送不进去、没有能用的模型，都立刻或到点留给用户。下一道照样先交给它。
- 每次有替用户定的，Thread 上记一条 `question_decided`（`act`），Router 照着往下做。一道都没定的，这条记录只留在 Thread 上，不送给 Router。
- **关掉**（含 End）：它手里的变回普通的题，没通知过的补上通知，它归档。已经选了的保留，仍然能改。再打开还是同一个 Worker，等着的题里只有它没判断过的交给它。

它在 Thread 上留下的 entry 见 `08-thread.md`「Question 在 Thread 上」。

## Artifact

Worker 交上来的、要给用户看的主文件和它引用的文件：plan、报告、设计稿、截图、diff（`brainstorm-11.md` D267）。用户要看了它才能做判断，而它在设备上的某个目录里；交上来之后，用户在界面上就打得开。

每一版的报告类型（[规划](../../../plans/2026-12-25-report-types/index.md)）由程序和 Worker 分别给出。plan 页是方案，验收页是结果，两种页传了 `kind` 就退回。其他文件必填 `kind`，设计稿、原型、待发稿和待执行清单填 `plan`，做完的调查、分析填 `result`，附带材料填 `other`。升级前的普通文件不补类型。

验收页可以用 `follows` 指明依据的 plan 页版本。提交时核对它属于本 Coordinator 且确实是 plan 页。读取时看用户有没有对这一版或更新的版本点过 LGTM，点过就一直算批准：后来请看新版、又提了意见、搁置都不改变它，发送前取消的不算。反过来，每份结果只看最新版，仍然指向这份方案任一版的按提交顺序列出，内容清理后仍保留关系。

字段：ID、标题（Worker 起的，一行）、要用户看什么（`for_user`，一行，最多 200 个字符，可省）、原路径、文件名和类型、大小、谁交的、在哪一回合交的、快照的引用、时间。

- **Worker 用 `submit_artifact` 交**：给一个路径和一个标题，一次一个主文件，返回 ID。路径可以在项目目录之外（临时目录里的也行）。每个 Worker 都有这个工具；Router 没有。
- **交的那一刻存一份快照。** 程序在工具返回之前把文件从设备上读回来，字节存在 host 那里。之后原文件改了、删了、Worker 归档了、worktree 清了，Artifact 还是交的时候的样子。路径不存在、不是一个文件、超过大小上限，工具当场拒绝并写明原因，不产生 Artifact；Worker 看得到，改了再交。
- **同一路径再次提交会增加版本**（取代 D268）。同一个 Coordinator 里换 Worker 也沿用编号。第一版 `A3-1`，之后是 `A3-2`、`A3-3`。每版快照固定。升级前同一路径有多个编号时，保留旧编号，接在最大的编号后面。只在最新版本的会话、回合、标题、内容和 `kind` 也一致时复用该版。
- **程序记录和文字里的编号**。程序和 Agent 一律写全版本，旧记录里的 `A3` 固定为 `A3-1`。用户说 `A3` 时指当时的最新版。工具只接受带版本的编号，读 `A3-2` 只列该版，附总版数和最新编号。
- **一个 Artifact 是一个主文件，加它引用的文件（D273）。** 主文件是 HTML 或 Markdown 时，收主文件目录及子目录内的本地相对引用。收进来的 HTML、Markdown 和 CSS 再看一层。整组共用 30 秒，含主文件最多 50 个文件、16 MiB。引用文件没收进来时说明原因，主文件照常提交。每版保留整组快照，只改引用文件也会产生新版。
- **截图分两种。** 做到一半、要用户看了才能定的，写进一个 Markdown 文件，每张一句看什么，交这一个文件。只作佐证的留在工作目录，回复里写路径。做完以后给用户看的结果，写成下面的「验收页」。
- **它属于交它的那个回合。** 这一回合交了哪些，程序附在这个回合的 `worker.turn_end` 上（ID、标题、原路径），Router 从那里知道。Thread 上显示在哪条回复旁边、答题面板里该带哪些材料，都从这一个事实推出来，不另记关联（D269 到 D271）。
- **读**：Router 和每个 Worker 都能列出、按 ID 读一条（标题、谁交的、原路径）。读不到快照的内容：要看内容，自己按原路径去读，读到的是文件现在的样子。Router 的话可以写成「照 `A3-1` 实现」。

交 Artifact 的调用记成 `worker.call`，不送给 Router（`08-thread.md`「存和送」）。Worker 忘了交、只在回复里写了路径时的底线，见 `08-thread.md`「回复里提到的文件」。

### 请用户审阅

要用户看一个文件时用它，不发 Question（[规划](../../../plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md)）。请求跟着文件走，不跟版本：一个文件在表 `crd_reviews` 里最多一行，只记它现在的状态。

| 状态 | 怎么来的 | 接下来 |
|---|---|---|
| `waiting` | Router 用 `request_review` 请用户看 | 球在用户手里，和 `open` 的 Question 一样计入所有「等你」 |
| `lgtm` | 用户点了 LGTM | 只认可这一版。Router 可以拿这条消息作 Task 的 `approval_entry` |
| `comments` | 用户写了意见，没人请的文件也算 | Router 原样转给该处理的 Worker |
| `shelved` | 用户搁置 | 不算认可，不计入「等你」，等它的工作先停着，用户重新提起之前不再请 |
| `withdrawn` | Router 用 `withdraw_review` 撤回，要写原因 | 用户不用看了 |

- **等的时候交了新版**，仍是同一条请求，用户看到最新版。Router 不用再请。
- **能不能处理**：LGTM 要有请求且没撤回，搁置要文件还在等，否则返回 `review_not_open`。写意见没有前提。处理过的文件上再写意见，状态变成 `comments`。
- **状态是从 Thread 得出的**。每一步在写 entry 的同一个事务里更新表。用户取消还没送出的消息，或附件送不到设备时，从头读这个 Coordinator 的记录重算。一条 property test 守着两边一致。
- **程序写事实，判断留给 Router。** Worker 的回合记录、用户的处理和回答、Status、列表里，程序写明文件在等、被搁置、已有新版，以及还有什么在等用户。不拦 Worker，也不拦 `done`。
- **Task 的证据**：用户认可的 Task，证据是标 `done` 之前用户给过 LGTM、为这个 Task 交的每一份文件，一次点完或分几次点都一样，`done` 引用的是哪一条也一样。同一份文件取最后 LGTM 的那一版，之后又写了意见或搁置的不列。引用的那条消息里 LGTM 的文件一律列出，哪怕是为别的 Task 交的。`done` 之后说的不改变证据。

### 没看过的文件

请用户审阅只管 Router 请过的。没请的文件，程序记下用户打开过没有（[规划](../../../plans/2026-12-25-unreviewed-artifacts/index.md)），这样用户看得出哪些自己没看过，Router 也会被提醒一次。

- **交给用户看的文件**：两种页、`kind` 是 `plan` 或 `result` 的文件，以及写了要用户看什么的文件。别的文件不管打开过没有。
- **打开过**：用户在查看器里显示了这一版，记第一次的时间（`crd_artifacts.opened_at`）。Agent 读文件不算。有这项记录之前交的都填成它交的时刻，当作看过，但不对 Agent 说打开过。
- **没看过**（`unopened`）：交给用户看的文件，最新一版没打开过，内容还没清理。现算不存，给网页的读取、Router 的 `list` 和 `read`、文件的检查用同一个判断（`components/unopened.ts`）。交了新版从头算，旧版打开过不顶用。
- **不算「等你」**：不进 Deck 的「等你处理」，不通知，不挡 Task，也不改审阅的状态。打开不等于认可。
- 没人请他看的，由文件的检查列给 Router 一次（`12-sessions-clock-faults.md`「时钟」）。

### 验收页

一件事做完，用户打开就能判断的一页（[规划](../../../plans/2026-12-21-worker-questions-and-artifact-loop/verification-evidence.md)）。它是一个 Artifact 版本的内容，不是新的 component：请用户看、LGTM、写意见、搁置都照上面的规则，返工就是同一路径的下一版。

- **文件**。名字以 `.acceptance.json` 结尾，最大 64 KB。写着开头（`summary`）和 1 到 12 项（`items`）。每一项有编号（`C1`）、标题和一个结论（`result`）：`done`、`not_done`、`not_checked`、`needs_user`。可以有说明（`note`），和可看的（`now`、`before`，各是同目录的一张图或一段原文）。格式和上限写在 `submit_artifact` 的说明里，数字只在 `packages/prompts/src/coordinator/acceptance-page.ts` 的 `PAGE_LIMITS`。
- **不合格就不收**。程序只查算得出的：字段、长短、个数、图在不在、是不是图、有没有重复。一次列出全部问题，写明是哪一项的哪一处。写得好不好由写法说明、独立验证的 Worker 和 Router 把关。同目录别的引用规则不适用：页上的图有一张没收进来，整页不收。
- **存什么**。整份内容存在这一版的 `crd_artifacts.page`，图清理之后文字还在。核对的结果存在 `crd_artifacts.page_checks`（见下）。别的都在读的时候从 Thread 算。
- **要用户看什么**由程序从 `needs_user` 的项取，写进 `for_user`。Worker 自己传了 `for_user`，页里却没有这样的项，就退回。
- **Router 读得到整页的文字**。它打不开文件，所以 Worker 的回合记录里带着开头、各项的标题、结论和说明，写明有图还是有原文。
- **对一项提意见**。意见可以指到一项（`{ to: "A9-2", item: "C5", text }`），编号要在那一版里。用户提了意见、没有给 LGTM，又有 `needs_user` 的项在这一版上一直没提到，Router 收到的话里会列出来，不当成同意。给 LGTM 时页上有没做到的，也列给 Router。
- **没表态的项留到新版**。交新版时程序看紧挨着的上一版：标着 `needs_user`、没有意见指着它、那一版也没有 LGTM 的项，在新版里没有了或不再是 `needs_user`，返回里点名一次，不拦提交，页上也不标。写在整页上的意见不算提到了某一项，搁置不算表态。用户在对话里说过的，程序看不到，由 Worker 判断还要不要留。
- **「你上次说」**。新的一版带着用户对之前各版说过的话，一字不改。一句话留到用户在更新的一版上又写了意见，或给了没有附意见的 LGTM。搁置不算。那一项在新版里没有了，话还在，标明这一版没有写到它，交的时候也提醒 Worker。对完整的 plan 或别的附带文件里一段说的，写明是哪个文件，附上那一段当时的原文。
- **Task 的页**。为哪个 Task 交过一版，就是哪个 Task 的页，指到最新的一版。Task 做完之后用户又提意见，Router 另建 Task 去改，两个 Task 都指到改完的那一版。一个 Task 有几份页时取最近交的。
- **是不是独立验证过**，按版本算。下面任一种都算：这一版是开了独立检查的 Worker 交的；Task 是凭它那一回合认可的；Router 请用户看这一页或标 `done` 时，这一版之后在它的 Task 上最后结束回合的是它。还在验，或验完又改了，不算。
- **程序核对图和原文**（`files/page-checks.ts`，API 186）。看两件事：图最后一次改动之后有没有打开看过，原文有没有在工具的结果里出现过。交的时候，返回里点名没有的，Worker 当场能补。交它的那个回合结束时再看一次，结果就此定下：页上那一项下面有一行小字，Router 读到的回合记录和 `read` 里也写明。不改结论，不拦提交，也不说明图和原文错了。看的是交过这一页的所有 Worker 的全部会话。Worker 自己写进文件的字、命令里的字，和读这一页的文件读到的字，不算出现过。
- **没把握就不标。**
  - 整页都不标：有一条会话的记录读不到或不全，或有一条会话把活交给过别的 Agent（子 Agent 做了什么不在记录里）。
  - 图不标：改动之后打开过页外的别的图，拼图或整页截图里可能就有它；它是复制、裁剪或转换出来的，而在那之前打开过图，看的可能就是原图；设备没给出它的改动时间。
  - 原文不标：有一行找得到，或一共不到 12 个字（一个字母算半个），或有一条结果太长、存的时候截断过。

验收页的写法给谁：会改项目文件、又不能建 Task 的 Worker，在常驻说明里。独立检查的 Worker 拿页和产品对一遍，页写错了就改了再交。没有页不算缺，不拦 `done`。

### plan 页

用户审阅的简版叫「方案」，附带的详细文档叫「spec」（[规划](../../../plans/2026-12-22-plan-page/index.md)）。它是验收页的第二种，格式、校验、存储、请用户看、LGTM、意见、「你上次说」和「没表态的项留到新版」都用上面的规则。不同的只有下面这些，放在 `packages/prompts/src/coordinator/acceptance-page.ts` 的 `PAGE_KINDS` 一张表里。

| | 验收页 | plan 页 |
|---|---|---|
| 文件名 | `.acceptance.json` | `.plan.json` |
| `plan` | 没有 | 必填，Markdown spec 的路径，按 `submit_artifact` 的路径规则认 |
| 新的样子写在 | `now` | `after` |
| 结论 | `done`、`not_done`、`not_checked`、`needs_user` | `planned`、`needs_user`、`unsure`、`left_out` |
| 第一项 | `done` 或 `needs_user` | `planned` 或 `needs_user` |
| 必须有说明的 | `needs_user` | `needs_user`、`unsure` |
| 各组最多 | `done` 5，`needs_user` 3 | `planned` 5，其余各 3 |

- **哪一种不另存**。`crd_artifacts.page` 里有 `plan` 的就是 plan 页，所以没有迁移，以前的页都是验收页。接口上写明 `kind`。
- **spec 跟着一起交**。程序在交的时候读那份 spec，连同它引用的同目录文件放进这一版的 `plan/` 下，相对位置不变（`plan/index.md`、`plan/mockups/a.html`）。先收图，再收 spec，最后收它引用的文件，一起算 30 秒、50 个文件和 16 MiB。spec 读不到或放不下，整页退回，和别的问题一次说全。它引用的文件没收进来只列出原因。只改 spec 也会产生新版。
- **给实现的人**。Worker 的回合记录和 `read` 里多一行 spec 在设备上的绝对路径，Router 把它和批准的版本号交给实现的 Worker。
- **Task 的页**。一个 Task 两种页都有时取验收页，不论先后。只有 plan 页时取它。
- **没有谁验的**。上面写的还没做，`checked` 是 `null`，「没做到」也只算验收页。
- **只核对图**。页上的文字还没做出来，一定找不到出处，所以不核对原文。
- **页和 spec 是不是一回事，程序不查**。写法要求交之前两边逐条对。实现的 Worker 发现矛盾就停下来问。批准过的页上每一项，做完时都要在验收页或回复里有交代。这些都只写在写法里，不拦提交，也不拦 `done`。

plan 页的写法给谁：不是只读、也不做独立检查的 Worker，能建 Task 的也有。他们写的每份 spec 都随方案一起交，草稿也是，不再单独交。

## 公共规则

- 每条数据有创建和更新的时间；有 `status` 的另存进入当前 `status` 的时间。
- 第一版对用户只读，要改就告诉 Router。例外是回答 Question 和处理请他审阅的文件。
- 在查看器里处理文件会写一条给 Router 的 `user.message`，不修改 Artifact 或 Question。按版本从可见消息的 `refs` 读取已发批注。交新版后，旧批注留在原版。
- 批注可以写在主文件上，也可以写在跟着收进来的 Markdown 上，后一种带着它在这一版里的路径（`file`）。没带的文件和不是 Markdown 的不收。

## 不是 component 的

- **Task 的证据**：标 `done` 时带的是一条 entry 的 ID。那条 entry 所在的回合交了 Artifact 的，界面在 Task 上一并列出（`09-task.md`）。把文件直接挂在 Task 上的做法在备选里，见 `../alternatives.md` 第 8 条。
