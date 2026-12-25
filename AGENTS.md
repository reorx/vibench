# Vibench

Vibench 按项目组织 Mac 上的 Claude Code、Codex 和 Antigravity。桌面用 Deck 记 Issue、启动 Coordinator、处理等待事项，手机也能查看进展、做决定和启动任务。见 `kb/plans/2026-12-09-deck/index.md`。全部用 TypeScript 编写。

**往本文件加内容之前**：这里只放跨模块的硬约束。只管一个模块的规则进那个模块的 `AGENTS.md`；做某一类事才用的进 `kb/docs/`，这里留一句什么时候读；从 diff 看得出该不该查的进 `kb/docs/reliability-checklist.md`；脚本能当场打印的让脚本打印。超过约 17 KB 先精简再加。

## 模块

```
Web ──HTTP / SSE──> Server <──WS（Dispatcher 主动外连）── Dispatcher ──> claude / codex
托管 Web ──WSS + Noise 隧道──> 中转 <──WSS（主机主动外连）── Server
```

| 目录 | 运行时 | 说明 |
|---|---|---|
| `packages/protocol` | Node | **协议**：Server 与 Dispatcher 之间的消息定义（zod）、示例消息、JSON Schema。 |
| `packages/http` | Node | **HTTP 契约**（`@vibench/http`）：Server 与 Web 共用的 HTTP JSON 与推送类型，只有类型。 |
| `packages/work-report` | Node / 浏览器 / Bun | **工作报告**：Server 和 Web 共用的统计、公开转换、填模板和文件名规则。 |
| `packages/connection` | Node / 浏览器 | **连接契约**：Web 与 Server 共用的运行时契约（API 与隧道协议版本、中转外层协议、隧道帧、Web Push 信封）。 |
| `packages/noise` | Node / 浏览器 | **Noise**：隧道的加密层，托管 Web 与主机共用。 |
| `packages/prompts` | Node / 浏览器 / Bun | **Prompts**：Server 发给 Agent 的全部文字和渲染规则，只有纯函数。 |
| `packages/home` | Node / Bun | **Home**：Vibench 根目录（`VIBENCH_HOME`，默认 `~/.vibench`）的解析、布局和守卫，根目录下的路径都从这里拼。 |
| `packages/test-kit` | Node / Bun | **测试工具**：各包测试从它引入 `vi`、`expect` 等（Vitest 下原样转出，`bun test` 下补齐 Bun 缺的）。只给测试用。 |
| `packages/sessions` | Bun | **会话包**：一条 Agent 会话的全部逻辑（开、送输入、打断、停、恢复，原生消息读成 item、额度、context 占用）。Issue 和 Coordinator 的会话跑在设备上（设备库），Server 里是它的代理；不引用 `apps/` 和 `@vibench/prompts`。 |
| `packages/coordinator` | Bun | **Coordinator 包**：Thread、batch、Router 的运行、工具表、给 host 的读取；引用会话包和 `@vibench/prompts`，不引用 `apps/`。 |
| `apps/server` | **Bun** | **Server**：Web 的 API、全部数据和业务逻辑。Hono + SQLite + Drizzle。Issue 本身、Issue 执行会话、看板和合成读取分别在 `src/domain/` 的 `issues/`、`issue-sessions/`、`kanban/` 和 `issue-views/`。**改表结构前先读 `apps/server/AGENTS.md`「迁移」**：dev 的 Server 启动时执行迁移。 |
| `apps/relay` | Node | **中转**（`relay.vibench.dev`）：连接准入与配对、原样转发密文帧、限流。不解密，没有业务接口。 |
| `apps/dispatcher` | **Bun** | **Dispatcher**：运行在用户机器上，执行 Server 的命令，经 Claude Agent SDK 或 Codex app-server 驱动 Agent；会话在设备库（`sessions.sqlite`）上运行，向 Server 同步副本和业务通知。编译成单个二进制。 |
| `apps/web` | Node | **Web**：Coordinator（新版）在 `/`，桌面用 Deck，手机用 Coordinator 列表。Signal Box（旧版）在 `/v1`，包含 Workbench。React + Vite + Tailwind + shadcn/ui。只经 Server 的 HTTP 接口和推送取数据；同一套代码另构建托管 Web（`app.vibench.dev`）。 |
| `apps/cli` | **Bun** | **CLI**（`vibench`）：会话里是 Agent 读 Issue、写评论、交 `report` 的命令行；还提供安装版管理命令（会话内限制见下文「正式环境」）和经 Web 批准登录的客户端（仅会话外）。安装版的 Server 也编在它里面（隐藏入口 `__server`）。 |
| `apps/e2e` | Node | **联调检查**：真实的 Server、编译出的 Dispatcher 和真实的 claude。`pnpm stack` 起一套给人走查的环境。 |
| `video/` | macOS 26 / Swift | 介绍视频的剧本、演示环境和独立提词器，公开快照不含。构建、测试和运行提词器见 `video/teleprompter/AGENTS.md`。 |
| `experiments` | — | 一次性实验，不在 pnpm workspace 里。 |

