---
created: 2026-09-29
updated: 2026-12-29
tags:
  - claude-code
  - agent-sdk
  - dispatcher
  - testing
---

# Claude Code 的实测行为

写给两种人：要依赖 claude 的某个行为做设计的人（例如 M2 的卡片、M3 的 Side Agent），和刚升级了 Claude Code、要确认 Vibench 还能用的人。回答三个问题：Vibench 依赖 claude 的哪些行为；每一条在哪个版本上、用什么办法确认的；升级之后怎么重新确认。

这里的 claude 指用户机器上 `PATH` 里的 Claude Code 命令行。Dispatcher 通过官方 Agent SDK 启动和驱动它，SDK 自己的几条行为也列在这里。这些行为几乎都不在官方文档里，是实测出来的，并且会随版本变化。

本文是索引。每条只写现象和它支撑的设计，完整的消息顺序、耗时和原始输出留在测试和原来的文档里。协议文档里关于 claude 行为的说法是协议的一部分，Server 和 Dispatcher 以协议文档为准，本文与它保持一致。

**当前状态**：原清单之外新增额度观察（L），原基线为 Claude Code 2.1.283、Agent SDK 0.3.283、模型 claude-sonnet-5。2026-10-09 P1 在 CLI 2.1.288 / SDK 0.3.283 上复验驱动、二进制和真实 Server 联调三组检查，并新增打开/发送与停止工具进程的检查；有测试覆盖的 CLI 行已更新版本。E12 的四小时长挂起本次未重跑，只有观察或 SDK 说明的条目也保留原依据。2026-10-26 为会话的 context 占用（二期 spec）在 CLI 2.1.310 / SDK 0.3.283 上新增 M 组，都是只观察到；2026-10-27 Server 用当时的原始消息写了回放测试（M1、M2、M4–M6）。2026-11-03 为 Claude 运行方式（`kb/plans/2026-11-03-claude-runtime-settings.md`）在 CLI 2.1.311 / SDK 0.3.283 上新增 A11–A17，由运行方式探针守着，不调用模型。2026-11-05 为 Issue 附件（`kb/plans/2026-11-04-issue-attachments.md`）在 CLI 2.1.311 / SDK 0.3.283 上新增 B4、B5、E19。2026-11-12 为回合结束后的后台任务（`kb/plans/2026-11-12-background-task-timeout.md`）在 CLI 2.1.321 / SDK 0.3.283 上新增 D5、D6。2026-12-01 为会话的启动选项（`kb/plans/coordinator/session-start-options.md`）在 CLI 2.1.332 / SDK 0.3.283 上新增 N 组，由 MCP 检查守着。同日为 Coordinator 第 6 期在同一版本上新增 F7（回执之后杀进程），只观察到。 2026-12-14 为「提问不因后续输入作废、新增取消提问」（`kb/plans/2026-12-14-released-questions/`）在 CLI 2.1.337 / SDK 0.3.283 上新增 E21–E23，在 codex-cli 0.177.4 上新增 Q 组，都是只观察到（原始记录在 `tmp/2026-12-14-released-questions/p0/out/`）。

## 怎么读"依据"一列

| 写法 | 含义 |
|---|---|
| 驱动「…」 | `apps/dispatcher/test/sdk-driver.real.test.ts` 里名字以这几个字开头的用例。Dispatcher 的驱动直接连真实的 claude。几个用例把不断言的观察（间隔、改了哪个文件）记在日志目录的 `notes.jsonl` 里。 |
| 二进制「…」 | `apps/dispatcher/scripts/e2e-real.ts` 里同名的检查项。编译出的 Dispatcher 连假 Server，驱动真实的 claude。 |
| 长挂起「N 分钟」 | `apps/dispatcher/scripts/long-hold.ts --minutes N` 的一次运行。编译出的 Dispatcher 连假 Server，claude 提一个问题，回答扣住 N 分钟再发。用时太长，不在第 2 节的三组里。 |
| e2e 场景名 | `apps/e2e/test/m1.e2e.test.ts` 里的场景（S1、补充 2……）。真实的 Server、Dispatcher 二进制和 claude。 |
| Server 回放「…」 | `apps/server/test/context-usage.test.ts` 里名字以这几个字开头的用例。用实测的原始消息（`apps/server/test/fixtures/context-usage/`）回放给 Server，不连 claude：守的是 Server 对这些消息的读法，发现不了 Claude Code 改了输出，所以同一行仍写着「只观察到」。 |
| 只观察到（出处） | 没有测试断言它。出处是记录它的文档，简称见下。 |
| SDK 说明 | SDK 的类型定义 `sdk.d.ts`、`package.json` 或官方文档里写的，没有实测。 |
| MCP 检查「…」 | `apps/dispatcher/scripts/mcp-real.ts` 里同名的场景。经 Dispatcher 的驱动启动真实的 claude 和 codex，连本机一个进程内的 MCP 服务，调用真实的模型。每个场景有预期，不符时脚本以 1 退出（`late` 只记录）。 |
| 运行方式探针「…」 | `apps/dispatcher/scripts/claude-runtime-probe.ts` 里的同名用例。经 Dispatcher 的驱动启动真实的 claude，API 指向本地假 API、其余一律拒绝，看 claude 发出的第一个带工具的请求和 `system/init`，不调用模型。每个用例有预期，不符时脚本以 1 退出。 |
| `scripts/start-bench.ts` | `apps/dispatcher/scripts/start-bench.ts`。经 Dispatcher 的驱动启动真实的 claude，用临时的配置目录，连本地假 API 和一个慢 3 秒的 MCP 服务，不出网、不调用模型。量第一个请求的时间；不该等的等了、该等的没等（以送出输入后 1 秒为界）或晚连上的工具不能用时，以 1 退出。 |

出处的简称：技术验证 = `kb/notes/2026-09-28-tech-verification.md`；Dispatcher 总结 = `私有归档·2026-09-28-m1-dispatcher.md`；协议反馈总结 = `私有归档·2026-09-28-protocol-feedback.md`；联调总结 = `私有归档·2026-09-28-m1-integration.md`；收尾总结 = `私有归档·2026-09-29-m1-wrapup.md`；本次整理 = `私有归档·2026-09-29-claude-behavior-doc.md`；提问卡片总结 = `私有归档·2026-09-29-question-card-server.md`；Plan 审阅总结 = `私有归档·2026-09-30-plan-review-server.md`；清空上下文笔记 = `kb/notes/2026-09-30-clear-context-and-run-plan.md`；Plan 审阅计划 = `kb/plans/2026-09-30-plan-review.md`；context 探测 = `私有归档·2026-10-26-ctx-probe.md`（原始消息和数字在 `tmp/2026-10-26-session-context-usage/probe/`）；运行方式探针总结 = `私有归档·2026-11-03-claude-runtime-probe.md`（计数表和用例输出在 `tmp/2026-11-03-claude-runtime-settings/probe/`）。

"版本"一列是这一条最后一次被确认时的 Claude Code 版本（SDK 的条目写 SDK 版本）。升级后重跑测试，通过的条目改成新版本号；没有测试的条目保持原样，一眼就能看出哪些在新版本上没有重新确认过。

## 1. 行为清单

### A. 启动与登录

协议文档里的对应说法："命令"（`session.start` 的答复时机）、"session.started"、"会话的一生"中的"启动失败"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| A1 | 新会话的 `system/init` 带 claude 的会话 ID、工作目录、权限模式和模型；hook 通知可以比它更早。 | P1 起 Driver 在 initializationResult 成功后先上报 started；Server 从 init 补观测模型和权限模式，不再靠 init 判断打开成功。 | 驱动「新会话先报告 started」（断言 ID、工作目录和原生 init 的权限模式）；二进制「session.started 是第一条事件」 | 2.1.288 |
| A2 | `system/init` 每个回合都出现一次。用户配了 SessionStart hook 时，hook 的消息排在第一条 `system/init` 前面。 | Dispatcher 暂存初始化回执之前的消息，保证 `session.started` 排第一；Server 不拿 init 判断会话刚启动。 | 只观察到（Dispatcher 总结、协议反馈总结） | 2.1.283 |
| A3 | SDK 的初始化（`initializationResult()`）比第一条 `system/init` 先完成。加载用户设置和插件时，初始化约 2.5 秒。 | `session.start` 在初始化后才答复，Server 等答复不短于 30 秒；测试要等事件，不能在 `start()` 返回后直接读。 | 只观察到（Dispatcher 总结；收尾总结里启动、恢复接口 2.4–2.7 秒） | 2.1.283 |
| A4 | 发给 claude 的文字原样到达：首尾空白、空行、中文、`<>&"'`、反引号、`$HOME`、emoji、制表符都不被改写或裁剪。 | AGENTS.md"用户写的内容原样发送"；PRD 5.2 的拼接与预览一致。 | e2e S1、S2、S2a | 2.1.288 |
| A5 | 加载全部设置来源启动时，用户自己的插件和 SessionStart hook 都生效（skill 见 A10）。 | 在 Vibench 里启动的 claude 和用户在终端里运行的一样。 | 二进制「用户自己的设置生效（插件、SessionStart hook）」 | 2.1.288 |
| A6 | 未登录时 claude 不退出：每个回合都立刻以 `is_error: true` 的 `result` 结束，`result` 字段是原文 `Not logged in · Please run /login`；claude 自己的会话记录里这句是一条 assistant 消息。 | Server 把以错误结束的回合当作出错，`errorText` 取原文；"出错但进程还在"时可以发消息、重试（PRD S12）。 | 驱动「未登录时 claude 不退出」；e2e S12 | 2.1.288 |
| A7 | 未登录的那条 `result` 的 `subtype` 是 `success`，claude 也不往标准错误输出写任何东西。 | Server 判断出错只看 `is_error`；错误文本只能从 `result` 字段取。示例消息 `event.session.message.result-error.json` 是它的原文（还带 `terminal_reason: "api_error"`）。 | 驱动「未登录时 claude 不退出」 | 2.1.288 |
| A8 | `claude --version` 的输出以版本号开头（`2.1.283 (Claude Code)`）。 | Dispatcher 在 `hello` 里报告 claude 的版本，Web 的项目页显示它。 | 二进制「hello 找到了 PATH 里的 claude 并报告版本」 | 2.1.288 |
| A9 | 工作目录里有 `AGENTS.md`、没有 `CLAUDE.md` 时，`AGENTS.md` 作为项目说明进入上下文，claude 不用工具就知道里面写了什么。会话记录里 `type: "instructions"` 的附件列出加载的文件：用户的 `~/.claude/CLAUDE.md`、项目的 `AGENTS.md`，有 auto memory 时还有它的 `MEMORY.md`。两个文件都有时怎样没有试过。 | 在 Vibench 里启动的 claude 遵守项目自己的 AGENTS.md，和在终端里一样。 | 二进制「项目的 AGENTS.md 进了上下文」；附件里的文件列表只观察到（本次沙箱和 dev 组的会话记录） | 2.1.288 |
| A10 | `system/init` 的 `skills` 列出项目 `.claude/skills/` 和用户 `~/.claude/skills/` 下的全部 skill（本机用户的 43 个，加上插件和内置的共约 80 个）；主会话里模型能用 `Skill` 工具调用它们，输入是 `{skill: 名字}`。side 会话只有三个只读工具，没有 `Skill`（J1）。 | 同 A9。 | 二进制「init 列出项目的 skill 和用户 ~/.claude/skills 下的全部 skill」「模型用 Skill 工具调用项目的 skill」 | 2.1.288 |
| A11 | 经 SDK 启动时 Artifact 默认关：入口是 `sdk-ts`（SDK 在 `CLAUDE_CODE_ENTRYPOINT` 没有设置时补上）时，没有 Artifact 工具，也没有 `artifact-design`、`artifact-diagramming`、`artifact-capabilities` 三个 skill。进程环境设 `CLAUDE_CODE_ARTIFACT=1` 后都有。`ANTHROPIC_BASE_URL` 指向别处不影响 first-party 判断。 | Claude 运行方式的 Artifact 开关必须显式写环境变量，不能依赖默认值。 | 运行方式探针「baseline」「artifact-on」 | 2.1.311 |
| A12 | 继承来的 `CLAUDE_CODE_ENTRYPOINT=cli` 在 SDK 会话里被 claude 改写成 `sdk-cli`，Artifact 仍按 SDK 默认关。继承来的 `CLAUDE_CODE_DISABLE_ARTIFACT=1` 会让 `CLAUDE_CODE_ARTIFACT=1` 失效；从 SDK 的 `env` 里删掉它，又能打开。SDK 收到 `env` 时不再合并 `process.env`，删掉的变量不会被补回来。 | 运行方式开 Artifact 时删 `CLAUDE_CODE_DISABLE_ARTIFACT`，关时删 `CLAUDE_CODE_ARTIFACT`。 | 运行方式探针「inherited-on」「inherited-off」「inherited-baseline」 | 2.1.311 |
| A13 | Artifact 打开时，`system/init` 的 `tools` 有 `Artifact`、`ArtifactComments`、`ArtifactData`；请求里 `Artifact` 是完整定义，后两个只给名字，延迟加载。请求比关时多约 40.7k 字符（其中工具定义 37.8k），约 11.6k tokens。 | Dispatcher 给 `disallowedTools` 的工具名；PRD 的 token 估算。 | 运行方式探针「artifact-on」 | 2.1.311 |
| A14 | `disallowedTools` 列出 Artifact 工具后，`system/init` 和请求里都没有这些工具，`artifact-*` skill 仍在列表里（只用 `disallowedTools` 时三个都在，请求多约 1.9k 字符）。运行方式这一档另把 `artifact-capabilities` 设为只能手动调用，列表里剩 `artifact-design`、`artifact-diagramming`，请求比内置默认只多约 320 字符。skill 是否启用只看 Artifact 有没有打开，正文不随 `disallowedTools` 变化。`artifact-diagramming`、`artifact-capabilities` 可以用斜杠命令加载，设为只能手动调用后也能；`artifact-design` 注册为不能由用户调用，发 `/artifact-design` 时 claude 不发请求，结果为空。 | 「只要设计 skill」这一档。 | 运行方式探针「design-skills」「invoke-artifact-diagramming」「invoke-artifact-capabilities」；只用 `disallowedTools` 时三个都在、`artifact-design` 不能由用户调用只观察到（运行方式探针总结） | 2.1.311 |
| A15 | SDK 的 `settings` 选项就是唯一的 `--settings`：运行方式的键和代理 env 放进同一个对象，都生效。flag 层的 `includeGitInstructions: true` 盖过 user 层的 `false`，多出三样：Bash 工具描述里的 git 一节、一条 git 署名提醒、首条消息里的 git 快照。git 一节随模型不同：claude-opus-5-5 是简短的 `# Git`（只在用户要求时提交或推送等 5 条，没有 Git Safety Protocol）；claude-sonnet-5 是完整的提交/PR 步骤，带 Git Safety Protocol。设为 `false` 时两种都去掉。 | 运行方式的 settings 合并规则；Agents 页对 git 指令的说明。 | 运行方式探针「git-on」（加 `--model claude-sonnet-5` 时为完整版） | 2.1.311 |
| A16 | flag 层的 `skillOverrides` 和 user 层按名字合并，`dataviz: user-invocable-only` 让它从模型可见的列表里消失。模型可见性以原生记录的 `attachment.type=skill_listing` 为准；`system/init.skills` 仍可能列出只能手动调用的 skill，不能用它判断隐藏失败。`syncClaudeAiSkills: false` 经 `--settings` 传入时只隐藏 `anthropic-skills:*`，不动 `~/.claude/skills/synced` 和 `.trash`。开着同步的会话会跑一轮同步，改写其中的记账文件（`.last-complete-round`、`manifest.json` 的时间）。 | 只能手动调用的清单；PRD「不挪走同步的文件」（验收标准 10）。 | 运行方式探针「manual-dataviz」「ai-skills-on」「built-in」；目录比对只观察到（运行方式探针总结） | 2.1.311 |
| A17 | Artifact 发布后自动在浏览器里打开，只发生在有交互界面的会话里（交互会话、VS Code、桌面版）。SDK 会话不满足这个条件。`CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0` 可以再关掉。 | 运行方式不需要另设关闭自动打开的变量。 | 只观察到（运行方式探针总结，读二进制） | 2.1.311 |
| A18 | `artifact-design` 要求页面写成页面片段：只写内容，开头是 `<title>`、`<style>`，不写 `<!doctype>`、`<html>`、`<head>`、`<body>`。发布时套的外壳只有 charset、带 `viewport-fit=cover` 的 viewport 和一小段基础样式（浅色 `color-scheme`、`:root` 上下按安全区留白、body 零边距和 14px 系统字体、`img{max-width:100%}`、`[hidden]` 隐藏）；二进制里这段 meta 和样式是逐字的常量。外部资源白名单：脚本只能来自 cdnjs、jsDelivr（`/npm/`）、unpkg、`cdn.tailwindcss.com`、`code.jquery.com`，样式只能来自 `fonts.googleapis.com`，字体文件来自 `fonts.gstatic.com`。 | `@vibench/connection/artifact-page` 的 `PAGE_SKELETON` 和三个白名单常量照它写：本机和手机的查看器给片段补的外壳和发布后一样；「设计」提示词和托管沙箱的 CSP 用白名单（`kb/plans/2026-11-10-design-session-artifact-pages.md`）。 | 只观察到（读 2.1.321 的二进制和 skill 正文，dsap-a 总结（私有归档 2026-11-10-dsap-a.md））；常量的原文由 `packages/connection/test/artifact-page.test.ts` 钉着，但它发现不了 skill 变了 | 2.1.321 |
| A19 | `supportedModels()` 的完整列表来自 Anthropic 下发的模型目录（本机订阅账号 15 行，去重后 14 个）。目录缓存在 `<配置目录>/cache/model-catalog/<组织>-<账号哈希>-cc.json`，有缓存就用，过期 8 天也照用，同时在后台更新。**没有缓存**时最多等第一次下载 1.5 秒，等不到这个进程就只给编译在程序里的几个（5 行，去重后 4 个），`accountInfo()` 照常是已登录；目录的功能开关（`.claude.json` 的 `cachedGrowthBookFeatures`）还没缓存时也一样。关掉输入后，进程会等下载结束才退出。 | `agent.inspect` 发现模型比同一版本、同一登录的上次少，就等那个进程退出后再问一次，以第二次为准；否则打开的 Coordinator 会以为模型没了而换模型。Dispatcher 重启后的第一次由 Server 拿它记得的上一次来比（`agent-directory.ts` 的 `isWhole`）。 | 只观察到（2026-12-22，T9：临时配置目录加假凭据，离线，逐项去掉缓存；debug 日志的 `[servedCatalog]` 几行）；再问一次的做法由 `test/claude-inspect.test.ts` 守着 | 2.1.354 |
| A20 | 工作目录是一个 git worktree 时，自动记忆读的是主仓库那一份（`~/.claude/projects/<主仓库路径>/memory/`），不按 worktree 的路径另起一份。会话记录仍按 worktree 的路径存在它自己的目录里。 | Coordinator 的 Worker 会话开在 worktree 里，仍读得到用户在这个项目攒下的记忆；恢复会话要求目录在原路径。 | 只观察到（2026-12-25，临时仓库和 worktree，主仓库的记忆里写一句，在 worktree 里问得出来） | 2.1.354 |

