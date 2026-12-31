# Vibench 联调检查（e2e）

本包和中转用 Node。子进程连接真实 Server（含命令行，Bun）、编译版 Dispatcher 和真实 Agent（claude、codex）。同 Web，只经 Server HTTP 操作，以 Agent 自存记录核对收到的内容。

- `kb/docs/e2e-scenarios.md`：每个场景和托管检查守什么、在哪个文件、要什么环境。新增或改了场景，同一个提交里改它。
- `kb/docs/stack.md`：`pnpm stack` 的子命令、Coordinator 试验台及阈值配置、托管模式、`check-transcripts` 核对什么。走查各步在 `kb/docs/verification-steps.md`。
- `kb/docs/live-browser.md`：`pnpm live-browser`（不是检查：agent 登录 live 托管页面的工具）。在 live 页面上做验证或改 `src/live-browser*.ts` 之前读。
- `kb/docs/e2e-internals.md`（实现说明）：一次运行怎么搭起来、每个文件做什么、测试钩子、Codex 原生记录的形状。改 harness、`check-transcripts` 或托管检查的设施之前读。

## 运行

| 命令（在本目录） | 跑什么 |
|---|---|
| `pnpm test [test/<文件>]` | 与根 `pnpm test` 相同，只测 `check-transcripts`、Agent 选择、启动环境、中继、PNG 等，跳过真实 Agent 和托管文件。 |
| `pnpm test:hosted [test/<文件>]` | 隧道与托管 Web（`vitest.config.ts` 的 `HOSTED`），真实中转和 Server、托管构建及 Playwright，无 Agent，耗时几分钟。日常不跑，按根 `pnpm test --changed` 提示执行，`--changed` 由 `src/hosted-changes.ts` 选测。 |
| `pnpm e2e [-t "S12"]` | 全部文件，包括真实 claude 的场景和托管文件。`-t` 只跑名字里带 S12 的场景，启动和清理照常。 |
| `VIBENCH_CODEX_E2E=1 pnpm test test/codex.e2e.test.ts test/codex-stack.e2e.test.ts` | Codex 的真实检查，默认跳过。C1、C4 还要 Claude。 |
| `VIBENCH_SKIP_CLAUDE_E2E=1 VIBENCH_CODEX_E2E=1 mise exec -- pnpm e2e` | 没有 Claude 额度时：不用 Agent 的检查加纯 Codex 的 C2、C3、C5 和 Codex stack。 |
| `pnpm stack <子命令>` | 再加上 Web，起一整套环境在浏览器里走查（`kb/docs/stack.md`）。 |

- **`upgrade-walk/`** 不是检查，也不在 `pnpm test` 里：在沙箱里装一台临时主机走查升级，自检是 `upgrade-walk/self-check.sh`。用它或改它之前读 `kb/docs/verification.md`「升级的走查：临时安装的主机」，先征得用户同意才能跑走查。
- **`pnpm ui-bench`** 不是检查：在 live 库的副本上量页面的快慢，不启动 Agent。用法和读法见 `kb/docs/ui-bench.md`，改 `src/ui-bench/` 之前也读它。
- **真实 Agent 的命令花用户自己的额度**，一次只跑一组，不叠在别人的测试上。改一个场景时用 `-t` 只跑它。
- **`VIBENCH_SKIP_CLAUDE_E2E=1`**（只认字面的 `1`）优先于 Claude 的启用开关：共用 Claude 会话的 `m1.e2e.test.ts`、普通 stack 的检查和跨 Agent 的 C1、C4 整组跳过，跳过项照常列在报告里，不拿 Codex 顶替。它不会顺带启用 Codex，也管不到 Dispatcher 包自己的真实驱动测试。这样通过不代表 Claude 的路径通过。
- **Codex**：换一个 codex（别的安装、注入故障的包装器）在外层设 `VIBENCH_CODEX_PATH=<绝对路径>`，`pnpm e2e` 和 `pnpm stack` 都会传给 Dispatcher。跑完在总结里写明实际的 codex 版本。
- **运行多出约 900 秒先查 `pmset -g log`**：这台 Mac 熄屏后处在睡眠与 DarkWake 交替里时，负载一高会因「Dark Wake Thermal Emergency」睡约 15 分钟，测试停在睡着的地方，醒来后握手、等待超时。不是 harness 挂住。

