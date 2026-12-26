# Prompts（发给 Agent 的文字）

`@vibench/prompts`：Server 和 Coordinator（`packages/coordinator`）用自己的话发给 Agent 的全部文字，以及把它们拼起来的规则，只有这一份。Server、Storybook 的假 Server、联调检查（e2e）、Dispatcher 的真实 claude 测试和命令行（`vibench --help` 和 `vibench skill` 的读命令）都调它的入口。总 plan 见 `kb/plans/2026-11-12-agent-prompts-package/index.md`；第 2 期把文字搬进来（`kb/plans/2026-11-12-agent-prompts-package/prompts-package.md`），第 3 期收成按会话的入口（`kb/plans/2026-11-12-agent-prompts-package/prompts-assembly.md`）。哪些文字是用户的、哪些是 Server 拼的，见 `kb/docs/agent-messages.md`。

## 规则

- **只放纯函数和文字**：不读数据库、不做 IO（`fetch`、`WebSocket` 等都不用），不引用 `node:*` 和 Node 的模块，不用 `Buffer`、`process`、`require`、`globalThis`，不读时钟、不取随机数。它要在 Node（Server、e2e）、浏览器（Storybook）和 Bun（Dispatcher 的测试、命令行）里都能运行。只用静态导入（不用 `import()`、`import.meta`、副作用导入），相对导入不出 `src/`；包外只引用类型（`@vibench/http`、`@vibench/protocol`）和附件占位符的规则（`@vibench/connection/attachments`）。`test/boundaries.test.ts` 守着这几条：它先把注释、字符串和正则抹掉再查，提示词里出现这些词不算；查法本身的负例也在里面。
- **发给 Agent 的文字只在这里**：Server 和其他地方不再写一份，也不自己拼。取值（从数据库读出 Issue、会话、plan）和业务判断（能不能交 plan、带不带设计 skill、是不是同一台设备、Agent 还在不在等）在调用方，结果作为入口的输入传进来；包把兜底（例如没填时的 `None.`）、零件的拼接和 `origin` 一起给出。
- **包外只引用入口** `src/index.ts`，不引用里面的文件；`package.json` 只导出 `"."`。入口只导出下面五组和提示词页要的东西，零件（`blocks/`）和默认文字（`defaults/`）不导出。本包自己的测试可以直接测零件。
- **包不抛 Server 的错误**：`checkPrompt` 返回给人看的说明（没有问题时为 `null`），由 Server 和假 Server 包成各自的错误。
- **不改措辞**：真要改措辞，同一个提交里更新本包的五份主流程逐字快照（`packages/prompts/test/messages/`，在 `packages/prompts` 里运行 `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test`，diff 就是给人审的改动）和 `kb/docs/agent-messages.md`（只在规则变了时）。第五组的快照在 Coordinator 包（`packages/coordinator/test/messages/`，在那里 `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test test/messages.test.ts`）。只是重构时不加 `VIBENCH_UPDATE_SNAPSHOTS=1`，快照对不上就是改错了。
- **要和 Claude Code 自己的输出逐字一致的原句**（执行 plan 的第一条消息到记录那一句为止，之后的 `FINISH_REPORT` 是 Vibench 加的；拒绝工具的原话、额度重置后继续、「Questions asked」的格式）：外部依据是录音或测试里写出的原文，只在本包的测试里留一处（`test/execution.test.ts`、`test/answers.test.ts`、`test/originals.test.ts`），别处的测试用入口算出期望。只有本包用的录音放在 `test/fixtures/`；`chat-about-this.json` 等 Server 的测试也用，留在 `apps/server/test/fixtures/`，本包的测试按相对路径读。
- 重复的句子只在逐字相同时合成一个常量；不相同的（例如 Claude 和 Codex 的引语）各留一份，名字写明是哪个 Agent 的。

## 入口（`src/index.ts`）

| 组 | 入口 | 输入 | 模块 |
|---|---|---|---|
| 1. 会话的开始 | `composeLaunch({ message, system? })` → `text`、`images`、`origin`、`sessionNote`、`systemAppend` | `message` 按 `kind` 分：`initial`、`execute`、`merge`、`rebase`、`review`、`verification`、`reporter`、`manual`；`system` 是放置说明（已拼好，存在会话上的那份）和会话说明的输入，Reporter 没有 | `sessions/<kind>.ts`，`sessions/message.ts` 是共同的结果 |
| 2. 系统说明 | `composePlacementNote`（worktree说明）、`composeSessionNote`、`systemAppend`（两段怎么接） | `WorktreePlacement`、`SessionNoteInput` | `sessions/system.ts` |
| 3. 会话进行中 | `composeReply` | `ReplyInput` 按 `kind` 分：`answers`、`answer`、`revision`、`permission_denied`、`declined`、`continue`、`usage_limit_continue`、`background_timeout`；按 `agent`、`native`、`detached` 选文字 | `sessions/replies.ts` |
| 4. 会话模板的草稿 | `composeDraft` | `DraftInput`：`planning`、`design`（两份）、`rework`、`verification`、`review`、`own` | `sessions/drafts.ts` |
| 5. Coordinator 的 Router 和 Worker | `routerSystemPrompt`、`workerAppend`、`workerFirst`、`workerMessage`、`workerTurnText`、`taskApprovalWarning`、batch、Status 和工具的说明与返回 | Worker 的名字、role 和 Task 写开关，Task 状态和认可编号等由调用方读取。用户的新消息原样拼入输入 | `coordinator/` |

