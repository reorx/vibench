---
title: Vibench 的|全平台客户端架构
summary: 在一台 Mac 上安装 Vibench，就能在你所有设备上获得如云服务般随时随地的使用体验。这篇讲 Vibench 如何设计全平台架构，以及为什么 PWA 而非 Electron 是最优解。
date: 2026-12-27
cover: images/cover.png
---

<!--
开头由 Fable 照后文的口气写，最后一句带到紧跟着的架构图，挪图时一起改。封面和架构图的源稿在 art/，改完运行 art/render.py 导出。图里屏幕上是真实的主界面，项目和内容是编的，由 art/shots.py 拍，产品界面变了要重拍。
用词：架构叫「B/S 架构」，界面叫「Web 前端」，各平台的安装方式叫「PWA」，页面发给 Server 的叫「请求」，动作写「安装 App」。
事实和出处
- 本机入口、中转、直连、首次都要经中转配对、直连的加密：docs/pages/remote-access.md
- iPhone 先加到主屏幕、Safari 和主屏幕 App 存储分开、只有主屏幕 App 收得到通知：docs/pages/phone.md
- app.vibench.dev 只提供网页代码，中转看不到内容：docs/pages/privacy.md
- 配对时记住 Mac 的公钥，对不上就拒绝连接：docs/pages/privacy.md「中转看得到什么」
- 手机用和 Mac 配套的网页，所以改动要等 Mac 更新后各端才用上：docs/pages/phone.md「Mac 升级前后」
- Vibench.app 是原生程序、没有窗口，系统权限记在它名下，Agent 由它启动的后台程序运行：docs/pages/install.md「装了什么、在哪」、docs/pages/setup.md「第 1 步」、deploy/release/app/main.c
- 两个后台服务登录后自动启动：docs/pages/install.md
- 选项目文件夹时，系统选择器由 Mac 上的后台打开：apps/dispatcher/src/commands/dialog.ts
- Electron 打包 Chromium 和 Node.js、每 8 周一个大版本、只支持最新三个、要跟着升级修漏洞：electronjs.org/docs/latest/tutorial/electron-timelines、同站 tutorial/security
-->

Vibench 只装在你的一台 Mac 上，Agent 在这里干活，数据也只有这里的一份。可你用它的时候，不必守在这台 Mac 前：拿起手机，或者换到另一台电脑，打开的还是同一个 Vibench，进展也接得上。

能这样用，是因为各台设备打开的都是同一套 Web 前端，发出的请求最后都回到你的 Mac。下面这张图画的就是这个结构。

![架构图。手机、另一台电脑和你的 Mac 打开的都是同一套 Web 前端。手机和另一台电脑的请求经官方中转或 Tailscale 到达你的 Mac，两条路都端到端加密；Mac 自己的请求不出本机。所有请求的终点都是 Mac 上的 Vibench Server，它下面是运行 Agent 的原生后台程序 Vibench.app。](images/architecture.png "蓝线是各台设备发出的请求，终点都是你 Mac 上的 Vibench Server。4638 是默认的网页端口。")

## 前端只管显示和操作，干活的都留在你的 Mac 上

Vibench 用的是 B/S 架构（浏览器／服务器），前后端是分开的。Web 前端就是一套网页，看进展、审方案、回消息都在这上面。

后端只跑在你的 Mac 上，分两块。Vibench Server 负责会话、用户数据和任务调度；Vibench.app 是个没有窗口的原生后台程序，你在 macOS 里授予的系统权限都记在它名下，Claude Code、Codex 这些 Agent 也由它运行。读写项目文件、执行命令、截屏，全在这一层完成。

这些重活都在后台跑，关掉窗口只是收起界面，Agent 手上的事照常往前走。出门前要留意的只有 Mac 本身：它一旦休眠或断网，外面哪台设备都连不回来，记得让它保持唤醒、连着网。

## 不管从哪台设备打开，请求都回到你自己的 Mac

你在界面上的每一步操作，都会变成请求发往 Vibench Server。换到不同设备，差别只在请求走哪条路：