A16 的内置「只能手动调用」清单包含 `herdr`、`herdr-coordinator`；只影响沿用内置默认的新会话，已保存的账号清单和历史快照不变。清单与新会话快照由 Server 的 `claude-runtime.test.ts` 覆盖；实机已确认：`system/init.skills` 仍含这两个名字，但 `attachment.type=skill_listing` 的精确 skill 名中没有它们；手动 `/herdr` 的命令名、完整参数和 skill 正文仍正常展开。其他 skill 的描述中提到 herdr 不等于该 skill 可见。证据见 rpt-accept 总结（私有归档 2026-11-07-rpt-accept.md）「第二步 5」，默认清单的探针见 rpt-herdr 总结（私有归档 2026-11-07-rpt-herdr.md）。

### B. 回合与消息

协议文档里的对应说法："为什么原样转发"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| B1 | 一个回合以一条 `type: "result"` 的消息结束。之后进程继续存活，下一条用户消息开始下一回合，claude 记得前文。 | Server 看到 `result` 就认为回合结束；追加消息（PRD 5.2）。 | e2e 补充 1；二进制「session.send 追加消息」 | 2.1.288 |
| B2 | 每条输入带独立 UUID。claude 读到时发同 UUID 的 `command_lifecycle`（`queued`；空闲时随后 `started`、回合结束 `completed`），回合中也会先排队。user 回显与该回合第一条 assistant 消息同时到；第一条 queued 可早于 init。 | Driver 以非 cancelled 的生命周期信号或 user 回显先到者确认 send，排进队列即受理；25 秒未确认仍是 unknown。生命周期不在 SDK 公开类型中，去掉或改名会退回等回显。Server 自己记录用户输入，事件流里的纯文字 user 不进时间线。 | `test/input-receipt.test.ts` D1–D5；真实驱动 R1（3ms 受理，6698ms 首条回复）、R2（长工具中 1ms 受理，49382ms 后回复）；30 条时序观察见 `tmp/2026-11-05-send-unknown/` | 2.1.311 / SDK 0.3.283 |
| B3 | 用户消息是 `/<skill 名>` 时，claude 自己执行这个 skill，和在终端里输入斜杠命令一样：会话记录里这条消息变成 `<command-name>/<skill 名></command-name>`，后面跟一条 `isMeta` 的 skill 正文，模型不调用 `Skill` 工具。 | 用户在手机上发 `/kb ss` 这类命令；Dispatcher 不用 `verbatimPrompts`（K7）。 | 二进制「用户消息里的斜杠命令执行 skill，不经过 Skill 工具」；会话记录里的样子只观察到（本次沙箱的会话记录） | 2.1.288 |
| B4 | 第一条用户消息可以带 image 块：SDK 输入的 `content` 是 `[image…, text]`，claude 把图给模型，回复说得出图里写的单词。会话记录里这条消息的 `message.content` 是同样的数组（image 块在前，text 在后），仍带 `permissionMode`；紧接着 Claude Code 自己加一条 `isMeta` 的 user 条目，文字是 `[Image: source: /private/tmp/claude-<uid>/<项目目录名>/<会话 ID>/images/1.png]`（它另存的那份图）。以 plan mode 启动时一样。 | 附件里的图片随第一条消息直接给 Agent（`kb/plans/2026-11-04-issue-attachments.md`）；e2e 只把 text 块当收到的文字，image 块另数（`imagesOf`），`isMeta` 条目不算用户消息。 | e2e S23（记录里第一条用户消息带 image 块、文字与时间线一致、claude 说出图里的单词）；Dispatcher 用假 SDK 断言输入的形状（`test/first-message-images.test.ts`）；`isMeta` 条目和 plan mode 只观察到（附件走查 W2、W3） | 2.1.311 / SDK 0.3.283 |
| B5 | 超过 Server 直接附图界限的图片也能发：9009×3003 的 PNG（宽过 8000 像素）和 1300×1300、5.0 MB（base64 6.7 MB，超过 3.75 MiB）的噪点 PNG 作为 image 块发出，回合都以 `success` 结束，前者说出了图里的单词。推测是 Claude Code 发给模型前自己缩小了，没有核实。 | 目前没有依赖：Server 仍按 3.75 MiB / 8000 像素保守判断，超过的只给路径（Codex 没测）。要放宽时以这一条为依据，先补测试。 | 只观察到（附件实施时的大图探测，`tmp/2026-11-04-issue-attachments/big-image/`，claude-sonnet-5） | 2.1.311 / SDK 0.3.283 |

### C. 打断

协议文档里的对应说法："会话的一生"中的"打断"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| C1 | 回合进行中打断：SDK 的 `interrupt()` 在 claude 确认后返回；回合以 `subtype: "error_during_execution"` 的 `result` 结束，和真正出错时一样；进程保留，之后可以继续对话。 | Server 在发出打断之前记下"刚打断过"，据此把这条 `result` 当作用户打断，Issue 不出错（PRD 5.2）。 | 驱动「打断时撤回等待中的请求」；二进制「被打断的回合以 error_during_execution 结束」；e2e 补充 2 | 2.1.288 |
| C2 | 打断正在运行的工具时，这次调用不会正常完成；claude 给它的出错结果在回合的 `result` 之前到达。 | 时间线把被打断的调用显示为"未完成"，而不是"出错"。 | e2e 补充 2（断言时间线是"未完成的调用 → 打断 → 回合结束"） | 2.1.288 |
| C3 | C2 的完整顺序：`is_error: true` 的 `tool_result`（"The user doesn't want to proceed with this tool use…"）→ 文字为 `[Request interrupted by user for tool use]` 的用户消息 → `result`。打断的答复夹在中间，前后只差几毫秒。 | Server 把打断标记在时到达的出错工具结果记为"未完成"；`result` 可能比打断的答复先到，两种顺序都要处理。 | 只观察到（收尾总结的探测实验） | 2.1.283 |
| C4 | 会话空闲时打断（上一回合已结束，或者不带 prompt 恢复后还没有过回合）：`interrupt()` 几毫秒内成功，之后没有 `result`；下一回合照常以自己的 `success` 结束。 | Server 只在回合进行中打断时记"刚打断过"，否则下一回合的正常结果会被当成打断。 | 驱动「会话空闲时打断」「不带 prompt 恢复后、还没有过回合时打断」；e2e 补充 3 | 2.1.288 |

### D. 后台任务

协议文档里的对应说法："为什么原样转发"中的"回合结束不等于会话停下来了"。PRD 5.2"判断会话停下来"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| D1 | 回合结束时后台任务可以还在运行：让 claude 用后台方式运行一条命令，它启动命令后就结束回合，`result` 到达时最近一条 `tasks` 里还有这个任务。claude 也会自己决定把工作交给后台（后台命令、后台子 agent），技术验证的 5 次 plan mode 运行里出现了 2 次。 | 回合结束不等于会话停下来，卡片和通知要等会话真正停下来（M2）。 | 驱动「后台任务」（提示词要求放到后台，断言 `result` 之前最近一条 `tasks` 有一项）；claude 自己决定放后台只观察到（技术验证） | 2.1.288 |
| D2 | 有后台任务时，`system/background_tasks_changed` 的 `tasks` 列出它（带 `task_id`、`task_type`），任务结束后再来一条 `tasks` 为空的；回合的 `result` 可以早于任务结束。 | Server 的 `busy`：回合进行中，或者还有后台任务。 | 驱动「后台任务」 | 2.1.288 |
| D3 | `tasks` 每次给出当时的全部任务，不是增量；进程启动时不发这条消息；`ambient` 为 true 的任务（监视器之类）不算在工作。 | Server 用最近一条的任务数替换旧值，排除 `ambient`，会话结束或中断时清零。 | SDK 说明（`SDKBackgroundTasksChangedMessage`）；`ambient` 的任务没有实际见过 | SDK 0.3.283 |
| D4 | 后台任务完成后，claude 不等用户就开始下一个回合，以自己的 `result` 结束：`tasks` 变空 → `task_updated` → `task_notification`（`status: "completed"`）→ 下一回合的 `system/init` → 第一条 assistant 消息 → `result`。4 次实测的间隔：`tasks` 变空到 `task_notification` 0–1 毫秒，再到 `init` 53–78 毫秒，再到第一条 assistant 1.5–2.6 秒。 | 同 D2。空列表到第一条 assistant 之间约 2 秒会话显示为空闲，见 `kb/known-issues.md`。 | 驱动「后台任务」（断言 `task_notification` → `init` → assistant → `result` 的顺序；间隔只记录在 `notes.jsonl`） | 2.1.288 |
| D5 | SDK 的 `Query.stopTask(taskId)`（协议 v16 的 `session.stop_task`）2–3 毫秒内返回，同时到达被停任务的 `task_updated`（`killed`）→ `task_notification`（`status: "stopped"`）→ 不含它的 `background_tasks_changed`。之后看任务属于谁：主线程自己的后台命令，claude 不开新回合、不调用模型；后台子 agent，主线程约 2 秒后自己开一个回合（`init` → assistant → `result`，1 次调用）；子 agent 留下的命令（孤儿，D6），先唤醒它的主人：同一个 task id 以新的 `run_id` 再发一次 `task_started`（`tool_use_id` 仍是那次 Agent 调用，2.1.321 的 `prompt` 是写着 `stopped` 的 `<task-notification>`，2.1.354 不带 `prompt`），任务列表从空变回有它，主人回复一次后 `completed`，主线程再开一个回合，共 2 次调用，停止到 `result` 3.8–8.5 秒。task id 不存在时（像 bash 任务 id 的 `bzzzzzzzz`，或任意字符串）也静默成功，没有任何消息。 | Server 停孤儿和超时的后台任务（`kb/plans/2026-11-12-background-task-timeout.md`）：命令成功不代表停掉了东西，以之后的消息为准；停孤儿后任务列表会先变空、几毫秒后又出现主人，回报要等主线程那个回合结束。 | 驱动「D5 停主线程的后台命令」「D5 停后台子 agent」「D6 孤儿命令」（断言消息顺序、主线程开不开回合、主人被唤醒；耗时只记在 `notes.jsonl`）；Server 按录下的顺序回放：`apps/server/test/background-watch.test.ts`「停孤儿唤醒它的主人」 | 2.1.354 |
| D6 | 子 agent 用后台方式启动的命令，`task_started` 带 `owned_by_subagent: true`、`tool_use_id`（发出这次调用的 tool_use）和 `parent_task_id`（主人子 agent 的 task id），`background_tasks_changed` 里这一项也带 `parent_task_id`。发出这个 tool_use 的 assistant 消息带 `parent_tool_use_id`，等于主线程那次 Agent 调用的 id，也就是主人 `task_started` 的 `tool_use_id`。主人结束（`task_notification` 为 `completed`）后这条命令仍在任务列表里，结果没有人接收（孤儿）。主线程自己的后台命令没有 `owned_by_subagent` 和 `parent_task_id`；后台子 agent 的 `task_started` 带 `spawn_depth: 1`。 | Server 从事件认出孤儿：从命令往上追到主人，主人不在任务列表里就是孤儿。 | 驱动「D6 孤儿命令」；Server：`apps/server/test/background-tasks.test.ts`、`background-watch.test.ts` | 2.1.354 |
| D7 | 会话的进程没了、当时还有没做完的后台任务，再恢复时：每个没做完的任务来一条 `task_notification`（`status: "stopped"`、`reason: "unfinished_at_resume"`），我们发的输入只到 `command_lifecycle` 的 `queued`，然后 claude 自己跑一个空回合（`system/init` → `result`，几十毫秒）：`subtype: "success"`、`num_turns: 0`、`result: ""`、`origin: {"kind": "task-notification"}`，没有 `user_message_uuids`。丢了几个任务都只有一个空回合。之后那条输入才 `started`，处理它的回合的 `result.user_message_uuids` 里有它。`/compact`、`/clear` 的 `result` 也是 0 和空串，但列着自己的输入，没有 `origin`。 | 这样的 `result` 不算回合（会话包 `adapters/claude/view.ts` 的 `isOwnEmptyTurn`，L2 的空回合也归它管）：不写回合结束、不计数、不交回，排着的输入留给列出它的那个回合。上面几个字段都对上才算。 | 会话包 `own-empty-turn.test.ts` 回放 live 的原始消息，不连 claude；2026-12-15 到 22 日 live 的 22 次空结果全是这个形状（丢 1 到 3 个任务） | 2.1.347、2.1.354 / SDK 0.3.283 |
| D8 | claude 把每条后台 Bash 命令的输出写进一个文件：`/private/tmp/claude-<uid>/<目录>/<会话 ID>/tasks/<task_id>.output`。任务一开始就建好，大小是 0，有输出才变长，修改时间跟着走，进程没了文件还在。路径在这次 Bash 调用的结果里：主线程的在 `tool_use_result` 的 `backgroundTaskId`、`backgroundOutputPath`，文字里也有（`Command running in background with ID: <id>. Output is being written to: <路径>.`，前台超时转入的是 `… was moved to the background (ID: <id>). Output is being written to: <路径>.`）；子 agent 起的命令没有 `tool_use_result`，只有文字。2.1.332 的录制里主线程的也只有文字。消息的先后不固定：主动放后台是 `background_tasks_changed` → `task_started` → 结果，前台超时转入是 `task_started`（`is_backgrounded: false`）→ `background_tasks_changed` → 结果。后台子 agent（`task_type: "local_agent"`）的 `.output` 是指向它整份会话记录的符号链接，不是输出。 | 会话包 `tasks.ts` 从消息里认出命令和路径，记进任务详情（协议 v50），设备每分钟最多看一次文件的大小和时间，只看 `local_bash`。认不出路径就不显示，不按目录规则猜。 | 驱动「D8 后台命令的输出文件」；会话包 `task-outputs.test.ts` 回放录制的消息，不连 claude | 2.1.354 |

### E. 提问与 plan mode

