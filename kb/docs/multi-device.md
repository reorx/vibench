---
created: 2026-10-21
updated: 2026-12-24
tags:
  - multi-device
  - installation
  - troubleshooting
---

# 把另一台设备接入 Vibench

本文给拥有多台机器的用户，说明如何安装 Dispatcher、补齐环境、授权项目访问，以及连接失败时从哪里查起。设备可以是 Mac（macOS 15 及以上），也可以是 Linux。Intel 芯片的 Mac 和 Linux 是试用，见「Linux 设备（试用）」「Intel Mac 设备（试用）」。安装脚本在下载之前检查。主机只能装在 Apple Silicon 的 Mac 上。从项目页进入「设备」，可添加设备、查看检查清单和管理访问授权；HTTP 接口见文末。

## 接入前准备

每台设备都要能访问同一个 Vibench Server。要使用仓库授权时，子设备还需要能通过 SSH 访问存放项目的主设备，例如两台设备在同一局域网或同一个 Tailscale 网络。Vibench 不替你配置网络。主设备是项目登记时选择的设备；同一台设备可以是一个项目的主设备、另一个项目的子设备。

Server 管理者先按[部署说明](deployment.md#多设备安装与升级入口)配置 `VIBENCH_PUBLIC_URL`，让 `/dispatcher/install.sh`、`/dispatcher/download/<平台>`、`/cli/download/<平台>`、`/dispatcher/pair` 和 `/dispatcher/ws` 在这个地址可用，并编译匹配当前 Server 的 Dispatcher。地址必须是新设备能访问的 HTTP(S) 地址；`localhost`、`127.0.0.1` 和 `.localhost` 域名只指向访问者自己，不能当作跨设备入口。局域网以外使用 HTTPS 或可信私有网络。安装版 live 通过独立的子设备入口提供这些路径，浏览器入口仍对 `/dispatcher/*` 返回 404（见下一节）。

主机是安装版（`~/.vibench/bin/vibench setup` 装的）时，不用设环境变量，见下一节「安装版的子设备入口」。

在新 Mac 上登录要长期运行 Dispatcher 的用户，打开终端执行安装；服务属于这个用户的 GUI 登录会话，注销后不保证继续运行，重新登录会自动启动。无需 sudo。macOS 的 `curl`、`shasum` 和 `launchctl` 用于安装。不要用另一个管理员账号代装。Linux 见下一节。

## Linux 设备（试用）

x86_64 和 arm64 两种芯片都是试用：安装、后台服务、进程识别和自动升级在 x86_64 的 Ubuntu 24.04 上实测过，稳定版 1.3.1 的安装命令经跳转从 GitHub 下载也走过（2026-12-24）；**真实的 Agent 会话没有在 Linux 上跑过**；arm64 只在 GitHub 的 arm64 机器上编译并启动过（2026-12-24），没有当设备接入过。

**要什么**（安装脚本在下载之前逐项检查，缺了就说缺什么、怎么装，什么都不写）：

- 普通用户，不是 root。用 root 执行时，脚本打印建一个 `vibench` 用户的三条命令然后退出，不替你建。以这个用户直接用 SSH 登录再执行安装命令，不要用 `su` 或 `sudo` 切过去：切过去的终端连不上它的 systemd 用户服务。Agent 也用这个用户安装和登录。
- glibc 的发行版（Ubuntu、Debian、Fedora 等）、内核 5.1 及以上、systemd 240 及以上，用户服务能用。Alpine 这类 musl 的不支持。
- `git`、`rsync`、`curl`、`ssh`、`ssh-keygen`、`kill`、`find`、`du`、`getent`、`sha256sum`。Ubuntu 和 Debian 上：`sudo apt install git openssh-client rsync curl procps`。

**后台服务**是 systemd 的用户服务 `vibench-dispatcher`，单元文件在 `~/.config/systemd/user/vibench-dispatcher.service`。退出后 10 秒自动重启。没人登录时也要运行，靠这个用户的 linger：安装时自动打开，打不开时终端会打印要用管理员执行的 `sudo loginctl enable-linger <用户>`，没执行的话你一退出登录服务就停。

```sh
systemctl --user status vibench-dispatcher     # 看状态
systemctl --user restart vibench-dispatcher    # 重启（会中断正在运行的会话）
systemctl --user stop vibench-dispatcher       # 停掉
```

**和 Mac 不一样的地方**：

| | Linux 上 |
|---|---|
| 系统授权、隐私授权 | 没有，设备页不显示「系统授权」 |
| 内存压力 | 没有数据；已用内存是总量减去内核报的可用内存 |
| 会话占用的磁盘 | 没装 `sqlite3` 时，设备页的会话一项显示读不出，其余照常 |
| herdr | 不接 |
| 给 Agent 跑的命令降优先级 | 不做，和别的程序一样抢 CPU |
| 设备重启后告诉 Router | 不报 |
| `vibench` 命令行 | Agent 用的和客户端命令都能用；`setup`、`status`、`upgrade` 这些管理主机的命令拒绝执行 |

**程序从哪来**：主机的安装包里只有 Mac 的程序。主机是稳定版时，设备向主机要，主机给出版本号、协议版本和 SHA-256，再跳转到 GitHub 上同一个版本的文件，所以设备要能访问 GitHub，主机也要能访问（SHA-256 从那里读）。这些程序由 GitHub 在版本公开之后才打，刚公开的一段时间里还没有：安装命令会说还没准备好、什么都不装，过一会儿重跑；已经接入的设备每 10 分钟自己再试；内容和主机给的 SHA-256 对不上就不装。两个程序共约 236 MB，下载在兑换配对码之前，而配对码 15 分钟过期：平均不到约 260 KB/s 的网络装不完，要换快一点的网络或代理再试。主机是本地构建的版本时由主机自己发，程序由 `~/.vibench/bin/vibench upgrade --from` 从包旁边带进来，没有时安装命令会说明先在主机上装稳定版（见[部署说明](deployment.md#设备程序)）。

`<根目录>` 默认也是 `~/.vibench`，布局和 Mac 相同。

## Intel Mac 设备（试用）

Intel 芯片的 Mac 只能当设备，不能当主机。要 macOS 15 及以上。安装命令、后台服务、系统授权、自动升级和 Apple Silicon 的 Mac 是同一套，照下文做就行，安装脚本自己按芯片选程序。

**实测到哪里**（2026-12-23）：在 Apple Silicon 的 Mac 上用 Rosetta 走过安装脚本、配对、真实的 Claude 会话、打断、重启后恢复和自动升级，没有装后台服务。**没有在真的 Intel Mac 上装过**：后台服务、长时间的会话、升级后系统授权还在不在，都还没有结果。

- **有的版本可能不带 Intel 的程序。** 版本公开后，GitHub 在 Intel Mac 上编译、试运行，通过了才附加到这一版，没通过就不带，其他平台不受影响。主机装了这样的版本，安装命令会一直说程序还没有准备好；已经接入的 Intel Mac 在协议版本变了之后会离线，等主机升到带 Intel 程序的版本才回来。
- **下载**：两个程序共约 216 MB，从哪下载和 Linux 设备一样（见上一节「程序从哪来」）。配对码 15 分钟过期，平均不到约 240 KB/s 的网络装不完。
- **`vibench` 命令行**：Agent 用的和客户端命令都能用；`setup`、`status`、`upgrade` 这些管理主机的命令拒绝执行。
- Apple Silicon 的 Mac 在 Rosetta 终端里执行安装命令，装的仍是 Apple Silicon 的程序。

## 安装版的子设备入口

安装版的 Server 平时只监听 127.0.0.1。以下命令按默认安装目录写，安装位置不同请换成对应设备的实际路径。要接子设备，在主机上给它开第二个入口（spec T11、D1）：

```sh
~/.vibench/bin/vibench config set devices.bind 100.101.102.103                 # 这台 Mac 自己的一个 IP，通常是 tailnet 地址
~/.vibench/bin/vibench config set devices.public_url http://100.101.102.103:4631  # 子设备连主机用的地址，也可以写 tailnet 主机名
~/.vibench/bin/vibench service restart server
~/.vibench/bin/vibench status                                                   # 「子设备入口：监听 100.101.102.103:4631」
```

- 这个入口（`devices.port`，默认 4631）提供 `/dispatcher/*`（含 WebSocket）、`/cli/download/*`、`/agent/v1/*` 和 `/healthz`。在 `/api` 下，只开放命令行的申请、轮询，以及用客户端令牌按权限读项目、Workbench、Issue 选项、登录信息、上传附件、创建 Issue（可请求启动）和退出。子设备上的做事会话通过这个入口可以读 Issue 和写评论（`/agent/v1`）；带会话头的 `/api` 请求返回 404，因此无法在这里建草稿。带 cookie 的 `/api` 请求、密码登录、批准页和账号管理在这里都返回 404。
- 在另一台能访问该地址且已安装命令行的设备上运行 `~/.vibench/bin/vibench login --server http://<主机 tailnet 地址>:4631`。用已登录的主机浏览器或手机核对验证码并批准，终端轮询领取令牌。
- `devices.bind` 必须是这台 Mac 的一个具体 IP。`0.0.0.0`、`::` 会在所有网卡上开，要加 `--allow-any`。不在 Tailscale 网段（`100.64.0.0/10`、`fd7a:115c:a1e0::/48`）的地址会提示：入口默认是明文 HTTP，Dispatcher 的令牌和会话内容会以明文经过那个网络，要确认（或 `--yes`）。tailnet 里的流量由 Tailscale 加密。
- `devices.public_url` 就是 Server 的 `VIBENCH_PUBLIC_URL`：设备页据它生成安装命令，子设备的会话用它连 Server。设了 `devices.bind` 而没设它时，命令会提示下一步。
- 子设备装上的 Dispatcher 和命令行都从这个入口下载，和主机同一个版本；主机升级或回滚之后，子设备的 Dispatcher 在协议版本变了时自我更新，命令行在下次运行时跟上。回合 git 改动查询要求协议 v21，升级后要确认主设备和子设备的 Dispatcher 都已重新连上。
- 端口绑不上（地址不是本机的、端口被占）不影响 Server 的其他部分，它每 10 秒重试；`~/.vibench/bin/vibench status` 显示原因。
- 不想开第二个监听器时，仍可以照下文 dev 的做法用 `tailscale serve --tcp` 把 Server 主端口转出去，再把 `devices.public_url` 指向转发地址。经该地址访问时适用主端口的规则，子设备上的做事会话可以用自己的凭据在本项目建草稿。

## 子设备 TLS 入口

子设备的 Claude API 默认关闭。若需开放，准备一组受客户端信任的 TLS 证书链与私钥（PEM 文件），证书的 SAN 要匹配子设备访问的地址，私钥仅给运行主机服务的账号读取权限。在主机上将设备入口绑定到一个具体的私网 IP，并配置对应的 HTTPS 地址。

```sh
~/.vibench/bin/vibench config set devices.bind 100.101.102.103
~/.vibench/bin/vibench config set devices.tls_cert /绝对路径/fullchain.pem
~/.vibench/bin/vibench config set devices.tls_key /绝对路径/privkey.pem
~/.vibench/bin/vibench config set devices.public_url https://mini.example.net:4631
~/.vibench/bin/vibench config set devices.claude_api true
~/.vibench/bin/vibench service restart server
~/.vibench/bin/vibench status
```

子设备直接连接此监听器，由 Server 终止 TLS 并校验配对令牌。子设备正常校验证书链和主机名。入口改成 HTTPS 后，旧子设备可保留令牌与设备 ID，将自己 `dispatcher.toml` 中的 `server_url` 改成上述 HTTPS 地址，再重启该设备的 Dispatcher。**改 `server_url` 的主机或端口之前先挪设备库**：设备库在 `<根目录>/dispatcher/<设备 id>@<Server 的主机_端口>/sessions.sqlite`，目录名里带着 Server 的地址，改了主机或端口 Dispatcher 就换到一个新目录、建一个新的空设备库，Server 看到设备库的 ID 变了，会把这台设备上还没结束的 Coordinator 会话记成「设备上的记录丢了」（Issue 的会话不受影响）。要保留它们：停 Dispatcher，把旧目录里的 `sessions.sqlite`、`sessions.sqlite-wal`、`sessions.sqlite-shm` 三个文件挪到新目录（目录名按新地址，下划线代替端口前的冒号；新地址用协议的默认端口（`https://host` 不写端口）时目录名里没有端口，是 `<设备 id>@<host>`，不要多写 `_443`；新目录还没有就先建，权限 0700），再改 `server_url`、重启。只改协议（`http` 换 `https`）不换主机和端口的不用挪。新子设备使用设备页生成的 HTTPS 安装命令。若证书或私钥配置不全、读不到或装载失败，设备入口关闭并在 Server 日志记录原因，本机入口照常运行。

刷新设备的 Claude API 探测，确认 `provider: "api"` 已就绪。开启开关但未配置 TLS、TLS 在其他代理终止后以明文进入 Server、通配绑定、普通 LAN 明文、经主端口转发，都会拒绝发送 Key。回退时执行 `~/.vibench/bin/vibench config set devices.claude_api false`、`~/.vibench/bin/vibench service restart server`，原 TLS 入口继续提供订阅和 Codex。若也要取消 TLS，先确认子设备应使用的地址，再取消两个 PEM 路径并重启 Server。

## 安装、重跑和重新配对

1. 登录 Vibench，在设备页添加设备，可填写名称。复制生成的安装命令，它的形式为：

   ```sh
   curl -fsSL 'https://你的-server/dispatcher/install.sh' | sh -s -- ABCD-EFGH
   ```

2. 在新设备的终端执行。Vibench 在这台设备上的文件都放在一个根目录里，默认 `~/.vibench`（下文写作 `<根目录>`）。要放到别处，执行时设 `VIBENCH_HOME`（绝对路径或 `~/` 开头）：`curl -fsSL '…/dispatcher/install.sh' | VIBENCH_HOME=/某个/目录 sh -s -- ABCD-EFGH`；之后这台设备上手动运行的命令也要带同一个 `VIBENCH_HOME`。脚本按这台机器的系统和芯片下载 Dispatcher 和 Agent 用的命令行（见下面「Agent 的命令行」），都核对过 SHA-256 才写入 `<根目录>/bin/vibench-dispatcher` 和 `<根目录>/bin/vibench`；然后兑换设备凭据，注册后台服务。连续 30 秒没有收到数据就放弃，重跑即可。凭据保存在 `<根目录>/dispatcher.toml`，权限为 0600；不要分享这个文件。SSH 密钥、日志、事件暂存、附件副本和 worktree 也都在根目录下。
3. 在设备列表等它上线，再打开设备详情的检查清单。安装不会自动安装 Git、Agent 或开发环境；它们未准备好时，设备可以在线但尚未就绪。

配对码只能兑换一次，15 分钟有效。码过期或已用且本机还没成功配对时，在页面生成新命令。安装中断可以重跑；本机已有同一 Server 的完整配对配置时，会保留身份，不会再次兑换或登记设备。已有其他 Server 或不完整配置时，安装明确报错，不覆盖配置。

2026-11-13 之前配对的设备，配置在旧位置 `~/.config/vibench/dispatcher.toml`。根目录是默认的 `~/.vibench` 时，Dispatcher 在 `<根目录>/dispatcher.toml` 不存在的情况下照样读旧位置，并在日志里提示；老的后台服务带着 `--config <旧位置>` 启动，也照样能读，自动升级后不会掉线。**升级到新位置**：在那台 Mac 上重跑安装命令（用页面生成的新配对码即可，码不会被兑换）：配对看到旧位置已有同一 Server 的完整配置就直接通过，`service install` 把旧文件原样挪到 `<根目录>/dispatcher.toml`，并换成不带 `--config` 的 plist、重新加载服务。设了 `VIBENCH_HOME` 的根目录从不读旧位置。

设备从 Server 移除后，其旧凭据失效。重新接入时，先在该设备停止旧服务，把 `<根目录>/dispatcher.toml`（还没升级的设备是 `~/.config/vibench/dispatcher.toml`）移到安全位置留作备份，然后取得新配对码并重新安装。停止命令如下，只在要重新接入的那台 Mac 上执行（Linux 用 `systemctl --user stop vibench-dispatcher`）：

```sh
launchctl bootout "gui/$(id -u)/com.vibench.dispatcher"
```

不需要删除 SSH 私钥或项目目录。主设备仍绑定项目时不能移除。

## 补齐工具和 Agent

设备详情给出每项的检查时间、结果和修复办法。子设备需要 Git、Git 提交姓名和邮箱、rsync，以及 mise 或 uv 至少一个；还需安装并登录你准备使用的 Claude Code 或 Codex。请以该设备的终端和同一用户完成登录，再重新检查。Claude 的保护暂停仍然有效。

Claude 默认不走代理（2026-11-14 起；之前默认是 `http://127.0.0.1:7897`）。安装命令不写代理，这台设备的 Claude 要经代理访问时，在本机配置 `<根目录>/dispatcher.toml`（还没升级的设备是 `~/.config/vibench/dispatcher.toml`）里写 `claude_proxy`，设为该机可用的 HTTP(S) 代理地址；`claude_proxy = "none"` 和不写一样是直连。不要填空串。修改后重启服务，设备详情会显示脱敏后的代理方式（直连显示「不走代理」）。Linux 和 Intel Mac 还可以在设备页允许升级时借用这个代理，默认不借用。以前靠默认值走 7897 的子设备，升级到这之后的版本就变成直连，要先写上这个键。详见[Claude 安全调用](claude-safety.md)。

后台服务的 PATH 是安装时终端 PATH 的快照。后来安装的工具不在旧 PATH 中时，在能找到工具的终端里重跑安装命令，或执行：

```sh
~/.vibench/bin/vibench-dispatcher service install
```

根目录不是默认的，换成 `VIBENCH_HOME=<根目录> <根目录>/bin/vibench-dispatcher service install`：不带 `VIBENCH_HOME` 时它按 `~/.vibench` 算，而二进制不在 `~/.vibench/bin` 下，会直接报错退出。Mac 上一个账号只有一个 Vibench 后台服务：已有的属于另一个根目录时，它报错说明是哪一个，什么都不改；那一份不用了，先运行提示里的 `launchctl bootout …` 再装。Mac 上，配置没变时它会 kickstart；PATH 或其他 plist 内容变化时会重新加载服务。只运行 kickstart 不会更新已加载的 PATH。Linux 上它每次都重写单元文件并重启服务。服务重启会中断现有 Agent，会话按既有机制恢复；应在可以接受中断时操作。

`<根目录>/bin/vibench-dispatcher` 之外的 Dispatcher（开发 checkout 里的源码、`dist/` 下编译出的二进制、测试的副本）都不许用 `~/.vibench`：不设 `VIBENCH_HOME` 或设成它，启动时就以 1 退出，什么都不写。

## Agent 的命令行

Vibench 的会话里，Agent 用命令行 `vibench` 按项目内序号查同项目的 Issue：描述、验收标准、plan 和批注、前面的会话。它装在每台运行 Agent 的设备的 `<根目录>/bin/vibench`，读取可覆盖同项目其他 Issue，写操作仍只作用于当前会话所属 Issue。会话说明里写着它的绝对路径和命令，Agent 不用自己找：Dispatcher 在 hello 里报出自己的根目录，Server 用它拼路径；还没升级、不报根目录的 Dispatcher 按 `<HOME>/.vibench` 算。

- **新配对的设备**：安装命令装好 Dispatcher 之后顺带装它。Server 那边没有命令行、下载或校验失败时，Dispatcher 照样装好、配对，终端里提示补装的命令。
- **已经配对的设备**（命令行出现之前配对的）：Dispatcher 的自动升级不会带上它，在那台设备的终端里补装一次：

  ```sh
  curl -fsSL 'https://你的-server/dispatcher/install.sh' | sh -s -- --cli-only
  ```

  它只从 `/cli/download/<平台>` 下载命令行、核对 SHA-256、放到 `<根目录>/bin/vibench`，不碰 Dispatcher，也不配对，不需要配对码。地址和配对用的公开地址相同。安装时设过 `VIBENCH_HOME` 的设备，补装时也要设同一个（`| VIBENCH_HOME=<根目录> sh -s -- --cli-only`），否则会装到 `~/.vibench/bin/vibench`，会话说明指的却是根目录下那个。
- **主设备**：开发 checkout 里运行 `pnpm --filter @vibench/cli install-local`，编译后装到 dev 的根目录 `~/.vibench.dev/bin/vibench`；live 的 `~/.vibench/bin/vibench` 由 发布包安装和升级，见[部署说明](deployment.md)。
- **升级**：命令行每次运行时看 Server 带着的版本号，和自己的不同（升或降：0.16.0 起跟主机同版本，主机回滚之后也跟着降）就从同一个 Server 下载、核对后替换自己，再接着执行这次的命令。只替换本会话所在设备根目录下的那一份（KI-94），所以 dev 和 live 的会话各换各的，不会来回替换。Server 给的版本号：开发 checkout 里来自 `apps/cli/package.json`，管理者编译的命令行（`pnpm --filter @vibench/cli build`，或 `VIBENCH_CLI_BINARY` 指向的产物）要和它一致；安装版来自发布包的 `release.json`。0.15.x 的命令行只认纯数字版本，看到带预发布号的版本不升级、照旧能用，重跑安装命令（`--cli-only`）换上新的。
- **地址**：Server 在启动会话时把自己的地址和这条会话的凭据交给 Agent。Dispatcher 和 Server 在同一台 Mac 上时用 `127.0.0.1`；子设备用 `VIBENCH_PUBLIC_URL`，所以子设备上的命令行同样要求配置公开地址，没有配置时会话说明写明这条会话不能用。经 `tailscale serve --tcp` 这类本机转发连进来的子设备，Server 按它请求的主机名认出它不在本机，仍给公开地址。
- 在终端里 `claude --resume` 接手一条会话时没有这些变量，命令行会说只能在 Vibench 启动的会话里使用，这是预期的。

## 授权主设备访问

1. 在主设备的「系统设置 → 通用 → 共享」开启「远程登录」，允许存放项目的那个 macOS 用户登录。主设备是 Linux 时，装好并启动 OpenSSH 的服务端（Ubuntu 和 Debian：`sudo apt install openssh-server`）；端口改过的，检查清单会按 sshd 的配置去探测，第 2 步的地址里也要写上端口。
2. 在主设备详情填写子设备能访问的 SSH 地址，例如 `alice@mini.local` 或 `alice@100.64.0.10:22`。端口默认 22；不支持 IPv6 字面量，可以使用 DNS 名。Vibench 不读你自己的 `~/.ssh/config`，那里的主机别名在这里不能用；平时用别名连主设备的，在子设备上运行 `ssh -G <别名>`，把输出里的 `user`、`hostname`、`port` 填成 `user@host:port`。
3. 确认两台设备在线，在子设备详情对主设备点「授权访问」。授权后立即检查免交互连接和每个项目仓库是否可读。
4. 项目位于 Documents 等受保护目录且提示权限失败时，在主设备远程登录设置中检查「允许远程用户完全磁盘访问」。本机实测 Documents 可读，其他 Mac 的 TCC 权限可能不同，必须以那台机器的仓库检查为准。

不再需要时，在子设备详情对主设备点「撤销授权」。主设备立即删掉这条授权，子设备的 Vibench SSH 配置里也不再有这台主设备，之后用 Vibench 的密钥连主设备会被拒绝；主设备当时离线的，等它上线后补做。移除子设备时会一并撤销。撤销后子设备不再检查这台主设备，检查清单里显示「尚未获得该主设备的访问授权」；撤销还没完成时显示「对该主设备的授权正在撤销」。

Vibench 为每台设备生成独立的 SSH 密钥，使用自己的 SSH config 和 known_hosts（都在子设备的 `<根目录>/ssh/`）。主设备身份固定在授权那一刻；主设备重装或换了 SSH 主机密钥后，先核实变化，再撤销并重新授权，不要关闭主机身份校验。

授权写进主设备 `~/.ssh/authorized_keys` 的那一行，强制命令是 `<根目录>/bin/vibench-dispatcher ssh-gate --device <子设备 id> --vibench-home <根目录>`，闸门的白名单在 `<根目录>/ssh-gate/`。2026-11-13 之前授权的行没有 `--vibench-home`，闸门按 `~/.vibench` 找，照样能用；撤销再授权一次就换成新写法。

sshd 会经过用户登录 shell。本机实测 PATH 包含 Homebrew，但其他 Mac 不一定；Vibench 的访问闸门保存 Git 的绝对路径，并固定使用系统 rsync，不依赖这个假设。

## 访问闸门的范围

授权给子设备的是主设备上全部登记项目的访问权，之后新增项目也包括在内。子设备可以 clone、fetch，可以只读拷贝项目目录内的文件，也能推送 `vibench/` 前缀的分支。不能执行任意远程命令、读取项目目录外的文件、通过软链跳到外部、写入主设备工作目录、删除分支或做非快进推送。

闸门只限制 Vibench 自己的密钥。子设备上的 Agent 以登录用户的身份运行，这个用户自己的 SSH 密钥、已经打开的复用连接（`ControlMaster`）如果本来就能登录主设备，Agent 也能用，Vibench 拦不住。要让子设备只能经过闸门访问主设备，就不要在子设备上保留对主设备的完整 SSH 登录。

Git 服务端判断的是是否非快进，而不是客户端有没有写 `-f`。子设备推送使用 Vibench 自己的 `core.hooksPath`，因此会跳过主设备仓库原有的 hooks；不要依赖那些 hooks 校验子设备交付。合并仍由用户在主设备上完成。

文件拷贝只支持已验证的 rsync `-a`、`-av`、`-avz`、`-r` 对应组合，其他参数组合可能明确拒绝。macOS 自带 openrsync 与 Homebrew rsync 3.x 对带空格路径的引用方式不同；不要盲目复用加引号的命令。任意 `ssh ... ls` 被拒绝是预期行为，不代表连接坏了。

## 自动升级

主机有 Linux 或 Intel Mac 设备时，新版公开后要等它们的程序也好了才提示主机更新，最多等 24 小时。点「检查更新」看得到在等什么，不想等就在主机的终端运行 `~/.vibench/bin/vibench upgrade`，这些设备可能要等程序好了才能重新连上。

安装命令写入 `auto_update = true`。Server 在握手时发现协议不兼容，会通知期望版本，设备从同一 Server 下载二进制，核对协议头及 SHA-256，然后原子替换自身并以非零退出，由 launchd（Linux 上是 systemd）重启。没有协议变化的普通发布不会自动触发下载。自动升级只换二进制，不重写后台服务的 plist 或单元文件。主 Mac 原来以 process-compose 运行的 Dispatcher 默认不自动升级，继续沿用原来的更新方式。实测（2026-11-15，live 从协议 17 升到 18）：node 在 Server 重启后 12 秒内自己下载、替换、由 launchd 重启并重连，没人动手。

**Linux 和 Intel Mac 借用代理**。设备先直连 GitHub。连接失败、30 秒没有收到数据或下载中断，下次握手就会在设备页显示「连不上 GitHub，没下载到新程序」。一直有数据的慢下载不切换，HTTP 错误（如 404）、主机取不到文件和校验错误也不切换。

- 设备填过 `claude_proxy` 时，在网页点「允许借用」即可，离线也能点。设备下次来连主机时拿到许可，经它自己的 Claude 代理下载（每次 100 多 MB）。代理也不通，设备每 10 分钟再试，仍然先直连。
- 允许一次对这台设备长期有效。也可以提前勾选或取消设备页「Claude 代理」下的「升级时连不上 GitHub，就借用它下载新程序」。移除后重新接入要重新允许。Apple 芯片的 Mac 直接从主机取程序，用不到这个开关。
- **第一次换到支持借用的程序仍靠旧程序下载**。直连不通时，在设备终端设好 `HTTPS_PROXY`，再重跑「添加设备」生成的安装命令。配对过的设备不会重复登记。

其他情况，设备页在第一次版本不匹配后显示「升级中」；10 分钟后仍没有兼容的 hello，显示「升级未完成」。重新尝试不会重置这 10 分钟，兼容连接成功才清除状态。校验、网络或安装失败会保留旧二进制，并用本地退避记录限制为每 10 分钟最多尝试一次，获准后接着借用代理的那一次除外。升级会中断现有会话，重新连接后按现有恢复机制处理。第 5 期起协议加了两版（26、27）：子设备第一次升级到 27 时 Dispatcher 在 `state_dir` 里建设备库 `sessions.sqlite`（Coordinator 的会话在设备上跑，见 [部署说明](deployment.md)「设备库」）；建不了就不带会话包运行，Issue 的会话照常，原因在 Dispatcher 日志里。设备侧会话包的行为变了、协议没变的发布，子设备不会自动升级，所以这种改动一律加协议版本。

2026-12-22 起 plist 里写 `ProcessType` = `Interactive`，机器忙时会话更快得到 CPU（`kb/docs/dispatcher-internals.md`「进程的优先级」）。之前安装的子设备升级后，在那台 Mac 上重跑一次 `~/.vibench/bin/vibench-dispatcher service install` 才完整生效，它会重启服务、中断正在运行的会话。不重跑就和升级前一样快。

## 出错时看哪里

| 现象 | 检查和处理 |
|---|---|
| 安装命令生成失败，public_url_missing | Server 没配置公开地址，联系 Server 管理者。 |
| curl 连接失败或脚本 404 | 核对网络、入口路由和 Server 地址；当前 live 不提供这些路由。 |
| dispatcher_binary_missing / 下载 404 | 管理者在同一 checkout 编译 Dispatcher，并确认下载路径。 |
| device_program_pending（Linux、Intel Mac），安装命令说程序还没有准备好 | 这一版刚公开，GitHub 还没打好这个平台的程序。过一会儿重跑安装命令，已经接入的设备自己会再试。过了半天还没有，多半是这个平台的试运行没通过，等下一版。 |
| device_program_unreachable（Linux、Intel Mac），安装命令说主机读不到 GitHub | 是主机连不上 github.com，不是这台设备。主机先直连，不通时依次试 `server.push_proxy`、系统设置里的 HTTPS 代理、`dispatcher.claude_proxy`。在主机上设好其中一个（不用重启），或查网络，然后重跑安装命令。主机日志里 `could not read a public file` 一行写着每种走法怎么失败的。 |
| device_binary_missing（Linux、Intel Mac） | 主机没有这个平台的程序：主机装的是本地构建的版本、升级时没有带上，或者这个版本没有发布它。在主机上装稳定版或升级主机，然后重跑安装命令；本地构建的见[部署说明](deployment.md#设备程序)「第一次要多做一步」。 |
| systemd does not run services for the user（Linux） | 终端是用 `su` 或 `sudo` 切过来的。以这个用户直接用 SSH 登录，重跑安装命令。 |
| checksum / protocol mismatch | 产物、代理缓存或传输内容不一致；不要跳过校验，修复下载源后重跑。 |
| 配对失败 | 读取终端错误；过期/已用生成新码，次数过多等待锁定解除。 |
| launchctl bootstrap 失败 | 用同一 GUI 登录用户的终端运行，确认没有 sudo 代装；查看终端原始错误后重跑。 |
| 安装成功但设备离线 | 看 `<根目录>/logs/dispatcher.stderr.log`（默认 `~/.vibench/logs/`；安装时设过 `VIBENCH_HOME` 的在那个根目录下，安装结束时终端也打印了这个路径），并用 `launchctl print "gui/$(id -u)/com.vibench.dispatcher"`（Linux 上是 `systemctl --user status vibench-dispatcher`）看服务状态。日志里有 `refusing to use … as the Vibench home`：服务的二进制不在根目录的 `bin/` 下，在那台设备上重跑安装命令。 |
| 4401 | 凭据无效或设备已移除；按上文重新配对，不要一直重跑旧配置。 |
| Coordinator 的会话在这台设备上不动、页面上一直显示等设备 | 设备库用不了：Dispatcher 日志里有 `the device store cannot be used; running without the sessions of this device` 加原因（`cannot open the store`、`store_ahead`、`migration_failed`、`triggers_missing`、`write_failed` 等），设备页上看不到这一项。库打不开时 Dispatcher 不退出，Issue 的会话照常。程序回滚到不认识库里迁移的版本是 `store_ahead`：升回去，不要删库。 |
| 升级未完成 · 连不上 GitHub | 有代理就点「允许借用」。没填代理可以先填 `claude_proxy`，重启 Dispatcher。直连和借用都失败时检查该代理能否访问 GitHub，或在设备终端设好可用的 `HTTPS_PROXY` 后重跑安装命令。 |
| 升级未完成 | 看 stderr 的 self-update 错误；管理者确认产物与 Server 同步，再重跑安装命令。退避记录在 state_dir（默认 `<根目录>/dispatcher/<设备 id>@<Server 主机>/`）下 `self-update-backoff.json`。 |
| 终端有工具，检查清单却找不到 | 更新 PATH 快照，重跑 service install，然后重新检查。 |
| 安装时提示 vibench command line was not installed | Server 没有编译命令行（`cli_binary_missing`）或下载被改动。管理者编译后，在这台设备上运行 `--cli-only` 的补装命令。 |
| 会话说明写着 vibench command line is not available | 子设备连进来了，但 Server 没有配置 `VIBENCH_PUBLIC_URL`。配置后重启 Server。之后新开的会话写上用法；已有的会话恢复之后也能用，会话说明里还是原来那句。 |
| 机器变慢、内存吃紧 | 看设备页的「进程」：每条会话的进程占多少内存和 CPU，空闲的可以【释放】（回复时自动恢复）；「不属于任何会话的进程」可以【结束】。整机内存看内存压力，不看已用：macOS 的已用常年接近总量。曲线看最近 24 小时或 7 天的会话数、负载和 Agent 内存，断开的地方是设备离线或 Dispatcher 没在运行。 |
| Dispatcher 被强制结束后还有 claude、codex 在跑 | 新的 Dispatcher 启动时按 `state_dir` 里 `agent-processes/` 的登记收掉上一个进程留下的进程组（`kb/docs/dispatcher-protocol.md`「Dispatcher 重启」），收不掉的出现在设备页「不属于任何会话的进程」里。不要 `pkill claude`：同一台机器上你自己开的 claude、另一套 Vibench（dev 和 live）的都会被结束。Agent 用 `&` 放到后台的命令（开发服务器、监视脚本之类）和自己另起会话（`setsid`）的进程不在登记的进程组里，收不掉，设备页上也看不到（KI-129）。 |
| SSH 连接失败 | 核对主设备在线、地址、远程登录、授权、主机密钥与项目 TCC 权限。主设备拒绝日志在主设备的 `<根目录>/ssh-gate/gate.log`（2026-11-13 之前授权的，在 `~/.vibench/ssh-gate/gate.log`）。 |

后台服务的 plist 在 `~/Library/LaunchAgents/com.vibench.dispatcher.plist`，Linux 的单元文件在 `~/.config/systemd/user/vibench-dispatcher.service`，stdout 与 stderr 都在 `<根目录>/logs/`。不要把凭据或私钥复制进报错截图。

## Issue 的执行设备

Issue 只在登记项目的主设备上执行。旧的子设备会话可以查看，不能恢复或接着执行。设备接入、SSH 授权和 Coordinator 不受影响。

## 测试机上的远程测试

测试机与另一个项目共用，使用维护者已有的普通 SSH 账号。维护者在本机用 `kb/confidential/local-operations.md` 核对账号和主机名，公开快照不含这份清单。开发主机已配置本地仓库选项 `git config --local vibench.remoteTestHost '<账号>@<主机>'`，各 worktree 共用。单次可用 `VIBENCH_REMOTE_TEST_HOST` 覆盖，未配置时没有默认地址。测试代码拥有该账号的权限，只运行可信的工作区快照。不读写另一个项目的文件、受限数据和密钥，不结束它的进程。双方同时有任务时的影响尚未实测。

**安装例外仅限测试机的 `~/vibench-remote/`**。专用工具（含 Python 3.12）、依赖、浏览器、裸仓库、两个检出目录和日志都在这里。不装系统工具或常驻服务，不改代理、休眠和系统设置，不动 Dispatcher 或 `~/.vibench`。什么时候跑、失败了怎么办见根 `AGENTS.md`「测试」。

**怎么安排**：以较低优先级最多同时跑两组，unit 和 deploy 用一个检出目录，stories 和 hosted 用另一个，all 两个都占。每天 01:10–06:00 不接单（01:30 起休眠），05:45 以后发起的等到 06:00 自动开始。19:00–24:00 有人在用这台机器，只跑一组；要避开的只是会弹出窗口的 GUI 测试，现有的各组都不弹窗口（2026-12-25 核对过），以后加了会弹的写在这里。

**摘要里的负载**：「我们的测试之外平均占 CPU」是所有别的程序的总数，macOS 自己的进程也算，3 核以下说不准是谁，超过 3 核多半有别的项目在跑。19:00–24:00 另一条道只是占着，写「空闲」。

在开发主机仓库根目录用 `pnpm test status` 确认无人运行或排队，留好要用的日志，再用 `pnpm test clean` 删除整个专用目录。下次运行重新安装。命令会列出可能共用的缓存并保留。首次实测在目录外新建了 `~/Library/Caches/bun`、`~/Library/Caches/org.webkit.Playwright`、`~/Library/WebKit/org.webkit.Playwright` 和空的 `/tmp/vibench-test-heavy.lock.queue`，确认归属后均已清理。以后只清理能确认由本次新建且无人共用的项，无法确认就保留并报告。

### Spotlight 排除

测试机不索引代码和测试相关的目录。用户 2026-12-23 在「搜索隐私」里加了排除项，这是用户同意的系统设置改动；当天用新建文件核对过。以后测试机上多了代码或测试目录，照下面的办法补进去。

- **能不能挡住**（macOS 27.0.1 实测）：目录名以点开头或以 `.noindex` 结尾的不索引（`~/.cargo`、`~/.cache` 等本来就没进索引），名字以 `.git` 结尾的裸仓库也没进。普通目录里放 `.metadata_never_index` 文件、设 `chflags hidden` 都挡不住。
- **现有目录怎么排除**：在测试机的图形界面打开「系统设置 > 聚焦 > 搜索隐私…」，把目录拖进列表。`~/vibench-remote/` 整个加一次就够，里面以后新建的子目录随它走。`pnpm test clean` 删掉再重建之后排除项是否还在没试过，重建后核对一次。要加的其余目录见 `kb/confidential/local-operations.md`。
- **怎么改回来**：在同一个列表里选中条目删掉。
- **怎么核对**：在目录里新建一个文件，几分钟后 `mdfind -onlyin <目录> -name <文件名>` 查不到。忙时索引会晚一两分钟，同时在没排除的目录里建一个对照文件，对照查得到了再看结果。不在两个检出目录里试，测试开始时会清掉多出来的文件。
- **效果**：同一个提交各跑两遍 `pnpm test`。测试用时没有明显变化（约 130 秒）。

  | | 加排除项之前 | 之后 |
  |---|---|---|
  | Spotlight 各进程平均占用 | 0.58、0.45 核 | 0.05、0.06 核 |
  | 摘要里「我们的测试之外平均占 CPU」 | 1.4、1.3 核 | 0.5、0.6 核 |

  之前两遍在 12-22 深夜，第 1 遍另一条道在跑 stories；之后两遍在 12-23 下午，另一条道空闲。第二行里别的项目的占用两次可能不同，不能全算作排除的效果。

## 安装和升级验证账号

在测试机上操作前先取得用户同意。由用户创建长期验证账号，原账号保持登录，切换用户前后核对原账号的主机服务。在验证账号里用只监听回环的临时服务器提供稳定版清单和包（见[安装版](deployment.md#安装版)），新装并完成设置，再从这个账号的终端运行 `vibench upgrade --check --json`、`vibench upgrade`，核对 App 授权。换成带 `--test-break server-start` 的测试包，验证自动退回和服务恢复。停止临时服务器，恢复清单配置，再确认原账号的主机服务正常。故障注入只在单独的验证账号进行。

## 现有的机器

截至 2026-12-18，三台 Mac 都是独立主机。动 Orbit、node 之前遵守以下规则（另见根 `AGENTS.md`「多设备」）。

- **不在 Orbit、node 上装卸工具，不改它们的网络和代理配置**。唯一的工具例外见上文「测试机上的远程测试」。
- **不要拿 dev 的命令去动 Orbit**：它和 dev、live 都没有关系。
- **经 ssh 在 Orbit 上跑升级这类长命令时防睡眠**：它用电池时空闲约 1 分钟就睡，ssh 会断在命令中途。用 `caffeinate -i nohup <命令> > <输出文件> 2>&1 &` 运行，事后读输出文件和 `vibench status` 判断结果。
- **当前没有已配对的子设备**。子设备功能先跑自动测试和 Storybook。需要实机时先与用户确认设备和配对安排。
- **子设备对本机的 ssh 访问授权平时是撤销的**。测试要授权时先备份本机的 `~/.ssh/authorized_keys`，测完撤销，再和备份比对。
- **dev 没有子设备**，要接先问用户（做法在表格下面）。

本节的机器名和分工是历史示例，不能据此认定测试机仍是子设备。维护者在本机用 `kb/confidential/local-operations.md` 核对当前角色、SSH 目标和备份位置，公开快照不含这份清单。配对和运行状态以现场的 `vibench status` 和设备页为准。

- 开发主机（Atlas）同时运行 dev 和 live。live 的子设备入口绑定 tailnet IP，默认端口 4631。dev 没有子设备。
- 独立主机（Orbit）运行安装版，经中转配对。升级、排查见 [部署说明](deployment.md)「安装版」，不要用 dev 的安装命令。保留演练前的库备份。
- 测试机（node）已解除与 Atlas 的子设备配对。原账号既运行独立安装版，也在专用目录跑远程测试。保留原有安装和用户项目，远程测试不操作安装版。
- live 直连示例为 `wss://atlas.example.ts.net/vibench/AbCd1234`，经 Tailscale Serve 的 HTTPS 443 转发到 `127.0.0.1:4632`。回滚到不支持直连的版本前，先在开发主机执行 `~/.vibench/bin/vibench direct off` 关闭直连并撤掉这条转发。
- **Claude 代理按各机配置**（`claude_proxy`，见 [Claude 安全调用](claude-safety.md)）。
- **测试机上的主机安装走查**由用户在图形终端运行 `install.sh`，按提示完成设置和系统授权。不要沿用旧的子设备安装命令。
- **dev 要接子设备时**：
  - 先和用户确认。dev 的公开地址（`tmp/dev-server.env` 的 `VIBENCH_PUBLIC_URL`）仍指向 `atlas.example.ts.net:4620`，配对码给的安装命令用的就是它。
  - 这条 tailnet 转发（→ 本机 4620，只在 tailnet 内）2026-11-13 发现已经不在，没有恢复；转发不在时别的机器连不上。怎么开、怎么关见 [部署说明](deployment.md#多设备安装与升级入口)。
  - `tailscale serve status` 里别的转发不要动。
  - 本机访问自己的 tailnet 名字以前会超时，原因是代理软件的 fake-IP 接管了 ts.net 的解析（`fake-ip-filter` 的 `*.ts.net` 只匹配一级）。2026-12-09 起 Atlas 的 `/etc/hosts` 写了 `atlas.example.ts.net → 100.64.0.1`，本机经这个名字能连上；本机的进程仍连 `127.0.0.1:4620`。见 [直连实验结果](../plans/2026-12-04-hosted-direct-connect/research/spike-results.md)。

## HTTP 接口

已有登录 cookie 的调用者可用 `POST /api/devices/pairings`（JSON `{ "name": "新 Mac" }`）取得 `installCommand`，用 `GET /api/devices` 和 `GET /api/devices/:id` 查看连接与检查结果，`POST /api/devices/:id/check` 重查。填写地址用 `PATCH /api/devices/:id`（JSON `{ "sshTarget": "alice@mini.local" }`），授权用 `PUT /api/devices/:subId/access/:masterId`。认证和完整请求说明见 [Server API](server-api.md#设备)。

参考：[部署入口](deployment.md#多设备安装与升级入口)、[Dispatcher 协议](dispatcher-protocol.md)、[实现计划](../plans/2026-10-20-multi-device-dispatcher.md)。安装测试位于 `apps/dispatcher/test/install.test.ts`、`apps/server/test/device-upgrade.test.ts` 和 `apps/server/test/cli-install.test.ts`（命令行）。命令行的接口与注入规则见 [Server API](server-api.md#agent-命令行)。
