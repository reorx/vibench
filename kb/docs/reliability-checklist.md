---
created: 2026-11-18
updated: 2026-12-25
tags:
  - testing
  - verification
  - reliability
---

# 改动核对清单

写给要改代码、写 plan、收尾和做验证的人：这次改动碰到了哪些以前出过问题的地方，各要核对什么；难查的 bug 修完，要不要留复盘、怎么写。测试命令和时机在根 `AGENTS.md`「测试」，测试怎么写在 `kb/docs/testing.md`，验证的规则在 `kb/docs/verification.md`。

每一项有三样：**触发**是从 diff 里看得出来的条件，**核对**是要做的事，**来历**是它背后的提交和已知问题。来历用来判断这一项还值不值得留，不用去读。

## 怎么用

- **动手前先查**：`pnpm pitfalls <要改的文件或目录>`，写 plan 时写打算改的目录。它列出相关的短复盘和命中的清单项，带「核对」的原文；这时还没有改动，按文件现在的内容猜，会多列。不写文件时按还没提交的改动查，包目录里用 `pnpm -w pitfalls`。忘了查也会看到：每次包测试的结尾按还没提交的改动列一遍。
- 看 `git diff --stat <基准>` 和改动的内容，对照各项的「触发」。只做命中的项，一般 2 到 5 项；没有命中的就不做，也不用写。
- 做事会话收尾时对一遍，在总结的「核对」一行写命中了哪几项、各自核对的结果（三行的格式见根 `AGENTS.md`「测试」）。协调者把命中的编号填进验证 brief 的「清单」一行，验证只复核这几项里做事会话没有证据的。
- `pnpm test --changed` 结尾打印命中项，后面跟着这些文件以前的复盘。命中项是按改动的路径和新增的行猜的（`scripts/reliability-checklist.ts`）：要看语义才知道的会漏（R9、R13），字符串里的示例会被当成代码（R3）。它只是提醒，以本文各项的「触发」为准。改了某一项的触发，两边一起改，测试守着编号一致。
- 机械检查拦得住的不在这里：类型检查、`pnpm api:contract`、协议的 schema。根 `AGENTS.md`「必须遵守」的规则也不重复。

## 清单

### R1 · 假 Server 和 e2e 的辅助代码没跟上 Server

- **触发**：改了 Server 某个接口返回什么、什么时候返回（不只是类型），或者 `packages/connection` 的版本、就绪约定；而 diff 里没有 `apps/web/src/storybook/fake-server/`、`apps/e2e/src/`。
- **核对**：在假 Server 和 e2e 的请求辅助代码里找同一个接口和字段，行为与 Server 一致（例如某个字段是不是每次都返回）。改了假 Server 就跑用到它的核心页面故事。
- **来历**：`c0425ced`、`dba1f8b3`、`185fb30e`、`66e7ea5b`。提示词文字的同类问题（`23bcc880`、`8f18482c`、`b3065c56`）在文字收进 `@vibench/prompts` 之后不会再有。

### R2 · 新文件没进提交

- **触发**：用 `git commit -- <路径>` 提交，而改动引用了新建的文件：新的 import 或 export、示例消息、测试文件。
- **核对**：提交后 `git status --short` 里没有这次任务留下的 `??`，`git show --stat HEAD` 里有那些新文件。测试是对着工作区跑的，漏掉的文件它看不出来。
- **来历**：`f29f9096`、`1833bb3f`、`c43b9ccc`。

### R3 · 测试的结果取决于机器快慢

