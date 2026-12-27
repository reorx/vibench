---
title: 安装
summary: 你的 Mac 能不能用、要先有什么、怎么装、装了什么、怎么卸载
order: 1
group: 上手
---

<!-- 意图：读者还没装，或正准备装。先让他确认能不能用，免得装到一半才发现不行；再给一行命令；再说清终端里会问什么、装完会发生什么。装了什么、怎么卸载放后面，给谨慎的人看。语气平实，命令照抄。 -->

这页带你从零装上 Vibench，装完会自动接到浏览器里的设置向导。

## 装之前确认三件事

<!-- 意图：三个硬条件，一条一句，不满足就别往下走。 -->
<!-- 事实：主机只能装在 Apple Silicon 芯片的 Mac 上（facts: C-req-1）；Intel Mac 和 Linux 只能当设备（deploy/release/install.sh，#175） -->
<!-- 事实：macOS 15 或更新（#163）。1.2.4、1.2.5 在 macOS 15 上 Server 起不来，1.2.6 起修好 -->
<!-- 事实：至少一家 Agent 已用订阅登录：Claude Code、Codex、Antigravity 任意一个就够（facts: G2-0、U-agents） -->
<!-- 事实：只有 Claude 的 API Key、没有订阅时，只能跑单独的 Issue，不能运行 Coordinator（facts: H12）；用 Pi 运行见 faq.md -->
<!-- 贯穿：G2 -->
<!-- 事实：G2 在这里只说一句：一家就够；有 Claude 的订阅最好，Coordinator 优先用它（链到 how-it-works.md「为什么 Coordinator 优先用 Claude」） -->
- **Apple Silicon 芯片的 Mac，macOS 15 或更新版本**。Intel 芯片的 Mac（需 macOS 15 或更新）和 Linux 机器不能安装，只能作为设备接入这台 Mac（试用），见[常见问题](faq.md#我的电脑能用吗windowslinux-和-intel-芯片的-mac-呢)。
- **至少一家 Agent 已用订阅登录**：Claude Code、Codex、Antigravity 任意一个就够。如果你有 Claude 的订阅，Coordinator 优先用它，原因见[为什么 Coordinator 优先用 Claude](how-it-works.md#为什么-coordinator-优先用-claude)。
- **只有 Claude API Key、没有订阅时**：Claude Code 只能跑单独开的 Issue，不能运行 Coordinator。想用 Coordinator，登录 Claude Code、Codex 或 Antigravity 任意一家的订阅，或者装 [Pi](https://pi.dev) 并在 Pi 里登录 API Key。

<!-- 意图：两条「先知道」，不是条件。 -->
<!-- 申请入口与首页 install.invite 同步。 -->
<!-- 贯穿：G3 -->
<!-- 事实：Vibench 里的 Agent 不会每一步停下来问你；它能做什么，取决于你在设置向导里给 Vibench 的系统授权（facts: P6；链到 setup.md 第 1 步、privacy.md） -->
装之前还有两件事先知道：

- 官方中转已开放申请：想用手机连回 Mac，可以先去[调查页](/survey)填写调查、留下邮箱，提交后系统会安排向你的邮箱发送准入码（首次使用须在 7 天内，不保证一定送达，请同时查看垃圾邮件；此前提交的旧申请仍由维护者人工核对，不会自动补发）。只在 Mac 上用可以跳过，没有准入码也能安装 Vibench 并正常使用。
- Vibench 里的 Agent 不会每一步停下来问你，和你在终端里放手让它做一样。它能做什么，取决于你在[第一次设置](setup.md#第-1-步系统授权)里给 Vibench 的系统授权，细节见[隐私与数据](privacy.md)。

## 运行一行命令

<!-- 意图：只有一行，复制到终端运行。打消对 curl | sh 的顾虑：装在你自己的目录里，不用 sudo，下载的包会校验。 -->
<!-- 事实：命令就是 {install}（facts: C-inst-1；生成时从落地页 copy.toml 的 facts 填） -->
<!-- 事实：装在你自己的目录 ~/.vibench，不用 sudo（facts: C-inst-6） -->
<!-- 事实：下载时显示版本和大小；会核对包的完整性和签名者，不符就停下，已装的东西不动（facts: C-inst-3、C-inst-5） -->
打开终端，粘贴运行下面这行命令：

```sh
{install}
```

Vibench 会装在你自己的目录 `~/.vibench` 里，不用 `sudo`。下载时会显示版本和大小，安装前会核对包的完整性和签名者；对不上就立刻停下，已有的文件不会动。

## 终端里会问什么

<!-- 意图：让读者对接下来几分钟有预期：装完自动进入 vibench setup，问四件事，最后打开浏览器。每步一句，提示原文照抄，方便对照。 -->
<!-- 事实：装好后自动进入 vibench setup，不用另开终端（facts: C-inst-11） -->
<!-- 事实：1. 账号：用户名和密码，登录网页用，不能跳过；密码至少 8 个字符，输入时不显示（facts: C-setup-1、C-setup-2） -->
<!-- 事实：账号存在这台 Mac 的库里，没有云端副本，一台 Mac 一个账号（apps/server/src/auth/service.ts 的 setUserHash；kb/notes/2026-12-22-login-and-account-semantics.md） -->
<!-- 事实：中转默认选 1，选 3 跳过。补加入时由 CLI 提示输入邀请码（apps/cli/src/admin/ops.ts）。 -->
<!-- 事实：3. 本机：自动配对，不用输入；会问 Claude Code 要不要经代理访问 API，不用就直接回车（facts: C-setup-5） -->
<!-- 事实：启动后台服务前提示「接下来这台 Mac 上可能会弹出几个授权框，先别急着点，网页上会逐项说明。」（facts: C-setup-6） -->
<!-- 事实：4. 后台服务：注册成登录后自动启动的服务（facts: C-setup-7） -->
<!-- 事实：最后打开浏览器进设置向导，用刚设的账号登录；用 SSH 连着时只打印地址（facts: C-setup-8） -->
装好后会自动进入 `~/.vibench/bin/vibench setup`，首次不需要另开终端。如果这台 Mac 上装了 Portless，开始前可能会先问是否登记本地 HTTPS 入口（例如 `https://vibench.localhost`），同意后后面的向导地址也会换成这个 HTTPS 地址。接下来按顺序过四步：

1. **账号**：设置登录网页用的用户名和密码（至少 8 个字符，输入时不显示，输两次），不能跳过。这组用户名和密码只保存在这台 Mac 上，不是云端账号，也只能登录这台 Mac 的网页。忘了可以[在终端里重设](troubleshooting.md#忘了用户名或密码)。
2. **中转**：有三个选项。还没有准入码可以先选 `3` 跳过，之后在[第一次设置的第 4 步](setup.md#第-4-步手机)里去调查页申请并加入；已有有效的准入码或旧邀请码，直接回车默认选 `1` 加入官方中转，等提示出现后粘贴（留空回车也会跳过）；自建中转选 `2`。
3. **本机**：自动完成配对，不用输入。接着会问 Claude Code 要不要经代理访问 API，不用就直接回车。
4. **后台服务**：把后台服务注册成登录后自动启动。

启动后台服务前，终端会提示：「接下来这台 Mac 上可能会弹出几个授权框，先别急着点，网页上会逐项说明。」看到 macOS 弹框先别点，等浏览器打开再逐项决定。

最后会自动打开浏览器进入[第一次设置](setup.md)向导，用刚才设的账号登录。如果你是经 SSH 连着这台 Mac，终端只打印向导地址，你再在这台 Mac 的浏览器里打开。

如果设置中途断开，在当前终端运行 `~/.vibench/bin/vibench setup` 就能继续。已经做完的步骤会自动跳过，之前跳过的中转一步仍会再问。如果你指定了其他安装目录，请把命令里的 `~/.vibench` 换成那个目录。

## 装了什么、在哪

<!-- 意图：给谨慎的人：装了哪些东西、在哪，心里有数。 -->
<!-- 事实：程序、数据、日志都在 ~/.vibench（facts: C-inst-6、P1） -->
<!-- 事实：~/.vibench/Vibench.app 是后台服务的身份，没有界面；系统设置里给的授权记在它名下，显示为 Vibench（facts: P5、U-perm） -->
<!-- 事实：两个后台服务，登录后自动启动（facts: C-setup-7） -->
<!-- 事实：在 ~/.zprofile 末尾加一行，把 ~/.vibench/bin 加进 PATH；~/.bash_profile 存在时也加（facts: C-inst-7） -->
- **`~/.vibench`**：程序、数据、日志和备份都在这里（可以通过 `VIBENCH_HOME` 改位置）。
- **`~/.vibench/Vibench.app`**：后台服务的身份，没有窗口界面；你在系统设置里给的授权记在它名下，显示为「Vibench」。
- **两个后台服务**：注册成 LaunchAgent，登录 Mac 后自动启动。
- **终端命令路径**：安装脚本会在 `~/.zprofile` 末尾加上一行，把 `~/.vibench/bin` 加进 `PATH`；如果 `~/.bash_profile` 存在也会加。

全部默认、可选、历史和外部存储位置的完整清单，见[卸载与数据位置](uninstall.md#vibench-在你的-mac-上存了哪些数据)。

## 下载不下来

<!-- 事实：提示原文「下载失败：… 。可设置 HTTPS_PROXY，或手工下载后用 --package 指定」（facts: C-inst-4） -->
<!-- 事实：设 HTTPS_PROXY 后重新运行同一条命令（facts: C-inst-4） -->
<!-- 已定（J4）：--package 不上站。没实测的命令一律不写，普通用户也用不到它（那是发候选包用的）。终端提示里会出现 --package，正文不解释它 -->
终端提示「下载失败」时，在终端里设置 `HTTPS_PROXY` 环境变量后再重新运行同一条安装命令。还是不行，看[出问题怎么办](troubleshooting.md#还是不行)去 GitHub 提 Issue。

## 已经装过

<!-- 事实：重跑同一条命令不会碰你的数据和配置（facts: C-inst-9） -->
<!-- 事实：已经装了别的版本并且有数据时，它不替你换版本，会让你用 vibench upgrade（facts: C-inst-10；链到 upgrade.md） -->
- 重跑同一条安装命令安装相同版本时，不会碰你的数据和配置。
- 如果这台 Mac 已经装了别的版本并且有数据，安装脚本不会替你换版本，会让你改用 `~/.vibench/bin/vibench upgrade`，见[升级](upgrade.md)。

## 卸载

<!-- 意图：保留 #卸载 锚点，先给出保留数据卸载和彻底卸载的简要入口，提醒互斥和旧版先查帮助，完整存储清单和手动余项链到 uninstall.md。 -->
<!-- 事实：vibench uninstall 默认保留数据和主机身份，备份配置；vibench uninstall --full [--dry-run] 自 1.1.2 提供；三种卸载互斥（A56-1 PRD）。 -->
三种卸载方式是互斥选择——普通卸载会把 `vibench` 命令本身移除，打算彻底清理时请直接运行彻底卸载，不要先运行普通卸载。

**以后还会重装（保留数据和主机身份）**：

```sh
~/.vibench/bin/vibench uninstall
```

它会请你确认，停掉后台服务并结束进行中的会话，移除程序、后台服务和 `config.toml`（`config.toml` 会先备份到 `backups/uninstall-<时间>/config.toml`，重装后放回原处再运行 `~/.vibench/bin/vibench setup`），保留 `dispatcher.toml`、数据库、日志、备份、worktree 和这台 Mac 的主机身份，重装后照常使用。

**彻底卸载（Vibench 1.1.2 起）**：先预览清单，再交互式确认并清理（1.1.1 或更早版本请先运行 `~/.vibench/bin/vibench uninstall --help` 核对，必要时先运行 `{upgrade}` 升级）：

```sh
~/.vibench/bin/vibench uninstall --full --dry-run
~/.vibench/bin/vibench uninstall --full
```

`--full --dry-run` 只读展示将删除项、可选项和外部余项，不停服务、不改文件。`--full` 会先逐项询问软链接终端配置、全局偏好、命令行凭据和系统授权（默认全部保留），最后在真实终端输入 `uninstall` 确认。

沿用旧清数据脚本仍可运行 `~/.vibench/bin/vibench uninstall --purge-data --yes`，它按原范围删除服务与安装根目录，不会扩展到终端配置和系统授权。

删除本机主机身份后，手机和其他设备都要重新配对；**本地卸载不会释放官方中转名额**。这台 Mac 可用原准入码重新加入。换一台 Mac 或中转未认出原机时，请用申请邮箱联系 `vibench-support@intake.llc`（请勿附上准入码）。每类本地与外部存储位置、卸载后核对步骤和失败处理，详见[卸载与数据位置](uninstall.md)。
