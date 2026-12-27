---
title: 远程访问
summary: 从手机或另一台电脑连回 Mac，选择官方中转或 Tailscale 直连，排查直连问题
order: 7
group: 查阅
---

<!-- 意图：先按设备选入口，再解释同一个托管网页的两条连接路径。事实：phone.md、privacy.md「中转看得到什么」、kb/docs/web/hosted.md「连接方式与直连」、kb/docs/deployment.md「浏览器入口做了什么」。 -->
想从手机或另一台电脑连回 Mac，先用官方中转。如果两边都在用 Tailscale，还可以开启直连，减少网页和 Mac 之间的连接延迟。

| 用什么方式 | 在哪用 | 需要什么 | 数据怎么传 | 通知和 App |
| --- | --- | --- | --- | --- |
| 官方中转（默认） | 手机或其他电脑，两边能上网就行 | Mac 加入中转，设备配对 | 端到端加密，经中转转发 | 支持 |
| Tailscale 直连 | 手机或其他电脑，两边在同一个 Tailscale 网络里 | 先加入中转并配对，再开直连 | 端到端加密，直接到 Mac | 支持 |
| Mac 本机网页 | 运行 Vibench 的 Mac | 登录密码 | 只在本机传输 | 能[在这台 Mac 上安装 App](setup.md#第-7-步安装-app)，[通知](notifications.md)只到这台 Mac |

## 经官方中转

<!-- 事实：phone.md「让 Mac 加入中转」「配对」「离开时让 Mac 开着」、privacy.md「中转看得到什么」、kb/docs/deployment.md「主机加入中转」。 -->
用准入码[让 Mac 加入中转](phone.md#让-mac-加入中转)，再给手机或另一台电脑[配对](phone.md#配对)，登记登录用的通行密钥。官方中转最多容纳 300 台 Mac。用 iPhone 收通知，记得[先加到主屏幕](phone.md#iphone-要先加到主屏幕)，再在主屏幕 App 里配对。

以后打开 [app.vibench.dev](https://app.vibench.dev) 或主屏幕 App 就能用。Mac 要保持唤醒、联网，它会主动连接 `relay.vibench.dev`。每次请求都经过中转，多走一程可能会慢一些。中转只转发密文，设备会核对配对时记住的 Mac 公钥。详见[中转看得到什么](privacy.md#中转看得到什么)。

在 Mac 的终端运行以下命令查看连接状态。

```sh
~/.vibench/bin/vibench relay status
```

<!-- 事实：apps/server/src/cli/relay.ts 的 confirmation_required、apps/cli/src/admin/ops.ts 的 relayCommand。 -->
想暂停中转，运行 `~/.vibench/bin/vibench relay off`，设置会保留。恢复时运行 `~/.vibench/bin/vibench relay on`。如果退出中转后再加入，所有设备都要重新配对。

## 用 Tailscale 直连

<!-- 事实：kb/docs/deployment.md「Tailscale 直连」、apps/cli/src/admin/direct.ts、kb/docs/web/hosted.md「连接方式与直连」。 -->
**直连也要先用准入码加入中转。** Mac 在中转登记身份，设备经中转配对。开启直连后，你仍然打开同一个托管网页，网页通过 Tailscale 直接连到 Mac。加密方式不变，传输工作内容时不再受中转快慢的影响。

### 在 Mac 上开启

确认 Mac 上的 Vibench 正在运行，Mac 和要用的设备都装了 Tailscale，登录了同一个网络（tailnet）。在 Tailscale 管理后台的 DNS 页打开「HTTPS Certificates」，然后在 Mac 的终端运行：

```sh
~/.vibench/bin/vibench direct on
```

第一次可能要等证书签发，命令最多等约 60 秒。如果提示证书还没签下来，稍后再运行一次。成功后会打印直连地址，网页会自己获取，不用手动填。

### 在手机或另一台电脑上切换

<!-- 事实：kb/docs/web/hosted.md「第一次的选择」「设成直连后连不上」、apps/web/src/pages/ConnectionPage.tsx、apps/web/src/lib/tunnel/connection-notice.ts。 -->
每台设备配对后，第一次拿到直连地址时会自动试一次。通了就记住直连，不通就记住中转。之后想切换，在托管网页的菜单里点「连接方式」，进入「连接」页选「中转」或「直连」。连接异常时，菜单里同一处显示「连接状态」。

**设成直连后，连不上时，网页不会自动切回中转。** 想先接着用，点「改用中转」。

### 直连连不上怎么办

<!-- 事实：kb/plans/2026-12-04-hosted-direct-connect/research/{browser-limits,spike-results}.md、kb/docs/deployment.md「Tailscale 直连」。iPhone VPN 冲突按 Q231 作为常见情况提示，未实测。 -->
- 先看 Mac 有没有睡眠，两边的 Tailscale 是否都已连接。
- 在电脑上用 Chrome 147 或更高版本，第一次提示「访问本地网络」时点允许。拒绝过的话，到 `app.vibench.dev` 的网站设置里改。
- iPhone 通常同一时间只能开一个 VPN。打开代理 App 可能会断开 Tailscale，反过来也一样。两个都要用时，建议改用中转。
- 如果代理软件把 Mac 的 `ts.net` 域名解析成了虚拟 IP（fake-IP），可以在 Clash 的 `fake-ip-filter` 里加 `+.ts.net`，或把 `ts.net` 的 DNS 查询交给 `100.100.100.100`。也可以在 hosts 里把 Mac 的完整 `ts.net` 域名指向它的 Tailscale IP。

### 查看状态或关闭直连

<!-- 事实：kb/docs/deployment.md「Tailscale 直连」、apps/cli/src/admin/direct.ts。 -->
在 Mac 的终端查看直连地址、监听端口、直连设备数和 Tailscale 转发状态：

```sh
~/.vibench/bin/vibench direct status
```

如果默认端口 4632 被占用，选一个空闲端口替换下面的 4633，再依次运行：

```sh
~/.vibench/bin/vibench config set server.direct_port 4633
~/.vibench/bin/vibench service restart server
~/.vibench/bin/vibench direct on
```

暂停中转后，已经用直连的设备还能用。还没选过连接方式的设备要等中转恢复，才能拿到地址试直连。要关闭直连并撤掉 Tailscale 转发，在 Mac 上运行：

```sh
~/.vibench/bin/vibench direct off
```

## 在 Mac 本机打开

<!-- 事实：kb/docs/deployment.md「HTTPS 与登录 cookie」「浏览器入口做了什么」、apps/web/src/pages/ConnectionPage.tsx。 -->
在运行 Vibench 的 Mac 上，如果配置了 Portless，优先打开安装时显示的 `https://名称.localhost`，用密码登录。这里不用准入码，「连接」页显示「本机入口」，没有中转和直连可选。

也可以用 Chrome 打开 `http://localhost:4638` 或 `http://127.0.0.1:4638`，用密码登录。改过端口就换成实际端口。Safari 在本机 HTTP 地址上无法保存带 `Secure` 标记的登录 cookie。

## 为什么不推荐用局域网 IP

<!-- 事实：默认只监听 127.0.0.1，设了 server.web_bind 才多开局域网监听，见 apps/server/src/runtime.ts 的 webServer、lanServer；允许的地址见 apps/server/src/http/web-entry.ts 的 webAddresses；明文的后果见 kb/docs/deployment.md「局域网入口」、kb/docs/server-api.md「敏感操作与补验」。 -->
网页入口默认只监听本机。没有开启局域网入口时，即使连着同一个 Wi-Fi，也不能把 `localhost` 换成 Mac 的局域网 IP 来访问。

用局域网 IP 通过明文 HTTP 访问，能监听这段网络流量的人就能看到密码、登录 cookie 和页面内容。检查请求里的主机名也挡不住拿到密码的人。

<!-- 事实：privacy.md「Agent 在你的 Mac 上能做什么」、kb/docs/server-api.md「敏感操作与补验」。 -->
拿到登录凭证的人可以让 Agent 在你的 Mac 上运行命令，还可以配对新设备、保存 Claude API Key。Agent 能访问哪些系统资源，取决于你给 Vibench 的[系统授权](privacy.md#agent-在你的-mac-上能做什么)。

浏览器不把 `http://192.168.1.10` 这样的地址当作安全上下文，无法接收通知、录提示音、安装主屏幕 App，复制内容也可能要手动操作。需要这些功能，建议用托管网页。

### 仍然要用时怎么开启

<!-- 只随包含 e5a8a0929（T205）和 1f75c9668（T206）的稳定版上线，见 docs/README.md「局域网 IP」。 -->
<!-- 事实：允许的地址和报错见 packages/connection/src/web-bind.ts；确认、「之后生效」的提示见 apps/cli/src/admin/config-command.ts 的 confirmWebBind、set；状态一行见 apps/cli/src/admin/status.ts 的 serverLines。2026-12-22 用编译出的命令行在临时安装目录里逐条跑过 set（确认、不确认、--yes、0.0.0.0、回环、公网、IPv6、Tailscale 地址）和 unset。 -->
<!-- 事实：其他主机名和 IP 一律 403，见 apps/server/src/http/web-entry.ts 的 webAddresses、kb/docs/deployment.md「局域网入口」。防火墙没有实测（开发机的防火墙是关的），所以写「可能」。 -->
<!-- 事实：「网络」「详细信息…」「IP地址」取自 macOS 26 系统设置的中文界面文字。 -->
只在你信任的网络里开启。先在 Mac 的「系统设置 → 网络」里选正在用的 Wi-Fi 或以太网，点「详细信息…」查看 IP 地址。把下面的 `192.168.1.20` 换成这个地址，在终端依次运行：

```sh
~/.vibench/bin/vibench config set server.web_bind 192.168.1.20
~/.vibench/bin/vibench service restart server
~/.vibench/bin/vibench status
```

第一条命令会提醒明文 HTTP 的风险，输入 `y` 确认。等状态里的「局域网入口」显示监听的地址，就可以在同一网络的其他设备上打开它，例如 `http://192.168.1.20:4638`，用 Vibench 的用户名和密码登录。如果打不开，macOS 防火墙可能拦住了传入连接。

这里只能填 Mac 自己的一个局域网或 Tailscale IPv4 地址，不能填 `0.0.0.0`、公网地址或 IPv6 地址。不要在路由器上把端口映射到公网。从公网 IP 或域名打开，包括用 DDNS 和内网穿透，都会被拒绝。

准入码也会明文经过局域网，建议在 Mac 本机网页里填。

### IP 变了怎么办

<!-- 事实：Server 启动时绑不上就记原因、每 10 秒重试，本机网页不受影响，见 apps/server/src/http/device-entry.ts 的 EntryListener、apps/server/test/web-entry.test.ts「局域网地址不在本机时」。运行中地址消失时监听不会自动关，状态仍写「监听」，所以不写「自动关闭」。 -->
Mac 换了网络，或路由器给它分配了新的 IP，原来的地址就打不开了。查到新的 IP，重新运行上面三条命令。不想每次都改，可以在路由器上给这台 Mac 固定 IP，路由器里常叫「DHCP 保留」或「静态地址分配」。

如果状态显示「没有监听上」和 `EADDRNOTAVAIL`，说明 Mac 现在没有你设置的那个 IP。Mac 本机网页照常能用，Vibench 每 10 秒重试一次，这个 IP 恢复后会自动开启。

### 关闭局域网入口

<!-- 事实：apps/cli/src/admin/config-command.ts 的 unset；重设密码会退出所有登录，见 apps/server/src/auth/service.ts 的 setUserHash。 -->
在 Mac 的终端依次运行：

```sh
~/.vibench/bin/vibench config unset server.web_bind
~/.vibench/bin/vibench service restart server
```

如果怀疑密码已经泄露，关闭后再[重设密码](troubleshooting.md#忘了用户名或密码)，已有的登录会全部退出。

## 其他办法

### 在另一台电脑上用 SSH 转发

<!-- 实测 2026-12-22：运行 Vibench 的是开发主机上的隔离 stack（master 1f75c9668，macOS 26，安全 cookie 开着），另一台是测试机（macOS 27.0.1，OpenSSH 10.3，Chrome 159 无头模式）。两台不在同一个局域网，SSH 走 Mac 的 Tailscale IP，用已有的密钥登录。端口是 stack 的随机端口，不是 4638。没测：局域网 IP 上的 SSH、密码登录 SSH、Windows、Linux、Safari。 -->
<!-- 实测结果：http://localhost:端口 登录成功、刷新后仍在登录、推送通道「已连接」、isSecureContext 为 true；两边端口不同时 403「无法用这个地址访问 Vibench」；端口被占时 ssh 报 Address already in use 但不退出；断开 ssh 后网页打不开。 -->
<!-- 事实：Host 必须是 localhost 或 127.0.0.1 加 Server 的实际网页端口，见 apps/server/src/http/web-entry.ts 的 webAddresses。「共享」「远程登录」「允许访问」取自 macOS 26 系统设置的中文界面文字。 -->
这个办法不用加入中转，也不用开启局域网入口，只适合电脑。网页内容经 SSH 加密传输，浏览器打开的是 `localhost`，没有上面局域网 IP 的安全上下文限制。

在运行 Vibench 的 Mac 上打开「系统设置 → 通用 → 共享 → 远程登录」，确认「允许访问」里有你的 macOS 账户。然后在另一台电脑的终端运行下面的命令，把 `用户名` 换成这个 macOS 账户的名称（不是 Vibench 的用户名），把 `192.168.1.20` 换成 Mac 的 IP。两边都在用 Tailscale 时，也可以填 Mac 的 Tailscale IP。

```sh
ssh -N -L 4638:127.0.0.1:4638 用户名@192.168.1.20
```

按提示登录后，终端不会再显示内容，让它一直开着。在这台电脑上用 Chrome 打开 `http://localhost:4638`，用 Vibench 的用户名和密码登录。用完在终端按 `Control+C` 断开。

命令里的两个端口必须相同，都是 Mac 本机网页的端口。改过端口就把两处一起换掉，否则网页会显示「无法用这个地址访问 Vibench」。如果终端提示 `Address already in use`，说明另一台电脑的这个端口已被占用，先按 `Control+C` 断开，退出占用端口的程序再试。如果占用它的是那台电脑自己的 Vibench，建议改用中转或直连。

我们在两台 Mac 之间用 Chrome 测过，没有测 Windows 和 Linux。