- **在这台 Mac 上。** 用 Chrome 打开 `http://localhost:4638`，请求不出本机，直接到 Vibench Server。
- **在手机或另一台电脑上。** 打开 `app.vibench.dev`。这个网站只提供网页代码，你的项目和对话都不经过它。请求默认走官方中转，发出前就在你的设备上加密，回到你的 Mac 才解开，中转只转发密文，看不到里面的内容。
- **设备和 Mac 在同一个 Tailscale 网络里。** 可以开启直连，让请求绕开官方中转直接到达 Mac，加密方式不变。

首次远程使用，都要先经官方中转配对。设备会记住这台 Mac 的公钥，之后每次连接都会核对，对不上就拒绝。怎么开启和切换，见[远程访问](/docs/remote-access)。

因为读写的始终是 Mac 上那一份数据，切到哪台设备看到的都是最新进展，顺手接着往下做就行。

## 手机、电脑都要用，那必须是 PWA

Agent 干活的时候，你未必守在电脑前。方案写好了，或者有事要你拍板，最先叫到你的往往是手机。对 Vibench 来说，手机和另一台电脑都是日常要用的客户端，前端选什么技术，得先能同时照顾好它们。

我没打算给每个平台各写一套原生客户端。Web 前端天生跨设备，做成 PWA（渐进式 Web 应用）之后，还能像 App 一样安装，有独立的图标和窗口，也能收到系统通知。

同一套界面会跟着屏幕尺寸自动调整。坐在桌前屏幕宽，长方案和改动细节可以摊开细看；出门在外点开通知，随手就能看方案、回消息。我改完一次审阅流程，等你的 Mac 更新后，各台设备就跟着一起用上了，换一台打开也不用重新适应。

在 iPhone 上安装 App 要留意顺序：先在 Safari 的分享菜单里选「添加到主屏幕」，再从主屏幕打开 Vibench 完成配对、允许通知。具体步骤见[在手机上用](/docs/phone)。

## 为什么不使用 Electron

我并没有刻意回避 Electron，只是按 Vibench 现在的架构算下来，用 PWA 的收益更高。

Electron 只覆盖 macOS、Windows 和 Linux 桌面。只要手机和多设备还是日常用法，这套 Web 前端和 PWA 无论如何都得做好。在这之外，桌面上再套一层 Electron，还能多换来什么？

桌面端选 Electron，通常是为了拿到更完整的系统权限和功能。可在 Vibench 里，后端本来就有 Vibench Server 和原生后台程序 Vibench.app，这些能力早就有着落了。

| 桌面应用要的能力 | Vibench 里由谁来做 |
| --- | --- |
| 读写项目文件、执行命令 | 原生后台程序 Vibench.app |
| 截屏、操作其他 App、打开系统选择器 | 原生后台程序 Vibench.app |
| 关掉窗口继续工作、登录后自动启动 | Vibench Server 和 Vibench.app，都在后台运行 |
| 独立窗口、程序坞图标、系统通知 | PWA |

> 前后端分得足够彻底，系统能力就不必绑在窗口上。

Electron 几乎带不来额外收益，反而成了维护负担。它要把一份 Chromium 和 Node.js 打包进应用，[每 8 周出一个大版本，官方只支持最新的三个](https://www.electronjs.org/docs/latest/tutorial/electron-timelines)。用上它，就得一直跟着升级补漏洞，再多扛一套桌面端的打包、签名和更新。这些精力，我更愿意花在后端能力和审阅体验上。

## PWA 值得被更多场景考虑

PWA 常常被低估，不少人一提它，下意识觉得就是网页凑合套个壳。如果你也在做类似的工具，选型时不妨对照这几条：

- 用户需要从手机和不同的电脑接入
- 前后端分开，重活都集中在后端
- 使用时本来就要在线
- 需要的系统权限可以放进后端，界面很少用到

Vibench 刚好四条全占。只要这些条件同时成立，一套 Web 前端就能覆盖桌面和手机，省下多端重复开发的时间，各端体验也自然一致，PWA 完全值得放在首选。

反过来，如果你的产品只在桌面上用，也没有独立后端，选 Electron 很自然。要是界面本身离不开系统能力，或者主要工作得长时间离线完成，就该重新权衡 Electron 和原生客户端了。