协议文档里的对应说法："提问与 plan 审阅"、"plan mode"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| E1 | 最大权限（`bypassPermissions`）下，`AskUserQuestion` 仍然交给 SDK 的权限回调，加载了用户的设置、插件和 hook 时也一样。输入是 `questions` 数组（问题原文、选项的 `label`）；回调返回 `allow`，`updatedInput` 里加上 `answers: {问题原文: 选项 label}`，claude 收到答案后继续。 | 提问卡片（M2）；`session.request`、`session.answer`。 | 驱动「提问交给回调」；二进制「提问上报为 session.request」「回答后 claude 收到答案并继续」 | 2.1.288 |
| E2 | 最大权限下，除了提问和退出 plan mode，其他工具（Bash、Edit、Write……）都不经过回调。 | 只有提问和 plan 审阅会产生 `session.request`，其余工具不打扰用户。 | e2e 补充 2（运行 Bash 时没有请求）；驱动「plan mode 启动」、二进制「批准后以最大权限执行，没有再请求许可」 | 2.1.288 |
| E3 | 不给 SDK 传权限回调时，claude 没有 `AskUserQuestion` 工具，会改用文字提问。 | 每个会话都必须传回调。 | 只观察到（技术验证 T1） | 2.1.283 |
| E4 | 第一条消息以 `/plan ` 开头进不了 plan mode：返回 `/plan isn't available in this environment.`，不调用模型，会话结束。 | plan mode 只用启动参数开启，发送内容不加前缀（PRD Q9）。 | 只观察到（技术验证 T2） | 2.1.283 |
| E5 | 以 `permissionMode: "plan"` 启动即进入 plan mode：`system/init` 和会话记录里的权限模式都是 `plan`；claude 只读探索，把 plan 写进文件，然后调用 `ExitPlanMode`，这个请求交给权限回调。 | 勾选 plan mode 的 Issue；Plan 审阅卡片（M2）。 | 驱动「plan mode 启动」；二进制「plan mode 以启动参数进入」；e2e S2 | 2.1.288 |
| E6 | `ExitPlanMode` 请求的 `input.planFilePath` 是 plan 文件的绝对路径，文件存在，位于项目目录之外。 | 小卡片和审阅页显示 plan 文件的路径（只用来显示，内容取 `input.plan`，见 E7），不需要 Side Agent 定位（PRD T3）。 | 驱动「plan mode 启动」；二进制「退出 plan mode 的请求带 planFilePath」「fs.read 能读项目之外的 plan 文件」 | 2.1.288 |
| E7 | plan 文件在 `~/.claude/plans/` 下；`input.plan` 与 plan 文件的内容逐字相同，驳回后的第二次请求也一样；路径也出现在写 plan 的 Write、改 plan 的 Edit 的 `file_path` 里，以及批准后的工具结果文字里。 | Plan 审阅页和执行 plan 的第一条消息都直接用 `input.plan`，不 `fs.read`，不依赖 Dispatcher 在线。 | 驱动「驳回 plan」（断言目录、两次请求的 `input.plan` 都与文件相同、Write 的 `file_path`）；批准后的工具结果文字只观察到（技术验证 T3） | 2.1.288 |
| E8 | 批准时回调返回 `allow` 并带 `updatedPermissions: [{type: "setMode", mode: "bypassPermissions", destination: "session"}]`（会话启动时传了 `allowDangerouslySkipPermissions: true`）：claude 以最大权限执行 plan，不再请求许可。 | 在同一个会话里批准 plan 的办法（示例 `command.session.answer.approve-plan.json`）。Vibench 现在不这样执行 plan，而是另起会话（E17、E18），协议仍支持。 | 驱动「plan mode 启动」；二进制「批准后以最大权限执行，没有再请求许可」「plan 被执行」 | 2.1.288 |
| E9 | 批准时不带 `updatedPermissions`：权限模式退回 `default`，此后每个工具调用都来请求许可。 | 批准时一定要带上 E8 的设置。 | 只观察到（技术验证 T2） | 2.1.283 |
| E10 | 驳回（回调返回 `deny` 加 `message`）：`message` 原样成为这次 `ExitPlanMode` 调用的结果（`is_error: true` 的 `tool_result`），回合不结束；claude 修改请求里的那个 plan 文件，再次请求退出 plan mode，plan 的内容变了。`message` 带首尾空白、换行和 `> ` 引用块时也一字不改。2026-09-29 四次、2026-09-30 四次实测都是用 Edit 改同一个文件，第二次的 plan 都反映了批注，驳回到第二次请求 6–20 秒。 | Plan 审阅的"发送给 Claude"（M2，PRD 5.6、S5）：驳回理由是整体意见加各条批注（`@vibench/prompts` 的 `composeReply`，拼法在 `src/blocks/plan-review.ts`）。 | 驱动「驳回 plan」（断言工具结果全文等于驳回理由、`is_error`，两次请求之间没有 `result`、改的是第二次请求里的文件、plan 变了；是否同一个文件、是否反映批注只记录在 `notes.jsonl`）；e2e S5（工具结果全文、同一个回合） | 2.1.288 |
| E11 | 用户在消息里指定 plan 文件的路径时（最大权限，不在 plan mode），claude 用 Write 写到那里，不调用 `ExitPlanMode`，没有请求，不改代码；回合的最后一条 assistant 消息只有文字，`result` 为 `success`。 | 这种 plan 要由 Side Agent 判断"在等确认"（M3，PRD S6）。 | 驱动「用户在消息里指定 plan 文件的路径」 | 2.1.288 |
| E12 | 权限回调挂起 1 小时、4 小时后再回答，claude 照常继续并用上这个回答（回答后约 6 秒第一条消息、约 9 秒回合以 `success` 结束）；挂起期间 claude 进程和 Dispatcher 的连接一直正常，没有重连。等待期间 claude 大约每 10 分钟输出一条 `system/commands_changed`（本机约 50 KB）。前提是机器没有睡眠（实测全程 `caffeinate -i`），睡眠之后怎样没有试过（见第 3 节）。 | 提问和 plan 可以等用户几个小时（PRD 5.2），不需要为此把"会话自动恢复"从 P1 提前（PRD 第 7 节）。空闲释放的起点因此不能用最后一条事件的时间（这些事件会一直把它往后推，等 plan 的会话永远到不了时限），Server 把起点存进 `sessions.idleSince`，只在工作状态变化时改（`kb/docs/server-api.md`「空闲释放」）。 | 长挂起「60 分钟」「240 分钟」（各一次，2026-09-29）；SDK 说明称许可请求没有等待期限 | 2.1.283 |
| E13 | 回答提问：回调返回 `allow`，`updatedInput` 是原输入加上 `answers: {问题原文: 答案}`，答案都是字符串，只放一部分题。claude 收到的工具结果全文是 `Your questions have been answered: "问题"="答案". You can now continue with these answers in mind.`，几题之间用 `", "` 隔开，没答的题不出现。每个答案都是选项的 label 时才是这句；多选题的答案是几个 label 用 `", "` 连成的一个字符串，也算。 | 提问卡片没写整体想法时照这样回答，可以只答一部分（`kb/docs/server-api.md`「回答提问」）。 | 驱动「回答提问，只答一部分」 | 2.1.288 |
| E14 | 答案里有不是 label 的文字（用户自己输入的）时，工具结果换成 `The user answered: "问题"="答案", "问题"="答案". Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`。答案按题目的顺序列出，文字原样放进去：首尾空白、换行、引号都在，不转义。 | 每一题的"自己输入"；用户写的内容原样到达 claude。 | 驱动「回答提问，自己输入答案」；e2e S3（同意） | 2.1.288 |
| E15 | 对提问返回 `deny` 加 `message`：`message` 一字不改地成为这次 `AskUserQuestion` 调用的结果（`is_error: true`），带首尾空白和换行也一样；回合不结束，claude 接着回应，回合以 `success` 结束。实测的整体想法里写了"不用再问我"，claude 每次都没有再提问。 | 提问卡片写了整体想法时一步完成：驳回理由是整体想法加各题的回答，claude 在同一个回合里回应（PRD 5.5）。 | 驱动「回答提问时写了整体想法」；e2e S3（驳回） | 2.1.288 |
| E16 | `answers` 里多选题的答案给字符串数组时，Claude Code 接受，但放进工具结果时各项只用 `,` 连接，没有空格，也不加引号：`"提交前要跑哪些检查？"="单元测试,类型检查"`。二进制里另有一套检查回答的代码（数组用 `", "` 连接并给带 `", "` 或 `"` 的项加引号；每个答案不超过 8192 字符，合计不超过 32768；不许改动原有字段），经过 SDK 的回调回答时没有执行。终端里多选题的答案是用 `", "` 连接、按同样规则加引号的字符串。 | Server 不发数组，自己按终端的格式连成字符串（E13、E14）；长度上限仍按那套检查的数值拦截。 | 只观察到（提问卡片总结；那次运行的输出在 `tmp/2026-09-29-question-card/driver/first-try-new-cases.log`）。检查代码是从二进制里读的，没有实测 | 2.1.283 |
| E17 | SDK 的权限回调只能返回 `allow`（可带 `updatedInput`、`updatedPermissions`）或 `deny`（`message`、`interrupt`），没有"清空上下文"的办法。终端里 claude 请求退出 plan mode 时选 "Yes, clear context and bypass permissions"，对工具返回的是不带理由的 `deny`，由界面结束规划会话、另起一个新会话：新的会话 ID，权限模式 `bypassPermissions`，第一条用户消息是 `Implement the following plan:\n\n` 加 plan 全文，再加 `\n\nIf you need specific details from before exiting plan mode (like exact code snippets, error messages, or content you generated), read the full transcript at: ` 和规划会话的记录文件的绝对路径，结尾没有换行；这条记录带 `origin: {kind: "auto-continuation"}` 和 `planContent`。 | "执行 Plan"由 Server 做同样的事：停掉规划会话，以最大权限另起会话，第一条消息到记录那一句为止与终端逐字相同，之后多一段 Vibench 自己的结尾要求（PRD 5.6，`@vibench/prompts` 的执行提示词默认值；2026-11-24 起）。 | SDK 说明（`sdk.d.ts` 的 `PermissionResult`）；终端的做法是写计划时读 2.1.283 二进制看到的（`showClearContextOnPlanAccept`、`resetTrigger: "plan_mode_exit"`，Plan 审阅计划），第一条消息的全文只观察到（清空上下文笔记，Server 的测试用那次记录逐字核对模板） | 2.1.283 |
| E18 | plan mode 的会话停在 `ExitPlanMode` 的请求上时结束它（`stop()`），再以 `permissionMode: "bypassPermissions"`、E17 的第一条消息启动一个新会话：`system/init` 的权限模式是 `bypassPermissions`，claude 直接按 plan 改代码，不请求许可；新会话的记录里第一条用户消息与发出的逐字相同，带 `permissionMode: "bypassPermissions"`。实测 claude 没有去读规划会话的记录（4 次）。 | 执行 plan 的新会话以最大权限执行，不再打扰用户（PRD 5.2、5.6）。 | 驱动「执行 plan」；e2e S5 | 2.1.288 |
| E20 | plan mode 里用 Write 写 plan 文件以外的文件（用户在规划会话里让它把 plan 写进项目的 `kb/plans/`），这个调用交给权限回调，`name` 是 `Write`，`input` 是 `file_path` 和 `content`；不回答就一直等着。Edit 同样交给回调。回调返回 `allow` 带原输入，工具照常执行，结果是正常的成功结果；同一条回复里的几个 Edit 一个一个交给回调，前一个放行、执行完，下一个的请求紧接着就来（不到 0.1 秒），每个都要单独回答。返回 `deny`，`message` 成为这次调用的结果。终端里拒绝的原句是 `The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file).` 后接 ` STOP what you are doing and wait for the user to tell you how to proceed.`（不写反馈），或接 ` To tell you how to proceed, the user said:\n` 和用户写的原文（写了反馈）。 | 权限请求的卡片：「允许」交 `allow` 和原输入，「拒绝」交终端的原句（`@vibench/prompts` 的 `permissionRejection`，`kb/docs/server-api.md`「权限请求」）。 | 只观察到（2026-11-06 live 会话：plan mode 里 Write 写 `kb/plans/…` 停在请求上；部署权限请求后，Write 和随后 4 个 Edit 中的第一个点「允许」都执行了）；deny 的工具结果没有实测，拒绝的原句是从 2.1.311 二进制里读的 | 2.1.311 |
| E19 | plan mode 里用 Read 读工作目录之外的文件（Vibench 的附件目录）不经过权限回调，直接读到，没有许可请求；只有 `ExitPlanMode` 交给回调。没有给 SDK 传 `additionalDirectories`。 | plan mode 启动带附件的 Issue 时，规划会话读得到附件，不多出许可卡片（附件 plan「风险与待定」）。 | 只观察到（附件走查 W3：claude 读了附件目录里的日志，plan 里有日志的 id，时间线上只有 `ExitPlanMode` 一个请求） | 2.1.311 / SDK 0.3.283 |
| E21 | 对提问返回 `deny`，`message` 是中性的取消说明（`The user cancelled this question without answering it.`、空行、`Questions cancelled:`、每题一行 `- "问题原文"`，不写 stop、不写等用户）：说明一字不改成为这次调用的结果（`is_error: true`），回合不结束，claude 在同一个回合里回应。**只取消、后面没有排着的消息**（2 次）：claude 不建文件、不自行选，不再调用 `AskUserQuestion`，用文字回一句「用户取消了问题，没有创建文件」，并问用户是要重新问还是直接指定文件名（一次直接把两个选项又用文字问了一遍），回合以 `success` 结束，约 2 秒。 | 取消提问（`kb/plans/2026-12-14-released-questions/`）：进程在时给那次调用的结果。claude 收到它不会停在原地，也不会自己乱做，回合正常结束，Issue 随后是回合结束，等用户下一句。 | 只观察到（2026-12-14，`tmp/2026-12-14-released-questions/p0/`，`exp-claude.ts e1n`，2 次；Sonnet） | 2.1.337 |
| E22 | 取消说明返回时，一条消息已经排在后面（提问挂着时发的，SDK 收了回执，回显出现在工具结果之后几毫秒）：它在同一个回合里被处理，没有另开回合（4 次里 `result` 都只有 1 个）。之后做什么看这条消息：**无关的**（问 `add.js` 导出几个函数，2 次）：claude 照做并回答，没有建文件，答案后面顺带说一句提问被取消了、需要的话重新问；**接着任务说的**（「文件内容改成写 hello」，2 次）：claude **重新调用 `AskUserQuestion`**（一次把问题改成「新文件叫什么名字？（内容将写 hello）」），这是新的原生请求，回答后照做（建了回答的那个文件，内容 hello），没有 stop 之类的卡住。 | 取消提问：排在后面的消息随后一定会被读到（KI-170 解开）。接着任务说的消息会让 claude 重新提问，界面上出现新卡片，这是预期，不是故障。 | 只观察到（同上，`exp-claude.ts e1`、`e1r`，各 2 次） | 2.1.337 |
| E23 | 释放（`stop()`）后恢复，先发一条无关的消息，再把回答按现在 detached 的格式作为消息补发（F5 的那句说明加 `Questions asked:` 和各题的回答）：claude 先答无关的消息（没有提起那个悬空的提问，也没有建文件），补答之后建了答案指定的文件（`beta.txt`，内容 `ok`），回合以 `success` 结束，没有再调用 `AskUserQuestion`。claude 自己的记录里，那次调用后面是 Claude Code 写的拒绝（`The user doesn't want to proceed with this tool use… STOP what you are doing and wait for the user…`），和恢复后 claude 看到的一致。 | 提问不因后续消息作废：释放后发了别的消息，之后补答仍然照做。 | 只观察到（2 次；加上 2026-12-14 分析的 g1 共 3/3；`exp-claude.ts e2`） | 2.1.337 |

### F. 恢复与重新启动

