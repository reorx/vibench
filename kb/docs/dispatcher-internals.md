---
created: 2026-11-15
updated: 2026-12-29
tags:
  - dispatcher
  - implementation
---

# Dispatcher 实现说明

写给要改 Dispatcher 某一块的人：每一块的实现规则、测试怎么写、真实检查怎么跑。两边的约定（命令、事件、错误码）在 [Dispatcher 协议](dispatcher-protocol.md)，设备库的保证在 [RELIABILITY.md](../../apps/dispatcher/RELIABILITY.md)，本文不重复。任何改动都要守的硬规则在 `apps/dispatcher/AGENTS.md`；改哪一块，再读这里对应的一节。

文中的路径没写前缀的都相对 `apps/dispatcher/`。

## 文件索引

| 文件 | 作用 |
|---|---|
| `src/main.ts`、`signals.ts` | 入口、守卫、信号和 `shutdown` 见下一节 |
| `src/home.ts`、`config.ts`、`version.ts` | `@vibench/home` 布局与守卫、环境变量优先于 TOML（`dispatcher.example.toml`）、`.version` 优先于编译值 |
| `src/dispatcher.ts` | hello、命令分发、设备会话与停机。旧 `sessions/*.jsonl` 处理见下一节 |
| `src/performance.ts` | 启动各段、命令和按需录制见「设备性能记录」 |
| `src/connection.ts` | WebSocket 握手、保活、重连、致命错误。关闭码见协议文档「建立连接」 |
| `src/event-log.ts` | 给事件编 seq 和时间，立即交本地 runner 接会话包，不存、不重发、不上连接 |
| `src/orphans.ts`、`monitor.ts` | Agent 进程组的登记（`<state_dir>/agent-processes/<pid>.json`）、对账和按组结束，启动时清理上一个进程留下的；`ProcessMonitor` 定时采样登记过的进程组和整机资源，发 `monitor.state`。 |
| `src/session-manager.ts` | 本地 runner 的会话调用（`session.start` 等，名字是设备内部的，定义在 `@vibench/sessions`），把驱动的事件翻译成会话事件。只依赖 `src/agents/interface.ts` 的接口。 |
| `src/session-store.ts`、`local-runner.ts`、`device-sessions.ts` | 设备自己运行的会话（`sessions.*`）：设备库 `<state_dir>/sessions.sqlite` 的打开、迁移、坏库挪开；本地 runner（唯一的 `SessionManager`，`as_runs`）；会话包和设备侧同步接到连接上。启动顺序和写库失败（D22）见「设备自己运行的会话（v27）」。 |
| `src/process-table.ts` | 进程表：macOS 用 `ps`，Linux 读 `/proc`；进程的身份怎么比（`sameProcess`）。 |
| `src/privacy.ts` | macOS 隐私授权（TCC）的探测和打开 Agent 的期限。 |
| `src/agents/` | `interface.ts`（Driver 接口）、`registry.ts`（按 Agent ID 选 Driver；会话快照由 Server 传入，不从进程环境替代用户选择）、`environment.ts`（Agent 和 git 进程的环境）、`priority.ts`（Agent 跑的命令、codex 和 agy 降一档优先级，见「进程的优先级」）、`kill-guard.ts` 和 `kill-guard.sh`（会话里的 `pkill`、`killall`）、`own-program.ts`（往 `state_dir` 写给 Agent 用的小程序）、`mcp.ts`（会话的 MCP 服务：允许的主机、NO_PROXY 的主机、凭据变量的检查）、`mcp-relay.ts`（MCP 中继：Server 连不上时扣住会话的 MCP 调用）、`stdio-process.ts`（Codex、agy 和 Pi 共用的进程起停与分帧）、`stdio-rpc.ts`（它上面 Codex 和 agy 共用的 JSON-RPC）、`maintenance.ts` 和 `releases.ts`（四家共用的版本检查与更新）、`run-command.ts`（跑一条命令到结束）、`process-group.ts`（按组结束进程）。 |
| `src/agents/claude/` | `sdk-driver.ts` 是唯一引用 Agent SDK 的模块；`process.ts`、`guard.ts`、`proxy.ts` 管进程组、halt 门禁和代理；`runtime.ts` 翻译 `claudeRuntime`；`inspect.ts` 是 `agent.inspect`；`transcript.ts` 算会话记录的位置。 |
| `src/agents/codex/` | `driver.ts`、`inspect.ts`、`handshake.ts`、`contracts.ts`、`transport.ts`，见「Codex」。 |
| `src/agents/agy/` | `driver.ts`、`handshake.ts`、`process.ts`、`turns.ts`、`updates.ts`、`models.ts`、`inspect.ts`，见「agy」。 |
| `src/agents/pi/` | `driver.ts`、`process.ts`、`rpc.ts`、`turns.ts`、`updates.ts`、`extension.ts`、`vibench.ts`（在 Pi 里运行的扩展）、`models.ts`、`inspect.ts`，见「Pi」。 |
| `src/commands/` | `repo.*`、`fs.*`（列文件夹的在 `folders.ts`）、`dialog.*`、`attachment.*`、`worktree.*`、`access.*`、`device.check`、`process.end`。运行 git 一律经 `src/git.ts`。 |
| `src/pair.ts`、`identity.ts`、`service.ts`、`systemd.ts`、`self-update.ts`、`download.ts`、`ssh-gate.ts` | 配对、设备身份（SSH 密钥）、`service install`（launchd，Linux 上是 `systemd.ts`）、自动升级、下载校验、SSH 访问闸门。 |
| `src/herdr/` | herdr 桥（`socket.ts`、`normalize.ts`、`bridge.ts`）和 control 终端（`terminal.ts`、`pane-size.ts`）。 |
| `test/support/` | 假 Server（读协议的示例消息）、假驱动、假 SDK、假 codex、假 agy、假 Pi、假 herdr；`pi-stubs.ts` 是给真实的 Pi 用的替身模型、替身工具和临时的 HOME。 |

## 启动、信号与版本号

- **入口**（`src/main.ts`）：`ssh-gate`、`--help`、`--version` 先处理，然后过根目录守卫（`src/home.ts` 的 `runtimeHome`），再分到 `service`、`pair` 或运行；运行时读配置、接信号、启动。
- **守卫的判断**：解析出的根目录是正式目录 `~/.vibench`（按用户库里的家目录算，不看 `HOME`；跟随符号链接，下面的子目录也算）时，只有已安装的服务能启动：二进制就是 `<根目录>/bin/vibench-dispatcher`（两边按真实路径比较，Orbit 这类老 launchd 服务靠这条）。其余在写任何东西之前以 1 退出，标准错误是 `ERROR refusing to use … as the Vibench home …`。路径布局和比较在 `@vibench/home`。测试在 `test/home.test.ts`，其中一条把真实 `~/.vibench` 传给 `src/main.ts` 起进程，它在写入之前就退出，并核对 `~/.vibench` 的 mtime 没变。
- **信号**（`src/signals.ts`）：第一个 SIGTERM、SIGINT 调 `shutdown`：以 `shutdown` 结束所有会话，等 Server 收下设备库里还没送完的行和事件，最多 5 秒（`Timing.shutdownAckMs`，`DeviceSessions.whenSettled`），再断开；成功后由 `run()` 返回、以 0 退出。第二个信号立即以 130 退出。这里是 shutdown 的顶层：任何一步失败都记一行 `ERROR shutdown failed, exiting`（错误和栈在字段里），以 1 退出，不留给 Bun 当未处理的 rejection 打栈。测试 `test/signals.test.ts`。
- **不读运行目录的 `.env`、`bunfig.toml`**（`package.json` 的 `build` 带 `--no-compile-autoload-dotenv --no-compile-autoload-bunfig`，`test/build.test.ts` 守着）：Bun 编出的程序默认会读，而 Dispatcher 的设置环境变量优先于 `dispatcher.toml`。不带这两个选项时实测：运行目录的 `.env` 写 `VIBENCH_HOME` 就换了根目录，`bunfig.toml` 的 `preload` 会执行那个目录里的代码。运行目录：子设备的 launchd 任务没有 `WorkingDirectory`，是 `/`（实测）；主设备由 `vibench service-run` 起，是 Vibench 根目录；`pair`、`service install`（安装脚本）是用户终端所在的目录。见 `私有归档·2026-12-07-rl-p4-release.md`「补：Dispatcher 不读运行目录的 .env」。
- **版本号**（`src/version.ts`）：`VERSION` 是紧挨着二进制的 `<可执行文件>.version` 里的那一行（语义化版本，可带预发布号）；没有这个文件、内容不是一个版本（开发、测试、老安装）就用编译时 `package.json` 的。hello、配对请求、`--version` 都用它。`labelBinary` 在换好二进制之后写（或删）这个文件。和命令行的 `apps/cli/src/version.ts` 同一套规则，各写一份。
- **配置**（`src/config.ts`）：默认位置 `<根目录>/dispatcher.toml`；根目录是默认的 `~/.vibench` 时，新位置没有文件就读旧位置 `~/.config/vibench/dispatcher.toml`（`main.ts` 打警告）。没配的路径（`ssh/`、`worktrees/`、`attachments/`、`dispatcher/<id>@<主机>`）都在根目录下。
- **孤儿进程**（`src/orphans.ts`）：被强制结束的 Dispatcher 名下正在跑工具的 claude 不会马上退出。启动时在连接 Server 之前按登记结束它们，见「进程登记与监控（v18）」。
- **旧的事件日志**：B10 之前 Issue 会话的事件写在 `<state_dir>/sessions/<会话 ID>.jsonl`（`event-store.ts`、`durable-sync.ts`，已删）。现在事件只进设备库（`event-log.ts` 只给事件编号、马上交给本地 runner）。Dispatcher 不读、不发、也不删那个目录里的文件：离线很久的设备上，那里可能有从没送到 Server 的事件的唯一一份，升级的快照和设备库的备份都没有它们（审阅 rl-p6-rev9 B4，决定 32）。清理以后手工做，什么时候能删见 `kb/next-up.md`。设备库的 30 天清理管的是库里的 `as_events`，不碰这个目录。开发版留下的 `.legacy-since` 同样不再读。测试在 `test/dispatcher.test.ts`「启动时 state_dir 里留下的东西」。

## 设备性能记录

- 每次启动从读配置记到第一次送出 `sessions.synced`，即使不到 300 毫秒也写一条。依次看 `config`、`processes`、`open`、`sessions`、`connect`、`handshake`、`align`。开库时按实际经过的步骤另列 `read`、`check`、`backup`、`migrate`。顺序读用日志里的 `readMs`。连接重试会再次出现连接和握手，停机时还没完成的标 `cut`。Server 另记从收到 `hello` 到放行的用时。
- 收到帧到执行前算 `queue`，执行算 `handle`，检查 Agent 则分 Agent 记在 `agent`。只用协议名和固定的错误分类，查文件没找到或目标不是文件只计次数。每次设备维护时只读最多 101 条仍挂接、等待发送的事件，超过 100 条或等超过一秒就记一次，积压解除后再报。
- 设备自己写 `logs/perf/device-*`，总预算 50 MB。每分钟记录资源用量、命令和错误，每六小时在空闲时统计对象数量。平时只查主线程停顿，收到录制命令才开 CPU 采样。停机打断录制并等写入结束，性能目录写不进会告警，主服务仍能运行和退出。

## 进程登记与监控（v18）

协议上的说法在协议文档「协议 v18：进程监控」，方案在 `kb/plans/2026-11-15-idle-reclaim-and-process-monitor/process-monitor.md`。

- **只碰登记过的**：发信号的代码（`reapOrphans`、`process.end`）只对本 `state_dir` 的 `agent-processes/` 里登记过、pid 和启动时间都对得上的进程组发，不按命令行找、不扫全机。本机同时跑着 dev 和 live 的 Dispatcher，还有用户自己开的 claude 和 codex：两者的命令行都没有 Vibench 专有的标记（Claude 的 `--permission-prompt-tool stdio` 是 SDK 自己加的）。`endGroup` 拒绝包含 Dispatcher 自己或 1 号进程的组（抛错，不发信号）。
- **两个系统的读法**（`src/process-table.ts`）：macOS 用 `ps`（`psReader`），Linux 读 `/proc`（`procReader`），上层都经 `processes` 用本系统的那份。Linux 的 `ps` 不用：它的 `lstart` 由开机时间换算，而开机时间会随对时变化，同一个进程两次读出来可能差一秒。Linux 上进程的身份是 `birth = { boot, ticks }`（`/proc/sys/kernel/random/boot_id` 加 `/proc/<pid>/stat` 的启动 tick），终身不变；`startedAt` 照样有，只给人看和放进协议（协议要求 ISO 时间）。比较两次看到的是不是同一个进程一律用 `sameProcess`，不直接比 `startedAt`。
- **Linux 的登记多三个字段**：`birth`、`seenTicks`（`seenAt` 的 tick 版，对时不影响先后）和 `dispatcher`（启动它的 Dispatcher 的 pid 和 `birth`）。最后一个用来判断还有没有人握着这一组（`holderOf`）：Linux 上父进程死了，孤儿归最近的 subreaper，也就是用户的 systemd，父进程号不是 1，不能用 macOS 的「父进程是不是 1 号」判断；改看登记里的 Dispatcher 还在不在。旧登记没有这些字段时按 macOS 的规则走。
- **登记**（`src/orphans.ts`）：`processRecorder(stateDir, log)` 是给驱动的 `RecordProcess`，`main.ts` 建一个，交给 `SdkDriver`（`agents/claude/process.ts` 的 `spawnClaude` 启动后调用，探测进程也走这里）和 Codex 的 `StdioTransport`。它是登记的错误边界：写不了只记一行警告，不挡 Agent 启动。驱动报了 `spawned` 后，`SessionManager` 经 `Dispatcher.claimProcess` 调 `claimAgentProcess` 补上 `sessionId`（没有登记就当场登记）。`startedAt` 是 `ps -o lstart` 的时间，按 `LC_ALL=C` 固定五段解析，精确到秒；组长已经不在就不登记。
- **对账**：`groupOf(record, table)`：pid 还在但启动时间不同，是别的进程占了这个号，返回 undefined（调用方删记录、不碰进程）；成员是 pgid 等于登记 pid 的进程，加上它们按 ppid 找到的后代。claude 每条命令单开进程组，正在跑的命令靠「后代」算进来；放到后台、被 1 号进程收养的命令两条都不满足，看不到（`kb/docs/claude-code-behavior.md` G7、KI-129）。测试里「孙进程被 1 号进程收养也收掉」成立，是因为替身的孙进程还在组里。
- **组长不在时要证明是原来那一组**：原来的组全部退出后，号可以被别的程序拿去建组、起子进程、组长自己再退出，进程表里的样子和我们要收的一模一样（登记过期的时间：Dispatcher 停着的整段，以及机器重启之后）。登记里的 `seenAt` 是最后一次看到这组有成员活着的时间（取进程表**之前**的时刻，登记时、每次采样、启动清理、`process.end` 对账看到它就往后挪，`reconcileRecord` 里做，写之前重读文件，免得盖掉同时写下的 `sessionId`）。没有组长的组，要有一个成员的启动早于 `seenAt` 才算：冒充的组里每个成员都晚于冒充的组长，冒充的组长晚于原来那组全部退出，而原来那组在 `seenAt` 时还活着。`ps` 的启动时间只到秒、向下取整，所以要整一秒都早于 `seenAt`（`startedBefore`：启动 + 1 秒 ≤ `seenAt`），同一秒算不出先后，不算。旧登记没有 `seenAt` 时按 `startedAt` 算，等于没有组长的组一概不收。证明不了的：删登记、不碰进程、记一行 `cannot be told from another program's group`。代价是 Dispatcher 被 `kill -9` 前最后一次采样（最多 30 秒）之后才起的、组长又已退出的进程收不到。
- **`ps` 的启动时间按 UTC 取**：`PS_ENV` 带 `TZ=UTC`，按 `Date.UTC` 解析。`bun test` 只把 JavaScript 的时区定成 UTC、不改 `process.env.TZ`，子进程 `ps` 仍按系统时区打印，按本地时间解析会差 8 小时；它要和 `Date.now()` 比（`seenAt`），不能偏。**先列登记、后取进程表**（`listRecords` → `processTable`）：反过来的话，取表之后才写下的登记会被当成整组没了而删掉。读不了的登记文件留着、跳过。
- **启动时的清理**（`reapOrphans`）：组长在、父进程不是 1 号进程的不碰（还有 Dispatcher 握着它，记一行警告）；其余用 `endGroup` 结束：对 `-pgid` 和每个成员 SIGTERM，等 `graceMs`（默认 3 秒），重新对账，对剩下的（包括这期间新出现的成员）SIGKILL，再等 2 秒，确认整组没了才删登记。没有登记的进程一概不动：B10 删了按旧事件日志里 `{t:'pid'}` 行、命令行像 Vibench 起的 Agent 去收进程的老办法（`reapLegacy`），`test/orphans.test.ts` 有一条守着「没登记的、命令行像 claude 的孤儿不去动」。
- **`ProcessMonitor`**（`src/monitor.ts`）：每 30 秒（`MONITOR_TIMING.sampleMs`）采样登记过的进程组和整机资源，发 `monitor.state`。形状照 `HerdrBridge`（`Partial<MonitorTiming>`、`latest`、`onChange`），`Dispatcher.run()` 启动，`onChange` 接 `connection.send`，ready 时补发 `latest`，`finally` 里停。`tick` 是采样的错误边界：一次失败记一行，下一次照常。`held` 是会话在设备会话的 `runningProcesses()`（pgid → 会话 id）里，或者组长的父进程是 Dispatcher 自己；还被握着、没有会话 id 的是正在跑的探测进程，不报。CPU 按成员的 `pid@startedAt` 记下上一次的累计 CPU 秒数（`ps -o time`），两次之差除以间隔；组第一次出现时是 null。
- **整机**（`readMachine`）：负载和核数 `os.loadavg()`、`os.cpus()`；内存总量 `os.totalmem()`；已用 =（`vm.page_pageable_internal_count` − `vm.page_purgeable_count` + `vm_stat` 的 wired + compressor）× `hw.pagesize`，一次 `sysctl -n` 读四个值；内存压力 `kern.memorystatus_vm_pressure_level`（1 正常、2 警告、4 严重）。任何一项读不出就是 null，不拿 `os.freemem()` 顶。磁盘用 `fs.statfsSync` 看 Vibench 根目录（还没建就往上找存在的父目录）所在的卷。Linux 上已用是 `/proc/meminfo` 的 `MemTotal` − `MemAvailable`，内存压力没有对应的值，一直是 null。2026-11-15 在 Atlas 上编译后的二进制实测：已用 29.48 GB / 32 GB，压力正常；还没和活动监视器的界面逐项对过。**和 `top` 不是一个口径**：`top` 的 used 是总量减 free（active + inactive + speculative + wired + compressor），把文件缓存（`vm_stat` 的 File-backed pages）和可清除的页（purgeable）也算进去了，我们的不含。2026-11-15 验证时页面 27.80 GiB、`top` 31G；06:56Z 复核：我们 27.84 GiB，加上 File-backed 3.43 GiB 和 purgeable 0.10 GiB 是 31.37，`top` 的四项和是 31.38（`tmp/2026-11-15-dispatcher-process-audit/fix2-mem-snapshot.txt`）。
- **`process.end`**（`src/commands/process.ts`）：同样先列登记再取表；没有这份登记、整组没了或组长不在又证明不了是原来那一组，回 `process_not_found`（后两种顺手删记录）；在运行表里、组长的父进程是自己，或者组长的父进程不是 1 号进程，回 `process_held`；例外是握着它的会话在设备库里已经结束（决定 31）：交给 runner 停（`stopEndedHeld`，不动会话的行），停完**重新取进程表、重新确认是原来那一组**再发信号（runner 可能一直等到 Agent 退出，期间组员的 pid 可能已归别的进程，审阅 rl-p6-rev9 B5），整组没了就删登记直接返回；`endGroup` 之后还在回 `internal_error`。
- **测试**：`test/orphans.test.ts`（组长已退出留下组员、证明不了是原来那一组的（`seenAt` 早于组员、同一秒、旧登记）不碰、孙进程被 1 号进程收养、pid 被占用、握着它的父进程还在、坏的登记文件、旧格式的进程号、`ps` 的启动时间是真实时刻）、`test/monitor.test.ts`（成员数、合计内存、CPU 第一次 null 第二次有值、`held`、探测进程、没有登记的不报、采样失败、整机读数）、`test/process-end.test.ts`（结束、`process_not_found`、`process_held`）、`test/dispatcher.test.ts`（连上后补发最近一次采样、`process.end` 的分发）。替身进程组用 `detached` 启动一个会自己退出的 `sleep` 当组长，不要用 `sh -c '… &'`（那样替身不是组长）；登记目录用临时目录；只结束自己起的替身。要收没有组长的组，先用 `test/support/agent-records.ts` 的 `seenAfterMembers` 把 `seenAt` 挪到组员启动之后，相当于 Dispatcher 运行时的采样。不对 dev 或 live 的 `state_dir` 跑清理，不手工 `kill`、`pkill` 任何 claude 或 codex。
- **Linux 的测试**在 Mac 上跑：`test/process-table.test.ts` 和 `test/orphans-linux.test.ts` 用 `test/fixtures/linux-proc.json`（2026-12-23 从 Ubuntu 24.04 取的 `/proc` 样本）和假的读取器，规则测试守着「对时改了身份不变」「上一次开机的进程不算同一个」。
- **编译后核对**：涉及 `ps`、`sysctl`、`vm_stat`、`statfs`、`/proc` 的改动编译后用一个只读的小探针跑一次（读进程表和整机、写一份临时目录里的登记），确认二进制里也能读。
- **收不到的后台进程（盲区，KI-129，2026-12-14 实测 claude 2.1.337、codex 0.177.4）**：Vibench 只收得到 Agent 进程的后代。Claude 用 `&`、`nohup` 放到后台的命令和任何 Agent 用 `setsid`、守护化脱离的进程，shell 退出后被 1 号进程收养，不在登记的进程组里：打断、结束会话、释放、Dispatcher 重启后的清理和设备页的【结束】都收不到，设备页也不列，只能在终端里自己找（不要直接贴 `ps axeww` 的输出，里面有别的进程的环境和凭据；也不要按文本匹配直接 `kill`，先核对 pid、启动时间和命令行）。Claude 的 `run_in_background` 任务仍是它的子进程，结束会话时会收。Codex 自己在每条命令结束时收掉那条命令的整个进程组，所以 `&`、`nohup` 只活到启动它的命令结束，只有 `setsid` 脱离的会留下。启用了命令行环境（`launch.cliEnv`）的会话，Agent 进程环境里带 `VIBENCH_SESSION` 和 `VIBENCH_DEVICE_HOME`，被收养的 node 进程读得到，以后要做「设备页列出遗留进程」可以按它们认；没启用的会话没有，`/bin/sh` 起的进程读不出环境。用户 2026-12-14 决定先只写文档，设备页列出遗留进程那一档以后再看（`kb/known-issues.md` KI-129、`kb/notes/2026-12-14-agent-stop-processes.md`）。

