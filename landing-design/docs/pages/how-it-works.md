---
title: 它是怎么运转的
summary: 为什么是这样设计的；Coordinator 用的是你自己的订阅 harness，这意味着什么
order: 5
group: 上手
---

<!-- 意图：这篇讲设计逻辑，不是功能清单（用户定的）。读者可能还没装，也可能刚跑完第一个 Coordinator，想弄明白它为什么这样做事。每一段都回答「所以呢」：先说做法，再说对你意味着什么。全文不出现内部词（实现里的组件、批次、条目、设备端程序这类名字），对外只说 Coordinator 和 Worker。「会话」可以用。 -->

<!-- 意图：开头一句话说这页回答什么，不写「本文将介绍」。 -->
这页讲 Vibench 为什么这样设计——读完你会知道，一件活在它里面是怎么转起来的。

## 你的订阅，你的 harness

<!-- 贯穿：G1 -->
<!-- 意图：全文的主线，放最前面。这是 Vibench 和别的编排工具最不一样的地方：它不是一个替你调模型的云服务，而是在你的 Mac 上，把你已经在用的 Agent 编成一队。 -->
<!-- 事实：Vibench 不替你调用模型。Coordinator 本身就是一条 Claude Code、Codex 或 Antigravity 的会话，每个 Worker 也是；Vibench 在你的 Mac 上替你开这些会话、把它们连起来（foundation 01-overview.md「两层」：现在一切 Agent 都经 harness 运行，Server 不直接调模型。facts: H1） -->
<!-- 事实：「harness」第一次出现时解释成「Claude Code、Codex 这类 Agent 的命令行程序」（pages.md G1） -->
<!-- 事实：你和 Agent 的对话不经过 Vibench 的服务器；Agent 和它自己的模型服务商通信，和你平时用它一样（facts: P2） -->
Vibench 不替你调用模型，也不经我们的服务器转发你和 Agent 的对话。Coordinator 本身就是一条 Claude Code、Codex、Antigravity 或 Pi 的会话，每个 Worker 也是；Vibench 做的事，是在你的 Mac 上替你开起这些会话，把它们连成一支队伍。我们把 Claude Code、Codex、Antigravity 这类 Agent 的命令行程序叫做 **harness**——在这里，所有工作都跑在你自己的 harness 上。

这是 Vibench 和云端编排工具最根本的区别。对你来说，这意味着：

