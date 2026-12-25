---
title: 文档
summary: 你现在到哪一步了，该读哪篇
order: 0
---

<!-- 意图：文档首页。读者从落地页点「文档」「看文档」进来，可能还没装，也可能装好了遇到事。先用一段话说清 Vibench 是什么，再按读者此刻的处境指路。不重复落地页的卖点，不写口号。 -->

## Vibench 是什么

<!-- 意图：一段话，和落地页、README 的说法一致，不另起口号。 -->
<!-- 事实：口径照落地页 meta.description 与 README 开头：在你自己的 Mac 上同时跑几个 Claude Code、Codex、Antigravity；你只跟 Coordinator 对话，它拆任务、分派给 Worker、盯住进度，需要你拿主意时才来找你（landing-design/site/copy.toml meta.description、hero.lead；README.md 第 8–13 行） -->
<!-- 贯穿：G1 -->
Vibench 在你自己的 Mac 上把 Claude Code、Codex、Antigravity 编成一队，用你已有的 AI 订阅。你只跟带队的 Coordinator 对话：它负责拆任务、分派给多个 Worker 并行推进、盯住进度，需要你拿主意时才来找你。

想先弄明白它怎么运转，从[它是怎么运转的](how-it-works.md)读起。

## 从哪篇读起

<!-- 意图：按处境分五条路，每条一句处境 + 一个链接。读者扫一眼就能找到自己那条。 -->
- 还没装 → [安装](install.md)
- 装好了，设置向导还没走完，或者想知道每一步在做什么 → [第一次设置](setup.md)
- 想让它干第一件活 → [派第一件活](first-coordinator.md)
- 想把左中右三栏、Task 和 Flag 等面板弄清楚 → [Coordinator 界面](coordinator-ui.md)
- 想在手机上看进展、答题 → [在手机上用](phone.md)
- 出问题了 → [出问题怎么办](troubleshooting.md)

## 查阅

<!-- 意图：不在上手路径上、需要时再查的文章，各一句说明。 -->
- [远程访问](remote-access.md)：从手机或另一台电脑连回 Mac，怎么选中转或 Tailscale 直连。
- [通知和提示音](notifications.md)：怎么开启、关掉某一类、换提示音、自己录一段。
- [管理 Project](projects.md)：怎么选文件夹添加，挪走了怎么办，怎么删除和恢复。
- [隐私与数据](privacy.md)：什么存在你的 Mac 上、什么会离开、Agent 能做什么。
- [升级](upgrade.md)：怎么知道有新版、升级时正在做的事会怎样、升坏了怎么退回。
- [术语表](glossary.md)：界面上看到的词是什么意思。
- [卸载与数据位置](uninstall.md)：Vibench 会在你的 Mac 哪些位置存数据、怎么保留数据卸载或彻底清理。
- [常见问题](faq.md)：收费、设备要求、Agent 订阅和日常使用。

## 还有问题

<!-- 事实：一般问题到 GitHub 提 Issue：{repo}/issues，不方便公开可发 vibench-support@intake.llc，详见 troubleshooting.md（A54-2、T81） -->
<!-- 事实：安全漏洞不要公开提 Issue，按 SECURITY.md 发邮件到 vibench-support@intake.llc（README「安全」；.github/SECURITY.md） -->
- 一般问题请到 [GitHub Issues]({repo}/issues) 提交；如果不方便公开，或想确认该附哪些排查信息，先看[出问题怎么办 · 还是不行](troubleshooting.md#还是不行)。
- 安全漏洞请不要公开提 Issue，按仓库里的 `SECURITY.md` 发邮件到 `vibench-support@intake.llc`。