## 进程的优先级

机器忙时谁先得到 CPU。取舍和量到的数在 [plan](../plans/2026-12-22-process-priority.md)，代码在 `src/agents/priority.ts`。

| 进程 | `ps -o pri` | 靠什么 |
|---|---|---|
| Server、Dispatcher | 31，和普通程序一样 | plist 的 `ProcessType` = `Interactive`：安装版写在 `apps/cli/src/admin/launchd.ts`，子设备写在 `src/service.ts` |
| claude，连同它起的 hook 和 MCP 服务 | 31 | 继承 Dispatcher |
| claude 的 Bash 工具跑的命令和它们的子进程 | 20 | `CLAUDE_CODE_SHELL` 指到壳文件，由它经 `taskpolicy -c utility` 换成真的 shell |
| Codex、agy，连同它们跑的命令和检查用的短进程 | 20 | `StdioRpc` 起进程时经 `taskpolicy -c utility`。两家都没有只换 shell 的设置（2026-12-22 离线试过 Codex 0.179.0：它按绝对路径用登录 shell，不看 `$SHELL`） |
| Dispatcher 自己起的 `git`、`ps`、`claude --version` 等短命令 | 31 | 不处理 |

- **两处绑在一起生效**：plist 没写 `ProcessType` 时，launchd 把整棵树当后台任务，全部是 20。这时再降命令没有用，还多了起进程的开销：12 个忙线程旁边，一个线程分到的 CPU 降不降都是三成左右，而 24 个忙线程旁边，第一个请求的中位从 708 毫秒变成 1157 毫秒（各 7 次）。只有 plist 时，编译和用户的程序同级抢 CPU。所以两种 plist 写 `ProcessType` 时，也给 Dispatcher 写环境变量 `VIBENCH_PROCESS_TYPE=Interactive`（安装版经 `launcher.ts` 的白名单传下去），`priority.ts` 的 `inFront()` 看到它才降。表里的 20 都以此为前提。旧 plist 下，新的二进制和以前表现一样。
- **dev、`pnpm stack` 和测试没有这个变量**，命令不降，都继承外面的优先级：从 Vibench 会话里起的都是 20，从终端起的都是 31。要在本机试降级，就给 Dispatcher 设上它。
- **壳文件**：`<state_dir>/shells/<shell 的绝对路径>`，如 `shells/bin/zsh`，内容是 `exec /usr/sbin/taskpolicy -c utility '<shell>' "$@"`。打开会话时缺了或内容不对就重写，所以删了、`$SHELL` 换了、升级改了写法都不用管。选哪个 shell 照 claude 自己的规则（`kb/docs/claude-code-behavior.md` N19）。每条命令多约 6 毫秒；文件刚写好后第一次执行多约 0.2 秒，是系统扫描新文件。
- **壳只写在 `<state_dir>/shells` 里**：`$SHELL` 或 `PATH` 里的 `..` 会把路径带出去，或者 `shells` 和它下面的目录是符号链接时，什么都不写，记一行警告，这个会话的命令不降级。那个位置的文件本身是链接时，换掉链接，不动它指向的文件。Dispatcher 从不删除 shell 或壳文件。
- **用户设过的优先**：Dispatcher 的环境或会话的 `env` 里已有 `CLAUDE_CODE_SHELL` 就不动，用户设置文件 `env` 里的由 claude 自己取用。那样命令只是不降级。
- **pid 不变**：`taskpolicy` 用 exec 换成目标程序，进程登记、打断和停止照旧。`yielding` 找不到程序时原样返回，让 `spawn` 自己报 ENOENT，`agent_not_found` 靠它判断。
- **看到 31 以上的数不一定是没降**：`ps` 显示的是当前值，内核会临时抬高。Codex 启动头 1 秒常见 46，之后稳定在 20。隔一两秒多看几次。
- **测试**：`test/priority.test.ts`、`test/session-env.test.ts`「Claude: the commands it runs give way」。比较优先级数值的那两条，在 Vibench 会话里不管降没降都是 20，要在 `Interactive` 的 launchd 任务里跑才会因为没降而失败。

- **Linux 上不做**（`inFront` 只在 macOS 为真）：没有 `ProcessType` 和 `taskpolicy` 的对应物，启动时日志里说一句。

## 会话里按名字结束进程的守卫

会话里的 `pkill`、`killall` 只能结束本会话自己启动的进程，匹配到任何一个别的就一个都不停，退出码 1，并说明匹配到了谁、该怎么做。起因（一条写错的 `pkill` 停掉了本机一批程序）和取舍在 [plan](../plans/2026-12-23-process-kill-guard.md)。三家 Agent 的会话都有。

- **怎么生效**：`src/agents/kill-guard.ts` 的 `killGuard(env, log, stateDir)` 把同一个脚本 `kill-guard.sh` 写成 `<state_dir>/guards/bin/pkill` 和 `killall`，返回两个环境变量：`PATH`（最前面加这个目录）和 `VIBENCH_AGENT_PARENT`（Dispatcher 的进程号）。Claude 的 `sdk-driver.ts`、Codex 和 agy 的 `driver.ts` 把它并进会话的环境，排在会话自己的 `env` 之后；探测（`inspect.ts`）和 agy 的额度查询不带。写不了就只记一行 `pkill and killall of this session are not guarded`，会话照常启动。写文件用 `own-program.ts` 的 `ownProgram`，和优先级的壳文件共用：只写在自己的目录里，内容、权限不对或者是链接就重写。
- **Codex 还要指定命令的 `PATH`**（0.179.0 实测）：Codex 启动时把用户的 rc 文件跑一遍，存成 shell 快照，每条命令先读快照；macOS 的 `path_helper` 已经在快照里把 `/usr/bin` 排到守卫目录前面。快照之后才生效的是配置 `shell_environment_policy.set`，所以打开或恢复 thread 时在它里面设 `PATH`。值必须是 app-server 自己的 `PATH`：Codex 会往里加一个放 `apply_patch` 的临时目录，用 Dispatcher 拼的值，命令里的 `apply_patch` 就找不到了。`handshake.ts` 的 `commandPath` 用 `command/exec` 运行 `printenv PATH` 问它（十几毫秒，和其他问题同时问）。问不到，或答案里没有守卫目录（用户自己的配置设了 `PATH`），就不设，记同一行警告。不跑命令的会话（`builtinTools: none`）不问。
  - 只在 rc 文件里加进 `PATH` 的目录，Codex 的命令里没有了；rc 文件设的其他变量都在。
  - **没有快照就没有守卫，也没有警告**：用户关了 `shell_snapshot`，或 rc 文件 10 秒内没跑完时，Codex 改用登录 shell，`PATH` 又被重排。
  - 升级 Codex 后，在一条 Codex 会话里运行 `command -v pkill apply_patch`：第一行应是 `<state_dir>/guards/bin/pkill`，第二行在 Codex 自己的临时目录里。
- **agy 不用特别处理**（1.6.2 实测）：它的 `run_command` 是 `zsh -c`，不是登录 shell，只在最前面加自己的 `antigravity-cli/bin`；命令的父进程就是会话的 `agy acp`。
- **什么算自己的**：脚本从自己往上找父进程是 `VIBENCH_AGENT_PARENT` 的那一个，就是本会话的 Agent，它的后代算自己的，它本身不算。往上找不到（命令已经脱离会话）就没有一个算。用 `&`、`nohup` 留下、已被 1 号进程收养的也认不出，提示里说了这一点。
- **匹配到谁由系统的程序算**：`pkill` 用同样参数的 `pgrep`，`killall` 在 macOS 用 `killall -s`（只显示不执行）。全是自己的，就用原来的参数执行系统的命令。脚本只需要认得哪些选项带值，不认识的选项、只能读一次的 `-F` 一律拦下。两个系统的差别：macOS 从第一个模式起不再认选项，后面的 `-n`、`-u` 都成了模式（拦下时会点出来），Linux 的选项和信号写在哪里都行。Linux 的 `killall` 没有试跑的选项，直接拦下，提示改用 `pkill -x`。Linux 上带 `-f` 的 `-n`、`-o` 会先选中脚本自己，这时改看全部匹配，有一个是别人的就拦，比系统严。
- **提示写到标准错误**，标准错误是 `/dev/null` 或已关闭时写到标准输出：常见写法带 `2>/dev/null`，不这样 Agent 看不到原因。
- **管不到的**（有意的）：`kill <进程号>`，包括 `kill $(pgrep …)`；绝对路径 `/usr/bin/pkill`；命令里再开登录 shell（`zsh -lc`，包括没有快照的 Codex），macOS 的 `path_helper` 会把 `/usr/bin` 排到前面；ssh 到别的机器。它防写错，不防故意。
- **测试**：`test/kill-guard.test.ts` 每个用例自己起进程，匹配模式只用这个用例临时目录里的标记，守卫完全失效也碰不到别的进程；有一张参数表和系统的 `pgrep` 对照。环境在 `test/session-env.test.ts` 里各家的「pkill and killall of its commands are ours」。守卫目录在真实 claude 里仍排在 `/usr/bin` 前由 `scripts/shell-probe.ts` 核对（[Claude 行为](claude-code-behavior.md) N20）。Mac 上的测试走不到脚本的 Linux 分支，改了那几行要在真的 Linux 上跑一遍。**试的时候不要在本机运行会匹配到别人进程的 `pkill`、`killall`**，先用 `pgrep` 看。

## 设备自己运行的会话（v27）

方案在 `kb/plans/2026-12-07-runtime-layering/sessions-on-device.md`（问题 5、7，D8、D22，「逻辑变动」apps/dispatcher）。Dispatcher 上的会话只有一套：会话包跑在设备库上（`sessions.*`），Issue 的和 Coordinator 的会话都是。B10 之前 Issue 的会话还走 `session.*` 命令、`SessionManager` 和磁盘事件日志，这条路和它的协议消息都已删除。