协议文档里的对应说法："session.started"、"会话的一生"中的"恢复""重新启动"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| F1 | 用 claude 的会话 ID 恢复：上下文还在，会话 ID 不变，新的消息写进同一个会话记录文件。Dispatcher 正常退出或被强制结束之后都能恢复。 | "恢复会话"，Dispatcher 重启后 Server 自动恢复正在工作的会话，以及用户带着回答、批注或消息恢复暂停连接的会话，包括空闲释放后的（PRD 5.2、S13、S15、S24）。 | e2e S13（SIGTERM）、S13（SIGKILL）、S15、S16；驱动「停止后上报 exited」；二进制「恢复后上下文仍在」 | 2.1.288 |
| F2 | 不带 prompt 恢复时，claude 在收到第一条消息之前没有 `system/init`、没有回合。不是完全没有输出：SessionStart hook 的消息照常出现，2.1.288 还可能报告 commands_changed。 | Dispatcher 在初始化完成时自己上报 `session.started`，ID 用恢复时给的，不带模型和权限模式。用户不带消息恢复会话时，靠的就是恢复后 claude 不会自己开始做事。在等用户的会话 Dispatcher 重启后暂停连接、空闲释放后同样暂停连接，都不被 Server 不带消息地恢复。 | 驱动「提问被结束后恢复，回答作为消息发过去」「plan 被结束后恢复，批注作为消息发过去」（恢复后、发消息之前没有 init 和回合）。e2e S13、S16 带着消息恢复，不覆盖这一条 | 2.1.288 |
| F3 | 不带会话 ID 重新启动得到一个新的 claude 会话，ID 与之前不同。 | "从头重试"。 | e2e S12 | 2.1.288 |
| F4 | 恢复一个在工具运行中被结束的会话时，claude 在自己的会话记录里补一条 "No response requested." 的 assistant 消息，这条消息不经过事件流。 | 目前没有依赖。将来从会话记录补齐丢失的事件时要知道两边不完全一样。 | 只观察到（收尾总结） | 2.1.283 |
| F5 | claude 停在提问（`AskUserQuestion`）或 plan（`ExitPlanMode`）的请求上时进程没了，恢复之后这个请求不会再来：那次调用在 claude 的记录里已经有一条出错的结果（进程被正常结束时是 Claude Code 自己写的拒绝，或 `Tool permission request failed: AbortError: Tool permission stream closed before response received`；被强制结束时是恢复时补的 `[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. …]`，6 次里有 4 次连那次调用本身都没来得及写进记录），后面常跟一条 "No response requested."（F4）。这时把回答作为一条普通的用户消息发给恢复后的 claude（不带 prompt 恢复，再发消息），它照着做。消息自己带着问题原文或 plan 的引用，所以记录里没有那次调用时也一样。**提问**：消息是一句说明 `The AskUserQuestion call you made before this session was interrupted never got its result. Here are my answers to those questions; continue from them and do not ask the same questions again.`，换行后是整体想法原文（有的话）、一个空行、`Questions asked:` 和各题的回答（与 E15 驳回理由的后半段同一格式）。claude 按答案做了下一步（建了答案指定的那个文件，整体想法里改的文件内容也照做了），没有再调用 `AskUserQuestion`，回合以 `success` 结束，从发出到结束 4–8 秒（6 次）。**plan**：消息是一句说明 `The ExitPlanMode call you made before this session was interrupted never got its result. Here is my feedback on the plan you submitted with it. Revise the plan file accordingly, then call ExitPlanMode again.`，空一行后是整体意见和各条批注（与 E10 的驳回理由逐字同一格式）。会话以 plan mode 恢复，claude 改的是同一个 plan 文件（6 次里 5 次用 Write 整个重写，1 次用 Edit），再次调用 `ExitPlanMode`，新的请求里的 plan 反映了批注；这个回合的 `system/init` 和记录里这条消息的权限模式都是 `plan`，代码没有被改，从发出到第二次请求 7–28 秒（6 次，其中 4 次第二句是 `…with it; revise the plan file…` 的写法，结果相同）。两种结束方式（`stop()`、直接 SIGKILL claude）结果相同。消息在 claude 的记录里与发出的逐字相同。 | Dispatcher 重启后，等待中的提问和 plan 不作废：用户照常在卡片上回答、在审阅页批注，Server 把内容拼成消息发给恢复后的 claude（`@vibench/prompts` 的 `composeReply`，两句说明在 `src/blocks/claude-replies.ts`，见 `kb/docs/agent-messages.md`）。 | 驱动「提问被结束后恢复」「plan 被结束后恢复」（各两个用例；断言 claude 做了答案指定的事、没有再问、plan 变了且改的是 plan 文件、权限模式、消息原文；是否同一个 plan 文件、是否反映批注、claude 记录里那次调用的结果只记录在 `notes.jsonl`） | 2.1.288 |
| F6 | Dispatcher 被强制结束（SIGKILL）时 claude 正在跑工具：claude 不马上退出，要等这个工具跑完、把结果写进自己的记录之后才退出，之后不再调用模型。实测 Bash 的 `sleep 20` 在 Dispatcher 被杀 20 秒后照常跑完。G5 的"15 秒内没有残留"只在 claude 空闲或等请求时成立。工具能跑多久，这个没人管的 claude 就留多久。 | Dispatcher 把启动的每个 Agent 进程组登记在 `state_dir/agent-processes/`（pid 和启动时间），重启后在连接 Server 之前先结束握着它的 Dispatcher 已经不在的进程组：组里的进程和它们按 ppid 找到的后代，所以还活着的 claude 连同它正在跑的命令树一起收掉（`apps/dispatcher/src/orphans.ts`，2026-11-15 起；2026-11-15 验证时 8 个进程整组收掉）。claude 用 `&` 放到后台、已经被 1 号进程收养的命令不在组里、也不再是后代，收不到（G7、`kb/known-issues.md` KI-129）。还剩在组里的出现在设备页「不属于任何会话的进程」里，可以手动结束（`kb/docs/dispatcher-protocol.md`「协议 v18」）。否则 Server 收到 `lost` 后自动恢复出来的 claude 会和旧的那个同时在一个目录里工作。 | 这条行为本身只观察到（2026-09-30 的二进制检查：那一行 `INFO … still running right after the kill`，以及第一次运行的会话记录里 20 秒后才出现的工具结果）。清理由二进制「重启后的 Dispatcher 在连接之前结束了上一个进程留下的 claude」「被结束的 claude 正在跑的命令没有跑完」和 e2e S15 守着，claude 改成立即退出时它们照样通过 | 2.1.288 |
| F7 | 回合中途送的输入（模型在等 MCP 工具 `sleep`，调用还没返回），回执（`command_lifecycle` 的 `queued`，送出后约 2 ms）到了、回合结束之前 claude 的进程组被 SIGKILL：用同一个会话 ID 恢复后，claude 不处理这条输入。恢复后、发消息之前没有输出（同 F2）；恢复后的第一个回合（另发一句 `Reply with the word CONTINUE.`）只回应新的这句，回复里没有那条输入要的暗号，`system/init` 和 `result` 的 `user_message_uuids` 只有新的这句。开启这个回合的那句（空闲时送出的「调用 sleep 600 秒」）不一样：恢复后发给模型的请求里有它（8 次都在，排第 0 条），后面跟着恢复时补上的条目（见下面被杀时的那次工具调用）；恢复后的第一个回合没有接着做它，MCP 服务只收到过被杀前那一次 `sleep` 调用，不过这次恢复后送的是一句不相关的新指令。2026-12-02 Coordinator 第 7 期验证（2.1.333）里送的是「接着做」（`Continue.`）：Dispatcher 正常重启（`shutdown`）时 Worker 在一个 125 秒的前台 Bash 里，恢复后模型重跑了那条命令、回了开启回合那句要的暗号；同一个回合里还并进了 Router 重发的原指令，严格说分不清是哪一句让它接着做的（`tmp/2026-12-01-coordinator-backend/summaries/cb-p7-verify.md`）。claude 的记录里：回执后 2 ms 就杀，这条输入一点都没有；等它出现在记录里再杀（回执后约 100 ms），也只有一条 `queue-operation` 的 `enqueue`，`content` 是原文、不带输入的 UUID，之后没有 `dequeue`、user 条目或 `queued_command` 附件（H3），恢复后它也不在发给模型的请求里。被杀时的那次工具调用照 F4、F5：已经写进记录的（约 100 ms 时）恢复时补一条 `[Tool call interrupted…]` 的结果再加 "No response requested."，还没写进的（2 ms 时）只补 "No response requested."。两种时机各 3 次，结果一致；另两次试跑（一次立即杀，一次回执后 30 秒才杀，记录里同样只有 `enqueue`）也一样。没试过：工具已返回、输入已并进回合（H3）之后才杀；空闲时送出、它开的回合还没开始就被杀；Bash 工具或模型正在输出时杀；Dispatcher 被杀（F6，claude 不马上退出）；Codex。 | Coordinator 依赖它（D277）。会话包的 claude 适配层把回显成 `user` 消息的输入报成进了对话历史，只有回执的不报；`ended` 的 `handed` 里进了历史的（多半是开启回合的那句）不叫醒 Router，等恢复送「接着做」之后模型接着做；没进的仍是 `act`，文字是「它回来之后多半看不到」。已经并进回合的（H3）有没有回显、恢复后看不看得到，没试过。 | 只观察到（2026-12-01，`tmp/2026-12-01-coordinator-backend/scripts/kill-after-receipt.ts`：经 Dispatcher 的 `SdkDriver` 起 isolated 会话，claude-sonnet-5，只杀它自己的进程组；原始记录在 `tmp/2026-12-01-coordinator-backend/evidence/p3/kill-after-receipt/`，结论在 `tmp/2026-12-01-coordinator-backend/summaries/cb-p3-dev.md`「回执之后杀进程」） | 2.1.332 / SDK 0.3.283 |

### G. 进程结束

协议文档里的对应说法："命令"（`session.stop` 的答复时机）、"Dispatcher 重启"。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| G1 | 标准输入被关闭后，空闲的 claude 以退出码 0 退出。 | `session.stop`；Dispatcher 正常退出时结束所有 claude。 | 驱动「停止后上报 exited」；二进制「session.stop 之后上报 session.ended(stopped)」「退出后没有残留的 claude 进程」 | 2.1.288 |
| G2 | 未登录的会话被停止时，claude 的退出码是 1。 | 没有依赖：结束原因由 Dispatcher 按"为什么结束它"决定，不看退出码。 | 驱动「未登录时 claude 不退出」 | 2.1.288 |
| G3 | 有等待中的提问时被停止，退出码也是 1。 | 同 G2。 | 只观察到（联调总结） | 2.1.283 |
| G4 | SDK 关闭 claude 时先关标准输入，约 2 秒后还没退出就强制结束。claude 正在跑工具时，停掉它约 2.6 秒。 | `session.stop` 约 2 秒答复；Dispatcher 正常退出时先停 claude，再等 Server 确认（最多 5 秒），合计要在 launchd 给的 20 秒之内。 | SDK 说明（`spawnClaudeCodeProcess` 的注释）；2.6 秒只观察到（收尾总结） | SDK 0.3.283 |
| G5 | Dispatcher 被强制结束（SIGKILL）后，空闲或在等请求的 claude 因为标准输入被关闭而自己退出，15 秒内没有残留。正在跑工具的 claude 不是这样，见 F6。 | Dispatcher 崩溃不会留下空闲的 claude；正在跑工具的由重启后的 Dispatcher 清理（F6）。 | e2e S13（SIGKILL） | 2.1.288 |
| G6 | claude 被结束时，它自己的会话记录里被结束的工具有一条出错的结果，但这条结果不经过事件流。 | Server 在 `session.ended` 时自己把没有结果的工具调用收为"未完成"。 | 只观察到（收尾总结） | 2.1.283 |
| G7 | Bash 工具给每条命令单开一个会话（sid = pgid = 那个 shell 的 pid，不是 claude 的）；命令跑着时它是 claude 的子进程。`run_in_background: true` 的任务一直是 claude 的子进程，算在登记的进程组里。用 `&`、`nohup … &` 放到后台的命令，shell 一退出就被 1 号进程收养，既不在 claude 的进程组里，也不再是 claude 的后代。claude 退出、被停止都不带走它。2026-12-14 在 claude 2.1.337 上实测：打断回合只停前台命令（SIGTERM），`run_in_background` 任务和 `&`/`nohup`/`setsid` 的都留着；结束会话、Dispatcher 正常停止、被强制结束后重启的清理收前台命令和 `run_in_background` 任务（SIGTERM），`&`/`nohup`/`setsid` 的仍留着（`kb/notes/2026-12-14-agent-stop-processes.md`）。 | 进程监控按 ppid 链把正在跑的命令算进会话的进程数和内存。放到后台的命令不在设备页的清单里，会话结束、空闲释放、Dispatcher 重启后的清理都收不到它，日志里也没有一行（`kb/known-issues.md` KI-129）。F6 的清理只收得到组长还活着的组。 | 只观察到（2026-11-15 进程监控验证，`tmp/2026-11-15-dispatcher-process-audit/process-monitor-acceptance.md`「验收 4 的细节」：`nohup sleep 600 … &` 的 `sleep` 是 `pid 65890 ppid 1 pgid 65889`，claude 的组里只有它和两个 MCP；前台命令的 shell 是 `ppid` claude、`pgid` 自己） | 2.1.321 |

### H. 会话记录文件

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| H1 | claude 把每个会话记在 `<配置目录>/projects/<目录名>/<会话 ID>.jsonl`，一行一个 JSON。配置目录默认 `~/.claude`，设了 `CLAUDE_CONFIG_DIR` 就在那里；目录名是工作目录把字母和数字以外的字符都换成 `-`。 | e2e 以会话记录为准检查 claude 收到了什么；真实 claude 的检查结束时把记录移出 `~/.claude`；Dispatcher 按这条规则算出路径，在 `session.started` 里报告 `transcriptPath`，执行 plan 的第一条消息指向它（E17）。 | e2e S1、S12 等（按会话 ID 找记录，找不到就失败）；驱动「新会话先报告 started」（按规则算出的路径就是 claude 写的文件，里面的会话 ID 是它）、「停止后上报 exited」（不带 prompt 恢复时路径不变）；e2e S5（执行会话的第一条消息里的路径就是 claude 写的记录） | 2.1.288 |
| H2 | 用户消息是 `type: "user"` 的条目，`message.content` 是字符串，首尾空白原样保存，带 `permissionMode`（还有 `promptSource: "sdk"`，测试没用到）；工具结果也是 `type: "user"`，内容是 `tool_result` 块。第一条消息随附图片时 `content` 是 image 块加 text 块的数组（B4）。回合中途收下的追加不是 user 条目，见 H3。 | e2e 从这里取 claude 收到的原文和权限模式。 | e2e S1、S2、S2a、补充 1 | 2.1.288 |
| H3 | 回合中途收下的用户追加记成 `type: "attachment"`，`attachment.type: "queued_command"`、`commandMode: "prompt"`，`prompt` 是原文，`source_uuid` 等于输入 UUID；`rendered` 是 system reminder，`renderedRole: "system"`。观察到随后有 `queue-operation remove`，`reason: "absorbed_mid_turn"`、`commandUuid` 对应该 UUID，但读取不依赖 remove。同一种附件也装 Claude Code 自己的 `task-notification` 通知，它不是用户输入。 | e2e 的 `userInputs` / `userTexts` 从附件取中途收到的原文，按输入 UUID 去重、排除子 Agent 和通知；未知 mode、非文字或缺输入 UUID 明确失败。 | e2e 补充 6；`test/transcript-check-queued.test.ts`；11-05 提问中追加的原生记录 | 2.1.311 |

### J. 只读会话（Side Agent 与 Reporter）

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| J1 | 只给 `Read`、`Grep`、`Glob` 三个内置工具、权限模式 `dontAsk` 启动时，`system/init` 的工具列表里没有 Bash、Edit、Write、NotebookEdit；让它写文件、执行命令都不会发生，也不会来请求许可。 | Side Agent 只读（PRD 第 6 节）。 | 驱动「side 会话只能读和搜索」；二进制「side 会话不能写文件、不能执行命令」 | 2.1.288 |
| J2 | 同时传 `strictMcpConfig: true` 时，用户设置和插件里的 MCP 服务器都不加载，工具列表里只剩那三个；不传时主会话会加载它们（本机是 4 个服务器、68 个工具）。 | 用户的允许规则可能放行会写东西的 MCP 工具，side 会话不能有它们。 | 只观察到（Dispatcher 总结；本次整理时二进制检查存下的事件，测试没有断言） | 2.1.283 |
| J3 | Reporter 使用 `settingSources: []`、固定关闭同步的运行方式，在本机登录态下仍可认证；真实模型成功调用已安装的 `vibench issue --json`（指向隔离假 Issue API）和 git。 | 不加载用户设置，仍能回报。未验证依赖 apiKeyHelper/settings env 的认证方式。 | `scripts/reporter-probe.ts` live；rpt-dispatch 总结（私有归档 2026-11-07-rpt-dispatch.md） 的原始输出 | 2.1.311 / SDK 0.3.283 |
| J4 | Reporter 的 init 工具恰为 Bash/Glob/Grep/Read；无 MCP、无用户/项目 skill 和插件。仍有 19 个 Claude 内置 skill、3 个 path=builtin 的插件；不代表用户设置被加载。项目 CLAUDE.md 的探针标记未进入实际模型请求，项目 `Bash(*)` allow 规则也不生效。2.1.321 的 init 多一个内置 skill `send-to-project`（共 20 个），插件 4 个，仍都是 path=builtin。 | Reporter 隔离用户工作规则，Write/Edit、Skill 和 Agent 工具不可用。 | 同一探针 live/policy 的 init 与 policy `requests.json`；临时项目包含 CLAUDE.md、skill 和 allow 设置。e2e S19 断言工具、空 MCP、插件都是 builtin，skill 只能是 `apps/e2e/test/support/reporter-scenarios.ts` 的 `builtinSkills` 名单里的：升级后多出的名字，先核实是 Claude Code 自带的（二进制里有、用户和项目的 skill、插件目录里没有）再加进名单，不放宽检查 | 2.1.311 / SDK 0.3.283；名单 2.1.321 |
| J5 | Reporter 的 branch 仅允许精确查询，其余六类 git 允许带或不带任意参数；SHA、range、path 查询成功。三个 `Bash(git *--output*)` / `*--ext-diff*` / `*--textconv*` deny 优先于 allow，等号、空格、中间位置及引号写法被拒。 | 不能把「模型没尝试」当成权限阻断；真实 Claude 执行固定 tool_use，禁止命令无请求回调，文件/HEAD、refs、当前分支、config 不变。 | `scripts/reporter-probe.ts`；返工 2 的 `probe-fix2/run-final/` 共 73 条（23 成功、50 权限拒绝，其中 34 条显式危险参数）；包括 branch 创建/删除/重命名/改上游和查询后追加修改参数。`test/reporter.test.ts` 核对新建/恢复 SDK 选项 | 2.1.311 / SDK 0.3.283 |

**Git 副作用边界**：参数规则不隔离仓库既有 Git 配置、attributes 中的 diff/textconv 驱动和 fsmonitor；它们可能在表面查询时调用外部程序，`git status` 也可能可选地刷新 index。显式危险参数被拒不等于所有配置驱动的副作用消失。本实现没有禁用机器的 Git 配置，也不是 OS 级只读沙箱。deny 按命令文本匹配，路径或查询词包含这些危险参数字样也可能被拒；探针结论限于覆盖的写法，不能当作任意 shell 写法的隔离证明。