运行或修改托管检查前读[托管检查的注意事项](../../kb/docs/e2e-internals.md#托管检查的注意事项)，含 IndexedDB、限流、浏览器安装、通知、CDP 会话和端口隔离。

## 前提

- 本机的 claude 在 `PATH` 里并且已经登录。claude 用的是用户自己的设置、插件和 hook，hook 会照常触发（例如通知）。Codex 的检查另要 codex 已登录、模型目录预检成功。
- `mise install` 装好了 Node 和 Bun，根目录运行过 `pnpm install`。不需要、也不读写任何 `.env`。
- **Claude 的代理由 harness 显式给**：外层的 `VIBENCH_CLAUDE_PROXY`，没有就读 dev 的 `~/.vibench.dev/dispatcher.toml` 里的 `claude_proxy`（只读），都没有才是 `none`。
- **`Api.createIssue` 的默认配置**：明确提交 Claude / `claude-sonnet-5` / `high`、`initialKind: default`、`planMode: false`；规划场景传 `planning` 加 `true`。执行配置独立固定为同一组 Sonnet/high，覆盖初始配置不影响执行；execute 三项全传 null 才用产品的跟随默认。`VIBENCH_E2E_MODEL`、`ANTHROPIC_MODEL` 和 stack 的 `--model` 只是没指定模型的旧快照的进程回退值，盖不过会话的明确选择。
- **Reporter 也花额度**：每个正常回合之后都跑一次。共享 harness 把它设成 Haiku 加短提示词（`src/reporter.ts`）；要看 Reporter 行为的场景（S19–S22）自己调 `configureReporter` 换提示词或模型，做完换回来。人工 stack 保留产品默认。

## 隔离

一次运行的全部东西都在一个系统临时目录里，不碰用户的环境。每一步的细节见实现说明「一次运行怎么搭起来」。

- **Vibench 根目录是 `<临时目录>/vibench-home`**：Dispatcher 的 `VIBENCH_HOME`、编译出的 CLI（`bin/vibench`）、附件、worktree、`state_dir` 都在它下面。`startDispatcher` 和 `buildCli` 断言它在临时目录下、不是正式的 `~/.vibench`，调用方在 `env` 里给了别的就抛错。不写 `apps/cli/dist`，不用 `install-local`。
- **Dispatcher 的 HOME 是临时的**（`agent-home/`），用户的 git、ssh 配置不进来；claude 经包装器恢复本机 HOME 来用本机的登录。所以会话的 shell 里 `~/.vibench/bin/vibench` 是真实的那一份，`check-transcripts --agent claude` 的最后一项（KI-94）查 Agent 有没有用它。codex 留在临时 HOME 里，所以用户的 `~/Library/Keychains` 链接进来，不然它启动的 Chrome 每次都让 macOS 弹「Keychain Not Found」。stack 指定了 herdr session 时，只把这一个命名 session 的目录链接进临时 HOME，接管终端的 herdr 经包装器恢复本机 HOME（实现说明「一次运行怎么搭起来」）。
- **子进程不继承外层的 `CLAUDE*`、`VIBENCH_*`、`VITEST*`、`NODE_ENV`、`TEST`**（`src/run.ts` 的 `isForeign`），就像从终端直接启动。要传给子进程的变量在启动处显式给；现在的例外只有 `VIBENCH_CODEX_PATH` 和代理。
- **Agent 只在临时目录里新建的仓库里运行**，每个场景一个，不碰这个仓库。
- **Server 的端口、数据库、密钥和用户一次运行里不变**：强制结束后再启动（`killServer`、`relaunchServer`）还是同一个。主 Dispatcher 经 TCP 中继连 Server，断线靠切断中继模拟，不动两边的进程。

## 日志与清理

- 每次运行的日志在 `apps/e2e/tmp/<时间>/`：Server 和每个 Dispatcher 的输出、编译日志、`notes.jsonl`（各场景观察到的细节）、Server 的数据库、claude 的会话记录（`transcripts/`）、Codex 的记录（`codex-sessions/`）。托管检查的在 `tmp/tunnel/`、`tmp/hosted/<时间>/`，失败的测试给每个打开的页面截图。
- claude 写在 `~/.claude/projects/` 下的会话记录，结束时移到日志目录，不留在用户的 `~/.claude` 里。plan mode 里 claude 写在 `~/.claude/plans/` 的 plan 文件，这些会话的记录里写过、改过的也移到日志目录的 `plans/`；记录里没提到的是用户自己的，不动。
- 结束时（包括失败）停掉 Server、Dispatcher 和 Agent，再检查临时目录里还有没有进程在工作，有就结束它们，最后删除临时目录。
- 中途退出（Ctrl-C、测试进程被杀）时，守护进程（`src/guardian.ts`）每秒检查一次，发现测试进程不在了就做同样的清理，照样保留日志。Ctrl-C 之后 vitest 可能还会把当前场景跑一会儿，进程要等它退出后才被清理。

## 写检查的规则

- **不引用 Server 的代码**。接口类型（`src/types.ts`）照 `kb/docs/server-api.md` 另写一份；配对链接、WebAuthn 认证器同样照文档和格式另写，那边改了这里就失败。
- **Server 发给 Agent 的文字，期望一律由 `@vibench/prompts` 的入口算出**（`composeLaunch`、`composeSessionNote`、`composeReply`），输入是从会话、版本、提问读到的事实。`src/` 里只有取事实和比对，不写提示词原文、不自己拼。核对的是 Agent 实际收到的和包按同样输入拼出的是否逐字一致；措辞对不对由 Server 的逐字快照守着。
- **操作只走正式的 HTTP 接口**：不改 SQLite，不插假数据。例如给草稿选 Agent 是 `startWithAgent`（`PATCH /api/issues/:id` 再 `start`）。场景仅为 HTTP 未公开的事实只读打开本次运行的库，例如 Reporter 会话的启动配置。核对会话从 HTTP 时间线取条目，从副本取原生会话 ID、记录路径和启动通知，再读 Agent 自己的记录。
- **请求 `/api` 都带版本**：用 `Api`（登录、JSON、文件下载都带版本头）和 `PushRecorder`（版本 query）；新写的直接 `fetch` 也带 `src/version.ts` 的头，故意测缺版本的除外。
- **认不出的格式明确失败**：解析 Agent 原生记录时（尤其 Codex，`src/codex-transcript.ts`），未知的输入形状、kind、`source` 一律抛错或记不通过，不放过。真实运行里遇到新形状，先补测试再认它，并写进实现说明「Codex 原生记录的形状」。
- **新场景放进 `test/m1.e2e.test.ts`**，和别的场景共用一套 Server 和 Dispatcher，一个接一个跑；每个场景自己建仓库和项目。
- **要 Server 去问主 Dispatcher 的命令行调用用 `runCliAsync`**（`vibench issue` 会先投递附件）：主 Dispatcher 经测试进程里的中继连 Server，`spawnSync` 会把中继一起卡住。
- **短暂阻断共享中继用 `TcpProxy.withBlocked`**：等待或断言失败也会恢复连接，不拖累后面的场景。
- **自动的 stack 测试不用默认的 `tmp/stack.json`**，它属于正在走查的浏览器环境：经命令行的测试设 `VIBENCH_STACK_STATE`，直接调 `Stack.start` 的传临时目录里的 `stateFile`，结束时确认该文件已删除。
- **模拟单条 Agent 会话崩溃**用 `pnpm stack agent kill <会话 ID>`。它核对本次 stack 的进程组登记，完整操作见 `kb/docs/verification-steps.md`「W1」。
- **新加托管检查文件要登记三处**：`vitest.config.ts` 的 `HOSTED`、`src/hosted-changes.ts` 的 `E2E_FILES` 和规则；文件顶上调一次 `hostedChecks(默认选项)`。新加托管专属的源码文件或目录，也在 `hosted-changes.ts` 补一条规则（没有规则认得的路径不跑检查）。
- **在浏览器里运行的函数（`page.evaluate`）不能引用外面的变量**；它们要 DOM 类型，所以本包的 `tsconfig.json` 带 `dom` lib。
- **要缩短 Server 或中转的计时、换推送去向、改它报告的版本**，先看现有的测试钩子（`src/hosted/*-hook.ts`，Server 经 `BUN_OPTIONS=--preload`、中转经 `NODE_OPTIONS=--import` 加载，生产里不加载），见实现说明「只在测试里用的钩子」。

## 代码在哪里

各源码文件头和实现说明「代码地图」有详细索引。

- 真实 claude 场景在 `test/m1.e2e.test.ts`（沿用 M1 名）、`test/support/reporter-scenarios.ts`。Codex 和它的 stack 在 `test/codex.e2e.test.ts`、`test/codex-stack.e2e.test.ts`。
- `pnpm stack` 见 `test/stack*.test.ts`、`scripts/stack.ts`、`src/stack.ts`。共享临时目录、进程与起停见 `src/harness.ts`、`src/run.ts`、`src/server.ts`、`src/dispatcher.ts`。HTTP 和推送见 `src/api.ts`、`src/types.ts`、`src/stream.ts`。
- `test/transcript-check*.test.ts` 自造记录测 `check-transcripts`，不起 Agent。`src/transcript*.ts`、`src/codex-transcript*.ts`、`src/plan-review.ts`、`src/session-note.ts`、`src/answers.ts` 读原生记录，用 `@vibench/prompts` 算期望。
- `test/tunnel.test.ts`、`test/hosted*.test.ts` 测隧道与托管页面，带 `.e2e.` 的需 `VIBENCH_E2E=1`。`src/tunnel/`、`src/hosted/` 管中转、故障代理、参考设备、构建、浏览器和测试钩子。
- `upgrade-walk/` 含沙箱（`run.sh`、`vibench.sb`）、替身与真实 `launchctl`（`launchctl.py`、`broker.py`）、打包、场景（`walk.sh`）和自检。