- **设备库在哪、里面有什么**：`<state_dir>/sessions.sqlite`（`state_dir` 默认 `<根目录>/dispatcher/<Dispatcher id>@<Server 的主机_端口>/`，live 是 `~/.vibench/dispatcher/dsp_<主机名>@127.0.0.1_4630/`）。表分两组，都在会话包里（`packages/sessions`）：会话包自己的四张（`as_sessions`、`as_items`、`as_events`、`as_outbox`，会话的全部事实，也是这些会话的事件日志，D8），和只在设备上的旁表（`src/device/schema.ts`）：`as_sync`（每条会话的变更序号、Server 确认到第几号、启动标记）、`as_changes`（改过没推的行）、`as_outbox_uid`（事件的去重随机值）、`as_reports`（额度和余额的观测）、`as_applied`（执行过的命令的键和结果）、`as_secrets`（MCP 凭据和 Agent 命令行的凭据 `cli`，不进副本、不进日志）、`as_runs`（有进程的会话）、`as_meta`（`store_id`、`decline_words`；第 6 期起另有 `server_url`、`idle_timeout_ms`、`auto_resume`，上一次 welcome 给的配置）。`as_sync.detached_at` 记标 detached 的时间，30 天按它算。`as_sync`、`as_changes`、`as_outbox_uid` 由 `as_sessions`、`as_items`、`as_outbox` 上的触发器维护，Dispatcher 开库后核对它们都在。库的权限 0600，`-wal`、`-shm` 同；整库的备份和被挪开的坏库里也有凭据和原生事件，同样 0600。
- **设备库的打开**（`src/session-store.ts`）：bun:sqlite 加 `drizzle({ client })`。`openDeviceStore` 不抛错，打不开就返回 `unavailable` 和原因（hello 的 `reason`）。打开时：文件不在就以 0600 新建，三个文件（库、`-wal`、`-shm`）每次 chmod 0600；先取走正常关库的标记，标记对得上就跳过检查（见下一条），否则跑 `PRAGMA quick_check`，不是 `ok` 或报 `SQLITE_NOTADB` / `SQLITE_CORRUPT*` 的，把存在的那几个文件改名成 `<文件>.corrupt-<UTC>`（0600）再新建，别的文件不动；WAL、`synchronous = FULL`（要显式设）、`busy_timeout`；迁移按名字记在 `__device_migrations`，库里有程序不认识的迁移（回滚过版本）回 `store_ahead`、不动库；有待跑的迁移且库里已经有迁移时，先把 WAL 并回主文件（`wal_checkpoint(TRUNCATE)`），成功后克隆到 `<库>.bak-<UTC>-before-<第一个待跑的>`（0600）。副本切到 DELETE 日志模式，关库并清掉残留的 `-shm`，可单文件只读打开。并回时遇忙或不能克隆则用 `VACUUM INTO`，备份失败回 `backup_failed`，不迁移；迁移在一个事务里，失败回滚、回 `migration_failed`；最后核对触发器都在（`triggers_missing`）、`markBoot`。关库一律 `close(true)`：bun:sqlite 的 `close()` 在有没 finalize 的 `prepare()` 时不真关（WAL 不 checkpoint、文件还占着），坏库紧接着要改名（`tmp/2026-12-07-runtime-layering/rl-p5-s7/probe-close.ts`）。
- **顺序读盘**：要做全库检查时，在检查前用 8 MiB 的缓冲区顺序读一遍主文件，让系统把页留在内存里。已有库要迁移时，在备份后、迁移前同样读一次。同一次打开最多读一遍，空文件或超过物理内存一半就跳过。正常重启且无迁移时不预读。`device store opened` 的 `readMs` 是预读用时（毫秒，跳过为 0），计入 `ms`，不计入 `checkMs`。
- **正常关库的标记**（`<state_dir>/sessions.sqlite.clean`）：`quick_check` 要读完整个库，期间 Dispatcher 什么都不做，它要找的是异常退出留下的损坏，所以正常关过的库不再查。
  - **写**：`close(true)` 成功、`-wal` 不在或是空的（macOS 的 SQLite 关库后留一个 0 字节的 `-wal`，别的系统删掉它），就记下主文件的大小和修改时间（纳秒），先写 `.tmp` 再改名，0600。写不成只记一行日志。
  - **读**：开库时先读标记并删掉它，再碰库。标记和主文件一致、`-wal` 没有内容才跳过。没有标记、对不上、读不出、删不掉都照旧检查。日志 `checking the whole device store` 带原因（`why`）和库的大小，`device store opened` 带有没有查（`checked`）、检查和整个开库的用时。
  - **不写标记的关库**：运行中读写库出过错（D22、`sessions.inspect` 读不出事件）、会话包没起来、开库后的 `VACUUM` 报了损坏。这些用 `close('failed')`，下次启动照旧检查，坏库才会被挪开。
  - **走不到正常关库的退出**，下次启动要查：SIGKILL、崩溃、断电；停止时某条会话的进程结束不掉（以 1 退出）；停止途中又收到一次信号（以 130 退出）；超过 `service-run` 的 12 秒被强制结束；关库那一刻还有别的程序开着这个库，`-wal` 没能并回主文件。收到一次 SIGTERM 或 SIGINT、被 Server 拒绝、自动升级后的退出都会走到。
- **本地 runner**（`src/local-runner.ts`）：会话包的 `SessionRunner`。每个调用先过它的 schema（会话的七个调用是 `@vibench/sessions` 的 `localCommandSchema`，名字仍是 `session.start` 等，只在设备内部；`repo.status`、附件、`fs.*` 用协议的 `commandSchema`；不符回 `invalid_command`），再交给唯一的 `SessionManager`；启动时的检查和 Server 的命令一样：正在停机 `shutting_down`、Claude 暂停 `claude_halted`、上次的 Claude API 凭证没清掉时带 Key 的启动 `capability_unavailable`；回答和日志里的 Key 经 `claudeKeyRedactor` 遮掉。它的 `EventLog` 什么也不留（D8）：事件来了编好号就 `handleEvent`，没有确认和重发。`firstSeq` 取命令给的和库里 `lastSeq + 1` 的较大者。`SessionRunner` 的方法一一对应：`compact` 和 `send`、`answer` 一样先过 Claude 暂停的检查（Claude 会话才查）；`stopTask` 不过（只拿走工作）；`send` 带的 `images` 经 `SessionManager.send` 原样交给驱动。启动的权限 `permissions`（`full`、`read`、`read_with_cli`）和 `cli` 原样交给驱动，不再翻译成 `role`（B10 前叫 `coding`、`side`、`reporter` 和 `reporterCli`）。
- **`as_runs`**：进程报了 pid（`claim`）就记一行（pid、是否正因 Claude 暂停而被停），`session.ended` 之后删。Claude 暂停时先把这些行标成 halted 再停进程。启动时剩下的行就是没报结束就没了的进程：会话还没结束的补一条 `session.ended`（`halted` 或 `lost`），接着库里的 `lastSeq` 编号。
- **启动的顺序**（`src/device-sessions.ts`、`dispatcher.ts` 的 `run()`）：清孤儿和 Claude 凭证目录 → `openDeviceStore`（含 `markBoot`）→ 会话包、runner、设备侧同步 → 补 `as_runs` 的 `session.ended` → `attachLocal`（重启后的整理）→ 每秒 tick → 连 Server。补 `session.ended` 必须在整理之前：正在送的输入才会出现在 `ended` 的 `handed` 里，而不是变成 `input_unknown`。
- **启动整理不扫历史**：`as_items_delivery` 找在送和排队的输入，`as_items_pending` 找未完成的请求，`as_items_running` 找还在跑的工具调用，`as_items_kind` 找最近一次压缩。请求和工具调用的查询用与部分索引一致的字面量。改查询或索引列顺序时用会话包的 `test/index-use.test.ts` 核对重启、回合结束和进程退出的查询计划。
- **查文件**：回复中的文件名可能只是举例。`fs.stat` 返回 `path_not_found` 或 `not_a_file` 时只记 debug。答复照发，其他命令失败仍记警告。
- **接到连接上**：hello 的 `sessionsStore`、`sync` 来自设备侧同步（还没开起来时报 `not_started`）；welcome 交给它（`serverUrl`、`idleTimeoutMs`、`autoResume` 放内存并存进 `as_meta`，还没连上时用存下的；`declineWords` 存进 `as_meta` 的 `decline_words`）；`sessions.*` 的三种下行消息交给它；`sessions.*` 命令不经 Claude 门禁（只写意图，门在会话包里）。`onInvalid` 认顶层的 `claudeAuth.apiKey`，畸形的 `sessions.claude_api` 只记 kind 和遮过的 requestId；别的畸形命令带着的会话凭据（`sessions.open` 的 `credential`、`cliCredential`，`session.start` 环境里的 `VIBENCH_SESSION_AUTH`、`VIBENCH_MCP_TOKEN`）在日志和答复里遮住，`id` 里带着凭据的不答复。本地 runner 的日志和错误同样遮这几样（`credentialsRedactor`）。
- **一个 manager**：`shutdownAll`、Claude 暂停、进程监控的 `held`、`process.end` 都看它（`Dispatcher.runningProcesses()` 取设备会话的那张表）。
- **「Server 够得着」是一道不上报的门**（D18）：设备侧同步对 welcome 之后、对账做完并发出 `sessions.synced` 才算够得着，断线即不够。只挡离不开 Server 的会话的启动和送输入（带 MCP 服务的、用 Claude API 凭证的，Coordinator 的会话都是），过不去的启动留在恢复队列里等、输入排着，不记等待、不发事件；Server 一回来这道门开了、会话自己接着做（真实走查 C3）。停止、打断、拒绝请求、空闲释放、收掉多余的进程都不过这道门：Server 不在时到点的空闲释放照样做（C6）。
- **Claude API 凭证按会话要**（D19）：只在一条会话马上要启动、别的门都过了的时候，设备发 `sessions.claude_api.request`（带会话 ID），答复放内存，启动取走即删；30 秒没取走、会话不再等启动、断线都丢。凭证不进设备库。
- **MCP 凭据**（D20）：Server 在 `sessions.open` 里随命令下发，存进 `as_secrets`，启动和恢复时读。只在会话 `dead` 时删，30 天的清理不删：被清过事件的会话之后还会恢复，恢复要用它；这一把只能冒充这一条会话，库是 0600。
- **开库后的维护**：写完 `markBoot` 后按 UTC 时间只留最近一份本目录的设备库迁移备份。开库、迁移或检查失败时不删。恢复会话之前，空闲页超过四分之一且磁盘可用空间至少是库大小的两倍才执行 `VACUUM`。删除失败、空间不足或整理失败都只记日志。
- **原始事件**：先用完整事件生成时间线。保存时 Claude 消息和工具结果中的图片只留类型和字节数。Codex 的 `turn/diff/updated` 按会话和回合只留最后一份，保留原序号。旧事件按 `(session_id, seq)` 倒序，每秒一批，最多 256 条、约 2 MiB（单条超限时独自处理）。`as_meta.slim_events_v1` 记录进度，与当批改动一起提交。重启后继续，完成后记一行日志，空出的页面可在下次启动时收回。
- **到期清理**：设备侧同步每 24 小时清一次。启动后的第一次等恢复队列空了再做：没有会话排着等恢复，也没有恢复的启动还没结果。一次清上万条要堵住整个 Dispatcher 近 1 秒。`status = 'ended'` 的会话从 `ended_at` 算起，满 7 天删 `as_events`，满 30 天删 `as_applied`。没结束的会话不清；`as_sessions`、`as_outbox` 不清，`as_items` 只清旧步骤的输入和输出（下一条）。被清过的会话之后又恢复照常工作（包靠会话行上的 `lastSeq` 接着编号，不回读旧事件）。清过的事件就读不到了，仍可在设备和 Server 副本查看时间线（item）。
- **旧步骤的输入和输出**（v52，会话包的 `src/step-details.ts`）：会话停下满 `stepDetailDays` 天，它的 `tool_call` 只留摘要、状态和时间，`detail` 换成 `{"cleared":true}`。要点：
  - 设备清 `as_items`，Server 清 `as_replica_items`，规则和代码相同，各清各的。谁先清、中间断线或重启、哪边的库退回旧备份，最后两边都一样。
  - 每秒一批，最多 16 条会话、256 步、约 2 MiB，单步超过 2 MiB 时独自一批。进度是 `(ended_at, id, item_id)` 的游标，和改动在同一个事务里写进 `as_meta`（Server 是 `as_replica_meta`）的 `step_detail_cursor`。设备等恢复队列空了才开始，每 24 小时和每次收到 welcome 后重新找一遍。
  - 整行删掉再按原编号写回，不在原地改短：原地改短的页里会留着用不上的空位。`updated_at` 不变，工作报告拿它当命令结束的时刻。
  - 会提交代码的命令整条留着（`makesCommit`：`git` 后面有 `commit`、`merge`、`cherry-pick`、`rebase`、`revert`、`am` 或 `pull`）。工作报告靠它们认提交，用的是同一个函数。**改这条正则等于改哪些内容会被永久清掉**。
  - 一份库第一次运行带这条规则的版本时，在 `step_detail_from` 记下时刻，满 24 小时才开始清。
  - 清过东西的一轮做完，记一行 `cleared the input and output of old steps`，带会话数、步数和字节数。空出来的页留给新数据用，文件不会马上变小。
- **启动标记和对账**（D25）：开库后在别的写入之前，`markBoot` 把还没有标记的会话当时的变更序号记在 `as_sync` 的启动标记里（已经有标记的保持第一次的值，新建的会话没有），连上、对完账、Server 确认之后才清掉。库被回退（整机掉电、从备份恢复）后，设备靠它判断「我比 Server 旧」，整条重推副本、事件带新的 `uid`。不要在开库和 `markBoot` 之间加写库的步骤。
- **启动目录不可用**：`state_dir` 缺少写权限、不是目录或无法创建时，Dispatcher 启动失败。进入目录后若设备库打不开或运行中写失败，按下述设备库故障处理。
- **写库失败（D22）**：设备库或会话包在运行中抛错（同步的入口经 `DeviceSessions` 的 `guard`；在调用之后才跑的步骤，即 runner 的答复、git 的答复、包和同步的 microtask、监听和处理函数，经会话包和设备侧同步的 `onFailure`；本地 runner 自己读写库的几处经它的 `onFailure`），只停这一半：runner 不再交事件、不再接启动，进程在下一个 microtask 结束（不在事件回调的同步路径里调 `shutdownAll`），`sessions.*` 回 `store_unavailable`，连接断开重连，下一个 hello 报 `unavailable`（`write_failed: <SQLite 的原话>`，不带 drizzle 的 SQL 和参数：参数里可能有会话的 MCP 凭据）。库保持原样，`as_runs` 还在，下次启动补成 `lost`。Dispatcher 的其余部分（连接、探测、worktree、herdr）照常。
- **改设备侧的行为就加协议版本**（D26）：设备侧的会话包对 Server 可见的行为变了（不只是线上格式），`PROTOCOL_VERSION` 加 1，否则子设备停在旧行为的 Dispatcher 上不会自动升级。
- **真实检查**：`apps/server/src/cli/sessions-real.ts` 对着真实 claude 跑会话包的场景（`base`、`kill`、`restart`、`agent`、`resend`，以及 Issue 会话的 `ask`、`plan`、`compact`、`tasks`、`retry`、`forget`、`cli`、`image`，后八个只跑 claude，`image` 也能跑 agy；不写 Agent 时跑 claude 和 codex，agy 要点名），Server 一侧只用代理加网关，设备一侧是真的本地 runner；花额度，只在改了会话的流程、Dispatcher、协议或升级了 Agent 之后跑一次。走查的步骤（C1 到 C7、升级和回滚演练）在 `kb/docs/verification-steps.md`。读这些会话的事件（只在设备库里）：`pnpm session:inspect <会话 ID> --device-db <路径>`，见 `kb/docs/server-cli.md`。
- **测试**：`test/session-store.test.ts`（新建、boot 标记、迁移先备份、迁移失败回滚、`store_ahead`、`triggers_missing`、两种坏库挪开、权限、关库后改名）、`test/local-runner.test.ts`（11 份录制经 `FakeRunner` 加 `FakeDevice` 和经本地 runner 的对照，`ts` 用注入的时钟；拒绝）、`test/local-runner-commands.test.ts`（`compact`、`stopTask`、带图片的 `send`、三种 `permissions` 的启动、启动交给驱动的 env 和 `VIBENCH_DEVICE_HOME`、`claudeRuntime`）、`test/device-sessions.test.ts`（启动的顺序、`as_runs` 补 `lost` 和 `halted`、`seq` 接着编、D22）、`test/dispatcher.test.ts`「the sessions this dispatcher runs itself」（hello、`sessions.synced`、命令、Claude 暂停和 `process.end` 看设备会话、畸形帧、库打不开）；设备会话的启动在 `test/support/local-runner.ts` 给的本地 runner 上测（隐私、API Key 的遮盖）。`test/session-manager.test.ts` 的事件出口是 `EventLog`，`events.online(收事件的函数)`。回放用 `test/support/replay-driver.ts`：送输入和打断等测试放行，对应录制里的回执。

### 会话的 context 用量（v57）

`DeviceSessions.context` 直接读设备库。会话包的 `contextMakeup` 固定末尾序号，从后往前找最近一次压缩或清空，每读 64 个事件让出一次，不跨批持有事务。压缩后还要从头读到第一次请求以估算摘要。找不到开工前的分类时，只向前翻事件名，找到才读内容。详见[会话详情方案](../plans/2026-12-26-session-inspect/index.md)。

`session.context_start` 只存进 `as_events` 并推进本地序号，跟随原始记录清理。不产生时间线项或待发事件，`inspectEvents` 也跳过它。恢复进程时可以再报，取最近一份。没有分类仍可算出开工前的合计。Antigravity 不报分类。Pi 的会话还不能分类，`sessions.context` 答 `unsupported`，只有总数。

## Claude 驱动（Agent SDK）

改 `src/agents/claude/sdk-driver.ts` 或它的测试之前读。下面几条来自实测，细节见 `kb/notes/2026-09-28-tech-verification.md`；每条行为由哪个测试守着见 [Claude 行为](claude-code-behavior.md)。