### K. Agent SDK

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| K1 | 不传 `pathToClaudeCodeExecutable` 时 SDK 运行自己带的 claude；用 Bun 编译成二进制后，自带的 claude 不在里面，报 `Native CLI binary for darwin-arm64 not found`。 | Dispatcher 总是传用户 `PATH` 里的 claude（可配置），所以测试测的是用户的 claude。 | 只观察到（技术验证 T6）；传了路径能正常工作由二进制检查守着 | 2.1.283 |
| K2 | SDK 的版本与它自带的 claude 一一对应（0.3.283 带 2.1.283，见包的 `claudeCodeVersion`）。 | 升级时 SDK 和 claude 可能分开变化，见第 2 节。 | SDK 说明（`package.json`） | SDK 0.3.283 |
| K3 | 最大权限下 SDK 打印警告 `canUseTool will not be invoked: permissionMode 'bypassPermissions' auto-approves every tool call…`。这条警告不对：提问和退出 plan mode 仍然调用回调。 | 忽略这条警告。 | 驱动「提问交给回调」（回调确实被调用） | 2.1.288 |
| K4 | SDK 默认用精简的系统提示词，不是 Claude Code 的；`systemPrompt: {type: "preset", preset: "claude_code"}` 才是。`settingSources` 省略时加载全部设置，要加载 CLAUDE.md 必须包含 `project`。 | 和用户自己运行 claude 一样（A5）。 | SDK 说明（官方文档"Modifying system prompts"；`settingSources` 的注释） | SDK 0.3.283 |
| K5 | SDK 默认的启动方式拿不到 claude 的退出码和完整的标准错误输出，只在异常文字里带一段尾巴。 | Dispatcher 用 `spawnClaudeCodeProcess` 自己启动 claude。 | 只观察到（Dispatcher 总结） | 2.1.283 |
| K6 | 打断时，SDK 让挂起的权限回调的 `signal` 触发；关闭 claude 时也会先中止挂起的回调。 | Dispatcher 据此上报 `request_cancelled`，有意结束时用结束的原因。它在 `interrupt()` 返回后还会补报 SDK 没撤回的，所以这条变了不会漏报。 | 只观察到（Dispatcher 总结、联调总结）；上报的结果由驱动「打断时撤回等待中的请求」和 e2e S13（SIGTERM）守着 | 2.1.288 |
| K7 | `verbatimPrompts: true` 除了关掉 `@文件` 展开和斜杠命令，还会跳过 CLAUDE.md 等每回合附带的上下文。 | Dispatcher 不用它。"原样发送"只指不改写文字，用户写的斜杠命令照常生效（B3）。 | SDK 说明（`verbatimPrompts` 的注释） | SDK 0.3.283 |
| K8 | 不传 effort 时 claude 自己定用哪一档，消息里不说。同一个模型会不同：Sonnet 5.5 不加载用户设置（`settingSources: []`）是 `medium`，加载 Atlas 上的用户设置是 `high`。`Query.getSettings()` 的 `applied.effort` 就是这一档，不发消息、1 到 3 毫秒有答复。这个方法 SDK 的代码里有，类型里没声明。 | 会话启动时问一次，记成 `observedEffort`，工作页的标题菜单显示它。问不到照常启动，菜单写「effort 未知」。 | 只观察到（2026-12-16，`pnpm stack` 里和会话记录、API 请求里的 effort 对过，两档各一次）；认不出答复时的处理由 `applied-effort.test.ts` 守着 | 2.1.347 / SDK 0.3.283 |

### L. 额度用完与继续

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| L1 | 订阅额度用完前发 rate_limit_event，rate_limit_info.status 为 rejected，resetsAt 是 unix 秒，rateLimitType 为 five_hour。主线程 assistant 带 api_error: usage_limit_reached；result 的 subtype 为 success，但 is_error: true、api_error: usage_limit_reached、terminal_reason: api_error，result 为原文。 | Claude Adapter 采集观察并识别 usage_limit，Issue 进入等待额度；只有最近的 rejected 观察用于排定时间。 | dev 会话 ses_01M5C86Z4YXEWBPYVHNR2NQYHN 的 #85/#94/#95；Server test/fixtures/usage-limit-hit.json、agent-adapter.test.ts、usage-limit.test.ts 回放这些记录 | CLI 2.1.300 / SDK 0.3.283 |
| L2 | 撞额度之后，子任务失败通知能触发 num_turns: 0、is_error: false、result: 空字符串的空回合（#98/#100/#110）。 | 空结果不算回合（判断和 D7 是同一条）：不结束等待，也不把额度关注换成回合结束。合成的额度 assistant 消息不算工作证据。 | 同一真实记录；Server usage-limit.test.ts 的 A1/A2/A3 | CLI 2.1.300 / SDK 0.3.283 |
| L3 | 交互终端的自动继续计时器不在 SDK stream-json 模式中运行，autoContinueAtUsageLimit 不能让 SDK 自动继续；进程仍在时主动发送继续原句可以接着做。 | Server 持久化等待，每 30 秒检查到点并发送原句，进程没了则带原句恢复。 | [额度调研](../notes/2026-10-20-usage-limit-auto-continue.md) 的二进制和会话记录观察；真实记录 #116 验证主动发送有效；Server usage-limit.test.ts 的 A5–A9 验证编排，不代替真实 SDK 检查 | CLI 2.1.300 / SDK 0.3.283 |

以上只有一个真实 5 小时窗口样本；7 天及按模型划分的窗口未实测。回放测试不能发现未来 CLI 改了输出形状，升级时需要新的真实记录核对；未知重置时间降级为手动继续，不猜时间。额度重置后的原句在 `@vibench/prompts` 的 `src/blocks/resume.ts`，经 `composeReply` 发出。

### M. context 占用