另外导出：提示词页的 `CATALOG`、`TEMPLATE_VARIABLES`、`REWORK_SESSION_NAME`、`renderPrompt`、`renderSegments`（同一次扫描的分段结果，给弹层的编辑器显示变量标签）、`checkPrompt`；命令行的读命令表 `READ_COMMANDS`、`READ_OTHER_ISSUE`（只给 `vibench skill` 和 `vibench --help` 用。会话内的 `skill` 列默认条目，完整帮助优先用条目的 `help`，其中包含下载的 `--force`）；Issue 的材料树 `renderIssueTree`（会话说明的 `{{issueMaterials}}` 和 `vibench tree` 共用，两边逐字相同）；调用方在文字之外也用的规则 `isBlank`、`shownTitle`、`LOCATOR_REPLIES`、`LOCATOR_TOOLS`；各入口的输入类型。Reporter 的 `recentTools` 超过 `LOCATOR_TOOLS` 时给总数和读完整回合的命令，做事会话的 `turnChanges` 给时间范围和设备查到的 git 改动。

一条会话的首条消息和系统说明只在创建时调 `composeLaunch`，存在会话上；重试和恢复发存的原文，只用 `systemAppend` 把存着的两段接起来，不再拼。

**第五组**是 Coordinator 包发给 Router 和 Worker 的文字（总 plan `kb/plans/coordinator/index.md`，第 5 期 `coordinator-loop.md`）：

- 文字放 `src/coordinator/`，每个文件一样东西（`router.ts` 系统提示词、`batch.ts` batch 和重试时附的一段、`status.ts` Status 读出来的样子、`board.ts` 信息板各行及首条输入里其他 Worker 的摘要、`tools.ts` 工具的说明、返回和拒绝、`thread.ts` 统一 Router 简报、`list entries` 和 `read_status` 最近记录的写法、`preference.ts` 共用 role 和模型列表、`worktree.ts` Coordinator 的 worktree：工具的说明、返回、拒绝，会话开在里面的说明，三种系统记录、`own-guidelines.ts` 一个 Coordinator 自己的 guidelines：上限、改一条、比出改动和各处的文字（Web 也用它的上限和改法）、`brief.ts` 换会话简报各段的文字和拼法，压到预算内由 Coordinator 包决定、`acceptance-page.ts` 验收页和 plan 页的写法、格式和上限，两种页不同的地方在 `PAGE_KINDS` 一张表（校验在 Coordinator 包，读这里的上限）、`clocks.ts` 时钟记录给 Router 看的文字（含直接谈时等用户的 `conversation_idle`），多久由 Coordinator 包算好传进来、`direct.ts` 用户直接对 Worker 说话的那一批（G1a 起）给 Router 看的系统记录（G2 的 `handed_back`、G3 的 `worker_reactivated` 、G4 的 `interrupt_requested` 和用户打断 Router 的 `router_interrupted`）、程序取消 Question 的原因、「用户在和它直接谈」和混着的回合那一句，快照在 Coordinator 包的 `test/messages/direct-talk.txt`、`hand-back.txt`、`interrupt.txt`、`router-interrupted.txt`）。不是可编辑的提示词，不进 `CATALOG`。
- 提醒的列表、Status 段和到点记录共用同一行格式（`board.ts` 的 `reminderLine`）。留提醒、取消和拒绝的回执在 `tools.ts`，逐字快照在 Coordinator 包的 `test/messages/reminder-tools.txt` 和 `clock-records.txt`。
- 函数只收自己声明的数据（`RouterBatchInput` 这样的类型），不引用 Coordinator 包的类型和表：包里的行怎么变成这些输入，是 Coordinator 包 `src/composer/` 的事。
- 本包的 `test/coordinator.test.ts` 只断言结构（有哪些段、条件分支、空的时候），不断言散文原文；原文只由 Coordinator 包的逐字快照守着，改措辞只动一处。会带上用户的话的入口（`composeRouterBatch`）在 `test/verbatim.property.test.ts` 有一条。

## 结构