- **开工前的分类**。首个有用量的主回应触发一次 `getContextUsage({ detail: 'summary' })`。不阻塞消息处理，最多等 5 秒，进程退出后丢弃。只保留已知类别、工具名、记忆文件路径、估算和加载标记，见 [M7](claude-code-behavior.md)。
- **claude 的路径必须显式传给 SDK**（`pathToClaudeCodeExecutable`）。SDK 自带的 claude 不会被打进二进制，不传会报 `Native CLI binary for darwin-arm64 not found`。路径来自配置，默认从 `PATH` 里找。
- **SDK 默认用精简的系统提示词**，不是 Claude Code 的。要和用户自己运行 claude 时一样，必须传 `systemPrompt: {type: 'preset', preset: 'claude_code'}`。`settingSources` 默认加载全部设置，我们仍然显式写上。
- **SDK 会打印一条误导性的警告**，说最大权限下回调不会被调用。实际上提问和退出 plan mode 仍然会调用回调。
- **不给 SDK 传回调时，claude 没有提问工具**，它会改用文字提问。
- **`system/thinking_tokens` 到驱动为止**，不进事件流，也不占 `seq`。依赖「有消息就算在动」的逻辑不能指望它：停滞看的是最后一次输出，长时间思考本来就算没有输出。
- **`system/init` 每个回合都会出现**，而且可能排在 SessionStart hook 的消息后面。驱动把 init 之前的消息暂存，保证 `session.started` 是第一条事件。
- **不带 prompt 恢复会话时没有 `system/init`**，直到第一条消息发出。驱动在初始化完成时用 `resumeClaudeSessionId` 上报 `started`。
- **`start()` 返回时 `started` 可能还没到**（`initializationResult()` 比 `system/init` 早）。测试里要等事件，不要直接读第一条。
- **带 MCP 服务的会话，`started` 等查完 MCP 状态才报**（v23）：`initializationResult()` 之后先查 `mcpServerStatus()`，见「会话的启动选项（v23）」。这段时间里 claude 发的消息照样暂存，排在 `started` 之后。
- **同一时间问实际用的 effort**（v33，`agents/claude/applied-effort.ts`）：所有 Claude 会话都问一次 `getSettings()`，取 `applied.effort` 放进 `session.started` 的 `effort`。和查 MCP 状态同时进行，最多等 1 秒；没有这个方法、报错、超时、答复认不出来都不带这一项，会话照常启动。为什么要问见 `kb/docs/claude-code-behavior.md` K8。Codex 用打开 thread 的答复里的 `reasoningEffort`。
- **报 `started` 的那一步先看启动有没有被取消**：取消时监听器已经关了 query，可初始化或 MCP 状态的回复可能和取消在同一轮到达；那一步看到 `options.signal` 已取消，就走启动失败（`failStart`）那条路，不报 `started`。所有会话都这样，不只带 MCP 的。
- **SDK 默认的启动方式拿不到退出码和标准错误输出**，所以驱动通过 `spawnClaudeCodeProcess` 自己启动进程。`close()` 会让空闲的 claude 以退出码 0 结束。
- **未登录时 claude 不退出**，只给一条 `is_error: true` 的 `result`，标准错误输出为空。
- **会话记录的位置**（`transcript.ts`）按规则算出，不读文件，随 `session.started` 上报（`transcriptPath`）；claude 换了会话（`/clear` 之后消息的 `session_id` 变了）时随 `session.agent_session_changed`（v17）再报一次，见 `sdk-driver.ts` 的 `followSessionId`。
- **首条消息的图片**（v12）：`session.start.images` 经 `AgentSession.send(text, images)` 交给驱动，Claude 把每张图读成 base64 `image` 块放在文字前面（`imageBlocks`），Codex 在文字后面加 `localImage`。测试在 `test/first-message-images.test.ts`。

## 真实 claude 的检查

`pnpm test` 不跑这几条。升级 Claude Code 或 Agent SDK 之后跑哪几条、每条守着哪些行为、怎么读结果，见 [Claude 行为](claude-code-behavior.md)第 2 节；这里是命令的细节。都在 `apps/dispatcher` 里运行，输出目录也相对它。

| 命令 | 做什么 |
|---|---|
| `VIBENCH_REAL_CLAUDE=1 pnpm test test/sdk-driver.real.test.ts` | 用真实的 claude 测驱动，约 9 分钟（只跑几条加 `-t '<用例名>'`）。测试自己会去掉 `CLAUDE` 开头的环境变量。claude 的会话记录和 plan 文件结束时从 `~/.claude` 移到 `tmp/real/`，几个用例额外看到的东西记在那里的 `notes.jsonl`。`test/open-send.real.test.ts`（首条输入前关闭、恢复失败，停止时工具进程退出）用同一个开关，记录在 `tmp/open-send-<时间戳>/`。 |
| `pnpm build && mise exec -- bun run scripts/e2e-real.ts` | 编译出的二进制连假 Server，以 `sessions.*` 驱动真实 Claude。核对会话副本、业务通知和 Claude 的原生记录，覆盖重连、强制结束后的补传、恢复与进程清理。日志和会话记录在 `tmp/e2e/`。 |
| `pnpm build && mise exec -- bun run scripts/long-hold.ts --minutes 60` | claude 提一个问题，回答扣住指定的分钟数再发，检查它用这个回答继续工作、连接一直正常。用时等于挂起的时长，运行期间用 `caffeinate -i` 防止睡眠。记录在 `tmp/long-hold/`。 |
| `mise exec -- bun run scripts/claude-runtime-probe.ts` | 用真实的 claude 核对 Claude 运行方式实际生效，约 30 秒，不调用模型，也不出网：API 指向本机，其余经一个拒绝一切的本机代理（`test/support/local-claude.ts`）。预期不符时以 1 退出。改了 `runtime.ts` 的翻译规则、升级 Claude Code 或 Agent SDK 后重跑。输出在 `tmp/claude-runtime-probe/`，条目见 [Claude 行为](claude-code-behavior.md) A11–A17。 |
| `mise exec -- bun run scripts/start-bench.ts [--reps N] [--case <名>]` | 量会话从打开到 claude 发出第一个请求的时间，和晚连上的 MCP 工具能不能用，约 1 分钟，不出网、不调用模型，不该等的等了、该等的没等或工具不能用时以 1 退出。`--inspect [次数]` 改量 `agent.inspect`：用真实登录和配置的代理，不起模型回合，报每次的用时和模型数。改了会话的启动选项或检查、升级 Claude Code 后跑；它量时间，别和重活同时跑。 |
| `mise exec -- bun run scripts/shell-probe.ts [--show]` | 真实的 claude 经壳文件和不经壳文件各跑同一组命令，逐条对比（引号、多行、当前目录、退出码、超时、后台运行和停止、沙箱），再核对它怎么选 shell、`pkill` 和 `killall` 是守卫脚本、用户的 hook 照常运行、没有留下进程，不到 1 分钟，不出网、不调用模型。`--show` 打印每条结果。升级 Claude Code 后跑 |
| `mise exec -- bun scripts/mcp-real.ts [--out <目录>] [场景…]` | 针对设备本地启动选项、输入 UUID 与 MCP 状态，直接检查驱动，对着真实的 claude 和 codex，约 2 分钟，有一条不符就以 1 退出。改了「会话的启动选项（v23）」里的翻译、驱动的 `send`，升级 Claude Code、Agent SDK 或 Codex 后重跑。场景见下，输出（每个场景的驱动事件、MCP 服务的请求记录、`summary.json`）默认在 `tmp/mcp-real/<时间戳>/`。 |

- 启动 Dispatcher 二进制的两条（`e2e-real.ts`、`long-hold.ts`）把 `VIBENCH_HOME` 设在临时目录；另外几条直接用驱动，不启动 Dispatcher。
- **`e2e-real.ts` 的 MCP 场景**：用 `sessions.open` 的启动选项创建隔离会话，从设备的启动通知核对 MCP 状态、从副本和实际 MCP 请求核对工具调用与会话凭据。追加消息从 Claude 的原生记录核对输入 UUID。
- **`mcp-real.ts` 的场景**：驱动直接收 `OpenOptions`，测不到协议解析和 `SessionManager`（那一段在 `e2e-real.ts`）。Claude 场景的每条输入都带 `inputId`，结束时检查每个 ID 都出现在原生消息上，并记下在哪种消息、哪个字段、回合里的第几条（[Claude 行为](claude-code-behavior.md) N8）。MCP 服务是进程内的 `test/support/mcp-server.ts`，日志只记凭据对不对。代理前面套一层只记每条连接去哪的中继，再接 `claudeProxy()`，所以能看到模型的请求走了代理、MCP 的没走。每个场景另读一次 Agent 进程组的命令行，确认没有凭据的值。
  - `isolated`：`builtinTools: 'none'`、`loadSettings: false`、`mcpStrict`、`systemPrompt`。工具只有 MCP 的两个，答不出 CLAUDE.md 里的暗号，项目的 skill 不在。
  - `read-bash`：工具正好是 Read、Grep、Glob、Bash 加 MCP 的，CLAUDE.md 和项目的 skill 都在。
  - `worker`：`interactive: false`，其余照旧。没有 AskUserQuestion、EnterPlanMode、ExitPlanMode；Edit、Write、Bash 在；用户自己配的 MCP（context7、shadcn）照常连着；coordinator 的工具直接在列表里，不在 ToolSearch 后面。第二条输入不带 `inputId`（回显带的是驱动自己生成的 uuid）；最后让模型 `sleep 8`，在它等的时候再送一条：检查送出时第一个回合还没有 `result`、claude 把第二条排进队列（`queued`）在第一个回合的 `result` 之前，再记下第二条并进了哪个回合。
  - `late`：MCP 服务在 claude 启动 3 秒后才起，只记录，不判对错（[Claude 行为](claude-code-behavior.md) N4）。晚起的监听是场景里等着的一个 promise，失败（端口被占）时场景以这个错误失败、照常收尾；`--occupy-late-port` 让脚本自己先占住端口，专门走这条路。
  - `error-turn`：Model 不存在，一上来就出错的回合有没有回显、回执和 `result` 什么样，只记录（N9）。
  - `burst`：空闲时不等回执连着送两条，是一个回合还是两个，只记录（N8）。
  - `status-up`、`status-down`：`isolated` 那样的 Router，不带 `prompt` 启动，MCP 服务在听、或从没起来。在送任何输入之前看 `session.started` 的 `mcpServers`：有 coordinator、不是 `pending`，在听是 `connected`、没起是别的；脚本包一层 `mcpServerStatus()`，记下驱动每次查的时刻和结果。再送一条输入，比 `system/init` 里的状态和它一样（N10）。其余 Claude 场景也记下各自的 `session.started mcpServers`。
  - `codex-hold`（只在点名时跑，约 1 分钟）：Codex 会话经 MCP 中继，带 `SessionManager` 给的时限；停掉 MCP 服务后调一次工具，20 秒后再起：这次调用拿到服务的结果，命令行里有 `tool_timeout_sec=690`（「MCP 中继（v28）」）。
  - `codex`：`systemAppend` 里放两个暗号。调一次工具、问第一个暗号，停掉，恢复同一个 thread，再调一次工具、问第二个：第二个之前从没出现在会话里，答得出才说明指令本身还在，不是从历史里找回的。
- **2026-12-01 的结果**（claude 2.1.332、Agent SDK 0.3.283、codex-cli 0.172.0）：全部通过。`late` 跑过两次，结果不一样，见 N4。第二轮（加了 `inputId`、`error-turn`、`burst` 和 Codex 的暗号）完整跑了两次、`burst` 单独一次，都通过，输出在 `tmp/2026-12-01-coordinator-backend/evidence/p1/round2/`；第四轮改了 `worker` 的中途输入和 `codex` 的两个暗号，这两个场景重跑通过（`round4/`）。第五轮加了 `status-up`、`status-down`，和加了记录的 `late`、`worker` 一起跑过，都通过（`round5/`）。
- **代理**来自 `test/support/claude-proxy.ts`：外层 `VIBENCH_CLAUDE_PROXY` → `~/.vibench.dev/dispatcher.toml` 的 `claude_proxy`（只读）→ `none`。真实检查要带上代理，不能用缺省值 `none`；新写的也从这里取。
- Codex、Reporter、herdr 的真实检查在各自的节。

## 系统授权探测（v42）

`src/permissions/children.ts` 用 agentEnvironment 启动独立探测，替身只额外收到状态文件路径。同项请求等进程退出才能再发。首行限 5 秒，收到后立即答复，进程内用 alarm 限制阻塞的系统调用，Dispatcher 在 125 秒兜底结束自己的子进程，停机时一并回收。

`probe.ts` 沿父进程找最近的 App 或 launchd 下的程序。检查完全磁盘访问时，只读打开系统的 `/Library/Application Support/com.apple.TCC/TCC.db` 后立即关闭，不读内容。能打开就报 `granted`，打不开就报 `not_determined`。macOS 27 上用户目录里的同名文件可能不存在，即使已授权也会报 `ENOENT`。

本地网络（v46）不归 TCC 管，`local-network.ts` 从 `/Library/Preferences/com.apple.networkextension.plist` 读。这个文件所有用户可读，读它不弹框、不连网。只取 `SigningIdentifier` 等于授权主体 bundle id 的记录，不按路径找，不上报别的 App 的。

- 文件是 NSKeyedArchiver 的二进制 plist，格式没有文档，在 macOS 26.7.1 和 27.0.1 上核对过。`MulticastPreferenceSet` 是用户选过没有，`DenyMulticast` 是拒绝。没选过的记录 `DenyMulticast` 也是真，要先看前一个。
- 同一个 App 可能有带路径和不带路径两条。没有选过的记录报 `not_determined`，选过的都一致就报那个结果。
- 没有 bundle id（旧的命令行身份、子设备、iTerm2 里的 shell，它的父进程是 `iTermServer` 而不是 App）、文件读不到、认不出格式、选过的几条互相矛盾，都报 `unknown`，不猜。
- 解析器自己读二进制，不起 `plutil`，任何损坏都不抛异常（`test/local-network.test.ts` 用固定种子的随机记录和损坏的文件守着）。系统大版本升级后，用 Vibench 所在的主机重新核对一次。
- 请求时没选过或 `unknown` 才连网关的 80 端口，只为引出弹框，不看结果：已允许时路由器也可能回 `No route to host`。

其他查询使用 AX 和屏幕预检、Apple Events 的非交互结果。请求先看锁屏，设置页和自动化目标都固定在本机。已允许的屏幕录制请求会截取左上角 8×8 点触发额外确认，随后清理临时目录。详见 [协议 v42](dispatcher-protocol.md)。

## 隐私授权与期限

改 `src/privacy.ts`、`src/git.ts`，或新加会碰用户路径的命令之前读。

macOS 的隐私授权框没人点时，在 iCloud 云盘、桌面、文稿、下载、`~/Library/CloudStorage`、`/Volumes` 里 `open()` 一直不返回（不报错），被拒绝时是 `EPERM`。协议上的说法见[协议文档](dispatcher-protocol.md)「隐私授权的错误码」，这里是实现规则：

- **主线程不碰受保护的位置**：`protectedTargets` 只在受保护的位置之外 `lstat`/`readlink`（逐级跟符号链接，`~/.claude` 本身是链接也算），落进去就停下；里面的东西由 `probeAccess` 起子进程去开（文件读 1 个字节，目录 `ls`，环境只有 `PATH`、`LC_ALL=C`），3 秒没答复就 SIGKILL、不等它退出。子进程和 claude 同属 launchd 任务，授权归属相同。
- **期限**：`agent.version` 20 秒，`agent.update` 9 分 30 秒（Server 等 10 分钟），到期前同样跑探针。`agent.inspect` 和 `session.start` 打开 Agent（create / resume 到可以接收输入）各 25 秒（`DEFAULT_DEADLINES`，`withDeadline`）：Server 等结果 30 秒，结束 claude 还要约 2 秒。到期前 5 秒先跑探针，结果在期限到时已经有了，不额外加时间。到期或驱动自己报 `agent_timeout`（Codex 的回执时限）时，有位置打不开就是 `privacy_*`，否则 `agent_timeout`（`… did not finish within 25 s`）；别人中止（shutdown、断线）的照旧。打开超时的会话由驱动收拾干净（`OpenOptions.signal`：Claude `query.close()`，Codex 每个握手请求都带它，失败后 `stop()`），之后同一个会话 ID 可以再启动。
- **看哪些入口**：`agentEntries`（Claude 的配置目录和 `~/.claude.json`，`CLAUDE_CONFIG_DIR` 会改；Codex 的 `CODEX_HOME`），会话再加工作目录。环境取 `agentEnvironment()`，和 Agent 看到的一样。
- **先看一眼的路径**：会话启动（`session.start`，本地 runner 的调用）的工作目录（只有落在受保护位置时才等探针，其余照旧不让出执行权，`shutdownAll` 的顺序不变；等探针时到的 `session.stop` 等这次启动登记了会话或失败了再按原样处理，`test/session-manager.test.ts`「探测途中收到停止」），`repo.validate`、`repo.status`、`worktree.*` 的仓库和 worktree 路径（`dispatcher.ts` 的 `repositoryPaths`）。打不开就在 git 和 `statSync` 之前失败。`fs.*` 和附件命令没有加：会话跑过的目录早已授权。
- **git**：`gitQuery` 给只读查询 20 秒时限（`GIT_QUERY_TIMEOUT_MS`，Server 等 30 秒，到时还能把 `git_failed`「git X did not answer within 20 s in 路径」送到），到时 SIGKILL、不等管道（hook 的子进程可能还拿着）；带 `GIT_OPTIONAL_LOCKS=0`，`git status` 不写 index，杀掉也不留 `index.lock`，也不和 Agent 自己的 git 抢锁。改仓库的命令不限时：杀到一半会留下半个 worktree 或锁文件，它们只在同一仓库的查询答复之后才跑。
- **兜底**：没归类的异常（不是 `CommandError`）只发 `internal_error` 和 `message`，堆栈写进日志（`command threw`，带命令 id 和名字），不进 `detail`。
- **测试**：`test/privacy.test.ts`（模块：临时目录里的链接、注入的位置、会挂住或报 EPERM 的假探针）、`test/privacy-commands.test.ts`（命令层：inspect、本地 runner 的启动、工作目录、repo.validate）、`test/agent-inspect.test.ts`（Claude 取消）、`test/git-query.test.ts`、`test/dispatcher.test.ts` 的「errors a user can act on」（不带堆栈）。真实的 TCC（launchd 下、没授权）没有自动测试，真机实测排在[隐私授权 plan](../plans/2026-11-16-privacy-consent-prompts.md)的 T0。
- **假阳性**：iCloud 里被移出本地的文件（只剩占位）打开时要先下载，3 秒内没下完也会报 `privacy_pending`。

## 选文件夹（v53）

改 `src/commands/{folders,dialog}.ts`、`choose-folder.jxa` 之前读。命令的语义见[协议文档](dispatcher-protocol.md)「协议 v53：选文件夹」。

