<p align="center">
  <img src="apps/web/public/icons/favicon.svg" width="64" height="64" alt="Vibench logo">
</p>

<h1 align="center">Vibench</h1>

<p align="center">
  <strong>用你的 AI 订阅，打造一支自主工作团队</strong>
</p>

<p align="center">
  Vibench 在你自己的 Mac 上把 Claude Code、Codex、Antigravity 编成一队。<br>
  你只管跟带队的 Coordinator 说话，它会统一拆解任务、分派多个 Worker 并行推进，替你接下多线操作和盯梢，使你能专注在思考和决策上，并确保在真正需要你的时候能随时、随地介入。
</p>

<p align="center">运行在你的 Mac 上 · 用现成订阅 · 手机无缝接入</p>

<p align="center">
  <a href="#安装与试用">安装与试用</a> ·
  <a href="https://vibench.dev/discord">Discord 社区</a> ·
  <a href=".github/CONTRIBUTING.md">贡献指南</a> ·
  <a href=".github/SECURITY.md">安全政策</a> ·
  <a href="#许可证">许可证</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/coordinator-dark.png">
  <img src=".github/assets/coordinator-light.png" alt="Vibench Coordinator 界面：先出方案，再分给多个 Worker 并行执行">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/deck-dark.png">
  <img src=".github/assets/deck-light.png" alt="Vibench 工作台（Deck）：集中查看所有项目中等待处理和进行中的任务">
</picture>

<p align="center"><sub>截图中的项目、任务和对话均为虚构演示数据。</sub></p>

## 核心特性