- **触发**：新增或改动的测试里有真实的 `setTimeout`、sleep、轮询间隔；在一条用例的时限里启动真实进程；自己 `close()` 之后马上断言对端的状态；`waitFor` 的回调里写 DOM；`findBy…` 找到元素后马上断言 `toBeVisible`，而元素在淡入的菜单或弹层里；模块级的记忆（`Map`、单例）在测试或故事之间不清。
- **核对**：先让它稳定失败（注入延迟、假时钟、放慢某一步），再改到通过；断言之前等对端的事件或等元素可见（`waitFor`），不等自己的动作；懒加载的部件在测试里先 import，不加长等待；每条测试开始时清掉模块级的记忆；反复写入的测试数据库放内存，不放磁盘文件（机器忙时每次提交都要等落盘）。
- **来历**：`ab381b17`、`3d1f952d`、`c2014546`、`1ba2f129`、`6f46e9bb`、`f99d6a34`、`a1025f3c`、`46b6673b`；还开着的 KI-130。

### R4 · 请求成功但启动失败（2xx 带 `startError`）

- **触发**：Web 里调用新建会话、恢复、合并、执行 plan 的地方有改动，或者 Server 改了这几个接口的返回。
- **核对**：每个调用处都处理「会话已经建了、启动没成功」：弹层关上，落到新会话上显示原因，不能再点出第二条。用假 Server 返回 `startError` 的故事或测试看一次。
- **来历**：`4539ce82`（KI-88）、`7e21771d`，还开着的 KI-132。

### R5 · 送达结果分三种：没有发出去、不确定、送到了

- **触发**：Server 发命令的路径上新增或改了错误码（含启动前的检查），或者 Web 里 `lib/delivery.ts` 的使用处有改动。
- **核对**：对每个新的错误码回答一句「Dispatcher 有没有可能已经执行了」：不可能就是「没有发出去」，可能就是「不确定送到没有」。再找出所有用到这组错误码的地方，结论一致。
- **来历**：`2bfb62bd`（KI-122）、`f527e356`，还开着的 KI-132、KI-12.2。

### R6 · 手机页、手机 Issue 页、桌面 Workbench 三处不一致

- **触发**：给其中一处加了操作或状态：`apps/web/src/features/workbench/`、`IssuePage`、`IssueSessionPage`，或者按宽度分支的代码。
- **核对**：三处各有没有这个操作或状态，逐个写出来；没有的要是有意不放。手机 390×844 上看一眼入口在不在。
- **来历**：`fdb937bb`、`7e21771d`、`d3a657f4`、`fa1b039e`、`92d4218c`。

### R7 · 同一个状态或错误的文字，几处各自推导

- **触发**：改了枚举的取值、状态的显示名、错误码对应的文字：`packages/http`、`apps/server/src/domain/`、`apps/web/src/lib/` 里的 `attention`、`delivery`、`placement`。
- **核对**：找出 Web 里所有显示这个值的地方（待你处理的卡片、会话列表、看板、推送文字、选 Agent 的列表），一起改；同一个提交里改 `kb/docs/glossary.md`。
- **来历**：`912e7189`（一次修复漏了三处）、`fea30119`、`3d3d199a`、`021c2abe`、`9d0ce416`。

### R8 · Dispatcher 启动的子进程继承了它自己的环境变量

- **触发**：`apps/dispatcher/src/` 里新增启动子进程的地方（`Bun.spawn`、`spawn`、`execFile`），或者新增 `VIBENCH_*` 配置变量。
- **核对**：每一处都显式给环境变量（`agentEnvironment()`）；`apps/dispatcher/test/session-env.test.ts` 覆盖到新的变量和新的启动处。
- **来历**：`cd703be3`（claude、codex）、`b62e880b`（git，同一个洞的第二处）。

### R9 · 换容器或重新挂载，页面上的状态丢了

- **触发**：按断点换元素类型或多包一层（`wide ? <A/> : <B/>`）；加载占位和页面渲染成两棵不同的树；effect 依赖某个 DOM 节点。
- **核对**：各种状态下是同一种元素、同一个位置，只换 class；要保留的状态放在 Suspense 边界之上；浏览器测试里跨一次断点。
- **来历**：`3658864a`（KI-89）、`1dfb7e2f`（KI-108）。