会话列表显示的 context 占用（`kb/plans/2026-10-26-issue-column-redesign/session-context-usage.md`）建立在这几条上。下面说的「用量」是主循环 assistant 消息 `message.usage` 的 `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| M1 | 主循环 assistant 消息（`parent_tool_use_id` 为 null）的用量就是这次调用时 context 里的 token 数，不含 output。它等于终端 statusline 的 `context_window.current_usage` 三项之和，也等于 `getContextUsage({ detail: 'full' })` 的 `totalTokens`（相差不超过 1）。一次调用拆成的几条消息，这三个数相同。 | Server 用它作百分比的分子。 | 只观察到（context 探测，opus-5-5 的 SDK 会话与终端恢复同一会话对照）；Server 回放「主循环 assistant 消息的用量」「子 Agent 的消息不给」「<synthetic> 的消息不给」「同一回合几次 API 调用」 | 2.1.310 |
| M2 | `result.modelUsage[模型].contextWindow` 是模型的窗口：opus-5-5、sonnet-5-5、sonnet-5、haiku-5-5 是 1000000，haiku 4.5 是 200000。用户配了更小的 `autoCompactWindow` 时它也不变。终端 statusline 的 `context_window_size` 是同一个数，`used_percentage` 是 M1 除以它再四舍五入（33819 → 3，98402 → 10）。`modelUsage` 是整个会话的累计，`/clear` 那个回合是 `{}`。 | 作分母，算出的百分比和 statusline 相同；`modelUsage` 为空时保留原来的窗口。 | 只观察到（context 探测）；Server 回放「result 给出各模型的窗口」「modelUsage 是空对象」「Claude：用量除以模型窗口」「第一个回合结束前没有数」 | 2.1.310 |
| M3 | `getContextUsage()` 和终端 `/context` 用的是自动压缩的窗口（`rawMaxTokens`，`/context` 里写作 `Auto-compact window`）。默认它等于模型窗口，所以和 statusline 一致（3% 对 3%）。配了 `autoCompactWindow: 100000`（设置项，或终端里的 `/autocompact`，它写进用户设置）之后，`rawMaxTokens` 是 100000、`percentage` 是 32，statusline 仍是 3%。`detail: 'summary'` 是估算，可能差几千 token（haiku 4.5 上是 34811 对 27393）。 | Server 不调用它。写在这里，是为了知道它什么时候和 statusline、和 Vibench 的数不一样。 | 只观察到（context 探测）；200K 边界只在 SDK 注释里提到，本机没有见到。Server 不依赖它，没有回放测试 | 2.1.310 / SDK 0.3.283 |
| M4 | 用 `opus` 别名时，init、`message.model` 和 `modelUsage` 的 key 都是具体的模型（2.1.310 是 `claude-opus-5-5`）。2026-12-23 在 2.1.354 上用 `claude -p --model` 又确认：`opus` 答话的是 `claude-opus-5-6`，`sonnet` 是 `claude-sonnet-5-6`。用 `claude-opus-5-5[1m]` 时，init 的 model 和 `modelUsage` 的 key 带 `[1m]`，`message.model` 不带，`canonicalModel` 是 `claude-opus-5-5`。`supportedModels()` 返回的 13 个模型都不带 `[1m]`。 | 按 `message.model` 找不到窗口时，改按 `canonicalModel` 匹配。后续会话开工前的检查被拒、又没有任何一次目录时，默认的 `opus`、`sonnet` 原样交给 claude（`lastKnownSelection`）。 | 只观察到（context 探测）；Server 回放「result 给出各模型的窗口」（带 `[1m]` 的 key）「精确匹配不到时按 canonicalModel 匹配」 | 2.1.310 |
| M5 | 手动 `/compact` 和自动压缩都发 `compact_boundary`，SDK 消息带 `pre_tokens` 和 `post_tokens`，会话记录里是 `preTokens`、`postTokens`。手动压缩时，`pre_tokens` 比压缩前最后一次调用的用量多 4；自动压缩发生在回合中间，`pre_tokens` 还包括刚加进来、还没发出去的内容（如刚读的文件）。`post_tokens` 只算压缩后留下的消息，5 次压缩都比下一次调用的用量少 2 万到 4 万（11009 对 33819 等）。压缩之后，下一条主循环 assistant 消息的用量会降下来。手动 `/compact` 单独占一个回合：没有 assistant 消息，`result.usage` 全是 0。终端 statusline 在压缩后、下一次调用前显示 0%。 | 压缩后用量设成 null，等下一条 assistant 消息给出新数，不用 `post_tokens`。 | 只观察到（context 探测）；Server 回放「压缩（compact_boundary）把用量设成 null」「压缩之后到下一次调用之前没有数」 | 2.1.310 |
| M5a | 压缩期间 `system/status` 带 `status: compacting`，约每 30 秒重复。结束时 status 为 null，`compact_result` 是 success 或 failed，失败原因在 `compact_error`。成功边界含 trigger、前后 tokens 和 duration_ms，紧接着的 `isSynthetic: true` 用户消息是摘要。短会话可能报 `Not enough messages to compact.`，随后仍以 `success` 结束回合。 | Server 原位更新同一条压缩记录。 | Server `test/session-compact.test.ts` 回放独立 stack 的手动样本及自动、失败分支。 | 2.1.327 |
| M5b | 主调用 `message.usage.cache_creation` 分别给出一小时和五分钟的写入 tokens。 | 用有写入的桶确定保留时间，只读保留上次值。 | Server `test/context-usage.test.ts`。 | 2.1.310、2.1.327 |
| M5c | 压缩期间推进来的普通用户输入，claude 自己排队，压缩照常完成后另起一个回合处理，不丢、不重复（2.1.337，Sonnet，两个变体各一次）。压缩被打断或失败时它手里排着的输入怎样还没测。 | 按钮压缩时 Server 不收消息（409 `session_compacting`，API 94），不依赖 claude 替我们排队。 | Server `test/session-compact.test.ts` 验证压缩中不发送，Dispatcher `test/input-receipt.test.ts` 验证输入与回执；实测脚本和日志在 `tmp/2026-12-07-runtime-layering/rl-p6-held-talk/`（`compact-input-probe.ts`）。 | 2.1.327、2.1.337 |
| M6 | `/clear` 发 `conversation_reset`（带 `new_conversation_id`），下一次调用的用量回到起点。之后消息的 `session_id` 换了一个新值，和 `new_conversation_id` 也不同；claude 另写一个会话记录文件。 | 清空后用量设成 null。Dispatcher 看到消息的 `session_id` 变了就报 `session.agent_session_changed`（排在第一条带新 ID 的消息之前），Server 换掉会话的 `agentSessionId`、`transcriptPath`，恢复和提示词都用清空后的对话；时间线从 `conversation_reset` 推出「上下文已清空」。依赖：`conversation_reset` 还带旧 ID，新 ID 从下一条消息起才有；`/compact` 不换 ID（扫过 1602 条会话，只有 `/clear` 换过）。 | Dispatcher `test/agent-session-change.test.ts`（照实测的消息顺序）；Server `test/clear-follows-claude-session.test.ts`、回放「/clear（conversation_reset）把用量设成 null」「/clear 之后同样没有数」；2026-11-13 在 `pnpm stack` 里对着真实 claude 走过两种恢复（`私有归档·2026-11-13-ki93-fix.md`），没有自动的真实 claude 测试 | 2.1.321 |
| M7 | 主回应报出用量后，在回合中问 `getContextUsage({ detail: 'summary' })` 可得到分类估算。分类可能有 SDK 类型未声明的 `id`。MCP 工具逐项有 `isLoaded`，自带的按需工具只有 `system_tools_deferred` 合计。技能正文也可能是合成消息。 | 每个进程只问一次，未加载的说明不计入开工前的用量。压缩后首次请求前的合成消息算在摘要里，两次请求之间的计入收到的消息。 | Dispatcher `test/context-start.test.ts`、会话包 `test/context-makeup.test.ts`，2026-12-26 隔离 stack 的 Sonnet 回合中实测 | 2.1.354 |

### N. MCP 服务、会话的启动选项与输入的 ID（v23）

`session.start` 的启动选项（`kb/plans/coordinator/session-start-options.md`，翻译表在[协议文档](dispatcher-protocol.md)「协议 v23」）建立在这几条上。MCP 服务都是 HTTP 的、在本机、不记连接（不发 `Mcp-Session-Id`）；最早的实测在 `kb/plans/coordinator/spikes/README.md`。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| N1 | `tools: []` 加 `settingSources: []`、`strictMcpConfig: true` 和一段字符串的 `systemPrompt`：init 的工具只有 MCP 服务的那几个，`mcp_servers` 只有列出的那一个；问它项目 CLAUDE.md 里的暗号答不出，项目的 skill 不在 init 的 `skills` 里（Claude Code 自带的 20 个还在）。 | `builtinTools: 'none'`、`loadSettings: false`（`isolated` 的 Router）。hooks、插件、用户级 skill 是否也都不加载只抽查了项目的 skill。 | MCP 检查「isolated」；二进制「工具只有 MCP 服务的两个，服务已连上」 | 2.1.332 / SDK 0.3.283 |
| N2 | `tools: ['Read','Grep','Glob','Bash']`：init 的内置工具正好这四个，加上 MCP 的；CLAUDE.md 和项目的 skill 照常加载。不传 `canUseTool`、`disallowedTools` 加 `AskUserQuestion`、`EnterPlanMode`、`ExitPlanMode`：这三个不在（另外还少两个，见 N11），Edit、Write、Bash 在，用户自己配的 MCP（context7、shadcn）照常连上。 | `builtinTools: 'read_bash'`、`interactive: false`。 | MCP 检查「read-bash」「worker」 | 2.1.332 / SDK 0.3.283 |
| N3 | 服务的 `alwaysLoad: true` 让工具常驻。单个工具在 `tools/list` 中的 `_meta["anthropic/alwaysLoad"]: false` 优先，有 `ToolSearch` 时先只带名字，没有时仍可直接调用。 | 两种 Router 都加 `ToolSearch`，Worker 全开时已有。升级前开的 Router 和 Worker 按原选项恢复，仍可操作 Issue。 | 真实 stack 的 Router 恢复后关闭 Issue，Worker 恢复后新建 Issue。新 Worker 手动压缩后，用 `ToolSearch` 找到 `set_issue_state` 并重开 Issue。工具占用见[会话带着什么](session-context/index.md)。 | 2.1.354 |
| N4 | 启动那一刻 MCP 服务连不上（端口没人听）：claude 不等，约 0.2 秒就打开，init 里这个服务是 `failed`，工具列表里没有它。之后**不保证自己恢复**：一次运行里服务起来后的两个回合它一个请求都没发；另一次在第二个回合中间自己连上了（`mcpServerStatus()` 变成 `connected`），但那个回合模型仍然没有这个工具。没有工具时模型会把「调用了工具」写成文字，甚至编一段结果（「**Tool Call: status_read** Status: Completed …」）。服务起来后调一次 `reconnectMcpServer(名字)`，下一个回合工具就在，调用成功。 | 启动时连没连上，`session.started` 的 `mcpServers` 会说（N10），Server 在送第一条输入之前就看得到。要不要在驱动里每个回合之前查 `mcpServerStatus()`、对 `failed` 的调 `reconnectMcpServer`，交给后面的期决定。 | MCP 检查「late」，两次的输出在 `tmp/2026-12-01-coordinator-backend/evidence/p1/mcp-real/` 和 `mcp-real-earlier-runs/run3-late/`；只记录，不判对错 | 2.1.332 / SDK 0.3.283 |
| N5 | 代理：进程环境和 settings 的 env 里 `HTTP(S)_PROXY` 指向代理、`NO_PROXY` 为空时，claude 把到 `127.0.0.1` 的 MCP 请求也发给代理，服务一个请求都收不到，状态 `failed`。`NO_PROXY` 放上 MCP 服务的主机（两层 env 都放，settings 那层会把进程环境的盖掉）之后直连；模型的请求照旧经代理（代理只看到 `CONNECT api.anthropic.com:443`，Worker 另有用户 MCP 的 `registry.npmjs.org`、`context7.com`）。 | `claudeEnvironment` 的第三个参数（[Claude 安全调用](claude-safety.md)「指定代理」）。 | MCP 检查三个 Claude 场景（代理前面套了只记录去向的中继）；不放 NO_PROXY 时连不上只在 spike 里观察到 | 2.1.332 / SDK 0.3.283 |
| N6 | MCP 配置里 `headers: { Authorization: 'Bearer ${变量名}' }` 字面写，claude 从自己的环境里展开，服务收到的每个请求都带着对的值；SDK 把这份配置放进 claude 的 `--mcp-config` 参数，进程的命令行里只有 `${变量名}`，没有值。 | 凭据的值只在 `env`，不进进程参数。 | MCP 检查（读 Agent 进程组的命令行）；二进制「MCP 服务收到的每个请求都带着对的凭据」 | 2.1.332 / SDK 0.3.283 |
| N7 | 连一个 HTTP MCP 服务时 claude 先发 `server/discover`（协议 2026-07-28），收到 method not found 再走 `initialize` → `notifications/initialized` → `tools/list`；另发一个 `GET` 想开 SSE，收到 405 就算了。 | Server 的 MCP 服务只需处理 `POST`，对 `server/discover` 回 method not found、对 `GET` 回 405。 | MCP 检查（服务记下的方法） | 2.1.332 / SDK 0.3.283 |
| N8 | 交给 SDK 的输入的 `uuid`（协议 v23 的 `inputId`）出现在这些原生消息上：`command_lifecycle` 的 `command_uuid`（`queued`、`started`，回合结束后 `completed`），user 回显的 `uuid`，以及 `user_message_uuid` / `user_message_uuids` 这两个字段——在这个回合的 `system:init`（只有后者）、`system:thinking_tokens`（只有前者；驱动不转发这一种，Server 收不到）、第一条 `assistant` 和 `result` 上；工具结果之后的 `assistant` 不带。回合中途送的输入（模型在等 Bash 的 `sleep`）：先 `queued`，工具结果之后出它的 user 回显，`started`、`completed` 都在这个回合的 `result` 之前，**并进正在跑的回合**，不另开一个；这个回合的 `result.user_message_uuid` 还是开头那条的，`user_message_uuids` 是两条的。空闲时连着送两条（不等第一条的回执）：两个回合，各一个 `result`，各自只带自己的 ID。SDK 的类型说明里「挨得近的几条并成一个回合、`user_message_uuid` 取最后一条」是托管会话那边的宿主做的，这里没有出现。不带 ID 时驱动照旧自己生成，回显带的就是那个。 | Server 从事件里认出一条输入被哪个回合收下、回合处理了哪几条输入（Coordinator 第 3、5 期），不靠 `session.send` 的回执。两个字段在 SDK 的公开类型里（`SDKAssistantMessage`、`SDKResultSuccess`、错误的 result 也有），说明写着 delivery-failure 和 worker 崩掉补出的 result 上没有。 | MCP 检查五个 Claude 场景的每条输入，「worker」的回合中途和不带 ID 的一条，「burst」；二进制「session.send 的 inputId（v23）出现在上报的原生消息上」；输出在 `tmp/2026-12-01-coordinator-backend/evidence/p1/round2/mcp-real/`、`mcp-real-burst/`，两次完整运行一致 | 2.1.332 / SDK 0.3.283 |
| N9 | 一上来就出错的回合（Model 不存在）：进程不退出，照样有 `queued`、`started`、带 `user_message_uuids` 的 `system:init`、**user 回显**、一条合成的 `assistant`，`result` 的 `subtype` 是 `success` 而 `is_error: true`，文字是「There's an issue with the selected model (…). It may not exist or you may not have access to it.」，两者都带 `user_message_uuid(s)`；最后的生命周期是 `cancelled`，不是 `completed`。回执在 14 ms 内由 `queued` 给出。 | 这种回合 Server 不用兜底也认得出是哪条输入；判断回合失败看 `is_error`，不能只看 `subtype`。没试过的出错方式（额度用完、网络断开、进程崩掉）不保证这样，第 3 期的兜底规则按这一条加 SDK 说明里那两种没有字段的 result 定。 | MCP 检查「error-turn」，只记录；`tmp/2026-12-01-coordinator-backend/evidence/p1/round2/mcp-real/error-turn.events.jsonl` | 2.1.332 / SDK 0.3.283 |
| N10 | 不带 `prompt` 启动、MCP 服务带 `alwaysLoad: true` 时，`initializationResult()` 一返回就查 `mcpServerStatus()`，第一次就有确定的结果，不用等：服务在听是 `connected`（这时服务已经收到 `server/discover`、`initialize`、`tools/list` 等 5 个请求），端口没人听是 `failed`。从调 `query()` 到查完约 0.3–0.5 秒，查一次 3–5 毫秒；这之前 claude 一条消息都没发。第一条输入之后，`system/init` 里这个服务的状态和它一样。服务晚 3 秒才起（`late`）时，启动时是 `failed`。用户自己配的、不带 `alwaysLoad` 的服务（`worker` 里的 shadcn、context7）这时还是 `pending`，到第一个回合的 init 才是 `connected`。 | `session.started` 的 `mcpServers`（协议 v23）：Server 在送第一条输入之前就知道它要的服务连上没有（Coordinator 第 3 期），不用退到看第一个回合的 `system/init`。驱动只等这条会话自己的服务离开 `pending`，最多 5 秒；用户自己的服务不等，等它们会让 Worker 每次启动多几秒。实测里会话自己的服务从没 `pending` 过，5 秒只是兜底。 | MCP 检查「status-up」「status-down」（记下了驱动每次查询的时刻和结果），以及「late」「worker」的 `session.started mcpServers`；二进制「session.started 经协议带着 MCP 服务的状态（v23）」；输出在 `tmp/2026-12-01-coordinator-backend/evidence/p1/round5/` | 2.1.332 / SDK 0.3.283 |
| N11 | `interactive: false` 的会话（不传 `canUseTool`，`disallowedTools` 加上面三个），init 的内置工具比默认少 5 个：点名的 `AskUserQuestion`、`EnterPlanMode`、`ExitPlanMode`，**另外还有 `SendToProject`、`SendToProjectContext`**（31 个变成 26 个）；反过来，关掉后多出来的工具一个都没有。**原因是推断，没单独验**：两条会话只差这一个选项，`disallowedTools` 里也只有那三个名字，所以这两个多半是跟着「不传 `canUseTool`」一起没的。SDK 有 `canUseTool` 时才让 claude 把权限请求交回来，没有时 claude 可能把需要有人批准的工具也去掉了。claude 的代码里没找到对应的判断。 | 目前什么都没依赖它。Worker（`interactive: false`）用不到这两个工具；验收标准 3「别的工具都在」的措辞由 spec 改。要留下它们就得换一种关提问的办法，例如照常传 `canUseTool`、只拒绝那三个，没试过。 | 验证者的对照：同一个 Model（`claude-sonnet-5`）、同一个目录，只差 `interactive` 的两条会话，比较各自 init 的 `tools`（`tmp/2026-12-01-coordinator-backend/evidence/p1-verify/extra/extra.txt`，脚本是同目录下 `scripts/p1-verify/extra.ts`）。`mcp-real.ts` 只断言点名的三个不在、Edit、Write、Bash 在，查不出这一处 | 2.1.332 / SDK 0.3.283 |
| N12 | MCP 工具调用的时限：默认 **60 秒**（HTTP 服务另有一个「到第一个响应字节」的单次请求时限，也是 60 秒）。到时工具结果是 `The operation timed out.`（`is_error: true`），claude 断开这次请求的连接、不发 `notifications/cancelled`。服务配置里的 `timeout`（毫秒）或环境变量 `MCP_TOOL_TIMEOUT` 能改，单个服务的优先；设得比 60 秒长时两个时限一起抬高（120000 等 90 秒、200000 等 150 秒都成功，150 秒那次没有转成后台）。客户端自己不重发；超时或拿到拒绝之后，**模型多半用同样的参数再调**（「交上去才算完」的提示词下 2 到 6 次，间隔 2 到 5 秒），每次的 `_meta["claudecode/toolUseId"]` 和 JSON-RPC `id` 都是新的，认不出是重发；拒绝文字写「过一会儿再交」时它还调过 `ScheduleWakeup` 排定时再试。一条回复里并行的两个调用到服务端是串行的。 | `submit_artifact` 最多等 30 秒（`artifactReadMs`），不配超时；同一会话、同一回合、同一路径、内容、标题的重复提交返回原来的 `A<n>`；等一等可能好的拒绝写明「最多再试一次、不要排定时任务」。`artifactReadMs` 不要提到 45 秒以上，超过 60 秒必须同时给 claude 配 `timeout`（要改 Dispatcher）。 | 只观察到（2026-12-08，`私有归档·2026-12-08-rl-att-mcp.md` 第 1、2 节，假的 MCP 服务 `experiments/mcp-wait/`，每种情形 1 到 3 次） | 2.1.337 / SDK 0.3.283 |
| N13 | MCP 工具调用进行中打断：claude 立刻发 `notifications/cancelled`（`reason: "AbortError: remote-cancel"`），**连接不断**，服务之后写的回应照样送得出去，但 Agent 看不到；工具结果是错误，回合以 `error_during_execution` / `aborted_tools` 结束，下一回合模型认为结果未知。 | Server 的 `/mcp` 不处理取消通知（回 202），打断之后 `submit_artifact` 照常读完文件、提交；记的回合是调用到达时取的那个，不是打断之后的下一个。 | 只观察到（同上第 3 节，第 5 秒打断、服务等 30 秒，2 次） | 2.1.337 / SDK 0.3.283 |
| N14 | HTTP MCP 服务掉线（端口没人听）：**一次**连接失败（`ECONNREFUSED: Unable to connect. Is the computer able to access the url?`）只是这次工具出错，状态仍是 `connected`（一回合一次、隔 80 秒两次都这样），服务回来后下一次调用直接成功。**连着两次**失败后 claude 关掉这个连接、在后台重连，之后的调用得到 `MCP server "coordinator" is not connected`，`mcpServerStatus()` 是 `pending`，约 14 秒后 `failed`；之后的回合 `system/init` 里没有这个服务的工具，调用得到 `No such tool available: … Its MCP server 'coordinator' has disconnected …`。服务回来后**不会自己再连**（10 秒后、下一个回合仍是 `failed`）。调 `reconnectMcpServer(名字)`（约 30 毫秒）后是 `connected`，下一个回合工具在、调用成功；在回合中途调（模型正在 Bash 里等），同一个回合里之后的调用也成功。 | MCP 中继（`dispatcher-internals.md`「MCP 中继（v28）」）不让 claude 看到连接失败，所以到不了 `failed`；`reconnectMcpServer` 现在没用上，claude 改了行为再接。s13a 里「停超过约半分钟丢工具」就是 Worker 连调两次加上重连用完的时间（KI-147）。 | 只观察到（2026-12-09，rl-ki147-148，`tmp/2026-12-07-runtime-layering/rl-ki147-148/spike/`：`drop.ts` 经 `SdkDriver`、走代理，`reconnect-single-failure.*`、`reconnect.*`、`midturn.*` 各 1 次） | 2.1.337 / SDK 0.3.283 |
| N15 | MCP 调用被中间的一层**扣着**（端口在听、请求迟迟不回），服务配置的 `timeout` 抬到 600000：扣 89 秒后转发，模型拿到正常结果，整个期间状态 `connected`，claude 没有别的请求（没有 ping）。中间层回 HTTP 200 的 JSON-RPC 错误（`{"error":{"code":-32001,"message":…}}`）：工具结果是 `is_error: true`、内容**正好是 `message` 的原文**（没有码、没有前缀）；连回 4 次状态仍是 `connected`，不算连接失败，服务回来后下一个回合直接成功。 | MCP 中继扣住 Server 不在时的调用，到时限回 JSON-RPC 错误、`message` 写 claude 自己的原文。 | 只观察到（2026-12-09，rl-ki147-148 的 `hold.*`，扣 89 秒 1 次；rl-ki-decide 的 `expire.*`，每次扣 6 秒连回 4 次，`tmp/2026-12-07-runtime-layering/rl-ki-decide/out/`） | 2.1.337 / SDK 0.3.283 |
| N16 | 调用被扣着（还没到服务）时打断：打断 11 毫秒返回，回合以 `error_during_execution` 结束，状态 `connected`；claude **不断开**被扣的请求（同 N13），另发一条 `notifications/cancelled`。中间层若照样转发，被打断的调用还是会到服务、执行。下一个回合正常。 | 中继收到 `notifications/cancelled` 时丢掉还没转出去的那个调用，不转发这条通知。 | 只观察到（2026-12-09，rl-ki-decide 的 `interrupt.*`，扣 8 秒时打断，1 次） | 2.1.337 / SDK 0.3.283 |
| N17 | 未声明 `anthropic/maxResultSizeChars` 的前台 MCP 工具，成功的纯文本结果超过 50,000 字符会落盘。另有默认 25,000 token 的限制，`MAX_MCP_OUTPUT_TOKENS` 只调后者。isolated Router 读 62,104 B 的 plan 时，原生结果是 `<persisted-output>` 和约 2 KiB 预览，末条 Check 234 只在文件里。 | Router 没有内置工具打开该文件。Server 将 Issue 和材料的整条直接返回限制为 16 KiB，超限时送设备快照，路径交 Worker。 | [官方限制](https://code.claude.com/docs/en/mcp#mcp-output-limits-and-warnings)，2026-12-13 issue-access I1 与独立回合观察到预览，未实测临界点。 | Sonnet 5.5，isolated Router |
| N18 | 传了 HTTP 或 stdio 的 `options.mcpServers` 时，第一回合会等**全部** MCP 服务连上，包括用户设置和插件里的，上限 `MCP_TIMEOUT`（30 秒）；不传时不等。`CLAUDE_CODE_MCP_STARTUP_WAIT_MS` 改这个上限（2.1.274 起），`0` 是不等。用户设置里有一个慢 3 秒的服务时，从送出输入到第一个请求：缺省约 3 秒，设 `0` 约 0.1–0.3 秒；用户在设置的 `env` 或进程环境里设 2000，就等 2 秒。没连上的服务连上之后，工具能用 ToolSearch 搜到、能调用；接入时只在对话末尾追加 `deferred_tools_delta` 和 `mcp_instructions_delta` 两个附件，不动前面的内容，提示缓存照常命中（真实的 Worker 会话里读 29,415、新写 2,999）。接入之前搜它，claude 答「还在连接，稍后再搜」；接入之后再搜，答「已经可用，直接调用」。会话里的命令继承这个变量：在会话里另起的 `claude -p` 也不等。 | 带 `coordinator` 服务的会话由驱动放缺省值 `0`，用户设过就用用户的；自己的服务是否连上，驱动在报 `started` 之前单独查（N10）。没有 MCP 服务的会话不设，沿用 claude 自己的规则。 | `scripts/start-bench.ts`；规则见 Agent SDK 文档 [Connection timing](https://code.claude.com/docs/en/agent-sdk/mcp#connection-timing) | 2.1.354 |
| N19 | Bash 工具用哪个 shell：`CLAUDE_CODE_SHELL` 可执行、路径里有 `zsh` 或 `bash` 时用它。否则看 `$SHELL`，是能执行的 zsh 或 bash 就用；不是就依次在 `PATH`、`/bin`、`/usr/bin`、`/usr/local/bin`、`/opt/homebrew/bin` 找 zsh，再找 bash（`$SHELL` 含 `bash` 时先找 bash）。设的值不能用时不报错，日志写 `is not a valid bash/zsh path, falling back to detection`，按后面的规则选。用户设置 `env` 里的值优先于进程环境。shell 以普通参数启动（`-c`、`-l` 等），原样收到。hook 和 stdio MCP 服务不经它。命令里 `$SHELL` 就是这个值。另外：到时限的命令会转到后台继续跑，设了 `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` 才在时限结束（退出码 143）。 | Dispatcher 在 `Interactive` 的 launchd 任务里时，驱动把它指到自己的壳文件，命令降一档优先级（`kb/docs/dispatcher-internals.md`「进程的优先级」）。会话里 `$SHELL` 因此是 `<state_dir>/shells/bin/zsh`，用法和原来的 shell 相同。变了多半是退回自动检测：命令照常，只是不再让路。 | `scripts/shell-probe.ts` | 2.1.354 |
| N20 | Bash 工具的 `PATH` 来自 claude 启动时做的 shell 快照：快照先读用户的 rc 文件，最后一行 `export PATH=` 写回 claude 进程自己的 `PATH`，所以 rc 文件改不了顺序，启动时放在最前面的目录仍在 `/usr/bin` 之前。快照没有保留 rc 文件里其他 export 的变量。命令靠继承 claude 的进程环境拿到它们，见[会话里的终端变量](dispatcher-internals.md#会话里的终端变量)。claude 只在它前面再加自己的 `rm-guard/<hash>`（`rm` 的守卫）。命令里再开登录 shell（`zsh -lc`）时，macOS 的 `path_helper` 会重排，不再保证。 | 会话里的 `pkill`、`killall` 因此是 Dispatcher 的守卫脚本（`kb/docs/dispatcher-internals.md`「会话里按名字结束进程的守卫」）。变了就等于没有守卫，写错的 `pkill` 又会停掉别人的进程，而且没有任何报错。 | `scripts/shell-probe.ts` | 2.1.354 |
| N21 | 写 MCP 对象或数组里的长中文时，模型有时逐字写成 Unicode 转义，写参数约慢一倍。 | 长文字用顶层参数，`open_worker` 的 Task 标题和正文分开给。 | [派工实测](../plans/2026-12-26-slow-hand-out/index.md)中，live 嵌套 255/458、顶层 0/705。隔离试验 Opus 嵌套 4/10、顶层 0/16，Sonnet 嵌套 6/8、顶层 0/18。 | CLI 2.1.354，Opus 5.6、Sonnet 5.6 |

Codex（0.172.0）这一侧：app-server 起进程时多给的 `-c mcp_servers.<名>.url=…`、`bearer_token_env_var=…` 就够用；停掉会话、恢复同一个 thread（新起的 app-server 带着同样的参数）之后工具照常可用；它不发 `GET` 和 `server/discover`。新建 thread 时作为 `developerInstructions` 给的 `systemAppend` 恢复之后还在（恢复时驱动不再传它）：里面放两个暗号，恢复前只问第一个；第二个在被问到之前不出现在会话的任何事件里，恢复后问它也答得出，所以靠的是保留下来的指令，不是对话历史。输入没有地方带 ID。见 `kb/docs/dispatcher-internals.md`「会话的启动选项（v23）」。

Codex（0.174.0）对 MCP 工具调用的时限默认 **300 秒**（`mcp_servers.<名>.tool_timeout_sec` 可改），到时发 `notifications/cancelled` 并断开连接；打断时同样发取消并断开，这次 `mcpToolCall` 只有 `item/started`、没有 `item/completed`（时间线上会不会一直显示进行中没查）。来源同 N12。

### P. Claude 认证来源（v25）

2026-12-04 的隔离探针使用 Claude Code 2.1.333 和 Agent SDK 0.3.283。flag settings 的空值覆盖下层的 API Key、自定义 Bearer、OAuth token、Base URL 和自定义认证头。下层 `apiKeyHelper` 还要用空字符串单独覆盖。文件 helper 在普通会话和 `settingSources: []` 的 Reporter 均可为模拟上游请求提供合成 Key。

helper 生效时，`system/init.apiKeySource` 和 `accountInfo()` 都报告 `apiKeyHelper`。`none` 也出现在未登录、合成 OAuth token 和外部 Bearer 的 `system/init`。`accountInfo.tokenSource` 能区分后两种来源。用合成无效 Key 探测账号时也会报告所选来源，期间没有 Messages 请求。单独通过代理请求 Anthropic 得到了 401 `authentication_error`。余额不足回合的 `billing_error` 来自替身响应，真实余额不足仍待走查。

2026-12-05 的隔离走查完成了真实 OAuth 和有效 Key 的回合。含有合成 shell 与仓库 Key 的订阅会话走 OAuth，`apiKeySource` 为 `none`。未登录订阅的 Dispatcher 用真实 Key 完成 API 主会话及 Reporter，`apiKeySource` 为 `apiKeyHelper`。API 会话中的 `env`、`printenv` 未看到 Key。见 [一期走查结果](../plans/2026-11-27-claude-api-key/providers-and-api-key.md#走查结果2026-12-05)。

### Q. Codex 的提问（2026-12-14，codex-cli 0.177.4，gpt-6.1-sol，plan mode）

本文其余都是 Claude，这一组是 Codex 的，为「提问不因后续输入作废、新增取消提问」（`kb/plans/2026-12-14-released-questions/`）补测的。经 Dispatcher 的 `CodexDriver` 起真实 Codex，隔离的 `CODEX_HOME`（只链接 `auth.json`），一次性仓库。每项至少 2 次，原始记录（JSON-RPC 往来、驱动事件、Codex 自己的会话记录）在 `tmp/2026-12-14-released-questions/p0/out/`，脚本 `p0/exp-codex.ts`。

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| Q1 | **提问走哪条路取决于配置。**隔离的 `CODEX_HOME` 里没有用户的 `config.toml` 时，plan mode 里模型调用的是异步的提问：没有 `item/tool/requestUserInput` 请求，只有一条 `agentMessage`（`delivery: "async"`，带 `questions: [{title, options}]`），回合紧接着自己结束，模型说「请选 Python 或 JavaScript」。用户真实的 `~/.codex/config.toml` 有 `developer_instructions`（要求用同步的 `request_user_input`、不要用 `request_user_input_async`）和 `[features] default_mode_request_user_input = true`，带上这两项后才是阻塞的 `item/tool/requestUserInput`（`isBlocking: true`，`autoResolutionMs: null`）。模型是在一个 `exec` 脚本里 `await tools.message_user__request_user_input(…)`。 | 提问卡片只对阻塞的请求有意义。**同样的 Dispatcher、没有这两项配置的机器上，Codex 的提问会变成一条普通的 `agentMessage`**，Vibench 现在不把它当提问。这次的 P0 实验补上这两项配置，才测得到阻塞请求。 | 只观察到（`out/codex-noconfig-async-run1.rpc.jsonl`，1 次无配置；其余 13 次带配置都是阻塞请求） | 0.177.4 |
| Q2 | **进程还在时回一个 JSON-RPC 错误**（`{id, error: {code: -32000, message: <中性取消说明>}}`，驱动的 `answer(id, {$error})` 就是这样发的）：app-server 收下，发 `serverRequest/resolved`，回合**不中断**；排在后面的消息（`turn/steer`，提问挂着时收到回执，约 0 秒）在 `resolved` 之后立刻开始处理（`userMessage` 在 `resolved` 后 0.0 秒），模型照做并回答（4 次：2 次排了消息、2 次没排）。**模型看不到错误文字**：Codex 会话记录里那次 `exec` 调用的结果只是 `Script running with cell ID 2`（脚本还挂着），取消说明的文字（`cancelled this question`）在记录里出现 0 次。模型的反应：排了无关消息时只回答那条消息，不提取消；没排消息时（2 次）模型在同一回合里用文字把问题重新问一遍（`Please choose a language…`），回合以 `completed` 结束。之后的新消息正常。 | 取消提问的 Codex 路径：报错回复不打断回合，是干净的。因为模型看不到说明文字，**说明写什么对 Codex 没有影响**，也不会让它停下；没有排着的消息时它会自己用文字重新问，Issue 随后是回合结束。 | 只观察到（`r-err` ×2、`r-err-nq` ×2） | 0.177.4 |
| Q3 | **进程还在时回空回答**：每题一个空列表（`{answers: {<id>: {answers: []}}}`，驱动接受）、整个 `answers` 为空对象（`{answers: {}}`，驱动的 `answersComplete` 拒绝，绕过驱动直接写才到 app-server）：app-server 都收下，`serverRequest/resolved`，回合不中断，排着的消息随后处理，模型的反应同 Q2（不提取消、不重新问，只回答那条消息；各 2 次）。会话记录里同样只有 `Script running with cell ID 2`，模型没有得到「用户回答了空」之类的信息。 | 空回答也是干净的，但它在 `isOther` 之类的题上语义不明，对用户也不真实（卡片显示「已回答」而不是「已取消」），不推荐。 | 只观察到（`r-list` ×2、`r-empty` ×2） | 0.177.4 |
| Q4 | **先打断再发消息**（`turn/interrupt` 后 `turn/start`）：app-server 先 `serverRequest/resolved`，请求被撤回（驱动报 `request_cancelled: withdrawn`），当前回合 `turn/completed` 状态 `interrupted`，新消息开新回合并照做（2 次）。这是 `server-api.md` 里「写了整体想法时先打断再发消息」同一条路。会话记录里那次调用的结果是 `aborted by user after 0.1s`，后面跟一条 developer 消息 `<turn_aborted> The previous turn was interrupted on purpose…`。 | 干净，但回合被打断：Agent 正在做的事（别的工具调用）一起被打断，对只想取消提问的用户是副作用。 | 只观察到（`r-int` ×2） | 0.177.4 |
| Q5 | **释放（`stop()`，app-server 退出，请求以 `session_ended` 撤回）后用 `thread/resume` 恢复**：不带消息恢复时没有回合、没有输出；Codex 自己的记录里那次调用的结果是 `aborted by user after 0.1s`，加一条 developer 消息 `<turn_aborted> The previous turn was interrupted on purpose. Any running unified exec processes may still be running…`。恢复后先发一条无关的消息（问 `add.js` 导出几个函数）：回合正常，答「1」，**不提那个悬空的提问**（2 次）。 | 释放后的 Codex 会话「看到」的是自己被用户打断了，不会因为悬空的提问卡住。 | 只观察到（`c1` ×2） | 0.177.4 |
| Q6 | **补答照做**：恢复后（先发了一条无关的消息，2 次；没发，1 次）把回答按现在 detached 的格式（`CODEX_DETACHED_ANSWER_INTRO` 加 `Questions asked:`、各题的回答）作为消息发出：模型按答案继续（回「已选择 JavaScript」之类），没有再问同一个问题；1 次（`c1` run 1）接着问了另一个新问题（输出 Hello world 还是带名字），这是 plan mode 下的正常追问。 | 提问不因后续消息作废：释放后发了别的消息，之后补答对 Codex 也照做。 | 只观察到（`c1` ×2、`c1b` ×1，3/3 照做） | 0.177.4 |

对 Codex 的取消方式的结论（P1 用）：**进程还在时用 JSON-RPC 错误回复**，`native` 就是 `{ $error: { code: -32000, message } }` 这个形状（驱动的 `answer` 已经接受 `$error`，`rpc.respond` 把它写成 `{id, error}`）。不要用空回答（卡片语义不对），不要先打断（会打断 Agent 手上的事）。因为模型看不到错误文字（Q2），`composeReply` 对 Codex 写什么都只是给界面和日志看的，不需要为 Codex 另写措辞，复用 Claude 那句即可。非阻塞的提问（`isBlocking: false`，Q1 里没有测到）这次没测。

### T. 写测试时要知道的

| # | 行为 | 我们依赖它做什么 | 依据 | 版本 |
|---|---|---|---|---|
| T1 | 让 claude 用 Bash 运行 `sleep 20; echo done`，命令会真的运行 20 秒。 | 需要"工具正在运行"的测试（e2e 补充 2）用它。 | e2e 补充 2（断言调用开始 2 秒后仍在运行） | 2.1.283 |
| T2 | 以长 `sleep` 开头的命令会在执行前被拒绝："Blocked: standalone sleep 30 … use Monitor"。`sleep 30`、`sleep 30; echo done` 被拒，`sleep 10; echo ok`、`sleep 8` 能运行，界限在 20 到 30 秒之间。 | 测试不要用 `sleep 30`，否则打断时没有工具在运行。 | 只观察到（收尾总结） | 2.1.283 |
| T3 | 用户的 hook 在每个回合照常触发（例如通知），它们的消息以 `subtype` 为 `hook_…` 的 `system` 消息出现在输出里。 | 跑真实 claude 的检查会触发用户的通知；二进制检查用 hook 消息判断用户设置生效。 | 二进制「用户自己的设置生效（插件、SessionStart hook）」 | 2.1.283 |
| T4 | 用一个空目录作 `CLAUDE_CONFIG_DIR`，claude 就处于未登录状态。 | 测试用它模拟未登录（A6）。 | 驱动「未登录时 claude 不退出」；e2e S12 | 2.1.283 |
| T5 | 没有指定模型时，环境变量 `ANTHROPIC_MODEL` 决定 claude 用哪个模型。 | 仅用于未指定模型的旧快照回退；新会话由 Issue / 执行 API 显式指定，e2e 核对快照和原生模型。 | 环境回退只观察到；显式选择由双 Agent 联调检查 | 2.1.283（环境回退） |

## 2. 升级 Claude Code 之后

**怎么知道升级了**：`claude --version`；或者看 Web 项目页上的"claude 2.1.283"（Dispatcher 在 `hello` 里报告的版本）。Claude Code 默认会自动更新，版本可能在没有人决定的情况下变掉，和上面"版本"一列对不上就该跑一遍。

**两样东西会分开变化**：用户 `PATH` 里的 claude，和 `apps/dispatcher` 依赖的 Agent SDK（K2）。Dispatcher 和下面的测试都用 `PATH` 里的 claude 配仓库里的 SDK。升级其中任何一样，都跑下面三组。

**前提**：本机 `PATH` 里的 claude 已经登录；`mise install` 装好了 Node 和 Bun；根目录运行过 `pnpm install`（没装时 `pnpm e2e` 报 `vitest: command not found`）。

按顺序运行，路径相对于仓库根目录：

| 顺序 | 目录 | 命令 | 覆盖的条目 | 用时 |
|---|---|---|---|---|
| 1 | `apps/dispatcher` | `VIBENCH_REAL_CLAUDE=1 pnpm test test/sdk-driver.real.test.ts` | A1、A6、A7、C1、C4、D1、D2、D4、D5、D6、D8、E1、E2、E5、E6、E7、E8、E10、E11、E13、E14、E15、E18、F1、F5、G1、G2、H1、J1、K3、T4 | 约 9 分钟 |
| 2 | `apps/dispatcher` | `pnpm build && mise exec -- bun run scripts/e2e-real.ts` | A1、A5、A8、A9、A10、B1、B3、C1、E1、E2、E5、E6、E8、F1、G1、J1、N1、N6、N8、T3 | 约 2.5 分钟 |
| 3 | `apps/e2e` | `pnpm e2e` | A4、A6、B1、B4、C1、C2、C4、E2、E5、E10、E14、E15、E18、F1、F3、G5、H1、H2、H3、T1、T4 | 约 5 分钟 |
| 4 | `apps/dispatcher` | `mise exec -- bun run scripts/claude-runtime-probe.ts` | A11–A16 | 约 30 秒，不出网、不调用模型。用户设置里 `syncClaudeAiSkills` 是 `false` 时 `ai-skills-on` 必然失败（用户的 `false` 优先） |
| 5 | `apps/dispatcher` | `mise exec -- bun scripts/mcp-real.ts` | N1–N9（N4、N9 只记录）；也跑 codex | 约 90 秒 |
| 6 | `apps/dispatcher` | `mise exec -- bun run scripts/start-bench.ts`，再加 `--inspect` 跑一次 | N18；A19 只看模型数是否一致 | 约 1 分钟，不调用模型；单独跑，它量时间 |
| 7 | `apps/dispatcher` | `mise exec -- bun run scripts/shell-probe.ts` | N19、N20 | 不到 1 分钟，不出网、不调用模型 |

先跑驱动测试：它和 claude 之间只隔着 Dispatcher 的驱动，出了问题最容易定位；后两组在它之上再加编译出的二进制、真实的 Server。

**长挂起（E12）不在这三组里**，用时等于挂起的时长：`apps/dispatcher` 里 `pnpm build && mise exec -- bun run scripts/long-hold.ts --minutes 60`，结论看输出目录（默认 `tmp/long-hold/<时间>/`）里 `summary.json` 的 `verdict`，`timeline.log` 是带时间的记录。平时升级 Claude Code 不用跑。升级 Agent SDK 时（权限回调由它转交）跑一次 60 分钟；三组测试里提问、plan 的用例出了问题，或者实际使用中出现"回答了但 claude 没反应"时，再跑 `--minutes 240`。运行期间脚本用 `caffeinate -i` 防止睡眠，测的是机器不睡眠时的情况。

- **额度**：用本机 claude 登录的账号，默认模型 claude-sonnet-5（`VIBENCH_REAL_MODEL`、`VIBENCH_E2E_MODEL` 可以换）。三组合计大约六十个很短的回合。
- **副作用**：claude 加载你自己的设置，hook 会照常触发（例如通知）。所有 claude 都在系统临时目录里新建的 git 仓库里运行，不碰这个仓库；会话记录结束时移到各自的日志目录。命令的细节、日志的位置、清理方式见 `kb/docs/dispatcher-internals.md`「真实 claude 的检查」和 `apps/e2e/AGENTS.md`。

**读结果**：

- 三组都通过：表里列出的条目在新版本上仍然成立，把它们的"版本"改成新版本号。
- 有失败：对照上表找到对应的条目，按第 4 节处理。这些测试依赖模型照提示词行事（例如按要求调用 `AskUserQuestion`），先单独重跑失败的那个用例，排除模型偶尔没照做。
- 第 3 节的条目这三组命令确认不了，"版本"保持原样，表示在新版本上没有重新确认。要不要手工确认，看第 3 节写的"变了会怎样"。

## 3. 没有测试守着的行为

下面这些条目的依据是"只观察到"或"SDK 说明"，升级之后最可能悄悄变掉而没人发现。`experiments/` 里技术验证的脚本不能用来复查：除了 `bun-compile/minimal.ts`，它们都没有传 `pathToClaudeCodeExecutable`，运行的是 `experiments` 锁定的 SDK 自带的 claude（2.1.283），不是 `PATH` 里升级后的那个（K1，`experiments/AGENTS.md` 开头也写了）。要守住某一条，把它加进驱动测试或 e2e。

**M3 会建在上面，动工前应当先补测试的：**

- J2 side 会话没有 MCP 工具：Side Agent 只读的一层保证，M3 之前应当在驱动测试里断言 init 的工具列表里没有 `mcp__` 开头的工具。

E13、E14、E15（回答提问时 claude 收到的全文）在 2026-09-29 做提问卡片时补进驱动测试和 e2e。这三条断言的是 Claude Code 自己生成的文字，它改了措辞测试就会失败：Server 发出的内容不用跟着改，把测试和本文里的原文换成新的即可；如果它不再接受这样的 `answers`，才需要改 `apps/server/src/agents/claude/questions.ts` 和 `@vibench/prompts` 的 `answerText`。

E7、E10、E11、D1、D4 已经在 2026-09-29 补进驱动测试，E12 由长挂起检查实测了 1 小时和 4 小时（`私有归档·2026-09-29-m2-pretests.md`）。其中两处仍然只是观察：D1 里"claude 自己决定放到后台"（测试是让它放后台）；E10 里"改的是同一个文件、plan 反映了批注"（8 次都是，但只记录不断言）。2026-09-30 做 Plan 审阅时，E10 的驳回理由全文、H1 的路径规则补上了断言，E18 由新的驱动用例和 e2e S5 守着。

**变了会让现有代码出错或误判的：**

- C3 打断运行中工具时的消息顺序：出错的工具结果要是晚于 `result` 到达，时间线会显示"出错"而不是"未完成"（C2 的测试会发现这种情况）。
- A2 hook 消息排在第一条 init 前面、init 每回合一次：Dispatcher 的暂存和 Server 的判断建立在它上面。
- G4 SDK 停止 claude 前的宽限时间：变长了，`session.stop` 答复变慢，Dispatcher 正常退出的总耗时可能超过 launchd 给的 20 秒。
- A3 初始化约 2.5 秒：变长到接近 30 秒，Server 会把启动当作超时失败。
- D7、L2 空回合的形状：字段变了，恢复后会多出一次空的交回，Router 以为 Worker 停了。升级后走 `verification-steps.md` 的 C2d。
- D3 `background_tasks_changed` 的语义、`ambient`：只有 SDK 说明，没有见过 `ambient` 的任务。
- B2、G6 事件流里没有用户消息、没有被结束的工具的结果：变了多半只是 Server 多收到一些它会忽略的消息。
- K8 `getSettings()` 没有类型声明：升级后没了或换了形状，标题菜单会一直写「effort 未知」，别的不受影响。升级 SDK 或 Claude Code 后开一个没写 effort 的 Coordinator 看一眼。
- K5、K6 SDK 的启动方式和中止回调：Dispatcher 都有自己的兜底，变了影响很小。
- E20 plan mode 写文件交给权限回调、`allow` 带原输入就执行：变了（例如不再交给回调而是直接拒绝），用户在规划会话里就没法放行写操作，卡片也不会出现；拒绝的原句变了只是和终端不再一致。升级后在 plan mode 的会话里让它写一个项目里的文件，点「允许」看文件写没写出来，点「拒绝」看工具结果的全文。
- E19 plan mode 读工作目录之外的文件不请求许可：变了，以 plan mode 启动带附件的 Issue 时，规划会话读附件会多出一张许可卡片；到时在 `sdk-driver.ts` 的 options 里加 `additionalDirectories: [附件目录]`。
- A18 设计 skill 的页面格式、外壳和白名单：变了，查看器补的外壳和发布后的不再一样，或者设计稿用了查看器不放行的资源。升级后在 Claude Code 里读一次 `artifact-design` 的正文（它只能由模型加载，让会话用 Skill 工具读），再在二进制里找 `viewport-fit=cover` 附近的 meta 和样式常量（`strings -n 20 <claude 二进制> | grep -n 'viewport-fit=cover'`），对照 `packages/connection/src/artifact-page.ts`；有变化就改那里的常量和钉住原文的测试，C 期之后沙箱站点的 CSP 由它生成，跟着变。
- B4 里那条 `isMeta` 的 `[Image: source: …]` 条目：变成普通用户消息的话，e2e 读出的「claude 收到的用户消息」会多一条，核对输出要重新看一遍；Server 不读会话记录，不受影响。
- E21–E23、Q1–Q6 取消提问和补答（`kb/plans/2026-12-14-released-questions/`）：claude 收到取消说明后不停下、不乱做，Codex 收到 JSON-RPC 错误后不中断回合；变了的话，进程在时取消会让 Agent 卡住或打断回合。升级后用 `tmp/2026-12-14-released-questions/p0/` 的 `exp-claude.ts`、`exp-codex.ts` 重跑（Codex 要带 Q1 里的两项配置）。Q1 里「没有那两项配置时提问变成 `agentMessage`」是机器配置带来的差别，Vibench 没有处理。
- F7 回执之后、回合结束之前进程被杀：回合中途只有回执的那句恢复后看不到，开启回合的那句（有回显）在历史里，送「接着做」之后会接着做。Coordinator 按回显分这两种（D277）。变了会误判：回显过的也丢了，Router 就不知道 Worker 没在做那件事；恢复时开始处理排着的输入，Router 会照「多半看不到」去重发，Worker 做两遍。守着它的是会话包的 `src/cli/sessions-real.ts`「杀 Dispatcher」「正常重启 Dispatcher」两个场景（D277 加的断言），升级后跑一次。

**变了也不会让 Vibench 出错的**（没有依赖它，或者已经按不依赖它的方式在用，例如总是传回调、总是带 `updatedPermissions`、多选题的答案不发数组）：B5、E3、E4、E9、E16、E17、F4、F6、G3、G7、K1、K2、K4、K7、T2、T5。F6（Dispatcher 被强制结束后 claude 等工具跑完才退出）要是变成立即退出，Dispatcher 重启时只是没有进程可清理。G7 要是变成后台命令留在 claude 的进程组里，清理和设备页只会多收到、多列出它们。E16 里那套检查要是开始对 SDK 的回答执行，Server 发出的内容仍然能通过：答案都是字符串，长度在它的上限之内，原有字段原样带回。

E17 里终端的第一条消息要是换了措辞，Vibench 发出的仍是现在这段，与终端不再一致，但不会出错；要跟上时改 `@vibench/prompts` 的执行提示词默认值（`defaults/execute.ts`、`blocks/execution.ts`）、它的测试数据 `packages/prompts/test/fixtures/clear-context-first-message.json`（取自新版本的一次实验）和 Server 的逐字快照；驱动测试和 e2e 引用这个包，不用另改。SDK 哪天有了清空上下文的办法，也可以改用它。

**会话的 context 占用依赖的（M1–M6）：** 只在 2026-10-26 实测过一次，没有对着真实 claude 的测试。Server 用实测的原始消息写了回放测试（`apps/server/test/context-usage.test.ts`，消息在 `apps/server/test/fixtures/context-usage/`），但回放测试发现不了 Claude Code 改了输出。复查时拿到新版本的原始消息，可以照 `tmp/2026-10-26-session-context-usage/ctx-server/extract-fixtures.py` 换掉示例消息再跑这个文件。M1、M2 变了，会话列表的 ctx 就和终端对不上；M4 变了，窗口可能找不到，ctx 不显示；M5 里 `post_tokens` 要是改成包含系统提示词，压缩后也可以直接用它显示。升级 Claude Code 后可以这样复查：用 SDK 跑两个回合（第二个回合读一个大文件），再跑一次 `/compact`、一次 `/clear`；每个回合后记下主循环 assistant 的用量、`result.modelUsage` 和 `getContextUsage()`；再用交互式 claude `--resume` 同一个会话，把 statusline 换成一个把输入 JSON 存下来的脚本，对照 `used_percentage` 和 `/context`。脚本和第一次的输出在 `tmp/2026-10-26-session-context-usage/probe/`（`claude-probe.ts`、`tui-claude.sh`、`statusline-dump.sh`），tmp 被清掉时照 context 探测的总结重写。

**设计依赖、但从来没有确认过的：**

- 机器睡眠之后，等待中的请求、claude 进程和 Dispatcher 的连接会怎样。E12 的实测全程没有睡眠；2026-09-30 在 dev 组里观察到一次睡眠约 4 小时后回答仍然正常，没有测试守着。见 `kb/known-issues.md`"技术验证：机器睡眠后，等待回答的会话只观察到一次正常，没有测试守着"。
- Side Agent 生成卡片补充内容的耗时。见 `kb/known-issues.md`"技术验证：Side Agent 生成卡片补充内容的耗时，未测量"。
- 执行 plan 的会话中断后以最大权限恢复（PRD 5.2、协议文档"plan mode"）：Server 发出的 `planMode` 由 Server 的测试守着，claude 恢复后的权限模式没有对着真实的 claude 试过。规划会话以 plan mode 恢复已经确认：F5 的驱动测试和 e2e S16 断言恢复后这条消息的权限模式是 `plan`、代码没有被改。
- 额度用尽已有真实样本和回放测试，见 L1–L3；仍需等待自然撞额度核对实际自动继续。网络中断等其他错误形状仍未完整实测。

这些条目在 `kb/known-issues.md` 里有一条总的登记。

## 4. 发现行为变了怎么办

1. **确认是 claude 变了**：单独重跑失败的用例（`pnpm test -t "<用例名>"`、`pnpm e2e -t "<场景名>"`），看日志和 claude 的会话记录，排除模型偶尔没照提示词做。
2. **先改测试**：让测试断言新的现象，在新版本上通过。如果变的是第 3 节里没有测试的条目，先补一个测试把它守住。
3. **再改本文**：改那一行的行为、依据和版本。条目从"只观察到"变成有测试时，从第 3 节移走，并更新 `kb/known-issues.md` 里那一条。
4. **同步其他文档里的同一件事**：
   - 协议文档 `kb/docs/dispatcher-protocol.md`：每组开头列了对应的节。要改协议定义时按 AGENTS.md 的顺序：示例消息和测试 → zod 定义 → `pnpm gen:schema`。两个取自真实输出的示例消息（`event.session.message.background-tasks.json`、`event.session.message.result-error.json`）要换成新版本的原文。
   - `apps/dispatcher/AGENTS.md`"容易踩的坑"、`kb/docs/dispatcher-internals.md`「Claude 驱动（Agent SDK）」、`kb/docs/server-api.md`、`apps/e2e/AGENTS.md`、`kb/docs/e2e-scenarios.md`、`kb/docs/stack.md` 里说到同一件事的地方。
5. **最后改代码**：Server 或 Dispatcher 按新行为调整，先写能复现的测试。变化影响 PRD 的设计时（例如 plan 审阅、判断会话停下来），先告诉用户。

claude 自己更新了而 SDK 没动时，出了问题可以先把 SDK 升到与新 claude 对应的版本（K2）再判断。这是推测，还没有在两者版本不一致时出过问题。

## 相关文件

- `apps/dispatcher/test/sdk-driver.real.test.ts`：驱动连真实 claude 的测试
- `apps/dispatcher/scripts/e2e-real.ts`：编译出的二进制连真实 claude 的检查
- `apps/dispatcher/scripts/claude-runtime-probe.ts`：Claude 运行方式的探针（A11–A16），看 claude 收到的请求，不调用模型
- `apps/e2e/test/m1.e2e.test.ts`：真实的 Server、Dispatcher 和 claude 一起跑的场景；`apps/e2e/src/transcript.ts` 读 claude 的会话记录
- `apps/dispatcher/src/agents/claude/sdk-driver.ts`：唯一引用 Agent SDK 的模块，上面 A、F、J、K 各条在代码里的落点
- `apps/dispatcher/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`：SDK 的类型定义和注释
- `packages/protocol/fixtures/valid/event.session.message.background-tasks.json`、`event.session.message.result-error.json`：取自 2.1.283 真实输出的示例消息
- `kb/docs/dispatcher-protocol.md`：协议里关于 claude 行为的规定
- `kb/notes/2026-09-28-tech-verification.md`：技术验证（T1–T6）
- `kb/plans/2026-09-28-mvp-prd.md`：第 5.2 节会话运行，第 10 节技术验证的结论

## 2026-10-09 P1 复验（CLI 2.1.288 / SDK 0.3.283）

- 新建 query 使用异步输入流与指定 sessionId，可在没有 prompt 时完成 initializationResult；SessionStart hook 消息可能早于初始化回执，Driver 缓冲后再转发。
- 开启 replay-user-messages 后，输入自带 UUID 的 user 回显可用于受理确认，早于回合结果。不要用初始化成功推断首条输入送达。
- 从未接受过输入的新会话关闭后没有持久化记录；resume 报 No conversation found，不创建替代会话。
- 无 prompt 恢复除了 hook 通知，还可能出现 system/commands_changed；这不是新回合，仍不会有 init、assistant 或 result。
- 停止正在执行 Bash 工具的会话，stop 返回时工具进程已退出。上述边界由 apps/dispatcher/test/open-send.real.test.ts、agent-contract.test.ts 与 sdk-driver.real.test.ts 守住。

## 命令行的版本与更新（2026-12-22，三家）

模型页面的版本检查和更新（协议 v47）依赖这些。在开发机上实测：最新版本直接向真实的发布地址问；更新用临时目录里的三份命令行副本，沙箱不许写别处，本机装着的没有动。都只观察到，没有测试守着：自动化测试用替身命令行。脚本和原始输出在 `tmp/2026-12-22-model-refresh/update/`（不进仓库）。

**只查最新版本，不安装。** 三家都没有这样的子命令，但安装脚本先问的那个地址可以单独问：

| Agent | 地址 | 答复 |
|---|---|---|
| Claude Code | `https://downloads.claude.ai/claude-code-releases/latest`，或 `/stable` | 只有版本号。用哪个频道看用户设置的 `autoUpdatesChannel`，默认 `latest`。`claude doctor` 不打印最新版本。 |
| Codex | `https://releases.openai.com/codex/channels/latest` | GitHub release 的 JSON，约 58 KB，`tag_name` 是 `rust-v<版本>`。`codex doctor --json` 走 GitHub 的匿名接口，实测被限流（403）。 |
| Antigravity | `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/darwin_arm64.json`，Intel 是 `darwin_amd64` | JSON，取 `version`。 |

