---
created: 2026-11-24
updated: 2026-12-25
tags:
  - testing
  - verification
---

# 测试：写哪种、写到什么程度、怎么收尾

写给要写测试、修偶发失败或给开发任务收尾的人，包括 agent。回答：这段代码该写哪种测试，测试写到什么程度算完，偶发失败怎么修，托管检查什么时候跑，收尾的总结和提交说明里写什么。

根 `AGENTS.md`「测试」列出收尾命令。按改动核对 [可靠性清单](reliability-checklist.md)，界面范围见 [Storybook](storybook.md)，包内测试看模块的 `AGENTS.md`。

## 什么时候用哪台

收尾的重测试从当前工作区根目录发起。只换运行机器，原有的范围、全量检查授权和失败处理规则照旧。包内命令、发布脚本和外部贡献者指南里的本机写法仍有效。

| 任务 | 默认命令 | 测试机用不了时 |
|---|---|---|
| 每次收尾，查术语和受影响的单测 | `pnpm test:remote unit --changed` | `pnpm test --changed` |
| 核心页面故事和浏览器交互 | `pnpm test:remote stories` | `pnpm test:stories` |
| 涉及托管专属代码 | `pnpm test:remote hosted --changed` | `pnpm test:hosted --changed` |
| 分期工作的最终验证 | `pnpm test:remote all` | 等测试机恢复，急用先问用户，获准后才在本机跑 `pnpm test:all` |