`apps/*` 和 `packages/{connection,noise,prompts,home,sessions,coordinator,test-kit}` 各有 `AGENTS.md`，写代码、跑测试或编译之前先读。

## 必须遵守

- **设备侧不出现业务的名字**：Dispatcher 和它运行的代码不认识 Issue、Coordinator、项目，不做跨会话的调度，不保存业务数据。只看一条会话自己就能做完的事（认出回合结束、输入归属、恢复、空闲释放）可以放在设备侧，要看别的会话或业务数据的留在 Server；会话包的 import 边界就是这条线。Issue 和 Coordinator 的会话都由设备上的会话包处理，见 `kb/plans/2026-12-07-runtime-layering/index.md`。
- **Server 不碰用户的机器**：不直接调用 Agent，不直接读写代码仓库，一律经协议让 Dispatcher 去做。唯一的例外是运行自己这份安装的命令行：启动和取消更新（`vibench __update start|cancel`）并读它的进度，和取公开版本的两个小文件（`get`，什么都不改）。
- **Agent 配置按会话快照**：Agent / Model / Effort 和 Claude 运行方式在会话创建时存成快照，重试和恢复沿用；改默认或提示词只影响之后的新会话。配置与观测到的模型分开显示。见 `kb/docs/server-api.md`「Agent、Model 与 Effort」「Claude 运行方式」。
- **等人的会话空闲够久就释放进程**：进程在、Agent 不在工作超过 `VIBENCH_IDLE_TIMEOUT_MINUTES` 分钟（默认 60，dev 也一样），就停掉进程，用户回复时恢复。见 `kb/docs/server-api.md`「空闲释放」。
- **结束进程只对登记过的进程组**：同一台 Mac 上有 dev、live 两个 Dispatcher 和用户自己开的 claude、codex。Dispatcher 只对自己登记过、pid 和启动时间都对得上的进程组发信号，不按命令行找、不扫全机。会话里结束进程只按自己启动并核对过的进程号。测试只结束自己起的替身进程，不对 dev 或 live 的 `state_dir` 清理。见 `kb/docs/dispatcher-internals.md`「进程登记与监控（v18）」。
- **worktree 以 git 为准**：领先、改动、冲突、是否已合并都是 Dispatcher 每次查 git 的观测，Server 不维护状态机。合并由合并会话里的 Agent 做，成败看 git，不看它怎么说。见 `kb/docs/server-api.md`「worktree Issue 的 worktree」。
- **用户写的内容原样发送**：发给 Agent 的文字不改写、不裁剪首尾空白。Server 自己拼的只有固定几处，文字都在 `packages/prompts`；代发的消息在时间线上标 `origin`。新增或改动任何一处之前读 `kb/docs/agent-messages.md`。
- **Worker 不常用的功能优先做成命令行加技能，不再加内置工具**：查询、导出、诊断等长尾能力走 `vibench` CLI 加按需技能，不往 Worker 的 MCP 工具表里添；只有必须经 Server 事务、审计或权限拦截的能力才做内置工具。
- **HTTP 结构只在 `packages/http` 声明**：Server 的输出映射、Web 的 API client、Storybook 的 FakeServer 都引用它，不另声明。
- **改了 Web 与 Server 之间的接口就加 `API_VERSION`**：HTTP 请求、响应、错误，推送事件，Web Push 内容，加改字段或含义都算。同时更新 `apps/server/src/http/api-contract.ts`，在根目录运行 `pnpm api:contract --record --base HEAD`（只追加指纹，见 `packages/connection/AGENTS.md`）。版本不一致时 Web 停用，不做向后兼容。
- **改协议先改示例消息**：`fixtures/` 和测试 → zod 定义 → `pnpm gen:schema`。Server 和 Dispatcher 都引用 `@vibench/protocol`，不各自定义消息类型。
- **各模块只改自己的目录**。根目录的配置文件和 `packages/protocol`、`packages/http` 的改动单独提交，在提交说明里写明原因。