| 位置 | 内容 |
|---|---|
| `src/index.ts` | 上面的入口，按组排，开头的注释说明每组 |
| `src/sessions/` | 每种会话、系统说明、回复、草稿各一个模块：从零件和默认文字拼出一种东西，只做拼装 |
| `src/blocks/` | 零件：Issue 与会话的事实和模板变量（`facts`）、发起接力的会话（`requester`）、附件占位符（`attachments`）、`Continue.` 与额度重置后继续（`resume`）、后台任务超时被停（`background`）、设计页面规范（`design-page`）、执行 plan（`execution`）、批注拼成的驳回理由（`plan-review`）、提问的答案（`answers`）、Claude 和 Codex 的回复文字（`claude-replies`、`codex-replies`）、命令行用法（`cli-usage`）、Reporter 的回报用法（`report-usage`）、会话说明的零件（`session-note`）、Issue 的材料树（`issue-tree`）、worktree 说明（`worktree`）、Reporter 提示词里的回复和工具调用（`reporter`）、总结还没找到时的说明（`summary`） |
| `src/defaults/<key>.ts` | 10 段可编辑提示词的默认文字、变量说明、示例值、必需变量；`template.ts` 是会话模板共用的变量和示例 |
| `src/catalog.ts` | `CATALOG`：提示词页按顺序列出的 10 段，标题、用途、默认文字、变量、示例、必需变量 |
| `src/render.ts` | `PromptValues`、`renderSegments`（一次填完，分成模板文字和各变量的值，值里的 `{{…}}` 不再渲染）、`renderPrompt`（把段拼起来）、`checkPrompt`、`NONE`（`None.`） |
| `src/text.ts` | `isBlank`：用户填的内容是不是只有空白（Server 的 `domain/text.ts` 从这里重新导出） |
| `src/fold.ts` | Web 和 Router 简报共用的长消息折叠，阈值和不能切开的附件范围由调用方传入 |
| `src/coordinator/` | 第五组：Coordinator 发给 Router 和 Worker 的文字（见上） |

## 新增一种会话（或一种 Server 代发的文字）

1. 在 `src/sessions/` 加一个模块：输入类型（带 `kind`）和拼装函数，零件放 `src/blocks/`，可编辑的默认文字放 `src/defaults/` 并加进 `CATALOG`。
2. 首条消息：把输入类型加进 `index.ts` 的 `MessageInput`，在 `composeMessage` 里加一支；会话进行中的文字加进 `ReplyInput` 和 `composeReply`。
3. 本包的单元测试覆盖它的每个分支。
4. Server 在 `apps/server/src/domain/prompt-inputs.ts` 加取值，调用处只调入口；主流程的逐字快照放在本包 `test/messages/`（新文字用 `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test` 录一次，看过 diff 再提交）。
5. 假 Server（`apps/web/src/storybook/fake-server/`）和 e2e 的核对（`apps/e2e/src/`）按自己的假数据组同样的输入，调同一个入口。
6. `kb/docs/agent-messages.md` 的表里加一行（场景、`origin`、模块、测试）。

## 开发

```bash
pnpm test          # 本包的测试（bun test），一秒左右
pnpm typecheck
```

`test/verbatim.property.test.ts` 是 property test（fast-check，固定种子，写法和探索用的 `VIBENCH_PROPERTY_RUNS` 见 `packages/connection/AGENTS.md`）：用户写的内容经每个入口原样出来、`renderPrompt` 只填一遍，用带首尾空白、`{{…}}`、`$&`、占位符的生成文字来试。新增会带上用户文字的入口时在这里加一条。

文字有没有变，看本包的快照：在 `packages/prompts` 里 `pnpm test`（不加 `VIBENCH_UPDATE_SNAPSHOTS=1`）。
Worker 的系统追加、第一条输入（`coordinator_first_input`）、带 Task 的后续输入（`coordinator_router`）、交回时的总结指令（`WORKER_HANDBACK`，`coordinator_handback`，快照 `test/messages/hand-back-instruction.txt`）、恢复和额度到点的自动输入、回到 Router 的回复和事件在 `coordinator/worker.ts`。工具说明与业务拒绝在 `work-tools.ts`、`refusals.ts`，按编号引用的原话怎么接在正文后在 `quotes.ts`。逐字快照在 Coordinator 包的 `test/worker-text.test.ts`，原话的 property test 在本包的 `test/verbatim.property.test.ts`。

Worker 连着失败到线的系统记录由 `workerEventText` 取调用方给的计数，保留出错和送达事实，并说明已停止自动拉起。`workRefusalText` 的 `worker_failing` 带计数、最近错误和询问用户的下一步，并说明用户直接对它说一句它就会回来（G4）。这两处文字的快照在 Coordinator 包的 `test/messages/worker-failure-words.txt`。

`interrupt_worker` 的说明和返回在 `work-tools.ts`，它的两种拒绝（`worker_background_only`、`worker_not_working`）在 `refusals.ts`。工具说明的快照在 Coordinator 包的 `test/messages/router-tools.json`，返回和拒绝的快照在同目录的 `interrupt.txt`。