- 在本机包目录用 `pnpm test test/<文件>` 跑开发中的 1–3 个相关文件。按文件或故事名筛选也用包内命令。类型检查在本机根目录跑 `pnpm typecheck`。单独的 `pnpm test:deploy` 留在本机，远程 all 已包含 deploy，也可用 `pnpm test:remote deploy` 验证测试机。
- 真实 Agent 联调、`pnpm stack`、dev 和 live 走查、发布脚本里的托管检查仍在本机。
- unit 和 hosted 支持 `--changed [<基准>]`，默认基准是 HEAD。省略 `--changed` 会跑整组。unit 选中改动的包和 `package.json` 里依赖它们的包；有的测试按路径引用别的包的源码，依赖里看不出来，另外带上（`scripts/test-run.ts` 的 `LOADED_BY_PATH`）：改了 `apps/server` 还会跑 `apps/web` 和 `packages/connection`（核对接口指纹，改了接口没加 `API_VERSION` 会失败），改了 `packages/coordinator` 还会跑 `apps/web`。远程命令带上暂存、未暂存和未跟踪文件，排除被忽略的未跟踪文件。同步后可继续编辑。末尾提示代码变化时，结果只覆盖当时的快照。
- 测试机地址和工具目录见[多设备说明](multi-device.md#测试机上的远程测试)。从 01:10 到 06:00 前按测试机当地时间暂停接单。
- **19:00–24:00 照常用测试机，同一时间只跑一组**（用户 2026-12-25 定）。那时有人在用测试机，要避开的只是会弹出窗口的 GUI 测试。`pnpm test:remote` 的各组都在后台跑，不弹窗口：浏览器全是 headless，打开浏览器、选文件夹窗口和系统授权在测试里都用替身（2026-12-25 核对过）。以后加了会弹窗口的测试，写在这里，避开这段时间。

### 排队和取结果

测试机以较低优先级最多同时跑两组，19:00–24:00 最多一组。unit 和 deploy 共用一个检出目录，stories 和 hosted 共用另一个。all 同时占两处，一边依次跑 unit、stories、deploy，另一边跑 hosted。19:00–24:00 每个任务都占两处，all 的四组也依次跑；19:00 前已经开始的照常跑完，还在排队的到 19:00 或 24:00 按新的规矩重新等。排队不算测试机用不了，等着就行，不回本机跑。Server 用 6 个测试进程。等候时终端显示在等谁和已等多久，`pnpm test:remote status` 可查正在跑和排队的任务。根命令摘要里的排队时间只计进入检出目录之后的测试锁等待。

看命令退出码和末尾的「本机日志和截图」。在发起命令的工作区打开 `tmp/test-runs/remote-<任务 ID>/`，`exit` 是测试退出码，`1/tmp/test-runs/`、`2/tmp/test-runs/` 是各组日志，失败截图按原相对路径放在编号目录里（如 `2/apps/web/.vitest/attachments/failure-screenshots/`）。只改文档的 unit 只查术语，没有选中测试时看终端输出和 `exit`，不会生成组日志。用 `pnpm check:terminology` 看术语保留理由和未分类行。

摘要里「运行期间 1 分钟负载峰值」下面还有三行，用来分清高负载是谁造成的：

- **起跑时 1 分钟负载**：起跑时就高，说明峰值里有上一组测试或别的程序留下的部分。本机测试的摘要也有这一行，下面两行只有测试机有。
- **测试机的另一条道**：起跑时另一处检出目录有没有任务在跑，运行中有任务的时间占多少，括号里是哪几组。对方在装依赖、检出代码也算在跑。跑 all 时，自己占的另一处也这样算。19:00–24:00 另一处只是占着，写「空闲」。
- **我们的测试之外平均占 CPU**：两处测试以外的所有程序平均用了几个核，只有总数，不记是哪个程序。每 5 秒看一次，两次之间起了又退的程序数不到，所以可能偏低。macOS 自己的系统进程也算在内。2026-12-22 拆开量过：机器空着时所有程序合计约 0.6 核，我们在跑时光系统进程就占 0.9 到 2.5 核（看到的大头是 Spotlight 建索引），别的项目占 0.1 到 2.1 核。所以 3 核以下说不准是谁，超过 3 核多半有别的项目在跑。

取不到时那一行写「没取到」和原因，不影响测试和退出码。deploy 的摘要没有负载这几行。

- **75 表示没有测试结果**。连接失败、中途断线、临近休眠或准备失败都可能返回 75。不记失败、不记通过，不会自动切回本机。按上表处理，保留原基准。即使终端给出 all 的本机命令，也要先等恢复或取得用户同意。
- 130 表示中断。其余正常完成的测试沿用原退出码。测试失败先读日志，只补跑失败文件，不因失败换机器重跑。通过时沿用命令打印的 `Verified:` 建议。

### 会话里的浏览器测试会假失败

在 Vibench 会话里跑 `pnpm test:stories`，机器一忙就会有几条失败，每次不固定。常见的是等元素超时，和动画、过渡还没走完就断言。**先别当成回归，也别为它改测试**：

1. 用 `pnpm test:remote stories` 跑同样的范围，按那边的结果算。
2. 测试机用不了时，把命令放进自己的临时 launchd 任务：plist 放在临时目录，写 `ProcessType` = `Interactive`、`RunAtLoad`、`WorkingDirectory`、输出文件和 `PATH`、`HOME`，`launchctl bootstrap gui/$(id -u) <plist>` 启动，跑完 `launchctl bootout`。不写进 `~/Library/LaunchAgents`。这样跑会和前台应用抢 CPU，用户正在用这台电脑时先问。

原因：Agent 跑的命令比会话低一档优先级（`kb/docs/dispatcher-internals.md`「进程的优先级」），macOS 会把这一档的计时器攒到一起触发，睡 50 毫秒实际约 200 毫秒，Chromium 的计时器和帧都受影响。Bun 和 Node 自己的计时器不受影响，单元测试照常在会话里跑。`taskpolicy -l`、`-t` 恢复不了计时器（2026-12-22 实测）。

## 按代码的形状选测试

逻辑、数据、接口的行为靠单元测试守。写哪种看代码长什么样，不求数量：相似的例子堆多了，文件变慢，守住的东西没有变多。

| 代码的形状 | 写什么 |
|---|---|
| 有一条对任何输入都成立的规则：解析、编解码、起名、渲染 | 几个例子说明行为，加 property test，用生成的输入试那条规则 |
| 两份实现必须一致：假 Server 和 Server、要同步改的几处副本、优化过的和朴素的写法 | 对照测试：同一批输入给两边，比结果 |
| 结果和时间有关：超时、重试、轮询、动画 | 假时钟，或者把时限和延迟做成可注入的；不用真实的等待 |
| 其余 | 例子式测试，一条守一个行为 |

property test 用固定种子，每次输入相同，失败就是代码的问题，不会偶发；想多试一些输入时临时加大次数。写法和开关见 `packages/connection/AGENTS.md`、`packages/prompts/AGENTS.md`。

## 新测试要见过它失败

一条从没失败过的测试，不知道它守没守住东西。

- **新功能**：先写测试，看它失败，再实现。
- **修 bug**：先写复现，看它因为这个 bug 失败，再修。
- **给已有的代码补测试，或者写 property test**：把实现故意改坏一处（去掉一个检查、挪一个边界），看测试变红，再改回来。
- property test 在实现改坏之后还是绿的，多半是生成器生成不出那种输入，要改生成器。附件名截短的 bug 就是这样找到的：第一版生成器全绿，加了一种带长填充的输入才失败。

## 写完的测试

- 必须运行过。
- 单个测试文件 5 秒以内，不占满 CPU。超过了就精简（删重复、减数据量）或提效（假时钟、可注入的时限），再提交。
- 后端各包（除中转、e2e）的测试从 `@vibench/test-kit` 引入 `describe`、`it`、`expect`、`vi`，不直接 `from 'vitest'`：同一份测试要能在 Vitest 和 `bun test` 下跑。例外和它补了什么见 `packages/test-kit/AGENTS.md`。
- **各包现在在哪跑**：`protocol`、`home`、`sessions`、`coordinator`、Server 只跑 `bun test`；`http`、`connection`、`noise`、`prompts` 先 Vitest 再 `bun test`；Web、中转、e2e 留在 Vitest（`kb/plans/2026-12-07-runtime-layering/server-on-bun.md`）。命令都是包目录里的 `pnpm test [test/<文件>]`，Bun 的版本和参数由脚本定：不要直接敲 `bun test`。
- **要给 `bun test` 加 preload，直接写进命令，不用 `BUN_OPTIONS`**：在包目录里运行 `mise exec -- node ../../scripts/test-lock.ts bun test --isolate --preload <绝对路径> -- test/<文件>`。`BUN_OPTIONS="--preload <路径>" pnpm test` 会让 `bun test` 变成运行 `package.json` 里的 `test` 脚本，也就是它自己，2026-12-22 因此耗尽过一台 Mac 的内存和磁盘（#165）。现在测试命令再次进入自己时立刻退出（退出码 2），并打印该用的命令。
- **Server 的 `bun test`**：每个文件一个隔离的环境（`--parallel`，默认用一半的核，`VIBENCH_TEST_WORKERS` 改，安静模式是 2），单条超时 10 秒。Bun 的失败行是 `(fail) …`；测试之外的报错（定时器里抛的、测试跑完才到的 rejection）只有一块 `# Unhandled error between tests`，没有 `(fail)` 行，用例数照样全过，但退出码是 1，根目录命令的摘要会列出它和文件名。逐字快照用 `VIBENCH_UPDATE_SNAPSHOTS=1` 录（`bun test -u` 不起作用）。

## 修偶发失败

偶发失败都记在[偶发的测试失败](../flaky-tests.md)，一条测试一行。碰到没改过的文件偶发失败，在那里记一笔就行，不在手上的任务里查。

- **靠确定性复现，不靠连跑**：用假时钟、注入的延迟或放慢某一步，让原测试稳定失败；修完它通过就是证据。
- 按机制修了却复现不出来的才连跑，不超过 5 次；没修的不连跑。连跑一次只跑一组（`taskpolicy -b` 只降优先级，不减总量）。
- **原因不明的，开单独的限时排查**，条件固定：
  - 只查，不改产品代码。
  - 最多试 3 个思路。
  - 占 CPU 的运行一次只跑一组，每次不超过 3 分钟，累计不超过 20 分钟，不连跑。
  - 到限就停。交三种结果之一：确定的复现和原因；没复现，但在测试里留了记录点，卡住或超时的时候自己打印停在哪一步，表里写明抓到什么就能判断什么；两样都没有，写明试过什么。
- **限时查过两次还没结果的**：只影响测试的，删掉这条测试，提交说明里写它原来守什么、试过什么。留着一条时好时坏的测试，别人会学着不看它的失败。可能牵涉产品的，留着，并在测试里留记录点。
- 不 skip、不加 sleep、不放宽时限、不加重试：这几样都只是让失败出现得少一些。
- 常见的原因和修法在 `kb/docs/reliability-checklist.md` 的 R3。

## 托管检查什么时候跑

`pnpm test:remote hosted --changed` 日常开发不跑，只在改了托管专属的代码时：中转、隧道、登录与通行密钥、配对、推送、页面沙箱（含里面显示的文件和 plan 内嵌预览）、托管外壳与 service worker、Web 的构建配置和依赖。`apps/e2e/src/hosted-changes.ts` 说不跑就不跑。

其余改动（含 `API_VERSION`）由 `deploy_all.sh` 默认跑的构建前检查和 `pnpm test:remote all` 拦；发布时按组跳过见 `kb/docs/deployment.md`「一次发布全部」。

## 全机排队

以下是本机命令的规则。只有用户要使用本机时才给本机根测试加 `--quiet` 或设 `VIBENCH_TEST_QUIET=1`。远程命令不接受 `--quiet`。

Claude Code 跑根目录测试时，从一开始就用 Bash 的 `run_in_background: true`，避免排队加运行超过前台命令时限。等后台任务结束后检查退出码和摘要，再启动同一任务的下一组测试。

根测试结尾和 `tmp/test-runs/<命令>-*.log` 里会显示「排队 12.000s，运行 8.125s」。排队从第一次等名额算起，没等就是 0，摘要的总用时仍不含排队。独立运行包内测试时，终端和工作区根目录的 `tmp/test-runs/packages.log` 每次各记一行，带结束时间（UTC）、包路径、命令和这两段用时。根测试带起的包共用名额，不重复记。

用 `pnpm test` 和各包的 `pnpm test:…`。根目录测试（`test:deploy` 除外）、浏览器测试（含 noise）、`pnpm e2e` 和大包整包测试按先后排队，全机最多同时跑两组，第三组等空位。排队时立即提示，可让命令在后台排着，先做别的事。循环每轮单独调用。`pnpm typecheck` 直接运行，不占测试锁。普通测试指定 1–3 个完整文件路径不用等，home、http、prompts、protocol、connection、test-kit 整包也不用等。

`scripts/test-lock.ts` 保留旧锁作为第一个名额，旧 worktree 只用它。新脚本还能用第二个名额，前面有旧脚本排队时也能用。根命令的子测试共用名额。持锁进程退出后，仍在跑的子进程组继续占用名额。同一工作区里会写 `pnpm-exec-summary.json` 的两组测试要错开。结尾显示运行期间采到的 1 分钟负载峰值和起跑时的负载。手动排障可设 `VIBENCH_TEST_UNLOCKED=1` 跳过排队和直接调用检查。

## 根目录命令撞了时限

`--quiet` 让包一个接一个跑，Vitest 1 个 worker、Bun 一次一条测试、Server 的 `bun test` 2 个工作进程，`pnpm test` 的时限从 8 分钟放宽到 20 分钟（排队等锁不算在内）。

撞了时限：不整次重跑，不调大 `VIBENCH_TEST_LIMIT_SECONDS`。

- **摘要怎么分**：只有 `pnpm test` 里逐包跑的那一步（`pnpm -r … test`）撞了时限、pnpm 没写出逐包结果时，摘要才按这次的日志把包分成三类。✓：日志里有这个包最后一段的结果行（bun test 的 `Ran …`、Vitest 的 `Tests …`；先 Vitest 后 bun test 的包要 bun test 那行），没有失败，pnpm 的 `Done` 是它的最后一行。✗：有失败计数和同一段的结果行，以 `Failed` 结束。其余都算没跑完，范围里还没开始的也在内；跑到一半已见失败的另列一行「已见失败」，Bun 的 `# Unhandled error between tests`（用例全过、退出码 1）也列在那里。其他根目录命令、脚本那一步（`node --test scripts/test/*.test.ts`）撞了时限不分类，只有「超时」和最后几行输出。
- **这个分类是按日志文本推断的，只是尽力而为**：日志里 pnpm 自己写的行和包自己打印的行没法区分。已知两种人为构造的情形会误判 ✓：包自己打印的普通输出里恰好有 `Tests …` 结果行，再加一行同样前缀的 `Done`；同一个包在一份日志里启动了第二轮，而第二轮的启动行被截断。正常的一次 `pnpm -r test` 里包只跑一轮，也不会自己打印这种行，所以平时不会碰到；拿到 ✓ 又对结果有疑问时，到那个包目录里 `pnpm test` 补跑一次。撞时限也可能来自主动中断或 `pnpm test:all` 里的 unit 步骤，其他步骤的失败行也可能出现在摘要里，别把它们当成 unit 的结果。
- **补跑**：✓ 的不重跑；✗ 先查失败再改；没跑完的到各自的包目录里 `pnpm test` 逐个补跑，「已见失败」的先查那一条。再看摘要里有没有「没有运行（时限 … 已到）」的步骤，比如脚本的测试，也要补跑。
- **尾注**：补跑后用 `pnpm test:remote unit --changed` 取得 `Verified: unit`，回本机时等机器空闲后去掉 `--quiet` 再跑。改动范围要和补跑时一致，文件又改过就按新范围验证。机器一直忙，就在「验证」一行写明哪些包是逐包补跑的，尾注照实写。

## 收尾：总结里固定三行

开发任务收尾，在根目录跑完 `pnpm test:remote unit --changed`（或回本机跑对应命令）和 `pnpm typecheck` 之后，总结里（私有会话归档 的总结，没有就是最后的回复）写这三行。没有内容的写「无」，不省略：做验证的人和协调者先看这三行，缺一行就得回头问。

```
验证：<跑了哪些命令，各自的结果>
核对：<命中核对清单的哪几项，各自的结果>
没验证：<该验而没验的，和原因>
```

例：

```
验证：pnpm test:remote unit --changed 通过，pnpm typecheck 通过，pnpm test:remote stories 通过（143 条）
核对：R3 新测试用假时钟，没有真实等待；R7 不适用，没改显示文字
没验证：iOS Safari 上键盘弹出时的布局，Chromium 里验不了
```

前两行照 `pnpm test:remote unit --changed` 或本机对应命令结尾打印的写：它列出命中的核对项和日志路径。核对项是按路径和关键字猜的，以清单各项的「触发」为准。

## 提交说明的 `Verified:` 尾注

改代码的提交带一行 `Verified:`，写这份代码是怎么验的（`git commit --trailer "Verified: unit"`）。可以写几个，逗号分开。

| 取值 | 意思 | 谁告诉你 |
|---|---|---|
| `unit`、`stories`、`hosted`、`deploy` | 对应的根目录测试命令通过了 | 命令通过时结尾打印 |
| `e2e` | 真实 Agent 的场景通过了 | 自己写 |
| `walkthrough` | 在 `pnpm stack` 上走查过 | 自己写 |
| `manual` | 在 dev 组、故事或截图里看过 | 自己写 |
| `none` | 没验，说明里写原因 | 自己写 |

只改文档的提交和 merge 不用带。`pnpm verified [<范围>]` 列出没带的。

## 相关

- `scripts/remote-test.ts` 和 `scripts/remote-test-host.sh`：快照、排队、运行和回传。
- `scripts/test-run.ts`：根目录的测试命令，结尾的核对项和建议的尾注。
- `scripts/reliability-checklist.ts`：核对项是怎么猜的。
- `scripts/verified.ts`：尾注的取值和 `pnpm verified`。
- `packages/connection/test/support/property.ts`：property test 的种子和次数。
