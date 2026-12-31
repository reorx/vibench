---
created: 2026-12-07
tags:
  - dev-env
  - process-compose
  - portless
---

# 本地开发环境：起停、更新、日志、域名入口

写给要在本机启动、更新或排查 `dev`、`storybook`、`eval` 三组进程的人，包括 agent。不能做什么在根 `AGENTS.md`「本地开发环境」，这里是各组是什么、怎么做。

进程写在根目录的 `process-compose.yaml`，端口固定、只监听 127.0.0.1：

| 组 | 进程 | 入口 | 说明 |
|---|---|---|---|
| `dev` | `server`（4620）、`dispatcher`、`web`（4621） | `https://vibench-dev.localhost`，登录 `dev` / `vibench-dev` | 真实的 Server 和 Dispatcher，启动 Issue 会运行真实的 claude。库在 `apps/server/data/dev.sqlite`，根目录 `~/.vibench.dev`。 |
| `storybook` | `storybook`（4610） | `https://storybook.vibench-dev.localhost` | 核心页面的故事，不连 Server、不运行 claude。 |
| `eval` | `deputy-eval`（4640） | `https://deputy-eval.vibench-dev.localhost`，不用登录 | deputy 历次测试的页面和跑模型的服务（[deputy-eval](deputy-eval.md)）。数据在 `~/.vibench.deputy-eval/`。 |

dev 和 live 的 Dispatcher 可能报告同一个主目录，两边会用同一份 `~/.agents/coordinator.yaml`。自动化走查用 `pnpm stack`，避免触发真实配置里的高成本模型。

## 命令

在仓库根目录运行：

```bash
process-compose process list -o wide         # 是否在运行；connection refused 才是没运行
process-compose up -D                        # 后台启动全部三组
process-compose process logs server -n 200   # 一个进程的输出，-f 持续跟随
process-compose process restart web          # 更新 DEV 的 Web
process-compose down                         # 全部停止
```

控制端口 4629 写在 `.pc_env`（不进仓库），没有它命令会去连被别的程序占着的 8080。缺了就 `touch .pc_env && printf 4629 | envops set .pc_env -k PC_PORT_NUM`。

dev 的 Claude 代理在 `~/.vibench.dev/dispatcher.toml` 的 `claude_proxy`。

删掉 `apps/server/data/dev.sqlite`，dev 就回到空状态。这里的 `process-compose` 命令只管这三组，碰不到 live。

### 只起 eval

已经在跑的一套是启动时读的配置，不会自己带上后来加的进程，而第一次 `project update` 会重启全部（见下）。不想动 dev 时另起一份只跑这一组的，用别的控制端口：

```bash
process-compose -p 4628 -n eval up -D        # 停掉用 process-compose -p 4628 down
portless alias deputy-eval.vibench-dev 4640  # 只需一次；dev 组起来时也会登记
```

主的那套下次 `down` 再 `up` 会自己带上 `deputy-eval`，之前先停掉另起的这一份，否则 4640 被占着。改了 `apps/deputy-eval` 的代码要重启：页面在服务第一次被打开时打包。

## 更新 DEV

按需运行 `process-compose process restart server`、`process-compose process restart web` 或 `process-compose process restart dispatcher`。**重启 Server 之前先看版本**（见下面「版本不一致」）。

- 改了 `process-compose.yaml` 里的命令或环境，`process restart` 用的还是启动时读到的配置，要 `process-compose project update -f process-compose.yaml -v`。
- **`up` 之后第一次 `project update` 会重启全部进程**，没改的也重启，Dispatcher 和它的 Agent 在内；之后的 update 才只重启配置变了的进程（process-compose v1.122.0，用隔离实例实测）。`down` 再 `up` 之后又从头算起。不能确定这次 `up` 之后 update 过，就按会重启 Dispatcher 处理。
- Server 启动时执行迁移。
- Web 启动时构建到 `tmp/process-compose/web-dev` 并提供该次产物，重启后刷新浏览器。
- 重启 Dispatcher 会结束它的 Agent 进程，正在工作的会话由 Server 自动恢复（[server-api](server-api.md)「Dispatcher 重启之后」）。

### 版本不一致

进程跑的是它启动时读到的代码。dev 开着的这段时间里，别人合进来的改动也会改版本号，所以重启 Server 之前比一下运行中的版本和代码里的版本，即使你自己没改过：

```bash
curl -s http://127.0.0.1:4620/api/version
git grep -E 'export const (PROTOCOL|API)_VERSION =' -- packages
```

- **协议版本不同**（`dispatcherProtocolVersion` 对 `PROTOCOL_VERSION`）：新 Server 拒绝旧 Dispatcher 的握手，Dispatcher 以退出码 1 停下，不会自己起来，正在跑的 Agent 会话随之中断（这条路不逐个停会话，残留进程在下次启动时清理）。只重启 Server 也是这个结果，要连 Dispatcher 一起更新；它已经退出时用 `process-compose process start dispatcher`。重启 Dispatcher 需要用户同意时，先问再重启 Server。
- **API 版本不同**（`apiVersion` 对 `API_VERSION`）：旧的 Web 产物停用，要一起 `process restart web`。

## CLI 二进制

要自己编译：dev 的 `/cli/download` 读 `apps/cli/dist/vibench`。改了 CLI 运行 `pnpm --filter @vibench/cli build`；dev 会话要用新版本再 `install-local`（装到 `~/.vibench.dev/bin/vibench`）。

## 日志

在 `tmp/process-compose/<进程>.log`，`down` 之后还在。行首的 `ERR` 只表示来自 stderr。

## Portless 域名入口

`.localhost` 域名由全机共享的 Portless 代理提供（443，root 的 LaunchDaemon `local.portless.proxy-443`，常驻）。查路由用 `portless list`。dev 的 `portless-routes` 进程只注册两条静态路由，显示 Completed 是正常的。Safari 解析不了域名时运行 `portless hosts sync`。