- **列目录都在子进程里做**：`find` 列名字，`xargs` 起的 `sh` 看哪些是文件夹、里面有没有 `.git`，到期连同它的进程组一起结束。主线程不碰，外接磁盘掉线、授权框没人点时都不会卡住别的会话。没看成 `.git` 时照样给出名字，`git` 是 null。
- **`PatientProbe`**（`privacy.ts`）：和 `probeAccess` 不同，3 秒没答复时先报 `privacy_pending`，探针留着，再问同一个位置就接着等它。20 秒没人问才结束。照 `probeAccess` 那样每次结束再起一个，macOS 会每几秒弹一次框。带路径的命令共用一个，所以点一次「允许」全都接着走。
- **最近用过**：Claude Code 读 `.claude.json` 的 `projects`，时间取 `projects/` 下对应目录的修改时间；Codex 读 `config.toml` 的 `[projects]`，时间从 `state_*.sqlite` 的 `threads` 只读取。两家的格式都可能变，读不出就当没有，时间读不出就排在后面。
- **系统选择器**：`osascript -l JavaScript` 运行一小段脚本（编译时打进二进制，作为参数传进去），用 `NSOpenPanel`。它是后台程序，所以先激活自己、把窗口放到模态层再显示。只结束自己起的这一个子进程。
- **测试**：`test/folders.test.ts`（临时目录、注入的受保护位置、会挂住的替身）、`test/folder-dialog.test.ts`（用替身命令，不弹真的窗口）。

## Codex

- **开工前的分类**。主线程首次上报用量时，异步从 `thread.path` 开头最多读 512 KiB，到第一条有效用量为止。只按固定分类累计 UTF-8 字节数，用户输入、返回内容和元数据不算。缺少开头或用量、读不到文件或格式变了就略过，不把记录里的文字写入事件。

- **隔离选项（v39）**。`handshake.ts` 在启动与恢复时用 `baseInstructions` 替换提示并清空开发者说明。严格 MCP 模式下，`config/read` 列出的其他服务器逐个关闭，会话指定的命名空间直接可调。禁用设置时个人 `~/.codex/AGENTS.md` 仍保留。`none` 关闭执行环境、搜索和子 Agent 等功能。即使 `exec` 的工具说明里列了 `apply_patch`，实际调用也会因没有执行环境失败。`read_bash` 允许命令、项目说明和补丁，靠提示约束只读。

改 `src/agents/codex/` 之前读。准入策略和 skill 隐藏的协议侧说明见[协议文档](dispatcher-protocol.md)「协议 v5：能力探测与双 Agent」。

- **五个文件**：`driver.ts` 只执行原生操作，发送队列、打断屏障、活动/完成回合、待答请求和退出状态都由其中的会话对象持有。`handshake.ts` 是会话能接收输入之前的原生交换：initialize、账户、分页模型目录、模式目录、配置、打开或恢复 thread 及打开后的核对。`contracts.ts` 检查实际消费的字段，并把检查过的字段以类型化结果交给后面的代码。`inspect.ts` 是 `agent.inspect` 和它起的进程。`transport.ts` 是 app-server 的启动参数，加上和 agy 共用的 `src/agents/stdio-rpc.ts`（stdio JSON-RPC 和进程组）。每个会话一个 app-server；恢复用原 thread，不创建替代 thread。Server 解释原生事件、生成 Plan 版本和决定恢复。
- **路径与版本**：路径依次看三处（`config.ts` 的 `resolveCodexPath`，每次用到时现找）：`codex_path` / `VIBENCH_CODEX_PATH`；PATH 里的 `codex`；ChatGPT 应用自带的 `Contents/Resources/codex-cli/bin/codex`，在 `/Applications` 和 `~/Applications` 下找 `ChatGPT.app`、`Codex.app`（应用改名前的名字，这个名字下的路径没有验证过）。PATH 优先，因为那是用户自己装的，能更新，更新也不碰正在跑的会话。应用里的位置是 OpenAI 的内部安排，没有文档，变了就回到没安装，用户可以设 `codex_path`。版本只用于诊断，不设数字门槛；`contracts.ts` 校验实际消费的核心响应/生命周期字段，允许附加字段。升级后的真实检查记录兼容证据，不维护逐版本白名单。
- **隐藏 herdr skill**：新建和恢复 thread 都在 `config['skills.config']` 里按名字禁用 `herdr`、`herdr-coordinator`，不可配置，不经 Server 协议。恢复必须重传：原生 thread 不跨 app-server 保留此覆盖；不存在的名字被接受，无需先查 `skills/list`。在 `apps/dispatcher` 里运行 `mise exec -- bun scripts/codex-real.ts --skills --out <证据目录>` 复验（临时 Git / CODEX_HOME、真实模型、结束后删 auth 链接并核对进程退出）；0.166.0 的证据见 `私有归档·2026-11-07-rpt-herdr.md`。
- **`agent.inspect`**：探测有整次 25 秒期限（`privacy.ts` 的 `withDeadline`），连接中断与 shutdown 会取消。有答案就返回，探测进程在后台结束，停机时等它们结束完；取消和失败时，Claude 等进程结束才返回，Codex 不等（见下面「检查也不等路由」「探测的进程在后台结束」）。Claude（`agents/claude/inspect.ts`）同时起 `--version` 和一个不带输入的查询，拿到账号和模型就回答，查询的进程还要 0.5–3 秒才退出；它仍登记在 `ClaudeGuard`、`agent-processes/` 和驱动自己的名单里，暂停保护触发时照样结束，停机时 `Dispatcher.closeDrivers` 调各驱动可选的 `close()` 结束并等完。查询带 `strictMcpConfig`，不起用户的 MCP 服务。模型比同一版本、同一登录的上次少时再问一次（[Claude 行为](claude-code-behavior.md) A19）。被取消两个驱动都报 `agent_timeout`（Claude 的 SDK 自己抛的是普通 Error，`sdk-driver.ts` 的 `inspect` 换掉它）；到期时由 `withDeadline` 换成 `privacy_*` 或带时限的 `agent_timeout`。Claude 目录来自 SDK，Codex 目录来自分页 `model/list`；只返回账号标签及套餐（拿不到时 null），不返回凭据。Claude 标签取 email 或 organization，套餐取 subscriptionType；Codex 取 email 和 planType，套餐字符串不设白名单。
- **打开时的核对**：显式核对 model、effort 和 openai provider；首期不支持 Codex side、secret、审批和 MCP elicitation。普通模式的真实实验没有产生结构化提问，已确认的提问能力在 plan mode。只有选中 plan mode 才在创建 thread 前检查 `collaborationMode/list`；普通模式不依赖这个可选目录。模型分页拒绝重复游标，最多 100 页。发送回执不完整为 `send_unknown`，不会自动重发输入。
- **互不依赖的问题同时问**：initialize 之后，`getAuthStatus`、`model/list`，以及需要时的 `collaborationMode/list`、`config/read` 一起发出，全部回来并检查通过才发 `thread/start` 或 `thread/resume`。几个都失败时报哪一个是固定的，和谁先回来无关：登录、模型和 effort、plan mode、配置。新加一个问题用 `asked` 包住，按这个次序 await：前面的先被拒时，它自己的失败不会变成没人处理的 rejection。0.179.0 实测只有 `model/list` 会慢：目录没有缓存时要下载。Codex 下载目录满 5 秒就放弃，改报内置列表：实测 12 个模型，包含正常的 9 个，依次问也会这样。用时用 `mise exec -- bun scripts/codex-start-bench.ts` 量：`--cold` 不用缓存，`--against=<另一个检出的 apps/dispatcher>` 新旧交替。它只开临时 thread，不发回合。测试在 `test/codex-parallel.test.ts`。
- **开会话不等 Codex 联网取路由**：Codex 启动后自己联网取 `workspaceRouting`（KI-05），`account/read` 要等它回来（几秒，或报错），所以开会话用只读本机登录的 `getAuthStatus` 判断有没有登录，几毫秒就有答案；没登录仍在开 thread 之前被拒。`thread/start` 不等路由，**第一个回合要等**：路由一到 Codex 就连模型，和 `thread/start` 里的准备重叠，省下的就是这一段。路由取不到时会话照样打开，回合由 Codex 自己重试，最后以 `turn/completed` 的 `failed` 结束：0.179.0 实测被拒约 13 秒，一直不回约 3.5 分钟，其间只有 `willRetry` 的 `error` 通知，会话包读成 `retrying`，页面写「正在重连」（`kb/docs/dispatcher-protocol.md`「协议 v48」）。路由中途恢复，同一回合接着跑完；失败后再发一条，两条都在下一个模型请求里。等路由时打断回合或重启 Dispatcher 也不丢已发的那条。会话包把这个错误换成看得懂的话（`adapters/codex/view.ts` 的 `turnErrorText`）。测试在 `test/codex-routing.test.ts`。
- **检查也不等路由**（`inspect.ts`，2026-12-22，0.179.0 实测）：检查要的几乎都在本机，几毫秒就有：登录 `getAuthStatus`，账号标签 `accountSession/list`，版本 `initialize`；模型 `model/list` 有缓存时也一样，没有缓存又连不上时约 5 秒后给内置列表。**只有两样要等 `account/read`**：套餐，和「本机存着登录，但 ChatGPT 已经不认」。四个问题一起发，`account/read` 这样处理：
  - 本机没有登录：立即报没登录，不等它。
  - 这个 Dispatcher 问到过同一个账号、答的是有效：用上次的答案（带套餐），不等。
  - 还没问到过（Dispatcher 刚启动，或换了账号）：最多等 3 秒（`ACCOUNT_WAIT_MS`）。等不到或它报错，就按本机的登录报已登录，有账号、没有套餐。
  - 上次答的是登录失效：等到它答为止，它报错检查就失败。没有新消息不能当成又好了。
  - `accountSession/list` 不存在（旧版 Codex）或读不懂：和以前一样，全听 `account/read` 的。

  回答之后进程留着等 `account/read`（最多 25 秒），答案记给下一次检查。登录失效因此可能晚一次检查才报出来；这期间开的会话，第一个回合以 Codex 自己的话失败（要求重新登录）。失效时它先报 `-32603 "Your access token could not be refreshed…"`，之后改答 `account: null`，两种都算没登录。标签同时是 Server 存额度用的键，所以不能缺，套餐只用来显示。Server 那边不用配合：它本来就记着上次的答案、在后台再查。测试在 `test/codex-inspect.test.ts`。
- **探测的进程在后台结束**：`inspect` 有答案（或失败）就返回，不等 app-server 退出。驱动留着它的登记，直到确认退出；`CodexDriver.close()` 结束并等完剩下的，没确认的再结束一次，仍不行就抛错。
- **坏消息**：坏关键通知先以 `vibench/protocolError` 原始消息保存（`params.original` 保留原文），再由 transport 关闭进程并上报失败；Server 不把诊断消息解释为完成或普通内容。原生 RPC 拒绝保留方法、数值码和原因文本，不附带请求参数或 `error.data`。未知无关通知原样转发。
- **系统说明**：`systemAppend` 是 Server 快照，不能改写用户 prompt；Claude 每次附加，Codex 只在新 thread 注入（恢复忽略新参数，原 thread 保留首次说明）。测试在 `test/system-append.test.ts`。
- **打断只结束回合，前台命令照跑（有意的简化，2026-12-14 实测 codex 0.177.4）**：页面打断后回合结束（`turn_aborted`），Codex 的前台命令（unified exec）继续跑，仍是 app-server 的子进程、算在这条会话名下，设备页成员数里看得到；结束会话（完成、确认通过、取消）、释放、Dispatcher 停止时一起收，被收时没有信号记录。Codex 自己会在下一回合告诉模型「命令可能还在后台跑」。不在打断时去杀：模型可能有意把开发服务器当长命令留着。Codex 自己在每条命令结束时收掉那条命令的整个进程组，所以 `&`、`nohup` 只活到启动它的命令结束，只有 `setsid` 脱离的会留下（见 KI-129 和 `kb/notes/2026-12-14-agent-stop-processes.md`）。用户决定按这个做法收尾（KI-83）。
- **手动真实实验**：在 `apps/dispatcher` 里执行 `mise exec -- bun scripts/codex-real.ts` 和 `mise exec -- bun scripts/codex-diagnostics.ts`。使用临时 Git / CODEX_HOME，只用符号链接复用现有登录。脱敏记录和清理断言保存在根目录 `tmp/2026-10-09-codex-p2/`（不进仓库）；不要提交 auth 链接和原生账户内容。

## agy

改 `src/agents/agy/` 之前读。agy 自己的行为和实测在 `kb/notes/2026-11-19-agy-integration-guide.md`，设计在 `kb/plans/2026-12-16-agy-integration/device-session.md`。

- **文件**：`driver.ts` 管一条会话的进程和队列；`handshake.ts` 是能接收输入之前的交换（`initialize`、`session/new` 或 `session/resume`、`set_model`、`set_mode`）和原生错误的翻译；`process.ts` 是所有 agy 进程共用的启动参数和环境；`turns.ts` 认出回合；`updates.ts` 筛选 `session/update`，`line-changes.ts` 算 diff 的增减行数；`inspect.ts`、`models.ts` 读模型目录。stdio 上的 JSON-RPC 和 Codex 共用 `src/agents/stdio-rpc.ts`，两边不同的地方是构造选项（带不带 `jsonrpc` 字段、退出前等多久、跳不跳过不是 JSON 的行）。
- **路径与代理**：路径来自 `agy_path` / `VIBENCH_AGY_PATH`，缺省从 PATH 查找。agy **默认直连 Google**，不跟随 `claude_proxy`，也不继承 Dispatcher 的代理变量；要走代理就设 `agy_proxy` / `VIBENCH_AGY_PROXY`（`none` 或不写是直连）。`GEMINI_API_KEY` 这类变量去掉：有了它 agy 会改成按量计费，而且不提示。
- **用用户自己的 `~/.gemini`**（登录在钥匙串里，换掉 HOME 就找不到）。不读凭据，不调 ACP 的 `authenticate`，不清理用户的 agy 历史。
- **隐藏 herdr 的两个 skill**：`hideSkills` 在 `<根目录>/agy/.agents/skills.json` 写排除名单，用 `--add-dir` 带上。不改用户的 agy 配置。
- **回合由驱动认**：agy 不说回合的始末，`session/prompt` 到它那部分结束才返回，回合中再发一条会让前一条立刻返回。所以一个回合从第一条输入开始，到发出去的都返回为止，驱动报 `vibench/turnStarted`、`vibench/turnEnded`（`inputIds` 是这个回合的全部输入，归属不用推断）和 `vibench/compacted`。进程退出或被停时不报 `turnEnded`，由会话包恢复。
- **输入排队**：输入、打断、压缩按顺序一个一个发。打断之后的输入等被取消的回合结束再发，否则 agy 会把它一起取消；等满 25 秒没结束，就报 `agent_timeout`，这条没有发出去。空闲时打断什么都不发：`session/cancel` 会结束用户让 agy 留着的后台命令。
- **回执是写进管道**：agy 没有单独的回执，写完就算送达；写没确认是 `send_unknown`，不重发。
- **筛选**（`updates.ts`）：同一段正文的碎片合成一条；丢掉思考、命令列表、标题、设置和不是终态的 `tool_call_update`；`⚠ API error (attempt …` 那几行是 agy 在重试，从正文去掉、写进日志；diff 只留文件名和增减行数；超过 64 KB 的字符串截断并标 `truncated: true`，供审阅的计划全文除外。
- **规划**：启动和恢复都用 `session/set_mode plan`。工具消息带当前回合 ID。会话包在成功结束的回合里取最后一次写完、同时标了 UserFacing 和 RequestFeedback 的 write_file。
- **提问**：交互会话声明 elicitation.form，按原始 JSON-RPC ID 回答。打断或退出时撤销待答请求。非交互会话继续用文字。
- **额度**：回合结束后异步运行 `agy usage --json`。同一驱动的会话共用五分钟间隔，不并发，失败也计入间隔。只报 Gemini 的两个窗口。
- **模型**：agy 的模型 ID 末尾带档位（`gemini-4-neon-low`）。`models.ts` 按末尾的档位归成模型族和 effort，只留 `gemini-` 开头的；`session.started` 的 `model` 报模型族，`effort` 报 `session/set_model` 设成的那一档，没有档位的模型不带 `effort`。打开会话时目录偶尔是空的，驱动再开一次，还是空就报 `agent_timeout`，恢复时这算可以再试的失败。
- **期限**：`session/new` 实测有过 47 秒，所以普通 agy 会话的打开期限是 60 秒（`DEFAULT_DEADLINES.agentOpenMs`）。带 `systemPrompt` 时预留取工具表和预热时间，共 106 秒。提前收到 `agent_timeout` 时保留驱动给出的原因。
- **关闭**：先关 stdin，等 agy 存好对话自己退出，2 秒后再按进程组结束。
- **`agent.inspect`**：运行 `agy --version` 和 `agy models`，正常时不建会话。`agy models` 失败时，才在临时的 `--gemini-dir` 里起一次 `agy acp` 调 `session/new`，看是不是没登录（`-32000`），用完删掉，不在用户的历史里留东西。
- **测试**：`test/agy-driver.test.ts` 用真实的子进程 `test/support/fake-agy.ts`（要做的步骤以 JSON 写在输入里），其中一条按固定种子打乱输入、打断、压缩的次序，核对每条输入只属于一个回合。
- **真实检查**：`apps/server` 里 `mise exec -- bun src/cli/sessions-real.ts agy`（`base`、`kill`、`restart`、`agent`、`resend`、`image`，约 15 次提问，花用户的订阅额度，结尾会打印次数）。配置和对话在沙盒的 `--gemini-dir` 里，不进用户的历史。实验也一律用临时的 `--gemini-dir` 和 cwd，不改 HOME。

## Pi

改 `src/agents/pi/` 之前读。Pi 自己的行为和实测在 `kb/notes/2026-12-25-pi-rpc-behavior.md`，设计在 `kb/plans/2026-12-25-pi-support/device-session.md`。