[看看你和这支团队，怎么跨天协作](https://vibench.dev/)

- **先出方案，再分给几个 Worker 同时做**：每个 Worker 都是独立的 Agent，只负责一块。规划、写代码、做设计、检查，可以各选各的模型，Claude Code、Codex、Antigravity 混着派。
- **要你定的事，攒成几道题一次问完**：Agent 交的设计稿和方案就摆在题目旁边，边看边想，在一个地方完成思考和决定。
- **想插手，直接跟那个 Worker 说**：平时不用管。想看进展或调整方向，点开任意 Worker 就能看到它在做什么：补一句、打断它，或者直接接管自己聊，聊完再交回去。
- **路上掏出手机，答完一题它接着做**：要你定的事会推到锁屏，点开就是那道题。看进展、派新任务、跟 Worker 对话，手机上也都能做，打开网页就能用。
- **你睡了，它还在往下走**：方案、进展和你定过的事都单独记着，不靠单次对话的记性。对话快满就换一条接着做；哪个 Worker 卡住了，Coordinator 会去处理。
- **不用翻记录，点一下就能接上**：Recap 把你上次说话以后的事整理成一页：要你处理的排最前面，每一条都能点回原记录。想从更早看起也行。
- **这样的工作方式，可以同时进行很多个**：打开 Vibench 的工作台：所有项目里谁在等你、哪几件在做，一眼看全。突然想到的事按 `⌘↵` 先记成 Issue，以后挑一条就能开工。

## 在你的 Mac 上跑，用你自己的账号

- **代码和记录都存在本机**：Agent 直接改你本地的仓库。对话、进展和它们交的文件也都存在这台 Mac 上。离开时让 Mac 开着、不睡眠，手机就能随时连回来。
- **用现成的订阅**：Claude Code、Codex、Antigravity，登录了哪家就用哪家，几家都有就混着派。不用再买一份额度。
- **手机连回来，中间看不见**：手机和 Mac 之间端到端加密，中转服务器只能看到密文。

Agent 仍会与对应的模型服务商通信。

## 安装与试用

### 环境要求

- **设备与系统**：Apple Silicon 芯片的 Mac（macOS 15 或更新）。Intel 芯片的 Mac 和 Linux 机器不能单独安装，可以[作为设备接入](kb/docs/multi-device.md)这台 Mac（试用）
- **Coding Agent**：已登录 [Claude Code](https://docs.anthropic.com/en/docs/claude-code)、[Codex](https://github.com/openai/codex)、Antigravity 中的任意一个

关于收费、设备要求、Agent 订阅和日常使用，请看[常见问题](https://vibench.dev/docs/faq)。

### 当前状态

请按[安装指南](https://vibench.dev/docs/install)在 Mac 上安装并完成第一次设置；本地数据位置与卸载方式见[卸载与数据位置](https://vibench.dev/docs/uninstall)。有新版本时，在网页上点一下就能更新（1.3.1 和更早的版本先在 Mac 上运行一次 `~/.vibench/bin/vibench upgrade`），手机网页会自己跟着换；每一版的说明见 [GitHub Releases](https://github.com/reorx/vibench/releases)。

官方中转已开放申请：想从手机连回 Mac，可先[填写调查申请准入码](https://vibench.dev/survey)，提交后系统会向你的邮箱安排发信（不保证每封都能送达，也请留意垃圾邮件）。准入码 7 天内有效、与你的邮箱绑定，仅限本人为一台 Mac 使用，用过一次即失效，未使用的码请勿转发；官方中转最多容纳 300 台 Mac，加入时才占名额，满了会自动排队，轮到时发邮件；在调查页的「查看申请」里用申请邮箱验证后可看名次、换过期的码，不用重填调查。此前提交的旧申请仍由维护者人工核对，不会自动补发。只在 Mac 上使用可以不用码，安装时选 `3` 跳过即可正常使用。

收到准入码（或手里已有有效的准入码、旧邀请码）后，在设置向导第 4 步或「登录 → 连接新设备」里粘贴并加入中转，也可以在 Mac 终端运行 `~/.vibench/bin/vibench relay join`，按提示粘贴。已经加入中转的 Mac 可以照常[配对手机](https://vibench.dev/docs/phone)；重发和换机说明同样见该页。

手机上不用装 App。iPhone 先添加到主屏幕，才能收到通知。

参与开发可以从源码运行（需要 [mise](https://mise.jdx.dev/)、[pnpm](https://pnpm.io/) 与 [process-compose](https://f1bonacc1.github.io/process-compose/)）：

```bash
git clone https://github.com/reorx/vibench.git
cd vibench
mise install
pnpm install
process-compose up -D
```

更多本地开发说明和模块结构见 [AGENTS.md](AGENTS.md)。

## 社区

欢迎加入 [Vibench 的 Discord 社区](https://vibench.dev/discord)：新版本发布会第一时间在这里通知，也可以和其他用户交流用法、反馈遇到的问题、提出想要的功能。

可以公开复现的问题也欢迎直接提 [GitHub Issue](https://github.com/reorx/vibench/issues)；安全漏洞请按下面「安全」一节私下发邮件。

## 贡献

欢迎提交 Issue 和 Pull Request。

在 Pull Request 合并前，需要同意 [Vibench Contributor License Agreement（CLA）](.github/CLA.md)（在 PR 描述中勾选确认即可），你保留对自己贡献的著作权。详见 [CONTRIBUTING.md](.github/CONTRIBUTING.md)。

## 安全

如发现安全漏洞，请**不要**提交公开 Issue，请按照 [SECURITY.md](.github/SECURITY.md) 通过邮件联系 `vibench-support@intake.llc`。

## 许可证

Vibench 采用 **GNU Affero General Public License v3.0（AGPL-3.0-only）** 授权，并附带 **AGPLv3 第 7 条的额外许可（Claude Agent SDK 例外）**，允许将 Vibench 与 `@anthropic-ai/claude-agent-sdk` 组合分发。

由于包含该第 7 条额外许可及商业授权说明，GitHub 侧栏目前会将许可证显示为「Other」，完整条款请直接查阅 [LICENSE](LICENSE)。

- 按 AGPL-3.0-only 条款可以免费自用或在公司内部使用；通过 Vibench 运行 Agent 产出的代码和文档归你所有，不受 AGPLv3 约束。
- 如需脱离 AGPLv3 义务的商业授权，见 [COMMERCIAL.md](.github/COMMERCIAL.md)。
- 名称与 Logo 使用规范见 [TRADEMARK.md](.github/TRADEMARK.md)。
