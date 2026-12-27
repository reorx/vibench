# 设备库与故障边界

第 6 期 B10 起，Dispatcher 不再有自己的事件日志：会话的原始事件不经连接上报，也不写 `<state_dir>/sessions/*.jsonl`。设备上跑的会话（`as_` 开头，Issue 的和 Coordinator 的一样）的事件日志、会话行、条目和待送的输入都在设备库 `<state_dir>/sessions.sqlite` 里，由会话包（`packages/sessions`）读写，设备侧同步把它推给 Server。下面是这条路的保证和不保证的。库的结构、迁移和启动顺序见 `kb/docs/dispatcher-internals.md`「设备自己运行的会话（v27）」，同步的规则见 `packages/sessions/AGENTS.md`。

## 一个事件怎样才算收下

驱动报的事件先由 `EventLog` 编号（接着库里该会话的 `lastSeq`），马上交给本地 runner，runner 调 `Sessions.handleEvent`：在设备库的一个事务里写 `as_events`、改会话行和条目，触发器同一事务里把改过的行记进 `as_changes`。事务提交才算收下；`EventLog` 自己什么也不留，没有出口时（会话包没接上）事件就丢，所以出口在会话包建好后、任何会话启动之前接上。库用 WAL 和 `synchronous = FULL`：提交返回前日志已同步。没有批量等待，代价是写库在事件循环里同步做完。

## 怎样到 Server

设备侧同步把 `as_changes` 里还没确认的行（`sessions.replica`）和事件推给 Server，收到确认才把 `as_sync` 里的确认序号往前推。连接断开期间只写库，不丢也不另存；重连后按 hello 的 `sync` 和 welcome 对账（`kb/docs/dispatcher-protocol.md`），Server 缺的补推，Server 不认识的会话标 detached。库被回退（整机掉电后从备份恢复）时，开库后第一件事记下的启动标记（`markBoot`）让设备知道自己比 Server 旧，整条重推。重复的推送靠序号和事件的 `uid` 去重。离线再久，行和事件都在库里，直到被确认，不设丢弃的上限；离线时间长仍可能用尽磁盘。

## 退出

开始退出后拒绝新的 `agent.inspect`、`herdr.terminal.open`（`shutting_down`）和 runner 的启动。已经进入初始化的会话仍归 Dispatcher：初始化返回后不再发首条 prompt，退出流程负责停进程。某条会话停止失败时，停机继续等其他会话停止，再用有界的窗口（`Timing.shutdownAckMs`，默认 5 秒）等设备库里的行和事件被 Server 确认（`DeviceSessions.whenSettled`）。窗口到了没等到只记一行警告就退出，没推完的在库里，下次启动连上后接着推。最后才把停止失败交给信号入口，记录错误并以 1 退出。Claude API 凭证目录的启动回收失败只阻断本次进程里带 Key 的启动，Dispatcher 仍完成握手。

## 库打不开、写不了

设备库的故障只停设备会话这一半，Dispatcher 照常运行（D22）：

- **打不开**（权限、路径、`store_ahead`、`migration_failed`、`triggers_missing`）：`openDeviceStore` 不抛错，返回 `unavailable` 和原因。hello 的 `sessionsStore` 报 `unavailable`，`sessions.*` 命令回 `store_unavailable`，Server 不再往这台设备发。
- **损坏**：上次没有正常关库（没有对得上的 `sessions.sqlite.clean`）时，开库先跑 `quick_check`。`quick_check` 不过或 `SQLITE_NOTADB`、`SQLITE_CORRUPT*`，把库、`-wal`、`-shm` 三个文件各自改名成 `.corrupt-<UTC>`（0600，不删、不用通配符），再新建一个空库。里面的会话从 Server 的副本看是「设备上的记录丢了」。
- **有待跑的迁移**：库里已有迁移时，先并回 WAL 再克隆一份 `<库>.bak-<UTC>-before-<迁移名>`，并回遇忙或不能克隆时用 `VACUUM INTO`。备份失败不迁移。迁移在一个事务里，失败回滚。开库、迁移和触发器检查都成功且写好启动标记后，按文件名里的 UTC 时间只留最近一份自动迁移备份。删不掉会记日志，不影响启动。
- **启动时整理**：恢复会话之前，空闲页超过四分之一且磁盘可用空间至少为库大小的两倍才执行 `VACUUM`。空间不足或整理失败只记日志。
- **运行中写失败**：会话包或设备侧同步抛错，或本地 runner 读写库失败，`DeviceSessions` 把这一半停下：runner 不再交事件、不再接启动，进程在下一个 microtask 结束，`sessions.*` 回 `store_unavailable`，连接断开重连，下一个 hello 报 `write_failed: <SQLite 的原话>`（不带 drizzle 的 SQL 和参数）。库保持原样，`as_runs` 还记着那些进程，下次启动补成 `lost`（正因 Claude 暂停被结束的补 `halted`）。不会改用内存继续，也不会写出假成功的结束事件。
- 失败调用可能已经写入部分或全部内容；提交了的事务不会半个出现。

## 孤儿进程

进程组的登记（`<state_dir>/agent-processes/<pid>.json`）不属于设备库，仍由 `src/orphans.ts` 管：启动时在连接前结束上一个进程留下的、登记过的进程组，只对登记过且 pid 和启动时间都对得上的发信号，不按命令行找。B10 删了按旧事件日志里的 pid 行结束进程的老办法；没有登记的进程不动。

## 旧的事件日志

升级前的 Dispatcher 把 Issue 会话的事件写在 `<state_dir>/sessions/<会话 ID>.jsonl`。现在没有任何代码读或发它们：启动时删掉最后修改超过 30 天的，剩下的记一行日志（删了几个、还剩几个、最早的修改时间）。升级前在线的设备不会留下没送到的事件（发布记录里写明哪些设备升级时不在线）；这些文件只是占着磁盘，也可以手工删。

## 不保证的

- 物理断电：同步保证止于操作系统、文件系统和设备遵守其持久化契约。设备库用 SQLite 的 `synchronous = FULL`，没有另外打开 `fullfsync`，所以在 macOS 上提交成功不等于数据已经过了驱动器缓存；没有做断电实验，`kill -9` 只验证进程恢复。
- 事件到达 Dispatcher 之前的丢失：驱动或 Agent 进程还没报给 Dispatcher 的不在任何库里。
- 虚报 flush 成功的硬件、介质损坏、手工改库。
- 磁盘写满或离线积压的上限：库不设上限，写失败走上面「运行中写失败」。
- 原始事件仅供排查。先按原文产生时间线，再在 `as_events` 里将 Claude 图片改为类型和字节数，Codex 每回合只留最后一份累计 diff。旧事件分批处理，进度记在 `as_meta`，中断后继续。会话结束满 7 天清掉原始事件，满 30 天清掉 `as_applied`。分离满 30 天另行删除整条会话。