- **文件**：`driver.ts` 打开、核对、停下一条会话；`process.ts` 是所有 Pi 进程共用的参数、环境和优先级；`rpc.ts` 配对命令和响应，顺手取消扩展的弹窗；`turns.ts` 是回合、排队和打断的规则（纯状态机，时间由外面给）；`updates.ts` 筛消息；`extension.ts` 写出扩展、读它的报到，`vibench.ts` 是扩展本身；`inspect.ts`、`models.ts` 查登录和模型。进程的起停和分帧在 `src/agents/stdio-process.ts`，和 Codex、agy 共用。
- **路径与代理**：`pi_path` / `VIBENCH_PI_PATH`，缺省从 PATH 查找。Pi **默认直连**，不跟随 `claude_proxy`，不继承 Dispatcher 的代理变量，要走代理就设 `pi_proxy` / `VIBENCH_PI_PROXY`。设了代理时本机地址不走它。
- **用用户自己的 `~/.pi/agent`**：我们从不打开 `auth.json`，登录了哪几家由 Pi 自己说；不改用户的设置，不清理历史。会话都带名字（`--name vibench-…`），用户装的自动起名扩展就不会为它调用付费模型。
- **三种会话，别的组合拒绝**（`process.ts` 的 `kindOf`）：普通的带用户的全部扩展、skill 和说明；只有工具的什么都不带；项目的只留 `read`、`bash`、skill 和说明文件。后两种的系统提示和工具名单由参数定死，恢复时也一样。
- **扩展 `vibench.ts`**：以文字形式编进二进制，启动会话时写到 `<state_dir>/pi/vibench.ts`，用 `-e` 带上。它跑在 Pi 里（Node），只能引用 `node:` 模块。它连好 Vibench 的工具、写进我们的说明（系统提示里单独一段 `<vibench>`）、藏起 herdr 的两个 skill，然后经状态行报到。要什么由环境变量 `VIBENCH_PI_SESSION` 告诉它，凭据另在一个变量里，读完两个都从环境里删掉，所以会话里的命令看不到。不用 Pi 自带的 MCP 客户端：它在隔离的会话里也会去连用户的服务器，还会把超过 20 KB 的结果截断。
- **打开时的核对**：供应商或型号不认识、档位不对时 Pi 照样启动，换成别的，一句话不说。所以每次都核对报到和 `get_state`，不对就关掉进程、报错，这时还没有发出任何消息。错误码的表在 plan 里。扩展没报到、响应缺字段，说明 Pi 的版本变了，报 `agent_protocol_error`。会话包对 Pi 一律等这个错误，不拿进程的退出当原因（`ingest.ts` 的 `closedAfterFailure`）。
- **回合**：一个回合是 Pi 的一次 run，从 `agent_start` 到 `agent_settled`，中间的重试和自动压缩都算在里面。每条输入 Pi 都会答 `started`、`queued` 或 `handled`，归属照它说的记，不用推断。Pi 说完一条用户的消息就已经把它写进会话文件，驱动随即报 `vibench/inputsRecorded`（`inputIds`）：之后进程没了，恢复出来的会话里有这条，Router 不用再发一遍。回合的结束由驱动报 `vibench/turnEnded`，带 `inputIds` 和结局。进程没了不补结束，由会话包恢复。
- **首个模型请求**：扩展只在新会话第一次收到 `before_provider_request` 时调用 `pi.appendEntry('vibench-first-request')`。Pi 在会话文件里为这条自定义记录打时间，不写请求内容，不放进模型上下文。恢复和重试都不补记。性能报告按设备记下的会话路径读取，算从交出首条输入到发请求前的时间。
- **打断**：先 `clear_queue` 再 `abort`。清出来的消息等 Pi 停下以后，用我们留着的原文和图片重发，成为下一个回合。
- **压缩**：手动压缩是一个没有输入的回合，期间 Pi 拒收消息，驱动扣着，压缩完再发。Pi 先说开始，再看有没有东西可压缩，所以开始之后等 250 毫秒才算数。Pi 自己的压缩（到了阈值，或放不下了）在当时的回合里。
- **筛选**（`updates.ts`）：只留回答、工具的结果、重试和压缩。去掉思考和图片数据，压缩的摘要换成前后的 token 数，edit 的补丁换成文件名和增减行数，超过 64 KB 的文字截断并标明。
- **模型**：ID 是 `供应商/型号`，第一个斜线前是供应商，型号里可以再有斜线和冒号。档位按 Pi 自己的算法从 `thinkingLevelMap` 算（`models.ts`）。
- **`agent.inspect`**：同时跑 `pi --version` 和 `pi update --models`（只更新型号目录，最多 5 秒，失败不管），再起一个什么都不带的 RPC 进程问目录。没装时不起进程，立刻回答。装了的，登没登录都约 1.1 秒；拉不到目录约 0.3 秒；拉目录卡住约 5.2 秒。这是 2026-12-25、Pi 1.10.0、拉目录按 0.8 秒算的中位数。
- **更新**：`pi update` 只更新 Pi 自己，不动用户的扩展。最新版本问 `https://pi.dev/api/latest-version`。
- **关闭**：关 stdin 等 5 秒，还在就按进程组结束。被 SIGKILL 的 Pi 会留下正在跑的命令（它在自己的进程组里），由 Dispatcher 的登记收掉。
- **已知的简化**：
  - 用户的子 Agent 扩展默认在后台跑。主回合结束以后它还在跑，会话显示空闲，打断停不了它；停下会话、归档 Worker 和空闲释放会结束它。它做完时 Pi 自己开始一个回合，`inputIds` 是空的。
  - 用户的扩展在进程里换了会话，新的那条没有我们的工具。
  - 扩展在 `session_start` 里弹窗的，没有人能回答，打开会超时。
  - Pi 自己的 run 刚好在开始前压缩时来的输入，可能在打断之后才开始，或者和别的输入换了先后。不会丢，也不会算错回合。
- **测试**：`test/pi-turns.property.test.ts` 按固定种子打乱发送、打断、压缩和 Pi 的应答，核对每条输入只属于一个回合；`test/pi-driver.test.ts` 用真实的子进程 `test/support/fake-pi.ts`；`test/pi-extension.test.ts` 直接跑扩展。
- **升级 Pi 以后跑 `scripts/pi-surface.ts`**（`apps/dispatcher` 里 `mise exec -- bun scripts/pi-surface.ts`，约 3 秒，不花钱）：真实的 `pi`、替身模型、临时的 HOME，查隔离、Worker 的说明、工具、回合的次序、每种开不了的错误码、被杀以后恢复，并核对 `fake-pi.ts` 写的报文和真的一样。`--negative` 去掉隔离参数，必须失败。`--record=<目录>` 重录会话包测试用的 `pi-*.json`。
- **真实检查**：`apps/server` 里 `mise exec -- bun src/cli/sessions-real.ts pi`（`base`、`kill`、`restart`、`agent`、`resend`）。**花用户的钱，先问**：用 `anthropic/claude-haiku-5-5`，一遍不到 0.2 美元。Pi 沿用用户的登录和扩展，会话记录在沙盒里，不进用户的历史。加 `--pi-agent-dir <目录> --pi-model <供应商/型号>` 换成另一份配置，里面只放替身模型就不花钱。

## Agent 的版本与更新（v47）

改 `src/agents/maintenance.ts`、`run-command.ts`、`releases.ts`、`process-group.ts` 之前读。协议上的说法见[协议文档](dispatcher-protocol.md)「协议 v47」，各家命令行的实测见[实测行为](claude-code-behavior.md)「命令行的版本与更新」。

- **分工**：`maintenance.ts` 是三家共用的流程（读版本、问最新版本、跑更新、再读版本）；每个驱动的 `version`、`update` 只交出一个 `CommandLine`：命令行在哪、进程怎么起、环境是什么、最新版本从哪问（`releases.ts`）。`run-command.ts` 跑一条命令到结束。`process-group.ts` 按组结束进程，Claude 的会话也用它。
- **只运行各家自己的 `update`**，不自己下载，不替换二进制，不装没装的 Agent。命令行自己所在的目录加在 PATH 末尾：codex 的安装目录不在 PATH 上时，它的脚本会往用户的 shell 配置里写一段。不能放最前面：`claude_path` 指向一个再去 PATH 里找 `claude` 的包装脚本时（`pnpm stack` 就是），它会一直找到自己。
- **应用自带的不更新**（v51，`maintenance.ts` 的 `appWith`）：命令行的真实路径（链接解析掉以后）在某个 `<名字>.app/Contents/Resources/` 下面时，它由那个应用更新。`version` 不问最新版本，`update` 不起进程，都给 `agent_update_unsupported`。看的是文件在哪，不是怎么找到的，所以软链接和 `codex_path` 指过去的也算。**只认 `Contents/Resources/`，不能放宽成 `.app/Contents/`**：Claude Code 2.1.354 起的官方安装把程序自己包成 `claude.app/Contents/MacOS/claude`，它照常用 `claude update` 更新。
- **问最新版本用 `/usr/bin/curl -q`**，不用 Bun 的 `fetch`：环境里的 `NO_PROXY` 命中时 `fetch` 会绕过给它的代理。`-q` 不读用户的 `~/.curlrc`。进程和 Agent 的其他进程一样登记，Claude 的还过 `ClaudeGuard`、带 Claude 的代理；agy 只认 `agy_proxy`。
- **读 Claude 的更新频道经 `/bin/cat`**：`~/.claude` 可能是指向 iCloud 云盘的链接，在主线程 `open()` 会卡在授权框上。
- **结束**：到期、暂停、停机时对整个进程组先 TERM，3 秒后 KILL，等它退出才回结果。命令自己退出时不碰它留下的进程：codex 的更新可能重启它的后台服务。那样的进程可能一直占着输出管道，所以命令退出后最多再等 1 秒收尾。
- **断线不结束更新**（`Dispatcher.updates`），只结束检查（`inspections`）。停机时两样都结束并等完，更新回 `shutting_down` 并带上已有的输出。
- **测试只用替身**：`test/support/fake-cli.sh` 一个可执行文件扮三家，步骤由环境变量给，发布地址是本机假 Server。不对真实的命令行运行 `update`：同一台 Mac 上 dev、live 和用户的终端用的是同一份，要做先问用户。`test/agent-update.test.ts` 测驱动，`test/agent-update-commands.test.ts` 测命令层，`outputTail` 有固定种子的 property test。

## 会话里的终端变量

工具报没登录，先看它从哪里读配置。例如 `cf` 按 `XDG_CONFIG_HOME` 找登录文件，少一个变量就会换目录。旧目录里的文件不会被搬走或删除。

- `main.ts` 启动 `TerminalEnvironment`，和开设备库并行。它在用户的家目录运行 `$SHELL -lic`，支持 zsh、bash、fish。读的是交互式登录 shell，只有登录模式读不到 `.zshrc`。标准输入关闭，去掉 Dispatcher 的 `VIBENCH_*`，加上 `VIBENCH_READING_ENVIRONMENT=1`，启动文件可以据此跳过慢操作。
- `readTerminal` 只读随机标记后的 `/usr/bin/env -0`，换行和等号都可以在值里。读 shell 和异步检查路径共用 10 秒。读不到就照常开会话，之后再试。读取结果只放在内存里，日志只记个数、耗时和固定的失败原因。
- `sortVariables` 带上以 `/` 开头、不含冒号且能用 `stat` 确认存在的单个路径，以及 `LANG`、`LC_*`。编辑器、分页器、浏览器和代理只给名字。shell 自己的变量（包括 `PATH`）、Vibench 和 Agent 的设置两边都不放。会话自己的环境优先，其次是 Dispatcher 的（包括 `agent_env`），最后补终端变量。只有 `SSH_AUTH_SOCK` 可以用终端里改过的有效路径替换 Dispatcher 的。
- `agentEnvironment` 给 Agent、探测和 git 等子进程补变量。另由 `sessionEnvironment` 把其余名字用空格分隔放进 `VIBENCH_TERMINAL_ONLY`，没有就省略。Codex 的命令自己读 export，省略名单。缺少某个变量时，Worker 可以只让这一条命令经 `"$SHELL" -lic` 执行，这时登录 shell 可能重排路径，见「会话里按名字结束进程的守卫」。
- 启动或恢复会话、探测登录时等正在进行的读取。每次成功打开会话就在后台重读，同时只跑一次，下次打开用新结果。刷新失败保留上一次结果。测试默认不读用户的 shell，替身和固定种子用例见 `test/terminal-environment.test.ts`，四家进程见 `test/session-env.test.ts`。

## 会话的环境变量与 Claude 运行方式

改 `src/agents/environment.ts`、`src/agents/claude/{auth,runtime,proxy}.ts`，或新加启动 Agent 进程、运行 git 的地方之前读。选项见 [Dispatcher 协议](dispatcher-protocol.md)，真实 Claude 的探针见 [Claude 行为](claude-code-behavior.md)。

- **env 的合并**：`session.start` 的 `env` 经 `OpenOptions.env` 加在 Dispatcher 自己的环境上。Claude 先合并再交给 `claudeEnvironment`，代理变量最后设，env 盖不掉；Codex 在 app-server 的 `spawn` 时合并（`TransportFactory` 的第三个参数；第四个参数是 v23 的 MCP 服务，见「会话的启动选项（v23）」）。
- **`VIBENCH_DEVICE_HOME`** 由 Dispatcher 加进会话（`environment.ts` 的 `sessionEnvironment`，在 `local-runner.ts` 的 `start` 里加，caller 的 env 里有同名的也以它为准）：本 Dispatcher 的根目录，命令行只在自己就是 `<这个目录>/bin/vibench` 时才自我替换（`apps/cli/AGENTS.md`「自我升级」）。名字两边各写一份，改名要两边一起改。
- Dispatcher 配置变量都以 `VIBENCH_` 开头，由 `agentEnvironment()` 从子进程环境去掉。`test/session-env.test.ts` 按 `loadConfig` 实际读取的名字核对，并检查常规用户环境和 v25 的认证覆盖。
- **测这类环境**：`Bun.spawn` 不传 `env` 时用的是进程启动时的环境，测试里改 `process.env` 对它不生效，改动前的代码也会照样通过。所以 `test/git-env.test.ts` 把命令放到一个带着这些变量启动的子进程里运行（`test/support/git-command.ts`）。
- **运行方式的翻译**（`runtime.ts` 的 `claudeRuntimeOptions`，只做机械翻译，Codex 驱动不读 `claudeRuntime`）：
  - `settings` 按运行方式、认证覆盖、代理的次序合成。SDK 的 `settings` 对应 `--settings`，只有最后一个生效。
  - 进程环境：`withRuntimeEnv` 在 `agentEnvironment(options.env)` 之后、`claudeEnvironment` 之前增删 `CLAUDE_CODE_ARTIFACT` / `CLAUDE_CODE_DISABLE_ARTIFACT`，所以碰不到代理变量。删用 `delete`：Bun 的 `spawn` 实测会丢掉值为 `undefined` 的变量，但别依赖它。
  - `claudeRuntime` 缺省时省略该字段派生的 settings 和工具限制。
  - 测试在 `test/claude-runtime.test.ts`：用 `FakeSdk` 捕获选项；删掉的变量不被补回，用真实 SDK 起一个记录环境后退出的假 claude 来测。
- **代理的取值**：`Config.claudeProxy` 是必填的字符串，缺省值 `none` 只在 `loadConfig` 里给；`dispatcher.ts`、`identity.ts`、`commands/checks.ts` 不各自兜底。`SdkDriver` 构造函数的默认值也是 `none`，只给假 SDK 的测试用。要断言代理的测试传显式值（`session-env.test.ts`、`claude-runtime.test.ts` 都这样）。`none` 时大小写 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY 全部清空，claude 直连；NO_PROXY 只放会话自己的 MCP 服务的主机（v23），没有就清空；非法值和空串拒绝。其余见 [Claude 安全调用](claude-safety.md)。