## 开发

- Node 24、Bun 1.4 固定在 `mise.toml`。`apps/server`、`apps/dispatcher`、`apps/cli` 运行在 Bun 上，它们和 `packages/{protocol,home,sessions,coordinator}` 的测试只跑 `bun test`，`packages/{http,connection,noise,prompts,work-report}` 两个都跑；装依赖一律 `pnpm add`。
- 包之间直接引用 TypeScript 源码，没有构建步骤，import 路径带 `.ts` 后缀。
- 改了 Server 的会话逻辑、Dispatcher、协议，或升级了 Claude Code、Agent SDK，plan 的验证一节要写明按 `kb/docs/verification-steps.md` 对着真实的 claude 走哪几步（用 `pnpm stack`，不用 `dev` 组）。
- **改代码的提交带 `Verified:` 尾注**：照测试命令通过时打印的建议值写。只改文档的提交和 merge 不用带，其余见 `kb/docs/testing.md`。
- 压缩连续的 docs 提交用 `squash-docs` skill，加 `--files-pattern '(?:\.md$|^kb/)'`。
- **协议是 AGPL-3.0-only，另有 Claude Agent SDK 的第 7 条例外**（`LICENSE`）。新增依赖先看协议：会打进 Dispatcher、CLI 二进制或 Web 的必须和 AGPL 兼容，专有的先问用户、在 `LICENSE` 里加例外。收费的企业功能文件开头标 `@license Enterprise`，外部贡献按 `.github/CLA.md`。

## 测试

- **按代码的形状选测试，不求多**（选法见 `kb/docs/testing.md`，写测试前读）。界面只测核心页面（`kb/docs/storybook.md`）。新功能先写测试再实现，修 bug 先写复现；**新写的测试要见过它失败一次**。
- 开发时在本机包目录跑 `pnpm test test/<文件>`（1–3 个相关文件）。收尾按下表跑，类型检查在本机根目录跑 `pnpm typecheck`，逐项核对命令提示。**总结固定三行**：验证（命令和结果）、核对（命中项和结果）、没验证（内容和原因），没有写「无」。
- 同一失败改三轮还不过，停下报告。偶发失败不 skip、不加 sleep、不放宽时限、不加重试、不靠连跑，见 `kb/docs/testing.md`「修偶发失败」。
- **同一任务的连跑和全量命令一次只跑一组**。未改文件的失败只报告，偶发的记进 `kb/flaky-tests.md`。验证复用同一份代码的结果。

| 根目录命令 | 什么时候跑 |
|---|---|
| `pnpm test:remote unit --changed` | 每次收尾。查术语、改动包及依赖它们的包。只改文档只查术语，根配置改动跑全部。平时保留 `--changed` |
| `pnpm test:remote stories` | 改核心页面或相关交互 |
| `pnpm test:remote hosted --changed` | 仅当改动涉及托管专属代码，见 `kb/docs/testing.md` |
| `pnpm test:deploy` | 改 `deploy/` 或 `deploy_all.sh`，单独在本机跑 |
| `pnpm test:remote all` | 只在分期工作的最终验证跑 |