这些地址都没有文档，随时可能变。变了只会查不到最新版本，更新照样能运行。Homebrew 和 npm 装的不问，版本由包管理器决定。应用自带的也不问，见下面「ChatGPT 应用自带的 codex」。

**各家的 `update`，更新前先开着一个进程：**

| Agent | 版本 | 用时 | 做了什么 | 更新前就开着的进程 |
|---|---|---|---|---|
| Claude Code | 2.1.347 → 2.1.354 | 17.6 秒 | 新版本放在旧版本旁边，换掉符号链接。装着五个版本时没有清掉哪个 | 照常应答 |
| Codex | 0.178.0 → 0.179.0 | 49.9 秒 | 以 `CODEX_NON_INTERACTIVE=1` 重跑官方安装脚本。没在用的旧版本会清掉 | `app-server` 照常应答 |
| Antigravity | 1.6.0 → 1.6.1 | 20.2 秒 | 原地换掉单个二进制，旧的改名为 `agy.<n>.old` | `agy acp` 照常应答 |

- **关掉自动更新不影响手动更新**：`DISABLE_AUTOUPDATER=1` 时 `claude update` 照常更新，`AGY_CLI_DISABLE_AUTO_UPDATE=true` 时 `agy update` 也是。能挡住 `claude update` 的是 `DISABLE_UPDATES`（官方文档的说法，没试）。
- 已经是最新时，claude 和 agy 都以 0 退出并说明。
- codex 的安装目录不在 PATH 上时，安装脚本会往 shell 配置文件里写一段 PATH。所以 Dispatcher 运行更新时把这个目录加进 PATH。
- **没试过**：Homebrew 和 npm 装的命令行运行 `update`，codex 重启它自己的后台服务时的影响，对本机真正在用的命令行更新一次。
- **Claude Code 的官方安装从 2.1.354 起是一个应用包**：`~/.local/bin/claude` 经 `versions/2.1.354` 指到 `versions/bundles/2.1.354@<哈希>/claude.app/Contents/MacOS/claude`（包标识 `com.anthropic.claude-code`）。2.1.347 和更早的 `versions/<版本>` 是单个可执行文件。它仍然用 `claude update` 更新，所以不能凭路径里有 `.app` 就当成别的应用自带的。