### R10 · 布局依赖量出来的视口或盒子尺寸

- **触发**：用到 `ResizeObserver`、`visualViewport`、`100vh`、滚动跟随、内嵌页面的自适应高度（含 `packages/connection` 里量尺寸的脚本）。
- **核对**：测试在第一次量完之后再改尺寸，变大变小各一次。iOS Safari 和托管页面里的内嵌框在 Chromium 里验不了，报告里写明没验。
- **来历**：`1aefc1ab`、`9a071b8e`、`0b93c641`、`dd14bd32`；还开着的 KI-61、KI-131。

### R11 · 发布和安装的脚本只对着替身验过

- **触发**：`deploy/`、`deploy_all.sh`、安装脚本，或者解析外部命令输出的代码（process-compose、launchctl、sqlite3）。
- **核对**：对着真实版本的工具跑一次，但会停、启 Vibench 服务的不直接跑真的，照 `kb/docs/verification.md`「升级的走查」做，先问用户；shell 脚本在 bash 3.2 加 UTF-8 的环境里跑一次；版本号不手写；`pnpm test:deploy`。
- **来历**：`3fccf7e8`、`c1851957`、`9541a34a`、`065d276e`。

### R12 · 停进程的路径没考虑还在进行的事和晚到的结果

- **触发**：`packages/sessions/src/idle.ts`（空闲释放，第 6 期起在设备上）、处理 `sessions.stop` 或设备本地停止进程的代码，或者任何新的「因为某个原因停掉进程」。
- **核对**：把进行中的状态列出来（后台任务、等回答的提问或 plan、stop 已经发出、晚到的 stopped 或 ended），每一种写明怎么处理；测一次超时之后回执才到。
- **来历**：`beace300`、`0626e11b`（KI-128）、`fea30119`。

### R13 · Dispatcher 停机时的失败没有人接

- **触发**：`apps/dispatcher/src/` 里不等结果的调用（`void shutdown()` 一类）、信号处理、新增的收尾步骤。
- **核对**：任何一个收尾步骤失败都在顶层接住，记一行，以非零退出；测一次收尾步骤抛错。
- **来历**：`c24a4668`、`ce95161a`、`7ab8c87c`（KI-127）。

### R14 · 会话包的写库路径、副本和设备侧行为

- **触发**：diff 里有 `packages/sessions/src/` 下写 `as_sessions`、`as_items`、`as_outbox`、`as_events` 的地方（`store.ts`、`ingest.ts`、`attribution.ts`、`context.ts`、`end.ts`、`control.ts`、`input.ts`），或 `src/schema.ts`、`src/device/schema.ts`、`drizzle/` 的表和触发器，或 `src/remote/`、`src/device/`，或 Dispatcher 的 `local-runner.ts`、`device-sessions.ts`、`session-store.ts`，或 `apps/server` 里 `agent-sessions.ts`、`as_replica_*`、`as_commands` 的迁移。
- **核对**：
  1. 跑副本的对照测试，不只跑改到的文件：`packages/sessions` 里的 `replica-triggers`（按变更记录覆盖写成的拷贝和设备库逐行相同）、`device-store`、`proxy-parity`（同一份脚本直接对包和对代理）、`proxy-faults-links`、`proxy-faults-rollback`、`device-sync`，再跑 `apps/server` 的 `agent-sessions`。改了代理或设备侧同步之后用 `VIBENCH_PROXY_SEEDS=60` 把故障测试跑一次深的。
  2. 新加一张表，写明它进不进副本；进的话列和 `as_sessions`、`as_items` 同一组，触发器跟着加。**重建 `as_sessions`、`as_items`、`as_outbox` 中任何一张的迁移，要在同一个迁移里把它的触发器重建一遍**，否则副本从那以后静悄悄地旧着（Dispatcher 开库时的触发器核对会让设备库「不可用」，不是静默，但会话从此不在设备上跑）。
  3. 设备侧会话包对 Server 可见的行为变了（事件的内容和时机、对账、命令执行、凭证流程）：`PROTOCOL_VERSION` 加 1，否则子设备不会自动升级。
  4. 带 Key 的帧、MCP 凭据：不进日志，不落设备库以外的地方（`as_secrets` 只在会话 `dead` 时删）。