Claude 认证的临时目录由本次启动持有。会话停止时拒绝未确认的输入和未答的提问，取消初始化时丢弃迟到的 SDK 回复。进程组与凭证目录的回收顺序见 [Claude 安全调用](claude-safety.md#dispatcher-的认证覆盖与临时凭证)。

## 会话的启动选项（v23）

改 `src/agents/mcp.ts`、`SessionManager.start` 里主机和建目录的检查，或两个驱动里这几个字段的翻译之前读。字段、翻译表和取舍在[协议文档](dispatcher-protocol.md)「协议 v23：启动会话的选项、输入的 ID、MCP 服务的状态」，这里是实现。

- **检查的顺序**（`session-manager.ts` 的 `start`）：停机中 → MCP 服务（`assertMcpServers`：主机，凭据变量不是 `VIBENCH_DEVICE_HOME`；在任何事之前，两种 Agent 都查）→ 隐私位置 → 会话已存在 → 取驱动、Agent 做不到的选项（驱动的 `assertSupported`）→ `ensureCwd` 建目录 → 目录存在 → 驱动打开。凡是会拒绝的检查都在建目录之前，拒绝时什么都不留下。允许的主机是回环和 `server_url` 的主机，由 `dispatcher.ts` 以 `SessionPlace` 传进构造函数；不传（只有测试）时只放回环、`ensureCwd` 一律拒绝。
- **建目录**（`ensureCwd`）：`cwd` 里有 `..` 段先拒绝（`realPath` 按名字折叠 `..`，文件系统从链接指向处往上，两者不一致就会建到根目录外面）；没有 `..` 时检查、`mkdirSync` 和交给驱动的是同一个路径。然后 `cwd` 和根目录都用 `@vibench/home` 的 `realPath` 解析，`cwd` 要严格在根目录之下（根目录本身不算）；还没有的那几段里有链接（含断掉的，`realPath` 把它当成普通的名字）就拒绝；`mkdirSync` 之后再解析、再比一次。
- **凭据**：两个驱动在起进程之前用 `assertMcpCredentials` 再查一次 `bearerTokenEnv` 在 `env` 里（协议已经查过，驱动不信任调用方）。Claude 的配置里写 `Bearer ${变量名}`，Codex 写 `bearer_token_env_var`，值只在进程环境里。agy 的请求头照原样发，没有变量替换，所以驱动把值放进 `session/new`、`session/resume` 的 `headers`，从 stdin 传，不进参数和日志。
- **Claude**（`sdk-driver.ts` 的 `startOptions`，只加在全部权限那一支）：没有新字段时一个键都不加，选项和 v22 逐项相同（`test/session-options.test.ts` 钉着键的顺序，基准是改之前录下的）。`interactive: false` 删掉 `canUseTool`。`disallowedTools` 按顺序合并运行方式禁用的工具、关闭交互时禁用的三个工具、`claudeTools.without`（v55）。`claudeTools.search` 为真时，只在显式的 `tools` 名单里追加 `ToolSearch`，默认全开时不写 `tools`。服务级的 `alwaysLoad: true` 保留，单个工具可以在 `tools/list` 返回 `_meta["anthropic/alwaysLoad"]: false`。NO_PROXY 的主机（`mcpHosts`，去端口、去 IPv6 的方括号）在构造时算一次，`this.env`、`settings.env`、`spawn` 三处都传；探测（inspect、版本）不传。
- **Codex**（`driver.ts`）：`assertSupported`（权限和工具范围）由 `SessionManager` 在建目录之前调一次，`create`、`resume` 里再调一次，规则只有这一份。`read_bash_write` 仍会被拒绝。必需的服务带 `required=true`，连接失败在送入第一条消息前报 `mcp_not_connected`。`mcpConfigArgs` 把服务写成 `-c mcp_servers.<名>.url=<JSON 字符串>`，经 `TransportFactory` 的第四个参数交给 `StdioTransport`。`-c` 只能传 Codex 认识的键：0.178.0 起遇到不认识的键直接报错退出（以前只警告），2026-12-16 原来固定带的 `service_name` 因此让所有 Codex 会话起不来，已去掉。恢复时进程重起，参数再给一遍（实测恢复后工具照常可用）。
- **MCP 服务的状态**（`session.started.mcpServers`）：`sdk-driver.ts` 的 `mcpServers()` 在 `initializationResult()` 之后、`markStarted` 之前调 `mcp-status.ts` 的 `settledMcpStatus`。只有 `options.mcpServers` 不空才查；只看这条会话自己的服务（按名字）有没有 `pending`，有就每 100 毫秒再查，报 SDK 给的整张表，每项只取 `name`、`status`，类型是会话包的 `EventPayload<'session.started'>['mcpServers']`，Dispatcher 不另写。5 秒（`MCP_STATUS_TIMING`）管住整个等待：每次查询都和剩下的时间赛跑（`answerBy`），到时用最后一次的结果，晚到的回复或失败丢掉；第一次查询到时还没回就算查询失败。时钟经 `SdkDriver` 构造函数的最后一个参数注入，测试用假的，它的 `sleep` 收一个信号，赛跑结束就清掉定时器。查询失败、或启动被取消（`options.signal`）时启动失败（`spawn_failed`），不会不带这个字段就报 `started`。恢复走同一条路。`SessionManager` 把驱动 `started` 的字段原样放进 `session.started`。
- **输入的 ID**（`session.send.inputId`）：`SessionManager.send` 把它作为驱动 `send` 的第三个参数传下去。Claude 的驱动拿它当交给 SDK 的 `uuid`，回执照旧按这个 uuid 对；它还在等回执时同一个 ID 再来，以 `invalid_command` 拒绝、不送进 claude（不然两条共用一个回执，先超时的那条会把另一条的也删掉）。Codex 在启动回合和追加时都带 `clientUserMessageId`，追加遇到回合刚结束改开新回合时沿用同一编号。
- **测试**（第三轮返工加的）：`test/session-manager.test.ts`「建目录（ensureCwd，v23）」里带 `..` 段的路径（不经 `join` 折叠）和 Codex 首次启动、恢复时在建目录之前拒绝，「MCP 服务的主机（v23）」里凭据变量是 `VIBENCH_DEVICE_HOME`。
- **测试**（第五、六轮）：`test/mcp-status.test.ts`（假 SDK 加假时钟，时钟只在别的都走不动时才往前走（`settle`）：不带 `mcpServers` 不查；带的查一次；`pending` 再查到有结果、或到 5 秒原样报 `pending`，每次查询都在 5 秒之前；用户自己的 `pending` 不等；恢复也查；取消和查询失败时启动失败；一次查询要 8 秒、永远不回、5 秒后才失败时，都在第 5 秒报 `pending`，晚到的不影响什么；第一次查询 5 秒不回时启动失败；回复和取消在同一轮到达时不报 `started`，带不带 MCP 都一样），`test/session-manager.test.ts`「驱动报的 MCP 服务状态（v23）」。
- **测试**：`test/input-receipt.test.ts` D6–D8（`inputId` 成了 SDK 的 uuid、回执按它对，不带时各自生成，等回执时重复的被拒绝）、`test/session-manager.test.ts`「追加消息」（原样交给驱动）、`test/session-options.test.ts`（两个驱动的翻译、Codex 拒绝时没起进程）、`test/claude-guard.test.ts`（NO_PROXY，三处环境）、`test/session-manager.test.ts`「MCP 服务的主机（v23）」「建目录（ensureCwd，v23）」、`test/codex-transport.test.ts`（多出来的 `-c` 真的到了子进程的参数里）。真实检查是上面的 `scripts/mcp-real.ts` 和 `e2e-real.ts` 的 v23 一段。

## MCP 中继（v28）

改 `src/agents/mcp-relay.ts`、`SessionManager` 里接它的那几行，或两个驱动里 `mcpToolTimeoutMs` 的翻译之前读。为什么要它、各项取舍和实测：`kb/notes/2026-12-09-ki147-148-design.md`，决定在 `tmp/2026-12-07-runtime-layering/rl-ki-decide/decision.md`（KI-147、KI-148）。

- **做什么**：会话的 MCP 服务（v23）交给 Agent 时换成中继在 `127.0.0.1` 上的地址（`/mcp-relay/<随机 UUID>`，每个服务一个），中继只转到 Server 给的那个原地址。Server 连不上时调用扣着、每 0.5 秒再试，回来就转过去，Agent 看到的只是一次慢的调用。不这样的话，claude 连着两次连接失败就把服务判成掉了、后台重连十几秒后 `failed`，工具从此消失（[Claude 行为](claude-code-behavior.md) N14）；Router 看到失败就结束回合（KI-148）。
- **固定地址**：带 `systemPrompt` 的 agy 会话恢复时只认创建时的地址。中继把端口、随机密钥和地址指纹存在 `state_dir/mcp-relay.json`（0600），用密钥对会话 ID 和服务器名做 HMAC-SHA256 生成路径。释放登记后请求返回 404。端口被占就换端口，旧地址失效，恢复时报 `mcp_not_connected`。
- **工具表**：中继替登记的会话补上请求头。新建时先取名单写进自定义 agent 文件，恢复时沿用 agy 保存的定义。每次启动都发预热消息，等 agy 自己取完工具表再取消，预热事件不进入会话记录。
- **接在哪**：`dispatcher.ts` 建一个，经 `SessionPlace.mcpRelay` 交给两个 `SessionManager`（Issue 的和本地 runner 的）。`SessionManager.open` 在所有会拒绝的检查之后、登记会话之后才注册（主机检查 `assertMcpServers` 仍对原地址做），把 `options.mcpServers` 换成中继的地址、加 `mcpToolTimeoutMs`；会话的 `exited` 和打开失败（没留下进程的那种）时 `release`。`shutdownSessions` 结束全部会话后 `stop`。第一次注册时才开始监听，没有 MCP 会话的 Dispatcher 不开端口。`Bun.serve` 的 `idleTimeout` 是 0，默认的 10 秒会把扣着的连接关掉。
- **Agent 的时限**：扣 10 分钟 + 转发后 60 秒 + 30 秒余量 = `MCP_AGENT_TIMEOUT_MS`（690 秒），让中继总是先回。Claude：服务配置的 `timeout`（N12，抬高时首字节的时限一起抬高）；Codex：`-c mcp_servers.<名>.tool_timeout_sec=690`。不经中继的会话两样都不加。agy 的自定义 agent 文件设置 `timeoutSeconds: 690`。普通 agy 通过 `session/new` 注册时上限为 180 秒，驱动报 `mcpCallLimitMs`，中继给它的会话只扣 180 − 60 − 20 = 100 秒（`callHoldMs`），从这次调用到达算起，不看停机多久了。
- **永远给 Agent 一个应答**，不主动断开、不回 5xx（那会被算成连接失败）：
  | 情形 | 应答 |
  |---|---|
  | Server 回了 | 状态码和内容原样转回（去掉 `content-encoding`、`content-length` 等，`fetch` 已解压；`redirect: 'manual'`） |
  | 连不上、这次停机不满 10 分钟 | 扣着 |
  | 503，错误码是 `updating`（Server 起来了，新版本还没确认） | 当作连不上：扣着再试，不算收到了应答，10 分钟从最早连不上时算起。请求没有被处理过，重发安全。别的 503 照旧原样转回 |
  | 连不上、这次停机已满 10 分钟 | HTTP 200，JSON-RPC 错误 `-32001` / `UNREACHABLE_TEXT` |
  | 已经转出去、60 秒没回完 | 断开到 Server 的请求；`-32001` / `TIMED_OUT_TEXT` |
  | 已经转出去、中途出错 | 不重发（可能已经执行）；`-32603` / 拿到的错误原文 |
  没有 `id` 的（通知）送不出去时回 202；请求体解析不了的当成没有 `id`。两句文字是 claude 自己在同样情形下的原文，见 `kb/docs/agent-messages.md`「命令拒绝时的说明」。
- **10 分钟按一次停机算**：每个 Server 地址（主机加端口）记「从什么时候起连不上」，第一次连不上时记、任何一次拿到 Server 的应答时清。满了之后扣着的和新来的都立刻回错误，直到它回来。
- **「连不上」用 TCP 探测判断**：每次转发之前先对 Server 的主机和端口连一次（3 秒，不发数据），连不上才算没发出去；探测之后真正的请求仍是连接被拒的（Server 恰好在这之间死了）也算没发出去。不看 `fetch` 的错误码：进程环境带 `HTTP_PROXY` 时 Bun 的 `fetch` 和 `node:http` 连回环也走代理，Server 不在时拿到的是代理的 502（`test/mcp-relay.test.ts` 最后一条在带着变量启动的子进程里测）。探测也分得清子设备上主机整个不通的情形。
- **一条会话一条队列**：按到达顺序一个一个转，前一个有了结果才发下一个（claude 对一个服务本来就是串行的，N12）。
- **打断**：claude 打断扣着的调用时不断开它，另发一条 `notifications/cancelled`（N16）。中继收到时，`params.requestId` 是还扣着没转出去的，就把那个调用丢掉（给它的连接回一个 JSON-RPC 错误收尾，claude 已经不看了），通知回 202、不转发；已经转出去的照常排队转发。客户端断开（`request.signal`）、会话注销、Dispatcher 停机时，没转出去的也都丢掉。这包括两种窄的时刻：还在读请求体，或者发出时连接被拒、退回来要再扣。丢掉时回 `-32800`，文字有四种（`cancelled`、`the session ended`、`the dispatcher stopped`、`the client went away`），没有 Agent 会读到。
- **计时不留尾巴**：调用一有结果，60 秒的转发时限就取消；等下一次重试的 500 毫秒也一样，调用被丢掉时立刻醒来，同一条会话的下一个调用不用等。`Dispatcher.run()` 不管怎么结束（含致命错误）都停掉中继。
- **日志**：停机开始、满 10 分钟、恢复各一行，带主机和端口，不记 `Authorization` 和请求体。
- **测试**：`test/mcp-relay.test.ts`（真实的回环服务起停，假时钟）；`test/session-manager.test.ts`「MCP 中继（KI-147、KI-148）」；`test/session-options.test.ts` 两个驱动的时限；`test/dispatcher.test.ts`「both hand a session with MCP servers the MCP relay’s addresses」。真实检查：`scripts/mcp-real.ts` 的 `codex-hold`，和 `experiments/server-away/`（真实 Router、Worker 在 Server 停 30 秒、120 秒、12 分钟时的表现）。

## Reporter（v15）

改 `sdk-driver.ts` 里 Reporter 的权限（`READ_WITH_CLI_GIT_RULES`、`READ_WITH_CLI_GIT_DENY_RULES`）之前读。规则见[协议文档](dispatcher-protocol.md)「协议 v15：Reporter」和 [Claude 行为](claude-code-behavior.md) J 节。

- `permissions: 'read_with_cli'`（Reporter）只支持 Claude；`cli` 是绝对路径，经 SessionManager 原样交给驱动。Reporter 使用空 `settingSources`、`dontAsk`、Read/Grep/Glob/Bash 和严格 MCP 配置，Bash 只按固定的 CLI/git 规则放行；Codex 在创建或恢复进程前以 `capability_unavailable` 拒绝。Server 负责运行方式快照、凭据、超时和回报业务，Dispatcher 只按权限启动。
- `READ_WITH_CLI_GIT_RULES`（B10 前叫 `REPORTER_GIT_RULES`，规则一条没改）是协议对应的安全配置，改动须升协议版本。
- 测试在 `test/reporter.test.ts`。
- **真实探针**：先 `pnpm --filter @vibench/cli build`，再从根目录运行 `mise exec -- bun apps/dispatcher/scripts/reporter-probe.ts --out tmp/<任务>/probe`。会使用真实 Claude 和现有登录、隔离仓库与假 Issue API，结束后清理进程和会话目录。命令行是 `apps/cli/dist/vibench`（`--cli` 可换）复制到临时根目录 `bin/` 下的副本，不用正式的 `~/.vibench/bin/vibench`；代理来自 `test/support/claude-proxy.ts`，必须有。

## 配对、设备身份与自动升级

改 `src/pair.ts`、`src/identity.ts`、`src/self-update.ts`、`src/download.ts` 之前读。给用户的操作步骤在[多设备](multi-device.md)。

- **命令**：`vibench-dispatcher pair --server <http(s)地址> --code <ABCD-EFGH> [--name <名称>] [--replace]`。凭据配置写到 `<根目录>/dispatcher.toml`，权限 0600（根目录不存在时以 0700 建）；同一 Server 已有完整凭据时幂等成功，其他 Server 或不完整配置不覆盖。
- **旧位置**：根目录是默认的 `~/.vibench` 时，旧位置 `~/.config/vibench/dispatcher.toml` 也算“已有”（老设备重跑安装命令不兑换新码）。“是不是默认”比较的是解析后的路径和 `<HOME>/.vibench`：安装脚本总会传 `VIBENCH_HOME="$HOME/.vibench"`，不能看环境里有没有这个变量。`loadConfig`、`service install` 用同一个判断（`config.ts` 的 `isDefaultVibenchHome`）。
- **`pair --replace`**（给主设备的 Dispatcher 领养用）：已有配置文件（新位置或旧位置，在哪就写回哪）时照样兑换配对码，只替换 `server_url`、`token`、`dispatcher_id`、`dispatcher_name` 这四行，缺的加在文件末尾，其余每一行原样保留（注释、`state_dir`、`worktree_root`、`claude_proxy`、`claude_path`、`auto_update` 等）；权限仍是 0600，原子替换。兑换之前先演练一次替换：带引号的键、跨行的值、表里的键这类没法逐行替换的写法，以及读不出来的文件，报「未覆盖原文件」退出，配对码不消耗。演练和写入后都用 `Bun.TOML.parse` 核对结果「只差这四个值」。没有配置文件时和不带 `--replace` 一样。测试在 `test/pair-replace.test.ts`。
- **设备身份**：启动时在 `<根目录>/ssh/id_ed25519` 生成独立 Ed25519 密钥（不存在才生成）；hello 报告 `os.hostname()` 得到的主机名（独立于显示名）、HOME、根目录（`vibenchHome`）、公钥、脱敏的 Claude 代理、autoUpdate，以及这次开机的编号和时间（`boot`，`src/boot.ts` 用 `sysctl` 读，读不到就不报）。私钥不离开本机。
- **自动升级**：`auto_update` 是 TOML 布尔值，默认 false；环境变量 `VIBENCH_AUTO_UPDATE` 只接受 true/false。pair 写 true。编译后的 Dispatcher 收到带期望协议版本的 4426 时自动校验下载、原子替换并非零退出；失败持久退避 10 分钟，源码模式拒绝自替换。更新前停止持有的 Agent，事件已经在设备库里，新二进制连上后接着推。下载校验由 `src/download.ts` 供访问闸门和自升级共享。
- **借用 Claude 代理**：每次启动只试一条路。`self-update-backoff.json` 先记 `attemptedAt`，连接发布站失败、停顿或中途断开才追加 `failed`（`direct` 或 `proxy`），下次 hello 带 `downloadFailed`，收到 welcome 就删记录。只有上次直连失败还在 10 分钟内、4426 带许可且 `claudeProxy` 有地址时可以跳过退避，走一次代理。只给取得主机校验值后的请求指定代理，不代理问主机的请求。日志只记路线。闸门、命令行和 Agent 不用这个许可。
- **下载**：规则（按平台拼地址、只认 Server 自己回答的头、跳转、30 秒没数据就放弃）在 `@vibench/protocol/device-download` 的 `fetchDeviceProgram`，Dispatcher 和命令行共用；安装脚本用 curl 的选项做同样的事。这台机器没有对应的程序时在请求之前就报错。测试在 `packages/protocol/test/device-download.test.ts` 和 `test/download.test.ts`。
- **版本文件**：换好二进制之后再按下载响应头 `X-Vibench-Version` 写 `<可执行文件>.version`（先二进制后版本文件：中途崩溃只会让版本文件偏旧）；Server 没给这个头或给的不是版本号时删掉旧的版本文件，新二进制报它编译时的版本。访问闸门装 `bin/vibench-dispatcher` 时同样带上版本文件（下载的按响应头，复制的按原二进制的）。

## 安装（service install）

改 `src/service.ts` 之前读。

- `service install` 仅由编译二进制执行。macOS 上注册用户 GUI 域的 LaunchAgent（下面几条），launchctl 从 PATH 解析；Linux 上是 systemd 的用户服务（最后一条）。
- plist 只有二进制一个参数，不带 `--config`：服务按 plist 给的 `HOME`（根目录不是默认的再加 `VIBENCH_HOME`）找 `<根目录>/dispatcher.toml`；日志在 `<根目录>/logs/`。默认根目录下旧位置有配置、新位置没有时，先把旧文件原样 `rename` 过去；老 plist（带 `--config <旧位置>`）内容变了，走下面的 bootout/bootstrap 重载。
- PATH 是安装快照，配置不变时 kickstart，变化时 bootout/bootstrap 重读。
- **写任何东西之前先核对两件事**（launchd 的标签每个账号只有一份，不分 `HOME` 和根目录）：PATH 里找到的是系统的 `/bin/launchctl`（按文件编号认，经链接也算），`HOME` 又不是这个账号的主目录，就报错；launchd 里已有的 `com.vibench.dispatcher` 来自别的 plist 或别的根目录，也报错，写明是谁的、怎么卸掉。安装版主机的同名规则在 `apps/cli/src/admin/launchd.ts`、`services.ts`。测试用的 uid 是 1，不会对上真实的域。
- **bootout 成功不代表 job 已消失**：真实验证中，运行中的 Agent 探测让 job 暂留 SIGTERMed，立即 bootstrap 得到错误 5。plist 变化时先每 100 ms 查询 print，只有退出码 113（该域中无此服务）才 bootstrap；等待上限 10 秒，每次 launchctl 命令上限 5 秒。查询异常和等待超时明确失败，不把权限错误当作卸载完成。对应复现、超时及错误分支在 `test/install.test.ts`。
- **Linux**（`src/systemd.ts`，测试 `test/service-linux.test.ts`）：先用 `systemctl --user show-environment` 确认用户服务能用，不能用就在写文件之前报错；再写 `~/.config/systemd/user/vibench-dispatcher.service`，依次 `daemon-reload`、`enable`、`restart`。每次都全做一遍：`enable --now` 不会重启已经在运行的旧进程，单元没变时 `daemon-reload` 也没有害处。最后看 linger，没开就自己开（`loginctl --no-ask-password enable-linger <uid>`，发行版一般允许用户给自己开），开不了不算失败，返回一句话由 `main.ts` 打印。单元里几项的理由：
  - `KillMode=process`：停服务只结束 Dispatcher，Agent 由它自己按登记结束，和 launchd 的行为一致；用默认的 `control-group` 会把 Agent 放到后台的命令一起杀掉。
  - `OOMPolicy=continue`：默认是 `stop`，某个 Agent 的命令吃光内存被内核杀掉时，systemd 会把整个服务停掉。
  - `Restart=always`、`RestartSec=10`：对应 launchd 的 KeepAlive 和它的 10 秒间隔；自动升级就靠退出后被拉起。
  - 日志用 `append:` 写进 `<根目录>/logs/`，和 Mac 同一处；`systemctl --user` 需要 `XDG_RUNTIME_DIR`，没有时补成 `/run/user/<uid>`。

## 设备检查与 SSH 访问闸门

改 `src/commands/{checks,access}.ts`、`src/ssh-gate.ts` 之前读。命令的字段和闸门允许什么见[协议文档](dispatcher-protocol.md)「设备检查与账号（v7）」「访问授权（v7）」，用户看到的范围见[多设备](multi-device.md)「访问闸门的范围」。

- **设备检查**：`device.check` 只读取工具、全局 Git 提交身份、代理和本机 SSH 端口的状态，不安装或修改配置。SSH 端口在 Mac 上是 22；Linux 上探测 sshd 配置里写的端口（`/etc/ssh/sshd_config` 和 `sshd_config.d/*.conf`，读不了的文件跳过，没写就是 22），有一个连得上就算通过（服务器常把它改掉，测试机就是这样）。子进程及 TCP 检查各有 3 秒期限；按 Dispatcher 的 HOME/PATH 执行，装好工具后需要重启服务以获得新 PATH。主设备 SSH/仓库检查使用 masters、独立 SSH config（`<根目录>/ssh/config`，与 `access.configure` 写的同一份）和 `git ls-remote`；空仓库允许读取。
- **授权的写法**：`access.*` 在临时文件写好后替换授权、配置和白名单；只修改带精确 `vibench:<id>` 标记的 authorized_keys 行。生产强制命令为已安装二进制的 `ssh-gate --device <id> --vibench-home '<根目录>'`，读取 `<根目录>/ssh-gate/allow.json`；没有 `--vibench-home` 的旧授权行读 `~/.vibench/ssh-gate`（按 HOME 或 `--home`）。pre-receive hook 同样带 `--vibench-home`，只允许 `vibench/` 分支。
- **闸门不过根目录守卫**：它由 sshd 拉起、只读，授权行本来就指向已安装的二进制。Git 与 `/usr/bin/rsync` 均按绝对路径执行，不依赖 sshd PATH，也不通过 shell 解释 `SSH_ORIGINAL_COMMAND`。
- **子设备一侧**：独立 SSH 配置为 `<根目录>/ssh/config`，别名 `vibench-<主设备 id>`。configure 固定授权时的主机公钥，不能自动接受变更。
- **闸门二进制从哪来**：源码模式 authorize 从 Server 下载并校验协议/sha256，二进制模式复制自己到 `<根目录>/bin/vibench-dispatcher`。`AccessEnvironment` 的 `home`（`~/.ssh` 在那里）和 `vibenchHome` 都必填，没有 `homedir()` 兜底。
- **测试**：单测 `test/access.test.ts`、`test/device-checks.test.ts`。编译后的隔离检查脚本是 `tmp/2026-10-21-multi-device/c/binary-check.ts`（`tmp/` 不进仓库，只在主 checkout 里有）。
- **真实 ssh 验证**已完成，结果见 C2 总结（私有归档 2026-10-21-multi-device-c2.md）。复用脚本 `tmp/2026-10-21-multi-device/c2/real-ssh.ts`：先按协调记录检查 context，`pnpm build` 后在仓库根运行 `mise exec -- bun tmp/2026-10-21-multi-device/c2/real-ssh.ts`。它先备份真实 authorized_keys，只追加 `vibench:test-` 行，在 finally 删除并逐字比对；密钥、config、allow.json 和仓库使用临时目录，结束时删除，环境与命令输出留在 c2 证据目录。`ssh-gate --home` 只供这一隔离验证使用，生产不传。不要绕过用户授权或 context 交接要求运行真实测试。本机实测强制命令 PATH 含 Homebrew，Documents 仓库可读；其他机器的 shell 初始化及 TCC 权限可能不同，仍须使用绝对可执行路径并实际检查项目读取。

## worktree 与仓库状态

改 `src/commands/{worktree,repo}.ts` 之前读。语义和每条 git 命令见[协议文档](dispatcher-protocol.md)「协议 v8：worktree」「仓库状态与系统说明（v7）」。

- `worktree.create/status/remove/fast_forward` 只调用 git（`src/git.ts` 的 `git()`、`gitQuery()`、`statusEntries()`），不依赖 Worktrunk，也不存任何 worktree 状态。只读的查询用 `gitQuery`（20 秒时限、不取可选锁），改仓库的（`worktree add/remove/prune`、`branch -D`）用不限时的 `git`。
- `git merge-tree --write-tree` 对解析不了的名字也以 1 退出，和"有冲突"一样。`worktree.status` 先确认任务分支和目标分支都在（缺一个就把比较类字段全给 null），再把它们解析成提交 ID 传给 merge-tree。`--git-common-dir` 在主 worktree 里是相对路径、在其他 worktree 里是绝对路径，用 `resolve` 合成。
- macOS 的临时目录在符号链接 `/var` 下，git 报告的是 `/private/var`。比较路径一律先 `realpathSync`，返回给 Server 的 `path` 不做 realpath。
- `worktree.fast_forward`（v19）只在 worktree 里跑 `git merge --ff-only <目标分支的提交>`（改仓库，用不限时的 `git`），之前的检查（目录、检出的 ref、`statusEntries`、`merge-base --is-ancestor`）都是 `gitQuery`。检出的分支用 `symbolic-ref HEAD` 的完整 ref 比，不用 `--short`（`heads/x` 和 `x` 会混）。`worktree.status` 的 `mergeBase` 是 `git merge-base`：退出 1 且没有输出就是没有共同历史，给 null；merge-tree 加了 `--allow-unrelated-histories`，这种分支不再报 `git_failed`。
- `git worktree remove` 不加 `--force` 也会删掉被忽略的文件（`tmp/`、`node_modules/`），所以 `tmp/` 必须在删除之前复制。
- `worktree.repair`（v53）是 `git worktree repair -- <paths>`。worktree 没挪、只有主仓库挪了时 `paths` 为空也能修好；放在仓库里面、跟着一起挪走的必须写出新位置，否则 git 找不到它们。
- 测试在 `test/worktree.test.ts`，在系统临时目录里用真实 git 建仓库；`worktree_root` 也是临时目录。
- `repo.status` 只读取仓库状态和指定分支的提交信息，见 `test/repo-status.test.ts`。

## herdr 桥（v13）

改 `src/herdr/{socket,normalize,bridge}.ts` 之前读。消息的字段见[协议文档](dispatcher-protocol.md)「协议 v13：herdr 状态」。

- **配置**：默认关闭，`herdr = true` / `VIBENCH_HERDR=true` 才创建桥；同机通常只给 live 打开。`herdr_path` / `VIBENCH_HERDR_PATH` 指定 CLI；不设时先找 `~/.local/bin/herdr`，再找 PATH。`herdr_session` / `VIBENCH_HERDR_SESSION` 只给隔离验证使用，不设时连接默认 session。
- **`socket.ts`** 用 `Bun.connect({ unix })` 做逐行 JSON RPC：短连接请求、确认 `subscription_started` 的长连接订阅，保留 RPC 错误码；请求和订阅准入默认 5 秒，AbortSignal 取消、结束及主动关闭都会释放 socket。
- **`normalize.ts`** 只搬运快照字段，workspace 按 number 排序，Agent 种类、状态和序号原样保留，不解释 blocked、不判断是否待重启。从每个 Agent 对应的 layout rect 填 `size`（宽减 1、高不变）；缺少或无效 rect 时省略，不用 control 首帧推算原尺寸。
- **`bridge.ts`** 管准入、全局生命周期和各 Agent pane 状态这两种订阅、250 ms 事件去抖、30 秒补偿快照，以及 1、2、4…30 秒退避重连。pane 集合变化时重订阅；pane 已消失导致订阅拒绝时先重读快照。准入后再取快照，补上建立订阅期间的变化；相同的协议快照不重发。
- **不读继承的 `HERDR_*`**：socket 从 Dispatcher 的 HOME 和显式 `herdr_session` 计算；运行 `herdr --version` 前清除全部 `HERDR_*`，命名 session 显式带 `--session`。准入看实际 ping、snapshot 和订阅响应字段，不维护协议号或版本白名单；解析不了 CLI 版本就不填 binaryVersion。
- **和 Server 的连接**：`dispatcher.ts` 在 hello 带连接情况，ready 在 guard 后补发 latest。`herdr.state` 不进会话事件日志；Server 断线期间仍更新 latest，重连只发最新整份。shutdown、自动升级及持久化故障都会停桥。
- **测试**：`test/support/fake-herdr.ts` 在临时 Unix socket 回答 ping、snapshot 和订阅，可改快照、推事件、拒绝 pane 订阅、模拟 events_lost 或断线；用 `pnpm test test/herdr-bridge.test.ts` 验证。`test/fixtures/herdr/` 是命名 session `vb-hd1-disp` 上 0.9.5 的脱敏实测样本（含 Codex Agent），测试直接消费 snapshot；同目录 README 记录来源和清理证据。
- **真实验证**只用自己的命名 session；清除 `HERDR_*` 后启动，每条 CLI 命令带 `--session`。结束时停命名 server，等退出后删除它的 session 目录，核对无残留进程。不要触碰用户默认 session。stack 与真实 Claude 联调的步骤见[验证走查](verification-steps.md)「执行会话的 herdr 隔离与手动调用」。

## herdr control（v14）

改 `src/herdr/{terminal,pane-size}.ts` 或 `test/herdr-terminal.test.ts` 之前读。命令和帧的字段见[协议文档](dispatcher-protocol.md)「协议 v14：herdr 终端」。

- **进程**：`src/herdr/terminal.ts` 的 `HerdrTerminal` 每条流启动一个 detached 进程组：`herdr [--session NAME] terminal session control <pane> [--cols N] [--rows N] [--takeover]`。清除继承的全部 `HERDR_*`、`VIBENCH_*`；没有显式 session 时不加 `--session`。Server 总带从快照得到的尺寸，无尺寸 control 会把 PTY 改成默认 120×40。
- **open** 等第一帧才成功（默认 5 秒期限）；首条 closed 的 reason 含 `already has an attached client` 返回 `herdr_terminal_busy`，其他启动错误返回 `herdr_terminal_failed` 并保留 reason。stdout 只按 LF 分帧，完整一行后才解码 UTF-8；frame 的 seq、ANSI/base64 与 closed reason 按协议上报。没有 closed 的进程退出补一次 `exited`。
- **write** 的每项输入变成一行 NDJSON，一次写入保持批次内次序。多行 bracketed paste、单独 CR、SGR wheel 和按键字节均由上游组成，Dispatcher 不改写、不等待 Agent 处理；mouse 坐标从 0 开始。缓存需要整屏时，上游写同尺寸 resize，control 会回 full 帧。
- **close** 幂等：写 release、关闭 stdin、等 2 秒；仍不退出则 TERM，最多再等 2 秒后 KILL 整个进程组，并等退出。`pane-size.ts` 在 open 前记录原生 PTY，正常 detached 且 control 已退出后，只补偿同一 shell/TTY 恰好多恢复一列的 herdr 偏差；被抢走、意外退出或尺寸另有变化时不补偿。桥持有 streamId → control 的 Map，closed 后收掉进程；Server 断线、shutdown、升级或存储故障均关闭所有 control，帧和 closed 不进 outbox、不重发。
- **收尾失败**（KI-127，已修）：补偿尺寸的命令失败或被停机的 SIGTERM 一起杀掉，close 报 `herdr_terminal_failed`，不当成未知错误打栈；不论成败，桥都不再保留这个流，否则之后每次 closeAll、停桥都会再失败一次。`closeAll` 等所有 control 结束后才报失败，不留下别的 control。Dispatcher 停桥（`stopHerdr`：shutdown、自动升级、`run()` 收尾、存储故障）是错误边界：接住失败记一行，主动停机途中是 info，其余是 warn，照常结束会话。测试在 `herdr-terminal.test.ts`「Dispatcher 终端命令」，补偿命令换成会被 SIGTERM 杀掉的真实子进程。
- **孤儿 control**：`state_dir/herdr-controls/<pid>.json` 只记录进程传输所有权（PID 和命令行，不含终端内容）；control 退出即删除。Dispatcher 连接 Server、启动桥之前清理旧记录：只结束记录里命令行仍匹配且父进程已经消失（ppid=1）的 control 和后代，不碰其他 state_dir 或仍有父进程的 control。清理失败保留记录并记录警告。
- **假 CLI**：`test/support/fake-herdr-cli.ts` 是独立 Bun 子进程，通过测试专属 `FAKE_HERDR_DIR` 的 owner 文件模拟 busy/takeover，记录 stdin NDJSON 和退出顺序；不连接真实 herdr。运行 `pnpm test test/herdr-terminal.test.ts test/herdr-bridge.test.ts test/orphans.test.ts`。假 control 的 crash/silent/invalid/stubborn pane 覆盖首帧前退出、超时、坏帧和进程组强制结束。
- **测试不让进程快慢决定结果**（KI-107，已修）：`herdr-terminal.test.ts` 直接运行仓库里的脚本（可执行位已提交），不每条用例复制一份新的可执行文件（新可执行文件首次运行要过全机串行的 XProtect 扫描，负载下单这一步就可能超过 open 时限）；用例不针对的 `terminalTiming` 都设成测试够不到的长度，只有 silent 超时（`openMs`）和 stubborn 的 release/TERM 升级用短的；等子进程的事件用 `until`，它没有自己的时限，只受 bun 每条用例的时限约束。要复现 control 启动慢，给测试进程设 `FAKE_HERDR_START_DELAY_MS`，假 CLI 在 control 模式开头先等这么久。
- **探针**：herdr 升级后，在仓库根目录重跑 `mise exec -- bun apps/dispatcher/scripts/herdr-probe.ts`，核对 P1–P6 的尺寸恢复、同尺寸 resize、滚轮、粘贴与按键。脚本有自己的命名 session，不得在默认 session 探测；已验证版本和证据见 [herdr 第二期 spec](../plans/2026-11-06-herdr-remote/herdr-terminal.md)「探针」。
