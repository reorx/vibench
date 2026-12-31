---
title: 常见问题
summary: 收费、设备要求、Agent 订阅和日常使用
order: 15
group: 查阅
---

<!-- 意图：按安装前和使用中的疑问指向详细说明，最后解释旧版入口。事实 2026-12-24 按 1.3.1 的候选 c968e9c11 核对过；发布前再核对当时的稳定版。 -->

这页回答你在安装前和日常使用中可能遇到的问题。

## 装之前

### Vibench 收费吗？要另外买额度吗？

<!-- 事实：LICENSE、.github/COMMERCIAL.md 的授权条件和产出说明，how-it-works.md「你的订阅，你的 harness」。 -->

Vibench 本身不收费，也不卖额度。

- **软件免费**：Vibench 是开源软件，采用 AGPL-3.0 许可，个人使用和公司内部使用都不用付费，源码在 [GitHub]({repo})。
- **额度用你自己的**：Vibench 不替你调用模型。Agent 用的是你已有的 Claude Code、Codex 或 Antigravity 订阅，用掉多少都算在对应订阅上；用 Pi 时算在你在 Pi 里登录的账号上。我们不经手，也不加价。
- **要留意消耗速度**：几个 Agent 同时干活，额度会比你一个人用的时候掉得快。

Agent 产出的代码和文档归你，不受 AGPL 约束。如果你打算修改 Vibench 后对外分发或作为服务提供，又不愿按 AGPL 公开修改，或者公司政策不允许使用 AGPL 软件，需要另谈商业授权，见仓库里的 `COMMERCIAL.md`。

### 我的电脑能用吗？Windows、Linux 和 Intel 芯片的 Mac 呢？

<!-- 事实：Linux 和 Intel Mac 只能当设备，试用和实测范围照 kb/docs/multi-device.md「Linux 设备（试用）」「Intel Mac 设备（试用）」写（#175）。Intel 的程序没通过发布时的试运行，那一版就不带它，切版本前按预演结果核对 Intel 的几句。 -->
<!-- 事实：deploy/release/install.sh 在下载前检查系统、芯片和系统版本，Linux、Intel Mac 上会说明只能作为设备接入，账号条件见 install.md。最低系统是 macOS 15（#163）；1.2.5 及更早的脚本只拦 14 以下，1.2.6 起拦 15 以下，读不出系统版本也拦。 -->