- **来历**：第 5 期（会话搬到设备上）的设计审阅和步骤 5 到 11 的审阅（`kb/reviews/2026-12-08-rl-p5-spec-rev.md` 及之后各步）反复查出的「副本静悄悄地旧着」「设备库回退」「事件被当成重复丢掉」；`kb/plans/2026-12-07-runtime-layering/sessions-on-device.md`「风险与待定」。

### R15 · 线上部件改了，状态数字、检查和告警没跟上

- **触发**：改动 `apps/relay/src/`、`landing-design/publish/worker/` 或 `deploy/hosted/`。
- **核对**：列出会让用户用不了的新情况。状态数字还能区分失败和没取到吗？巡检和告警的取数方式、阈值和处理办法还适用吗？用失败和恢复各一例核对，确认记录和通知不带个人信息。
- **来历**：中转把多种断线算成同一种超时，调查页返回 500 时没有留下计数。

## 短复盘

只出过一次、但难查的 bug，修完在 `kb/notes/` 留一篇短复盘。下次有人要改那些文件，`pnpm pitfalls`、包测试和收尾命令会列出它。

**三种才写**，由修好它的那个 Agent 判断，不用问用户：

1. 造成过停机、丢数据，或者机器不能用。一定写。
2. 第一次没修好，或者猜错过原因。
3. 原因是第三方工具没写明的行为，又没有专门的文档可以放（claude 的有 `claude-code-behavior.md`）。

后两种先问能不能不写：一条测试、一个检查，或者修复处的一行注释就能挡住同样的事，写那个，不写复盘。

**怎么写**：和修复同一个提交，30 到 60 行，文件名是 `YYYY-MM-DD-<症状的英文短语>.md`。正文依次是现象、根因、修法、验证、教训、还没解决的，标题写症状。frontmatter 比别的笔记多两个键：

```yaml
---
created: 2026-12-24
tags:
  - postmortem
status: used
used_in:
  - <修它的 Issue、Task 或提交>
paths:
  - apps/cli/src/admin/recovery.ts
  - apps/e2e/upgrade-walk/
lesson: 假的 launchctl 只靠环境变量传，隔一层进程就会丢；拿不到假的要报错停下，不能改用真的
---
```

- `paths`：它管哪些文件，从仓库根目录写起，结尾带 `/` 是整个目录，否则是一个文件。写到说得清的最小范围，写宽了谁改都会看到。文件改名或删掉之后，收尾命令会指出来，由那次改动的人顺手改。
- `lesson`：一行，写给正要改这些文件的人，能直接照做。
- `used_in`：和修复在同一个提交里，这时还没有提交号，写修它的 Issue 或 Task；修复早就提交了的写提交号。
- 以前的查因笔记补上这两个键也会被查到，`status` 不用改。

**之后**：

- 同类问题第二次出，照下一节加进清单，复盘当它的来历。
- 有测试或检查挡住了，去掉 `paths`，以后不再提醒，复盘留着。

## 加一项、删一项

- **加**：同一类问题出过至少两次，从 diff 就看得出这一项该不该查，机械检查拦不住。修一个漏过了测试和验证的问题时问一句：这是第二次了吗？是就加一项，或者改已有那一项的触发和核对。只出过一次的不加，看要不要写短复盘。
- **删**：来历里的问题已经由机械检查或结构上的改动挡住（像 R1 里提示词那一类），或者很久没有再出现、核对也没再查出过东西。每次分期工作的最终验证之后看一遍。
- 保持在 20 项以内。超过了先删再加。