**ChatGPT 应用自带的 codex**（2026-12-22，ChatGPT 26.1215.61830，自带 codex-cli 0.179.0，用临时 HOME、不许写别处的沙箱跑）：

| 看什么 | 结果 |
|---|---|
| 在哪 | `/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex`，一段 shell 脚本，转去运行同一个包里的 `CodexCLI.app/Contents/MacOS/codex`。旁边的 `codex-package.json` 写着版本 |
| 能不能给 Vibench 用 | 能。`--version`、`app-server` 的 `initialize` 和 `model/list` 都正常。默认用 `~/.codex`，登录和配置同单独安装的那份共用 |
| `codex update` | 立刻以 1 退出：`Error: Could not detect the Codex installation method. Please update manually: https://developers.openai.com/codex/cli/`。直接运行和经软链接运行都一样，什么都没写 |
| `codex doctor` | 安装方式是 `other`，更新方式是 `manual or unknown` |
| 它怎么更新 | 跟着 ChatGPT 应用自己的更新走。那一刻正在跑的会话会怎样没有验证（KI-200） |

## Claude 代理和保护暂停（2026-10-16）

CLI 2.1.300 / SDK 0.3.283 的专项验证：给 SDK 的 env 和 settings.env 指定同一个 HTTP 代理，真实 `api.anthropic.com:443`、PostHog 和 Datadog 的 CONNECT 到达该代理；代理返回 502，不向上游转发。对该 query 触发 halt 后终止进程，输入返回 claude_halted。此证据证明代理入口被采用，不等于系统防火墙证明。

编译后二进制在隔离 HOME 中连接真实 Server：已启动但额度受限的 Claude 进程在 halt 出现后退出；状态持久化为 interrupted/halted，自动恢复为空。文件消失后没有自动 Continue；带着 halt 重启 Dispatcher 后继续阻止启动。输入逐字核对通过。正常生成、工具执行和完整 e2e 因账户 17:00 才重置的 session limit 未完成，不更新上面其他行为的版本依据。

代码、边界及测试入口见 [Claude 安全调用](claude-safety.md)，取证与复验安排见 实现记录（私有归档 2026-10-16-claude-proxy-halt.md）。

升级 Claude Code 或 SDK 后，B2 需定向重跑真实驱动 `R1 `、`R2 `（`VIBENCH_REAL_CLAUDE=1 pnpm test test/sdk-driver.real.test.ts -t 'R[12] '`），确认空闲和长工具期间都在 5 秒内受理。