Vibench 要装在一台 Apple Silicon 芯片的 Mac 上，这台叫主机。Linux 机器和 Intel 芯片的 Mac 不能当主机，但可以作为[设备](glossary.md#主机设备)接入它，让 Agent 在上面干活。这两种设备目前还在试用。

| 你的电脑 | 能装 Vibench 吗 | 能作为设备接入吗 |
|---|---|---|
| Apple Silicon 芯片的 Mac，macOS 15 或更新 | 能 | 能 |
| Apple Silicon 芯片的 Mac，系统比 macOS 15 旧 | 先升级系统 | 先升级系统 |
| Intel 芯片的 Mac，macOS 15 或更新 | 不能 | 能，试用 |
| Intel 芯片的 Mac，系统比 macOS 15 旧 | 不能 | 先升级系统 |
| Linux | 不能 | 能，试用 |
| Windows | 不能 | 不能 |

「试用」表示还没有在真实环境里完整测过，目前只测到这里：

- **Linux**：在 x86_64 的 Ubuntu 24.04 上测过安装、后台运行和自动升级，还没有跑过真实的 Agent 会话。arm64 的程序只编译过，没有在真机上运行过。
- **Intel 芯片的 Mac**：在 Apple Silicon 芯片的 Mac 上用 Rosetta 测过安装、真实的 Claude 会话和自动升级，还没有在真的 Intel Mac 上装过。

接入前要准备什么、具体怎么做，见[把另一台设备接入 Vibench]({repo}/blob/master/kb/docs/multi-device.md)。

不确定是哪种芯片的话，点屏幕左上角苹果菜单里的「关于本机」：显示「芯片」且为 Apple M 系列（如 M1、M2、M3、M4）的就是 Apple Silicon；显示「处理器」且写着 Intel 的，不能安装 Vibench，系统是 macOS 15 或更新时可以作为设备接入（试用）。

另外，还需要至少登录一家 Agent：用订阅登录 Claude Code、Codex 或 Antigravity 任意一家，或者装好 Pi 并在 Pi 里登录。

安装命令会先检查芯片和系统版本，不符合就直接提示并停下，不会装到一半。至于手机，它只是通过网页连回你的 Mac，见[在手机上用](phone.md)。

准备好了就看[安装](install.md)。

### 三家 Agent 都要订阅吗？只有 API Key 能用吗？

<!-- 事实：how-it-works.md「为什么 Coordinator 优先用 Claude」、apps/web/src/lib/setup-guide.ts:133。仅指 Coordinator，单独 Issue 见 setup.md。Pi 不在首次设置向导里（kb/plans/2026-12-25-pi-support「不做的事」；apps/web/src/lib/setup-guide.ts GUIDE_AGENTS）。 -->

一家就够。Claude Code、Codex、Antigravity 里任意一家用订阅登录了，就能运行 Coordinator，三家的功能一样。

- **只有一家**：照常使用，登录了哪家就用哪家的模型。
- **有两家或三家**：可以按角色各选各的模型，比如规划用一家、写代码用另一家，混着派。
- **有 Claude 的订阅**：Coordinator 默认优先用 Claude，原因见[为什么 Coordinator 优先用 Claude](how-it-works.md#为什么-coordinator-优先用-claude)。没有也照样能用。
- **只有 API Key、没有订阅**：装 [Pi](https://pi.dev)（一个通用的 Agent Harness，能接各家的 API Key）并在 Pi 里登录，就能用它运行 Coordinator 和 Worker，按量计费。首次设置向导还不认 Pi：到登录 Agent 那一步点「以后再说」，之后在模型里选 Pi 的。

### 我的代码和对话会经过你们的服务器吗？

<!-- 事实：privacy.md 的本机存储、更新检查、中转可见信息和申请数据，调查表见 landing-design/survey/form.json。 -->

不会。Vibench 运行在你自己的 Mac 上：

- **代码和记录存在本机**：Agent 直接读写你本地的项目，对话、进展和 Agent 交上来的文件都存在这台 Mac 上。
- **对话只在你和模型服务商之间**：Claude Code、Codex、Antigravity、Pi 照常连各自的模型服务商，和你平时在终端里用它们一样，不经过我们的服务器。
- **没有用量统计，也没有错误上报**。

会向我们的服务发起请求的只有下面几处，都不带你的代码和对话：

- **下载安装脚本和手机网页**：安装时从官网获取脚本（安装包本身从 GitHub Releases 下载），手机打开时下载网页本身。
- **每天查一次新版**：一个普通的网络请求，不带版本、设备和账号信息，可以关掉。
- **手机经中转连回 Mac**：只在你加入中转后发生。内容端到端加密，中转只原样转发密文，看得到的只有连接时间、流量大小和 IP 这类信息。
- **申请官方中转的准入码**：只在你去填调查时提交，包含你填的回答和邮箱。

每一项去哪、带什么、能不能关，逐条列在[隐私与数据](privacy.md)里。

### 装了 Vibench，会对电脑和现有的 Agent 配置有什么影响？

<!-- 事实：apps/dispatcher/src/agents 下的 claude/sdk-driver.ts、codex/handshake.ts、agy/process.ts，pkill、killall 见 kill-guard.ts（#178），安装变更见 uninstall.md。 -->

不会改动你现有的 Agent 配置。Vibench 不安装 hooks，也不碰 Claude Code、Codex、Antigravity、Pi 各自的配置文件。它的运行方式和你平时在终端里启动 Agent 差不多：直接调用你电脑上装好的程序，只在 Vibench 启动的会话里附带一些选项（比如用哪个模型、怎样接入 Coordinator）。这些选项只对 Vibench 启动的会话生效，你在终端里平时开的会话不受影响。

不过，有四件事会和平时不一样：

- **额度是共用的**：Vibench 里的 Agent 用的就是你现有的订阅，它们消耗得多，你自己可用的额度就少。
- **你的个人设置同样会生效**：干活的 Worker 会带着你的 `CLAUDE.md`、skill、MCP 和 hooks 运行。比如你配过「完成时发通知」这类 hook，在 Vibench 的会话里也会触发。
- **Agent 不会每一步停下来问你**：不管你在终端里习惯哪种权限模式，Vibench 启动的会话都是放手让它做，详见[隐私与数据](privacy.md#agent-在你的-mac-上能做什么)。
- **限制会话里的 `pkill`、`killall`**：在 Vibench 的会话里运行这两个命令时，如果匹配到不是本会话启动的进程，整条命令会被拦下，避免写错参数误停你 Mac 上的其他程序和会话。你自己的终端不受影响。

至于电脑本身，Vibench 会装在 `~/.vibench`，注册两个登录后自动启动的后台服务，并在终端配置里加上它的命令路径。完整清单和卸载方式见[卸载与数据位置](uninstall.md)。

## 用起来

### Issue 是做什么用的？该怎么用？

<!-- 事实：apps/web/src/features/deck/StartComposer.tsx、IssueGroups.tsx，Issue 工具和收尾要求见 packages/coordinator 和 packages/prompts。 -->

把 Issue 当成一个轻量的待办本：一条 Issue 记一件要做的事。

- **想到就记**：在首页的开工框里写一句，按 `⌘↵` 就记成一条 Issue，不会马上开工。
- **挑一条开工**：点 Issue 那一行的「开工」，它会带进开工框，可以再补一句话，回车就会开一个 Coordinator 来做；一次也可以带上几条。
- **让 Coordinator 帮你记**：Coordinator 读得到项目里所有的 Issue，也能自己新建。工作中遇到现在不做、但值得以后做的事，直接让它记成 Issue 就行。
- **做完有交代**：Coordinator 在一条 Issue 上干完活，会留评论说明做了什么，做完了会把它关掉；关错了随时可以重新打开。

**一条 Issue 写多大？** 建议按你眼中的一件完整目标来写，比如加一个新功能、解决一个明确的问题，或者拿到一份具体的产出。至于怎么拆成小步骤，交给 Coordinator 就好，不用你在 Issue 里提前拆细。

不记 Issue 也能用：在开工框里写一句话直接回车，一样能开工。

### 怎么在手机上用？要装 App 吗？

<!-- 事实：phone.md 的加入中转、配对与通知步骤，privacy.md 的中转说明。自部署指南待补。 -->

不用装 App。手机上打开的是网页，添加到主屏幕后就能像 App 一样使用。接上分三步：

1. **让 Mac 加入中转**：手机需要经中转连回你的 Mac。我们有一个官方中转可以申请使用，满额时暂停新申请，请稍后再试。
2. **手机扫码并添加到主屏幕**：在 Mac 上打开配对二维码，用手机扫码后按页面提示把网页添加到主屏幕。
3. **完成配对并开启通知**：从主屏幕打开 Vibench 完成配对。iPhone 上一定要走这一步，只有从主屏幕打开才收得到通知。

手机和 Mac 之间端到端加密，中转只能看到密文。离开时让 Mac 开着、不睡眠，手机才连得回来。你也可以自己部署中转，部署文档之后补上。

安卓手机也是用浏览器打开后添加到主屏幕，具体入口随系统和浏览器不同。我们主要在 iPhone 上验证。

详细步骤和常见问题见[在手机上用](phone.md)。

### 人不在的时候，Mac 要一直开着吗？

<!-- 事实：apps/cli/src/admin/status.ts:230、unattended.ts 检查系统睡眠与自动登录，合盖为常见行为，不在命令检查范围内。 -->

要开着，而且不能睡眠。Coordinator 和 Worker 都运行在你的 Mac 上，手机只是连回来查看和回话。Mac 一旦关机或睡眠，工作就停了，手机也连不上。

离开前可以在终端运行：

```sh
~/.vibench/bin/vibench status
```

还有没满足的条件时，末尾会在「要处理：」下面逐条列出，并写明怎么改；都满足时显示「无人值守的条件都满足。」其中和离开电脑最相关的是两件事：

- **Mac 不会自动睡眠**。
- **开启自动登录**：Vibench 的后台服务在你登录系统后才启动。开启自动登录，Mac 重启后才能自动接上。

屏幕熄灭不影响工作，但笔记本合上盖子通常会让系统进入睡眠（未外接显示器时）。离开前建议接上电源、保持开盖。

### 我装的 skill 和 MCP，在 Vibench 里还能用吗？会被改动吗？

<!-- 事实：apps/server/src/domain/claude-runtime.ts 内置默认值，packages/coordinator/src/composer/{first-input,launch}.ts 设置加载范围。Codex 个人说明例外见 how-it-works.md。 -->

能用，也不会被改动。Worker 启动时加载的就是你自己的设置，你在本机装的 skill、配的 MCP、写的 `CLAUDE.md` 都照常生效。

为了省 token，Vibench 给自己启动的 Claude 会话调了几项默认参数。这些调整只在 Vibench 的会话里生效，你在终端里用 Claude Code 时一切照旧：

- **关闭 Claude Artifact 工具**：指 Claude 自己的功能，不影响 Vibench 里的产物。
- **不加载从 claude.ai 账号同步来的 skill 和插件**：你在本机安装的照常生效。
- **去掉 Claude Code 默认附带的 git 操作说明**。
- **将十来个 Claude Code 内置 skill 改为手动调用**：例如 `code-review`、`security-review`、`init`。Agent 不会主动触发，你输入 `/名称` 时照常可用。

有两类会话例外：Coordinator 只负责统筹安排，默认不读你的项目，也不加载你的个人设置（原因见[它是怎么运转的](how-it-works.md)）；用 Claude 运行的只读角色不连你配的 MCP，可用工具也会收窄。写代码、改文件的 Worker 不受这两条限制。

后续我们还会提供更细的配置，让你按需指定哪些 skill 在 Vibench 里不启用、哪些额外加上。

### Vibench 里跑过的会话，在 Agent 自己的记录里还查得到吗？

<!-- 事实：apps/dispatcher/src/agents/claude/transcript.ts、codex/handshake.ts 的 ephemeral 选项、apps/server/src/cli/sessions-real.ts 的 antigravity-cli 记录路径，卸载范围见 uninstall.md。 -->

查得到，而且有两处可看：

- **Vibench 页面里**：点开任意 Worker，就能看到它的会话和正在做什么。
- **各家 Agent 自己的目录里**：Vibench 启动的是原生的 Agent，会话记录照常由它们自己保存，例如 Claude Code 存在 `~/.claude/projects/`，Codex 存在 `~/.codex/`，Antigravity 存在 `~/.gemini/antigravity-cli/`，Pi 存在 `~/.pi/agent/sessions/`。

记录按会话运行时的工作目录归档：Worker 在你的项目里干活，记录就落在项目名下；Coordinator 默认在 Vibench 的目录里运行，记录不在你的项目名下。

卸载 Vibench 不会删掉这些原生记录。

## 其他

### 菜单里标着「旧版」的 Signal Box 是什么？和现在的 Coordinator 有什么关系？

<!-- 事实：apps/web/src/features/deck/DeckPage.stories.tsx 的旧版入口与 kb/docs/glossary.md 的 Issue 流程。之后去掉它是产品决定（2026-12-31），1.8.1 还带着。 -->

Signal Box 是以 Issue 为中心的另一种工作模式。菜单里标着「旧版」，是因为它比现在的 Coordinator 推出得更早：你可以先把一条 Issue 写清楚，在它上面启动会话，让规划、执行、Code Review、验证按你的配置一步接一步自动往下走，不用每一步手动点。

后来 Agent 能力越来越强，我们希望几件事能同时并行推进，一条 Issue 一条线的做法就不够灵活了。于是有了现在默认的 Coordinator 模式：你交代一句话，由它来拆任务、派 Worker、盯进度。

两种模式现在都能用，按你的习惯选就行：

- **用 Coordinator**：想把一件事整体交出去、多块并行推进，自己只在关键处拿主意。
- **用 Signal Box**：想要固定、确定的流程，每一步清清楚楚。如果你习惯 Jira、Linear 那样先建 Issue、把说明打磨好，把所有相关信息都归拢在一条 Issue 上，Signal Box 会更顺手。

之后的版本会去掉旧版界面 Signal Box。在那之前照常能用，入口在右上角菜单里。
