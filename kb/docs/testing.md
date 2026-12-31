---
created: 2026-11-24
updated: 2026-12-29
tags:
  - testing
  - verification
---

# 测试：写哪种、写到什么程度、偶发失败怎么修

写给要写测试或修偶发失败的人，包括 agent。回答：这段代码该写哪种测试，测试写到什么程度算完，偶发失败怎么修，提交说明的 `Verified:` 尾注写什么。

跑哪些命令、什么时候跑、失败了怎么办，只看根 `AGENTS.md`「测试」和命令自己打印的话。界面测什么见 [Storybook](storybook.md)，测试机本身见[多设备说明](multi-device.md#测试机上的远程测试)。

## 按代码的形状选测试

优先写一条走真实路径的测试，用真实的 Server、数据库或渲染出来的页面验证行为。进程内就能跑通的，不用另起进程。规则复杂、输入组合多时，再给纯函数补例子和 property test。

| 代码的形状 | 写什么 |
|---|---|
| 有一条对任何输入都成立的规则：解析、编解码、起名、渲染 | 几个例子说明行为，加 property test，用生成的输入试那条规则 |
| 两份实现必须一致：假 Server 和 Server、要同步改的几处副本、优化过的和朴素的写法 | 对照测试要把同一批输入交给两边实际跑过，比较结果。只跑一边和手写的预期比，不能证明两边一致 |
| 结果和时间有关：超时、重试、轮询、动画 | 假时钟，或者把时限和延迟做成可注入的；不用真实的等待 |
| 其余 | 一条例子守一个行为。新增前先看能不能并进已有文件，能替掉哪条旧测试 |

对照测试可以像 [deckContract](../../apps/web/test/support/deck-contract.ts) 那样，把同一段操作分别交给[真实的 HTTP 接口](../../apps/server/test/deck-http-contract.test.ts)和[假 Server](../../apps/web/test/deck-fake-contract.test.ts)，核对同一份预期。

界面文字只在措辞本身就是规则时才逐字断言，例如删除提示必须说准会删掉什么。要验证走了哪个分支，就断言状态或类型。

property test 用固定种子，每次输入相同，失败就是代码的问题，不会偶发；想多试一些输入时临时加大次数。写法和开关见 `packages/connection/AGENTS.md`、`packages/prompts/AGENTS.md`。

## 新测试要见过它失败

一条从没失败过的测试，不知道它守没守住东西。

- **新功能**：先写测试，看它失败，再实现。
- **修 bug**：先写复现，看它因为这个 bug 失败，再修。
- **给已有的代码补测试，或者写 property test**：把实现故意改坏一处（去掉一个检查、挪一个边界），看测试变红，再改回来。
- property test 在实现改坏之后还是绿的，多半是生成器生成不出那种输入，要改生成器。附件名截短的 bug 就是这样找到的：第一版生成器全绿，加了一种带长填充的输入才失败。

## 写完的测试

主要读取确实需要多查固定几次时，调整 `apps/server/test/perf-budget.test.ts` 中该项的查询上限，在提交说明里写清原因，四份数据仍不能比一份多查。

- 必须运行过。
- 单个测试文件 5 秒以内，不占满 CPU。超过了就精简（删重复、减数据量）或提效（假时钟、可注入的时限），再提交。
- 后端各包（除中转、e2e）的测试从 `@vibench/test-kit` 引入 `describe`、`it`、`expect`、`vi`，不直接 `from 'vitest'`：同一份测试要能在 Vitest 和 `bun test` 下跑。例外和它补了什么见 `packages/test-kit/AGENTS.md`。
- **各包现在在哪跑**：`protocol`、`home`、`http`、`prompts`、`work-report`、`sessions`、`coordinator`、Server 只跑 `bun test`；`connection`、`noise` 先 Vitest 再 `bun test`；Web、中转、e2e 留在 Vitest（`kb/plans/2026-12-07-runtime-layering/server-on-bun.md`）。命令都是包目录里的 `pnpm test [test/<文件>]`，Bun 的版本和参数由脚本定：不要直接敲 `bun test`。
- **要给 `bun test` 加 preload，直接写进命令，不用 `BUN_OPTIONS`**：在包目录里运行 `mise exec -- node ../../scripts/test-lock.ts bun test --isolate --preload <绝对路径> -- test/<文件>`。`BUN_OPTIONS="--preload <路径>" pnpm test` 会让 `bun test` 变成运行 `package.json` 里的 `test` 脚本，也就是它自己，2026-12-22 因此耗尽过一台 Mac 的内存和磁盘（#165）。现在测试命令再次进入自己时立刻退出（退出码 2），并打印该用的命令。
- **Server 的 `bun test`**：每个文件一个隔离的环境（`--parallel`，默认用一半的核，`VIBENCH_TEST_WORKERS` 改），单条超时 10 秒。Bun 的失败行是 `(fail) …`；测试之外的报错（定时器里抛的、测试跑完才到的 rejection）只有一块 `# Unhandled error between tests`，没有 `(fail)` 行，用例数照样全过，但退出码是 1，根目录命令的摘要会列出它和文件名。逐字快照用 `VIBENCH_UPDATE_SNAPSHOTS=1` 录（`bun test -u` 不起作用）。
- **不要对还没结束的 promise 写 `expect(promise).rejects` 或 `.resolves`，加了 `await` 也一样**：Bun 会就地再转一次事件循环，把别的还没处理的通知丢掉，同时在跑的用例等不到自己的子进程退出，一直卡到时限（T207 稳定复现：24 个通知只到 1 个）。先等它结束再断言，例如 `expect(await run().catch((e) => e.message)).toBe(…)`。

## 修偶发失败

偶发失败都记在[偶发的测试失败](../flaky-tests.md)，一条测试一行。碰到时怎么记、哪些要查，以那张表开头的说明为准。忙时超时只记次数；原因不明的才排限时排查，每周最多 3 个，排不上的留在表里。

- **靠确定性复现，不靠连跑**：用假时钟、注入的延迟或放慢某一步，让原测试稳定失败；修完它通过就是证据。
- 按机制修了却复现不出来的才连跑，不超过 5 次；没修的不连跑。连跑一次只跑一组（`taskpolicy -b` 只降优先级，不减总量）。
- **原因不明的，开单独的限时排查**，条件固定：
  - 只查，不改产品代码。
  - 最多试 3 个思路。
  - 占 CPU 的运行一次只跑一组，每次不超过 3 分钟，累计不超过 20 分钟，不连跑。
  - 到限就停。交三种结果之一：确定的复现和原因；没复现，但在测试里留了记录点，卡住或超时的时候自己打印停在哪一步，表里写明抓到什么就能判断什么；两样都没有，写明试过什么。
- **限时查过两次还没结果的**：只影响测试的，删掉这条测试，提交说明里写它原来守什么、试过什么。留着一条时好时坏的测试，别人会学着不看它的失败。可能牵涉产品的，留着，并在测试里留记录点。
- 常见的原因和修法在 `kb/docs/reliability-checklist.md` 的 R3。

### 会话里的浏览器测试会假失败

在 Vibench 会话里、在本机跑浏览器测试（`apps/web` 里的 `pnpm test:stories`，或带 `--local`），机器一忙就会有几条失败，每次不固定。常见的是等元素超时，和动画、过渡还没走完就断言。**先别当成回归，也别为它改测试**：

1. 在根目录用 `pnpm test:stories` 到测试机上跑，按那边的结果算。
2. 测试机用不了时，把命令放进自己的临时 launchd 任务：plist 放在临时目录，写 `ProcessType` = `Interactive`、`RunAtLoad`、`WorkingDirectory`、输出文件和 `PATH`、`HOME`，`launchctl bootstrap gui/$(id -u) <plist>` 启动，跑完 `launchctl bootout`。不写进 `~/Library/LaunchAgents`。这样跑会和前台应用抢 CPU，先问用户。

原因：Agent 跑的命令比会话低一档优先级（`kb/docs/dispatcher-internals.md`「进程的优先级」），macOS 会把这一档的计时器攒到一起触发，睡 50 毫秒实际约 200 毫秒，Chromium 的计时器和帧都受影响。Bun 和 Node 自己的计时器不受影响，单元测试照常在会话里跑。`taskpolicy -l`、`-t` 恢复不了计时器（2026-12-22 实测）。

## 提交说明的 `Verified:` 尾注

`Verified:` 写这份代码是怎么验的（`git commit --trailer "Verified: unit"`）。可以写几个，逗号分开。

| 取值 | 意思 | 谁告诉你 |
|---|---|---|
| `unit`、`stories`、`hosted`、`deploy` | 对应的根目录测试命令通过了 | 命令通过时结尾打印 |
| `e2e` | 真实 Agent 的场景通过了 | 自己写 |
| `walkthrough` | 在 `pnpm stack` 上走查过 | 自己写 |
| `manual` | 在 dev 组、故事或截图里看过 | 自己写 |
| `none` | 没验，说明里写原因 | 自己写 |

`pnpm verified [<范围>]` 列出没带的。

## 相关

- `scripts/remote-test.ts` 和 `scripts/remote-test-host.sh`：测试机一侧的等待、快照、排队、运行和回传。
- `scripts/test-run.ts`：根目录的测试命令，选在哪跑、选哪些包（`unitChanged`），结尾的提示。改选包的规则先读那里的注释。
- `scripts/test-passed.ts`：通过记录，一个包的测试读了哪些东西。测试新读了包外的文件，而路径是用变量拼的，写进 `READS`。
- `scripts/reliability-checklist.ts`：核对项是怎么猜的。
- `scripts/pitfalls.ts`：动手前按文件查，和包测试结尾的「老坑」（按还没提交的改动列，只是提醒）。
- `scripts/verified.ts`：尾注的取值和 `pnpm verified`。
- `packages/connection/test/support/property.ts`：property test 的种子和次数。