**19:00–24:00 照常放到测试机**：这些测试都在后台跑，不弹窗口。那时一次只跑一组，排队就等，不回本机。

退出 75 表示没有结果，按提示回本机排队。**all 等测试机恢复，急用先问用户**。失败读末尾的本机日志，只补跑失败文件。排队、日志和本机命令见 `kb/docs/testing.md`。

## 本地开发环境

本地进程写在根目录的 `process-compose.yaml`，分两组，端口固定、只监听 127.0.0.1：

| 组 | 进程 | 入口 | 说明 |
|---|---|---|---|
| `dev` | `server`（4620）、`dispatcher`、`web`（4621） | `https://vibench-dev.localhost`，登录 `dev` / `vibench-dev` | 真实的 Server 和 Dispatcher，启动 Issue 会运行真实的 claude。库在 `apps/server/data/dev.sqlite`，根目录 `~/.vibench.dev`。 |
| `storybook` | `storybook`（4610） | `https://storybook.vibench-dev.localhost` | 核心页面的故事，不连 Server、不运行 claude。 |

起停、更新、日志等见 `kb/docs/dev-env.md`。

- **agent 只用 `process-compose up -D`**：不带 `-D` 是全屏界面，会卡住会话。
- **已经在运行就直接用**（`process-compose process list`）。自己启动的用完 `down`，原来就在运行的不要停。
- **重启 dev 的 Dispatcher 会结束它的 Agent 进程**。
- **`~/.vibench` 归 live**：dev、`pnpm stack` 和测试都不写它（守卫会报错退出）。
- **一台机器只能运行一套**。worktree 里要环境用 `apps/e2e` 里的 `pnpm stack`（端口系统分配），Storybook 用 `apps/web` 里的 `pnpm storybook -p <空闲端口>`。
- **全机共享的 Portless 代理（443）不要停**，不动用户自己起的 1355 旧代理，不加 `--force` 覆盖别的项目的路由。

### 维护者本机运维

公开仓库里只有批准过的方案和笔记，指向别的路径打不开，也不含以下本机文档。操作维护者的机器时，缺少清单或目标不符就先问维护者。

- 连接、安装、备份或发布前，用 `kb/confidential/local-operations.md` 核对机器、账号和路径。
- 选实机、授权、排查离线或调整代理与发布配置前，读 `kb/confidential/operations-guide.md`。

### 多设备

开发主机上有 dev 和 live。接入子设备先问用户，实机测试前先核对当前配对。操作其他机器、授权访问本机或改 `tailscale serve` 前读 `kb/docs/multi-device.md`「现有的机器」。

### 正式环境（live）

用户真实在用的安装版：根目录 `~/.vibench`，由 launchd 的 `com.vibench.server`、`com.vibench.dispatcher` 运行。Server 4630，入口 `https://vibench-live.localhost`（4638）。发布、升级、回滚见 `kb/docs/deployment.md`「一次发布全部」「安装版」。

