---
created: 2026-12-09
tags:
  - live
  - verification
  - passkey
  - login
---

# agent 在 live 页面上做验证

写给要在 live 的页面上点一点的 agent，和想撤销它的用户。live 的托管页面上有 agent 专用的通行密钥，账号页「通行密钥」里叫「**Agent 走查**」（`app.vibench.dev`，2026-12-09 建）和「**Agent 走查（nightly）**」（`nightly.vibench.dev`）。它由 Chromium 的虚拟验证器持有，用配对链接添加、在账号页删除，和别的通行密钥一样，没有旁路接口。

## 撤销（给用户）

账号页 →「通行密钥」→「Agent 走查」右边的删除 →「确认删除」。本机入口和手机上都能做（手机上要再过一次 Face ID）。删掉后它开着的页面立刻回到登录页，之后登不上。别的通行密钥不受影响。

账号页那一行的「最近使用」是它上次用通行密钥登录的时间。登录状态留在浏览器资料里时不会重新登录，所以实际使用可能比这个时间晚。

## 密钥绑定在站点上

一把通行密钥只认建它的那个站点（主机按 `server.web_origin` 的域名核对），换站点要另建一把。日常发布只发 `nightly.vibench.dev`，live 的 `server.web_origin` 也是它，所以日常用 nightly 那把，带 `--dir ~/.config/vibench-live-browser-nightly`。不带 `--dir` 是 app 站那把。

live 现在认哪个站点：`curl -s -H 'X-Vibench-Api-Version: <API 版本>' -H 'X-Vibench-Tunnel-Version: 1' http://127.0.0.1:4630/api/auth/methods` 的 `webOrigin`（版本号先从 `/api/version` 取）。

站点上的网页比主机旧（例如稳定版 app 站还没发，主机已经是 nightly 的版本）时，页面停在「暂时不能使用」，上方写「网页还没有新版本」和两边的 API、隧道、构建。`open` 遇到它就把这几行打出来退出，登录不了；换用对应站点的那把，或等那个站点发布。

## 用法

在 `apps/e2e` 里运行。`open` 一直占着进程，agent 放到后台跑。

```sh
pnpm live-browser open --dir ~/.config/vibench-live-browser-nightly   # 打印「已登录」之后可以用了；默认 CDP 端口 9333，--port 可换，--headed 有界面
export AGENT_BROWSER_SESSION=<自己的名字>
agent-browser --cdp 9333 snapshot -i   # 之后的操作都带 --cdp 9333
agent-browser --cdp 9333 screenshot <路径>
```

发布改了接口版本以后第一次 `open`，页面写着「正在下载新版本」时，工具会当成停用退出，新网页来不及装好，再开几次也一样（2026-12-24 遇到）。用同一份浏览器资料打开页面、不动它，等它自己刷新（那次约 6 秒），之后 `open` 就正常。

用完先结束 `open` 进程（Ctrl-C，或停掉后台任务），再 `agent-browser close`。

- 页面是 1440×900 的桌面宽度（Coordinator 页面窄屏打不开）。
- 一次只开一个：浏览器资料只有一份。开之前端口 9333 上不应当已经有别的浏览器。
- 通行密钥只在 `open` 打开的那个标签页里能用。页面要求「用通行密钥确认」时直接点，会自动通过。
- `open` 开着时，本机任何进程都能经 CDP 端口操作这个已登录的页面，所以用完就关。
- 登录闲置 30 天到期，`open` 会自己用通行密钥重新登录。

## agent 要守的

**这个登录和用户本人的权限一样**，包括要补验的敏感操作（虚拟验证器自动通过）。页面上没有更低的权限档。

- 只做当前任务要验的事。改 live 数据、发布类操作照根 `AGENTS.md`「正式环境」和任务给的授权。
- 不删、不改别的通行密钥；不动命令行客户端、设备授权、Claude API Key、通知订阅；不生成配对链接；不点「断开这台主机」。任务就是验这些时先问用户。
- **登不上、提示主机不认识这把通行密钥时，不要自己重建**。用户删掉它就是撤销了授权，问过用户再建。

## 建与重建

```sh
pnpm live-browser setup --dir ~/.config/vibench-live-browser-nightly --name 'Agent 走查（nightly）'
# 向 live 要一条配对链接（vibench pair-link），用虚拟验证器添加这把密钥
```

`vibench pair-link` 是管理命令，Agent 会话里会被拒绝，所以 `setup` 由用户在自己的终端里运行（先经用户同意）。建之前先确认 live 的 `webOrigin` 是要建的那个站点。

撤销之后重建（先经用户同意）：`pnpm live-browser forget`（删掉本机的旧资料），再 `setup`。`setup` 会作废还没用过的配对链接。`setup` 中途失败时看一眼账号页，多出来的「Agent 走查」删掉再来。

主机重新加入中转、换了托管网址之后，旧的通行密钥不能再用，同样 `forget` 再 `setup`。

## 凭据在哪

`~/.config/vibench-live-browser/`（app 站那把）和 `~/.config/vibench-live-browser-nightly/`（nightly 那把），目录都是 0700：`passkey.json`（0600，通行密钥的私钥）和 `profile/`（浏览器资料，里面有配对和登录状态）。拿到它的人可以从任何地方经中转登录这台主机：不复制到别处，内容不写进总结、日志或仓库。怀疑泄露就在账号页删掉那把通行密钥。

## 本机入口为什么没有

`https://vibench-live.localhost`（和 `http://127.0.0.1:4638`）只认密码登录，一台主机只有一个账号。给 agent 用就只能是用户自己的密码，没法单独撤销，所以没做。要做得改产品，例如让本机入口也接受一种可单独撤销的浏览器登录。

两个入口是同一套 Web 代码和同一份数据，页面验证走托管页面即可。只在本机入口才有的行为（密码登录本身、不经中转的推送与下载）这样验不到。

## 代码

`apps/e2e/src/live-browser.ts`。用 `pnpm stack up --hosted` 试它：`pnpm -s stack passkey-link | pnpm -s live-browser setup --link - --dir <临时目录>`，之后 `open --dir <临时目录>`。