- **用的是你已经有的订阅额度，不用另买**。你手头给 Claude Code、Codex 或 Antigravity 付的订阅直接派上用场；额度用完，就是那家订阅本身的额度用完。用 [Pi](https://pi.dev) 时走的是你在 Pi 里登录的账号，用 API Key 的按量计费，账单在供应商那里看，Vibench 里不显示花了多少。
- **各家自己的登录、模型和执行工具原样可用**。内置配置只写不带版本号的模型名，各家出新版本时，你的配置通常不用改。（部分角色会按分工收窄工具——比如 Coordinator 默认隔离项目、不开放内置代码工具，只读角色在使用 Claude 时也会收窄工具；Coordinator 默认不加载你的个人设置，但用 Codex 时 `~/.codex/AGENTS.md` 里的个人说明仍会被读到，见下文。）
- **对话只留在你的 Mac 和你选的模型服务商之间**。Agent 照常和它自己的服务商通信，不经过 Vibench 的服务器（完整的数据去向见[隐私与数据](privacy.md)）。

## 两层：Coordinator 安排，Worker 干活

<!-- 意图：你只跟一个对象说话，它不亲自动手；真正干活的是一个个各管一块的 Worker。 -->
<!-- 事实：Coordinator 和你对话，决定交给谁、先做什么、记下什么（foundation 01-overview.md「谁做什么」） -->
<!-- 事实：Coordinator 默认看不见你的项目，也不改它；读代码、写代码的是 Worker。配置文件里可以让它只读地看项目（foundation 07-coordinator-worker.md「模式」，默认不读项目。facts: H3） -->
<!-- 事实：每个 Worker 只管一块，按角色（规划、写代码、设计、验证……）各用各的模型，几家可以混着派（foundation 07「role」；内置角色说明见 setup 页第 3 步。facts: H4） -->
Vibench 把工作分成两层：你只跟 **Coordinator** 对话，由它决定交给谁、先做什么、记下什么；真正去读代码、改文件、跑验证的，是它派出去的一个个 **Worker**。Coordinator 默认看不到你的项目，也不改它（真需要时可以在开工选项里把「读项目」切成「可以读」，或在配置文件 `coordinator` 下设 `read_project: true`——已开工且开工时沿用文件设置的，改完文件后在配置区点「重新读取」从下一条会话生效，开工时手动选过「不读」的会继续覆盖文件；打开后它会具备查项目文件和执行命令的能力，按提示词要求不改文件）。每个 Worker 只管一块具体活，按角色（规划、写代码、做设计、验证等）用各自的模型，三家 Agent 可以混着派。

所以，Coordinator 不会被大段代码和日志撑满，能一直看着全局、跨天带着这件事走；而每块活都能交给最合适的模型去做。

## 重要的决定，不让一条长对话来拍板

<!-- 意图：解释为什么 Coordinator 常常先派一个 Worker 去想清楚，或者来问你，而不是自己定。 -->
<!-- 事实：会让后面返工、定错了收不回来的决定，Coordinator 不自己定：交给为这件事开的 Worker 想清楚，或者问你（foundation 01-overview.md「谁做什么」） -->
<!-- 事实：原因不是它不够聪明：任何一条很长的对话，到后面都不能保证判断还准（同上） -->
<!-- 事实：要你定的事攒成一组题，一次问完；方案、设计稿就摆在题目旁边（README「核心特性」；facts: U-answer） -->
会让后面返工、定错了收不回来的决定，Coordinator 不会自己拍板：它会专门开一个 Worker 去想清楚、出方案，或者把要你定的事攒成一组题，连同方案和设计稿一起摆到你面前，一次问完。原因不是它不够聪明，而是任何一条很长的对话，到后面都不能保证判断还准。

所以，你会看到它常常先出方案再动手；来问你的都是真要你拍板的事，而且一次问完，不用被零散的确认一遍遍打断。

## 进度记在对话外面

<!-- 意图：解释一件事为什么能跨几天、换了会话也不丢。 -->
<!-- 事实：目标和现状、Task、你定下的决定、要你知道的事、问你的题、交上来的文件，这六样各自单独记着，不靠哪一条对话的记性（foundation 10-components.md；界面上的名字见术语表） -->
<!-- 事实：Worker 之间可以互发消息，用来协调同一处改动，默认开，配置区的「Worker 互发消息」可以关（packages/coordinator/src/preference/effective.ts 的 workerMessages；packages/prompts/src/coordinator/worker.ts）。你定过什么、整体做到哪了，仍要自己去读这些记录 -->
<!-- 事实：Coordinator 的对话长到一定程度（约 15 万 token），程序就给它换一条新会话，从一份简报接着做（foundation 12-sessions-clock-faults.md「什么时候换」。facts: H5） -->
目标和现状、Task、你定下的决定、要你知道的事、问你的题、交上来的文件——这六样各自单独记在对话外面，不靠哪一条对话的记性。Worker 之间可以互发消息，协调两边都要碰的改动；但要知道你定过什么、整件事做到哪了，它们还是自己去读这些记录，不靠互相转述。当 Coordinator 的对话长到一定程度（默认约 15 万 token，也可在标题菜单中单独调整本条会话的阈值）且空闲时，程序就给它换一条新会话，从一份简报接着做（普通 Worker 不换，由各家 Agent 自己压缩上下文）。

所以，一件事可以跨过几天、拆出几十个 Task，换了会话也不丢进度；你隔天回来，点一下 Recap 就能接上（见[派第一件活](first-coordinator.md#离开再回来)）。

## 没有判断的事，交给程序

<!-- 意图：说明哪些事不靠 Agent 记得，让人放心。 -->
<!-- 事实：按看得到的事实就能定的事由程序做，不靠 Agent 记得：额度用完后等恢复再接着做、等你太久的会话先释放进程、有人卡住了提醒 Coordinator（foundation 01-overview.md 纲领第 4 条；facts: H6 额度、H7 空闲释放） -->
凡是按看得到的事实就能定的事，都由程序自己做，不靠 Agent 记得：额度用完后等恢复再接着做、安静太久的会话先停掉进程省资源、有人卡住很久没有输出时提醒 Coordinator。

所以，这些事不会因为 Agent 忘了而漏掉；会影响工作流向的动作（比如等额度、Worker 停滞时提醒 Coordinator）会显示在页面或时间线上，让你看得到；安静太久停掉进程这类省资源的动作则在后台静默完成，你再发消息时自动恢复。

## Agent 之间的约束是轻的

<!-- 贯穿：G3 -->
<!-- 意图：老实说清楚：Vibench 不设层层审批，Agent 在你的 Mac 上有完整的权限，这是有意的选择。 -->
<!-- 事实：靠给 Agent 什么工具和说明来引导，不加只为防绕过的机制（foundation 01-overview.md 纲领第 1 条） -->
<!-- 事实：Vibench 里的 Agent 不会每一步停下来问你，和你在终端里放手让它做一样；它能做什么取决于你给 Vibench 的系统授权（facts: P6；setup-guide 第 1 步文案） -->
Vibench 不在 Agent 之间设层层审批，也不加只为防绕过的机制，而是靠给它什么工具和说明来引导。和你在终端里放手让它做一样，Vibench 里的 Agent 不会每一步停下来问你；它能做什么，取决于你给 Vibench 的系统授权。

所以，它能自己一直往下走，不用你守着点确认；代价是你在给授权时要认真选好每一项，详见[第一次设置](setup.md#第-1-步系统授权)和[隐私与数据](privacy.md#agent-在你的-mac-上能做什么)。

## 你要做的判断，在一个界面上做完

<!-- 意图：最后一条设计纲领：界面就是效率。 -->
<!-- 事实：看方案、答题、看进展、插手某个 Worker，都在 Vibench 的页面里，不用去开终端、翻会话记录（foundation 01-overview.md 纲领第 6 条） -->
<!-- 事实：手机上是同一个网页，离开 Mac 也能做这些判断（链到 phone.md） -->
看方案、答题、看进展、插手某个 Worker，全都在 Vibench 的页面里完成，不用去开终端、翻会话记录。手机上打开的也是同一个网页，离开 Mac 同样能做这些判断（见[在手机上用](phone.md)）。所以你不用在窗口和记录之间来回找上下文，注意力都留在决策本身。

## 为什么 Coordinator 优先用 Claude

<!-- 贯穿：G2 -->
<!-- 意图：G2 唯一完整的出处。先说结论和「三家都能用」，再给理由，最后说不用 Claude 会怎样、这条只针对 Coordinator。理由的措辞是从实现材料整理的，不是用户原话，用户读稿时可能补自己的理由。 -->
<!-- 事实：三家都能运行 Coordinator，功能一样（facts: G2-0） -->
<!-- 事实：登录了 Claude 时，内置配置默认就让 Coordinator 用 Claude（facts: G2-default） -->
Claude Code、Codex 和 Antigravity 三家都能运行 Coordinator，功能一样；装了 Pi 的，也能用 Pi 运行 Coordinator 和 Worker，接各家的 API Key。如果你有 Claude 的订阅，Coordinator 优先用 Claude。登录了 Claude 时，内置配置默认就选它，不用你额外设置。

<!-- 事实（已核）G2-1 历史：Coordinator 一开始只能用 Claude 运行，2026-12-17 才开放 Codex（4364c0178）和 Antigravity（b9b1d1ad1）。按 Q205 照历史写，不写成「它更稳」，不写「通过了同样的检查」 -->
<!-- 事实（已核）G2-2 额度用完时：Claude 和 Codex 都会等到额度恢复后自动接着做（恢复时间未知、超过 24 小时或连续第 4 次碰到时才交给你）；Antigravity 不会自动等，自动重试 2 次后停下，显示「Coordinator 停下了，要你处理」，按钮「重试」「换一条会话再试」（packages/sessions/src/quota.ts planWait；apps/web/src/lib/coordinator-lifecycle.ts:36,62-83；facts: G2-2）。一律写按钮上的「重试」（已定，J2；向导里的「再试一次」由产品改） -->
<!-- 事实（已核）G2-3 个人说明：Coordinator 默认不加载你自己的 Agent 设置。用 Claude 时一份都不读（含 ~/.claude/CLAUDE.md）；用 Codex 时，~/.codex/AGENTS.md 里的个人说明仍会被它读到，可能和 Coordinator 的工作方式冲突（packages/coordinator/src/composer/launch.ts loadSettings；apps/dispatcher/src/agents/claude/sdk-driver.ts:764；apps/dispatcher/src/privacy.ts:93；2026-12-18 用 Codex 0.179.0 复测，个人说明仍到达模型；facts: G2-3） -->
<!-- 已定（Q205）：原 G2-4（Antigravity 首次启动慢）删掉，不写进正文 -->

理由有三条：

1. **我们先为 Claude 做的，它跑得最久、验得最多。** Coordinator 一开始只能用 Claude 运行，2026-12-17 才开放 Codex 和 Antigravity。
2. **额度用完时不会停住整支团队。** Claude 和 Codex 额度用完会等到恢复后自动接着做（只有在恢复时间未知、超过 24 小时，或连续第 4 次碰到时才交给你）；Antigravity 不会自动等，自动重试两次后停下来，显示「Coordinator 停下了，要你处理」，等你回来点「重试」或「换一条会话再试」（手机端在可以换会话时只保留「换一条会话再试」）。Coordinator 停下，它派出去的工作也就没人接着安排了。
3. **你自己的设置不会混进来。** Coordinator 默认不加载你自己的设置：用 Claude 时一份都不读（包括 `~/.claude/CLAUDE.md`）；用 Codex 时，你写在 `~/.codex/AGENTS.md` 里的个人说明仍会被它读到，可能改变 Coordinator 的做法。

用 Pi 运行时没有订阅额度可看：密钥失效、余额用完这类报错会让它停下来，写明原文，处理好后点「重试」。

不用 Claude 会怎样？照样能用——派 Worker、提问、跨天接着做都一样，差别只是上面这三条。

这条建议只针对 Coordinator：Worker 混着用别家的模型，按角色各选所长，正是 Vibench 的用处。