- **用 `~/.vibench/bin/vibench` 管它**：会话里可查 `status [--json]`。`logs [server|dispatcher]` 和 `config list`（密钥已遮住）在会话外运行。日志在 `~/.vibench/logs/`。
- **经批准的命令行客户端读写 live 是正常用途**，不算「改 live 的数据」。
- **会结束会话的操作先问用户**：`./deploy_all.sh`、`vibench upgrade|rollback|setup|uninstall`、停止或重启 live 的 Dispatcher（`vibench service stop|restart|disable`）。会话里先加 `--dry-run` 查计划，用户同意后加 `--detach --yes`。
- **合入 master 就等于可以公开**：谁发布都带上 master 的全部改动，没做完的、要等用户看过的先不合入。`./deploy_all.sh` 升级本机后就公开给所有用户，先运行 `pnpm release prepare`；只升级本机加 `--local-only`。用户同意公开，就包括推送公开快照、私有仓库的 `source/vX.Y.Z` 标签和自动发 Discord 公告。见 `kb/docs/deployment.md`「发布稳定版」。
- **live 的库可以直接读，不用先问**：在 `apps/server` 里用 `pnpm coordinator:inspect <ID> thread --short --db ~/.vibench/data/vibench.sqlite` 看 Thread，`pnpm session:inspect <会话 ID> --db <路径>` 看会话，别的用 `sqlite3 -readonly 'file:<路径>?mode=ro'`。
- **改 live 的数据先经用户明确同意**：直接写库、`vibench import-issues`、`remove-verification --apply`、`stop-session` 都算。先说清改哪些、为什么；直接写库前先用 `VACUUM INTO` 备份到外接备份盘（目录见 `kb/confidential/local-operations.md`「手工备份」），盘没接上就先问用户。`~/.vibench` 里不放备份，也不删文件。
- **要在 live 页面上做验证**：用 agent 专用的通行密钥（`apps/e2e` 里 `pnpm live-browser open`），先读 `kb/docs/live-browser.md`。登不上、说主机不认识这把钥匙，是用户撤销了，不要自己重建。
- **不读密钥和主机身份**：`config.toml`、`dispatcher.toml`、`live.env`、`relay/`、`backups/identity-*`。
- **托管 Web 与中转**都在 vibench-hosted。app 站只随公开的版本切换。`pnpm hosted` 必须显式指定 `--profile app` 或 `--profile nightly`。按发布计划部署托管 Web 或中转无需单独确认。其他 VPS 改动仍先问用户。服务器配置在外部 deploy 仓库改，见 `kb/docs/deployment.md`「托管 Web 与中转的发布」。

## Documentation

只列跨模块的，单个模块的文档列在它的 `AGENTS.md` 里。

- `kb/docs/public-snapshot.md` — 新建顶层目录、根目录文件或 `scripts/` 下的文件，发公开快照，公开方案和笔记之前读。
- `kb/docs/glossary.md` — 术语表。起名、写界面文字或文档之前读；改了枚举的取值、显示名或含义，同一个提交里改它。
- `kb/docs/server-api.md` — 开发 Web、写 e2e 检查或调用 Server 接口之前读。
- `kb/docs/agent-messages.md` — 改动 Server 发给 Agent 的任何文字之前读。
- `kb/docs/dispatcher-protocol.md` — 开发 Dispatcher 网关、Dispatcher 或改 `packages/protocol` 之前读。
- `kb/docs/claude-safety.md` — 修改 Claude 代理、halt 检查或暂停恢复行为之前读。
- `kb/docs/claude-code-behavior.md` — 设计要依赖 claude 的某个行为之前，或 Claude Code、Agent SDK 升级之后读。
- `kb/docs/server-cli.md` — 分析 Coordinator、Router 或 Thread（在 `apps/server` 用 `pnpm coordinator:inspect`）、排查一条会话里 claude 为什么这样做（`pnpm session:inspect`），导出导入 Issue、停掉会话之前读。
- `kb/docs/dev-env.md` — 起停、更新、排查本机 dev、storybook 进程之前读。
- `kb/docs/verification.md` — 派验证任务、写验证 brief 或做验证之前读。走查各步在 `verification-steps.md`，`pnpm stack` 在 `stack.md`。
- `kb/docs/testing.md` — 写测试、修偶发失败、给开发任务收尾之前读。
- `kb/docs/reliability-checklist.md` — 开发任务收尾、写 plan 的验证一节或填验证 brief 之前，按改动对一遍。
- `kb/docs/deployment.md` — 发布、回滚、排查 live，改 `deploy/`、`deploy_all.sh`，发布托管 Web 或中转，处理主机身份文件的备份或设备库之前读。
- `kb/docs/multi-device.md` — 接入新 Mac、安装或升级 Dispatcher、授权子设备访问主设备，排查设备离线之前读。
- `kb/docs/live-browser.md` — 在 live 页面上做验证之前读。
- `kb/docs/worktrunk.md` — 在终端里用 `wt` 接手 Vibench 建的 worktree，或设计 worktree 初始化阶段之前读。
- `kb/known-issues.md` — 当前已知的问题和有意的简化。
- `landing-design/AGENTS.md`、`video/AGENTS.md` — 接着做 landing page、介绍视频之前读。
