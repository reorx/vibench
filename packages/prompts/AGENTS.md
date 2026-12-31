# Prompts（发给 Agent 的文字）

`@vibench/prompts`：集中维护 Server 和 Coordinator（`packages/coordinator`）发给 Agent 的自拟文字与拼接规则。Server、Storybook 的假 Server、联调检查（e2e）、Dispatcher 的真实 claude 测试和命令行（`vibench --help` 和 `vibench skill` 的读命令）都调它的入口。总 plan 见 `kb/plans/2026-11-12-agent-prompts-package/index.md`；第 2 期把文字搬进来（`kb/plans/2026-11-12-agent-prompts-package/prompts-package.md`），第 3 期收成按会话的入口（`kb/plans/2026-11-12-agent-prompts-package/prompts-assembly.md`）。哪些文字是用户的、哪些是 Server 拼的，见 `kb/docs/agent-messages.md`。

## 规则

- **只放纯函数和文字**：不读数据库、不做 IO（`fetch`、`WebSocket` 等都不用），不引用 `node:*` 和 Node 的模块，不用 `Buffer`、`process`、`require`、`globalThis`，不读时钟、不取随机数。它要在 Node（e2e）、浏览器（Storybook）和 Bun（Server、Dispatcher 的测试、命令行）里都能运行。只用静态导入（不用 `import()`、`import.meta`、副作用导入），相对导入不出 `src/`；包外只引用类型（`@vibench/http`、`@vibench/protocol`）和附件占位符的规则（`@vibench/connection/attachments`）。`test/boundaries.test.ts` 守着这几条：它先把注释、字符串和正则抹掉再查，提示词里出现这些词不算；查法本身的负例也在里面。
- **发给 Agent 的文字只在这里**：Server 和其他地方不再写一份，也不自己拼。取值（从数据库读出 Issue、会话、plan）和业务判断（能不能交 plan、带不带设计 skill、是不是同一台设备、Agent 还在不在等）在调用方，结果作为入口的输入传进来；包把兜底（例如没填时的 `None.`）、零件的拼接和 `origin` 一起给出。
- **包外只引用入口** `src/index.ts`，不引用里面的文件；`package.json` 只导出 `"."`。入口只导出五组和提示词页要的东西，零件（`blocks/`）和默认文字（`defaults/`）不导出。本包自己的测试可以直接测零件。
- **包不抛 Server 的错误**：`checkPrompt` 返回给人看的说明（没有问题时为 `null`），由 Server 和假 Server 包成各自的错误。
- **不改措辞**：真要改措辞，同一个提交里更新本包的五份主流程逐字快照（`packages/prompts/test/messages/`，在 `packages/prompts` 里运行 `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test`，diff 就是给人审的改动）和 `kb/docs/agent-messages.md`（只在规则变了时）。第五组的快照在 Coordinator 包（`packages/coordinator/test/messages/`，在那里 `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test test/messages.test.ts`）。只重构时在 `packages/prompts` 跑 `pnpm test`，不加 `VIBENCH_UPDATE_SNAPSHOTS=1`，快照必须一致。
- **要和 Claude Code 自己的输出逐字一致的原句**（执行 plan 的第一条消息到记录那一句为止，之后的 `FINISH_REPORT` 是 Vibench 加的；拒绝工具的原话、额度重置后继续、「Questions asked」的格式）：外部依据是录音或测试里写出的原文，只在本包的测试里留一处（`test/execution.test.ts`、`test/answers.test.ts`、`test/originals.test.ts`），别处的测试用入口算出期望。只有本包用的录音放在 `test/fixtures/`；`chat-about-this.json` 等 Server 的测试也用，留在 `apps/server/test/fixtures/`，本包的测试按相对路径读。
- 重复的句子只在逐字相同时合成一个常量；不相同的（例如 Claude 和 Codex 的引语）各留一份，名字写明是哪个 Agent 的。

## 入口（`src/index.ts`）

改入口、调用方或 Coordinator 文案前读[五组入口与输入](../../kb/docs/prompts-internals.md)，仅创建时用 `composeLaunch` 生成首条消息与系统说明，重试、恢复沿用存储原文，两段说明仅用 `systemAppend` 连接。

## 结构

改文件前查[结构](../../kb/docs/prompts-internals.md#结构)对应项。改 Worker 输入、交回、失败或打断另看 [Worker 文字与快照](../../kb/docs/prompts-internals.md#worker-文字与快照)。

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
