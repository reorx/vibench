---
title: 隐私与数据
summary: 什么存在哪、什么会离开你的 Mac、谁看得到、Agent 在你的 Mac 上能做什么
order: 10
group: 查阅
---

<!-- 意图：每条讲事实，不说「我们很安全」「我们重视隐私」。每条都有代码或配置作出处，找不到出处的不写。读者可能是谨慎的开发者，也可能是要给公司解释的人：清单式、可核对。 -->

<!-- 意图：开头一句话说这页回答什么。 -->
Vibench 在你的 Mac 上运行，这页逐条列出数据存在哪、什么会离开你的 Mac，以及 Agent 在你的 Mac 上能做什么。

## 存在你的 Mac 上

<!-- 事实：Vibench 的数据都在 ~/.vibench（可用 VIBENCH_HOME 改），目录只有你能读：库、日志、Agent 交上来的文件、worktree、备份、程序、配置（facts: P1） -->
<!-- 事实：Coordinator 的配置文件在 ~/.agents/coordinator.yaml，项目里的 .agents/coordinator.yaml 整份替换它（facts: P1b） -->
<!-- 事实：Agent 直接改你本地的仓库；各家 Agent 自己的会话记录留在它们自己的目录（facts: P1c；README「在你的 Mac 上跑」） -->
- **`~/.vibench`**（可用 `VIBENCH_HOME` 改位置，目录权限仅自己可读）：数据库、日志、Agent 交上来的文件、worktree、备份、程序和配置都在这里。
- **`~/.agents/coordinator.yaml`**：Coordinator 和各角色的模型配置（如果项目里有 `.agents/coordinator.yaml`，会整份替换它）。
- **性能记录**（`~/.vibench/logs/perf`）：每次操作花了多久、哪里停顿过、报错的种类和内存用量，手机网页上的用时也传回这台 Mac 记下。里面没有对话内容、标题、名字和完整路径，不上传，最多留 30 天，见[Vibench 很卡、很慢](troubleshooting.md#vibench-很卡很慢)。
- **你的本地项目和各家 Agent 目录**：Agent 直接读写你添加的本地仓库或项目文件夹；各家 Agent 自己的会话记录留在它们各自的目录里。

包括后台服务、终端配置、命令行凭据、可选外部路径和浏览器站点数据在内的完整清单，见[卸载与数据位置](uninstall.md#vibench-在你的-mac-上存了哪些数据)。

## 会离开你的 Mac 的

<!-- 意图：逐条列全。每条写：去哪、带什么、能不能关。 -->
<!-- 贯穿：G1 -->
<!-- 事实：Agent 和它自己的模型服务商通信，和你平时用它一样；Vibench 不转发你和 Agent 的对话（facts: H1、P2） -->
<!-- 事实：每天查一次新版：向 app.vibench.dev/release.json 发一个普通请求，不带版本、设备 ID、账号，对方看得到 IP；可以关：vibench config set update.check false（facts: C-upd-1、C-upd-2、C-upd-3） -->
<!-- 事实：升级时从 GitHub Releases 下载安装包（facts: C-up-7）；主机是稳定版时，Linux 和 Intel Mac 设备的程序由主机给出校验值、跳转到 GitHub 下载（kb/docs/multi-device.md「程序从哪来」） -->
<!-- 事实：加入中转后，Mac 主动连 relay.vibench.dev，手机经它连回来；内容端到端加密（facts: P2、P3） -->
<!-- 事实：你开了通知时，通知加密后经 Apple 等推送服务送到手机，推送服务只看得到地址、时效、时间和大小这类元数据（facts: P4b） -->
<!-- 事实：你在设置里测试 Claude API Key 时，会请求 api.anthropic.com（facts: P2） -->
<!-- 事实：Agent 交上来的网页如果引用了常见的 CDN（cdnjs、jsDelivr、unpkg 等），你打开时浏览器会去加载（facts: P2c） -->
<!-- 事实：没有用量统计，没有错误上报（facts: P2b，全仓库搜索） -->
<!-- 事实：apps/dispatcher/src/agents/releases.ts 三家的地址，maintenance.ts 用 curl 读；只有打开「模型」页面才查（apps/web/src/features/models/use-agent-versions.ts）；Homebrew、npm 和应用自带的不查 -->
<!-- 事实：Tailscale 直连用同一条 Noise 隧道（remote-access.md「用 Tailscale 直连」）；局域网入口是明文 HTTP（remote-access.md「为什么不推荐用局域网 IP」；apps/cli/src/admin/web-bind.ts） -->
- **Agent 与自己的模型服务商通信**：Claude Code、Codex、Antigravity、Pi 照常连各自的模型服务商，和你平时在终端里用它们一样。Vibench 不转发你和 Agent 的对话。
- **每天查一次新版**：向 `https://app.vibench.dev/release.json` 发一个普通请求，不带版本、设备编号和账号（对方能看到 IP）。可以在终端运行 `~/.vibench/bin/vibench config set update.check false`，再运行 `~/.vibench/bin/vibench service restart server` 重启主服务后生效。
- **升级下载**：你点「下载更新」或运行升级命令时，从 GitHub Releases 下载安装包。Linux 机器和 Intel 芯片的 Mac 作为设备接入时，也从那里下载自己要用的程序，之后自动升级时也从那里下载；接入了这些设备的 Mac 会向 GitHub 查它们的程序好了没有。检查和下载更新时直连不通，会改用你给 Vibench 设过的代理或系统设置里的代理。
- **查 Agent 的新版本**：你打开「模型」页面时，会向各家 Agent 自己的发布地址查一次最新版本号：Claude Code 是 `downloads.claude.ai`，Codex 是 `releases.openai.com`，Antigravity 是它的自动更新服务，Pi 是 `pi.dev`。装了 Pi 时，读它的模型列表前还会运行一次 `pi update --models`，由 Pi 自己联网刷新型号。对方能看到 IP。用 Homebrew、npm 装的或应用自带的不查；不打开这个页面就不会查。
- **手机中转**：你主动加入中转后，Mac 会连上 `relay.vibench.dev`，手机经它连回来；内容端到端加密。
- **Tailscale 直连**（默认关闭）：你开启后，设备经 Tailscale 直接连到 Mac，内容同样端到端加密，见[远程访问](remote-access.md#用-tailscale-直连)。
- **局域网入口**（默认关闭）：你开启后，同一网络里的设备可以直接打开 Mac 上的网页，但内容不加密，能监听这段网络的人看得到密码和页面内容，见[为什么不推荐用局域网 IP](remote-access.md#为什么不推荐用局域网-ip)。
- **通知**：你开了通知、页面又都关着时，通知加密后经 Apple、Google 等推送服务送到你的设备，推送服务只看得到地址、时效、时间和大小这类元数据。页面开着时由页面自己弹，不经过推送服务。
- **测试 Claude API Key**：你在设置里测试 Claude API Key 时，会请求 `api.anthropic.com`。
- **外部 CDN**：Agent 交上来的 HTML 网页如果引用了常见 CDN（如 cdnjs、jsDelivr、unpkg、Google Fonts 等），你打开时浏览器会去加载。

没有用量统计，也没有错误上报。内置的「反馈问题」和终端诊断命令也只在本机生成纯文本预览，由你检查、复制并手动发送，不会自动外发。「提功能建议」打开 GitHub 的新建 Issue 页，链接里只有固定的标题和模板，不含版本、账号、项目或对话；你在 GitHub 上提交后才会公开。

## 中转看得到什么

中转会保存一个由这台 Mac 的硬件标识算出的指纹，只用来认出重装后重新加入的同一台 Mac。中转收不到硬件标识原文，也无法从指纹还原它。

<!-- 意图：用户最担心的一环，单独写清楚：看得到什么、看不到什么。 -->
<!-- 事实：手机和 Mac 之间用 Noise 协议端到端加密，手机记住 Mac 的公钥，对不上就拒绝连接；中转不解密，只转发（facts: P3） -->
<!-- 事实：中转看得到：Mac 的编号、加入和最近在线的时间、流量的字节数、连接方的 IP（用于限流）、每一帧的时间和大小；看不到内容（facts: P3b） -->
<!-- 事实：app.vibench.dev 只提供网页的代码，你的数据不经过它（facts: P3c） -->
手机和 Mac 之间用 Noise 协议端到端加密：手机记住 Mac 的公钥，对不上就拒绝连接；中转不解密，只原样转发。`app.vibench.dev` 只提供网页的代码，你的数据不经过它。

| 中转看得到 | 中转看不到 |
|---|---|
| 这台 Mac 的编号、加入和最近在线的时间 | 你和 Agent 的对话内容 |
| 流量的字节数 | 项目代码、方案、提问和交上来的文件 |
| 连接方的 IP（用于限流）、每一帧的时间和大小 | 任何经加密隧道传输的业务内容 |

## Agent 在你的 Mac 上能做什么

<!-- 贯穿：G3 -->
<!-- 事实：Vibench 里的 Agent 有完整权限，不会每一步停下来问你，和你在终端里放手让它做一样；例外是计划模式和几种只读的整理会话（facts: P6） -->
<!-- 事实：它能碰到什么，取决于你给 Vibench.app 的系统授权；每项授权的作用和代价见第一次设置第 1 步（facts: U-perm-0…U-perm-8） -->
<!-- 事实：完全磁盘访问的代价：所有会话里的 Agent 都能读你的邮件、信息和 Safari 数据（facts: U-perm-2） -->
<!-- 事实：Vibench.app 不申请麦克风和摄像头，也不申请定位（facts: P5） -->
<!-- 事实：通讯录、日历、照片要等 Agent 第一次用到时由 macOS 单独问你，授权后对别的 Vibench 会话也生效（facts: U-perm-8） -->
执行任务的 Worker 在你的 Mac 上有完整权限，不会每一步停下来问你，和你在终端里放手让它做一样。部分会话会收窄范围或工具：Coordinator 默认隔离项目、不给项目读写环境；即使允许它读项目（在开工选项把「读项目」切成「可以读」，或在配置文件 `coordinator` 下设 `read_project: true`），三家 Agent 也都会具备查项目文件和执行命令的能力，且不逐次询问权限，禁止改文件靠提示词约束。只读角色（如内置的 advisor 用 Claude 运行时）、计划模式和几种只读的整理会话也会限制内置工具或行为。Agent 能碰到哪些系统资源，取决于你给 `Vibench.app` 的系统授权，每项授权的作用和不开的后果见[第一次设置](setup.md#第-1-步系统授权)。

**打开「完全磁盘访问」的代价是：所有会话里的 Agent 都能读你的邮件、信息和 Safari 数据。**

`Vibench.app` 不申请麦克风、摄像头和定位。通讯录、日历、照片不会预先打开，要等 Agent 第一次用到时由 macOS 单独问你；授权后对其他 Vibench 会话也生效。

系统授权随时可以在 macOS 的「系统设置」→「隐私与安全性」里关掉，也可以从右上角的菜单进「设备」，点这台 Mac 的名字，在「系统授权」里查看和补开。

## 登录

<!-- 事实：Mac 上的浏览器用你在终端设的用户名和密码登录，一台 Mac 一个账号（facts: C-setup-1、P4） -->
<!-- 事实：手机用通行密钥登录，敏感操作要 5 分钟内再验一次；删掉一把通行密钥，用它的设备立刻失去访问（facts: P4；apps/web/src/features/account/PasskeySection.tsx:33） -->
<!-- 事实：vibench user 查用户名，vibench user <用户名> 重设密码，改完原来的登录都会退出（apps/cli/src/admin/ops.ts 的 userCommand） -->
- **Mac 上的浏览器**：用你在终端里设的用户名和密码登录，一台 Mac 一个账号。
- **手机**：用通行密钥登录，敏感操作要求 5 分钟内再验一次；删掉一把通行密钥，用它的设备会立刻失去访问。
- **查用户名、改密码**：在 Mac 的终端运行 `~/.vibench/bin/vibench user` 查用户名，运行 `~/.vibench/bin/vibench user <用户名>` 重设密码，改完后原来的登录都会退出。

## 反馈与诊断摘要

<!-- 事实：T84（apps/web/src/lib/diagnostics.ts、feedback-session.ts、components/Feedback.tsx）与 T85（apps/cli/src/admin/diagnostics.ts、diagnostic-events.ts）自 1.1.2 稳定版启用 -->
自 Vibench 1.1.2 起，为方便你在出问题时保留刚才的现场，内置了两项仅在本机运行的诊断机制（1.1.1 及更早版本尚未提供，升级后可用）：

- **网页异常的保留范围**：仅在**已登录**后的**当前标签页内存**中，保留最近 **10 分钟**、至多 **20 条**限定种类的异常与恢复记录——包括读写请求的失败类别、HTTP `4xx` / `5xx` 状态档、连接与推送通道状态变化、重连次数，以及写请求「结果未确认」计数。**不保留**请求路径、查询参数、请求头、请求体、响应体、错误原文、堆栈、对话内容、代码或凭据。这项内存记录与 Debug 模式开关无关，不会自动发送，也不会写入本地磁盘。
- **网页异常与预览的清除时机**：
  - 内存里的异常满 10 分钟自动淘汰（定时清理，写入、读取或切回前台时也会再清一次），超过 20 条时丢弃最早的记录。
  - 刷新或关闭当前标签页立即清空。
  - 退出登录、登录失效、切换账号、断开或忘掉主机，或同源其他标签页发生登录变更时，立即清空记录、关闭已打开的反馈预览，并丢弃上一代请求迟到的失败回调（重新确认登录前不再记录）。
  - 打开的反馈预览在关闭弹窗时立即丢弃；从 Coordinator 标题菜单打开的专属预览，在切换 Coordinator 或关闭 Debug 模式时也会立即清除。
  - **已复制到系统剪贴板的内容、你自行提交到 GitHub 或发往邮箱的内容，无法由 Vibench 自动清除或撤回。**
- **终端诊断的读取与复制范围**：`~/.vibench/bin/vibench diagnostics` 仅在 Agent 会话外的本机只读运行，默认**不读取日志**，只汇总安装版本、升级中断阶段、服务运行状态与重启次数、本机监听、设备在线和就绪状态，以及缺失的建议系统授权类别。只有你显式运行 `~/.vibench/bin/vibench diagnostics --events` 时，才限量只读当前主服务和设备服务两份日志的末尾（每份最多 256 KiB，拒绝符号链接、不追轮转文件），且只统计最近 10 分钟内已知的 5 类主机故障计数，不输出日志原文、路径、账号、设备名、配置或中转身份。复制时请只复制两条标记之间的内容，详见[出问题怎么办 · 还是不行](troubleshooting.md#还是不行)。

## 我们收到的

<!-- 事实：申请需勾选同意，邮箱用途和承诺按 Q242、Q245 定稿，联系地址按 Q243 确认（survey/form.json 的 privacy、consent，publish/worker/validate.ts） -->
首页不收邮箱。官方中转已开放申请：只有在你前往[调查页](/survey)填写新版调查并勾选同意说明时，维护者才会收到你的答卷和邮箱。答卷用来了解大家如何使用 Agent。邮箱只用来处理你的申请和与你联系：发验证码和准入码、核对你查看申请时的身份、安排排队、发送重要的服务通知，以及在需要时就你的留言回复你。邮箱不会公开，不会提供给他人，也不会用来发推广邮件；提交申请不会订阅任何更新邮件。维护者只会用 `vibench-support@intake.llc` 就留言联系你。

<!-- 事实：服务名称见 survey/form.json 的 delivery（Q245） -->
保管和发信用到三项服务：

<!-- 事实：publish/worker/migrations/0001_answers.sql 的 answers 表和 wrangler.jsonc 的 D1 绑定 -->
- **Cloudflare**：保存答卷和邮箱的数据库。
<!-- 事实：publish/worker/export-route.ts 从 v6 导出答卷，CASE 按 MIN_EMAIL_VERSION 从 v7 取邮箱，exportTabs 的 email 开关只给答卷加列；共享范围见 publish/sheets/README.md -->
- **Google 表格**：一份只有维护者能看的表格，维护者在里面看答卷和邮箱。
<!-- 事实：publish/worker/mail.ts 的发信请求和 publish/worker/access.ts 的发送限制，见 publish/README.md -->
- **Resend**：发邮件。只处理收件地址和邮件正文，不会收到你的调查回答。系统对每个邮箱设有发信间隔和次数限制，全站另有防滥用上限，且不承诺每封邮件都能送达。

<!-- 事实：publish/worker/sync.ts 同步成员编号，survey/form.json 的 privacy 限一台 Mac -->
官方中转只通过成员编号关联主机，不接收答卷或邮箱。一个邮箱限一台主机。

开放自动发码前提交的旧版答卷和邮箱仍保存在 Vibench 的 Cloudflare 数据库里，由维护者人工核对，不会自动转交邮件服务 Resend，也不会自动补发。

当你主动向 [GitHub Issues]({repo}/issues) 或支持邮箱 `vibench-support@intake.llc` 提交问题反馈、安全报告或中转资格咨询时，维护者会收到你自行发送的内容。私下诊断摘要虽不含对话、代码、日志原文或凭据，但仍可能包含使用时间、网络方式、授权缺失类别和工作规模等信息，**并非匿名**。邮件不保证保密，外部邮箱服务与 GitHub 各自按其平台规则保存记录；普通故障不套用安全漏洞的响应时限，我们也不对邮箱内容承诺特定的留存期限。维护者如需把你提供的原文或附件转交给他人或写入公开记录，会另行征得你的同意。

## 删除

<!-- 事实：普通卸载留数据和主机身份；vibench uninstall --full [--dry-run] 彻底卸载并支持逐项选择可选项；--purge-data --yes 沿用旧清数据范围（A56-1） -->
要删除答卷、邮箱或邮件投递记录，请用申请邮箱写信给 `vibench-support@intake.llc`，注明是否同时退出中转，请勿在邮件中附上准入码。

<!-- 事实：维护者按 publish/README.md「核对和删除」和 publish/sheets/README.md「处理删除请求」清理，含换表和永久删除旧表（Q208、Q240、Q245） -->
维护者会把它们从上面几项服务里一并删除。

- **只移除程序、保留数据**：运行 `~/.vibench/bin/vibench uninstall`，会保留本地数据库、日志、备份、worktree 和这台 Mac 的主机身份（配置先备份），方便重装。
- **彻底卸载（Vibench 1.1.2 起）**：先运行 `~/.vibench/bin/vibench uninstall --full --dry-run` 只读预览全部将删项、可选项与外部残留，再在真实终端运行 `~/.vibench/bin/vibench uninstall --full` 逐项选择终端软链接配置、全局偏好、命令行凭据和系统授权（默认全部保留），输入 `uninstall` 确认。旧脚本仍可沿用 `~/.vibench/bin/vibench uninstall --purge-data --yes`（仅删服务与安装根目录）。

删除本地主机身份后，手机和其他设备都要重新配对；**本地清理不会释放官方中转名额**。这台 Mac 可以用原准入码重新加入，换机请联系维护者。浏览器和手机端站点数据、通行密钥及各家 Agent 自己的目录不会自动清除。完整数据位置清单、核对步骤与注意事项见[卸载与数据位置](uninstall.md)。
