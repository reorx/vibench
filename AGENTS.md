# Vibench

Vibench 按项目组织 Mac 上的 Claude Code、Codex、Antigravity 和 Pi。桌面用 Deck 记 Issue、启动 Coordinator、处理等待事项，手机也能查看进展、做决定和启动任务。见 `kb/plans/2026-12-09-deck/index.md`。主项目用 TypeScript。

**往本文件加内容之前**先确认是跨模块硬约束，超过约 17 KB 先精简。模块规则放当地 `AGENTS.md`，专项流程放 `kb/docs/` 并在此注明何时读，按 diff 触发的检查放 `kb/docs/reliability-checklist.md`，脚本能即时提示的交给脚本。

## 模块

```
Web ──HTTP / SSE──> Server <──WS（Dispatcher 主动外连）── Dispatcher ──> claude / codex / agy / Pi
托管 Web ──WSS + Noise 隧道──> 中转 <──WSS（主机主动外连）── Server
```

| 目录 | 运行时 | 说明 |
|---|---|---|
| `packages/protocol` | Node / Bun | Server ↔ Dispatcher 消息（zod）、示例和 JSON Schema |
| `packages/http` | 仅类型 | `@vibench/http`，Server、Web 共用的 HTTP JSON 与推送类型 |
| `packages/work-report` | Node / 浏览器 / Bun | Server、Web 共用的统计、公开转换、填模板和文件名规则 |
| `packages/connection` | Node / 浏览器 / Bun | Web、Server 共用的连接契约 |
| `packages/noise` | Node / 浏览器 / Bun | 托管 Web 与主机的隧道加密 |
| `packages/prompts` | Node / 浏览器 / Bun | Server 发给 Agent 的全部文字与渲染纯函数 |
| `packages/home` | Node / Bun | 根目录（`VIBENCH_HOME`，默认 `~/.vibench`）解析、布局、守卫，统一拼路径 |
| `packages/perf` | Bun | Server、设备共用的停顿、操作计时与本机记录文件 |
| `packages/test-kit` | Node / Bun | 仅测试用，导出 `vi`、`expect` 等，适用范围见包内说明 |
| `packages/sessions` | Bun | 单条会话的启动、输入、打断、停止、恢复、原生消息转 item、额度与 context 占用 |
| `packages/coordinator` | Bun | Thread、batch、Router 运行、工具表和 host 读取 |
| `apps/server` | Bun | Web API、数据、业务逻辑。Hono + SQLite + Drizzle。启动即迁移，**改表前读 `apps/server/AGENTS.md`「迁移」** |
| `apps/relay` | Node | 中转（`relay.vibench.dev`）准入、配对、密文帧透传、限流，不解密，无业务接口 |
| `apps/dispatcher` | Bun | 在用户机器执行 Server 命令，经 Claude Agent SDK、Codex app-server、agy ACP 或 Pi RPC 驱动 Agent |
| `apps/web` | Node | React + Vite + Tailwind + shadcn/ui。新版 `/` 桌面 Deck、手机 Coordinator 列表，旧版 `/v1` 为 Signal Box（含 Workbench）。仅经 Server HTTP 和推送取数，同源代码构建托管 Web（`app.vibench.dev`） |
| `apps/cli` | Bun | `vibench` 供 Agent 读 Issue、评论、交 `report`，另有安装版管理（会话限制见「正式环境」）和 Web 批准登录的客户端（仅会话外） |
| `apps/e2e` | Node | 真实 Server、编译版 Dispatcher 与真实 claude 联调。`pnpm stack` 起走查环境 |
| `apps/deputy-eval` | Bun | 本机工具：deputy 历次测试的数据、计分和原文查看，不进安装版 |
| `video/` | macOS 26 / Swift | 剧本、演示环境和独立提词器，不进公开快照。提词器构建、测试、运行见 `video/teleprompter/AGENTS.md` |
| `experiments` | — | 一次性实验，独立于 pnpm workspace |

写代码、测试或编译前先读对应目录及上级 `AGENTS.md`，含 `apps/*`、`apps/server/src/domain/` 下各模块及 `packages/{connection,noise,prompts,home,perf,work-report,sessions,coordinator,test-kit}`。

## 必须遵守

- **设备侧不出现业务的名字**：Dispatcher 及其运行的代码不认识 Issue、Coordinator、项目，不存业务数据，不跨会话调度。两类会话都由设备会话包处理，限单条会话能判断的回合结束、输入归属、恢复、空闲释放等。依赖其他会话或业务数据的逻辑留在 Server。import 边界见 `kb/plans/2026-12-07-runtime-layering/index.md`。
- **Server 不碰用户的机器**：调用 Agent、读写仓库一律经协议交 Dispatcher。只允许运行本安装的命令行启动或取消更新（`vibench __update start|cancel`）并读进度，或只读取公开版本的两个小文件（`get`）。
- **Agent 配置按会话快照**：Agent / Model / Effort 和 Claude 运行方式在会话创建时存成快照，重试和恢复沿用；改默认或提示词只影响之后的新会话。配置与观测到的模型分开显示。见 `kb/docs/server-api.md`「Agent、Model 与 Effort」「Claude 运行方式」。
- **等人的会话空闲够久就释放进程**：进程仍在且 Agent 空闲超过 `VIBENCH_IDLE_TIMEOUT_MINUTES` 分钟（默认 60，dev 也一样），就停掉进程，用户回复时恢复。见 `kb/docs/server-api.md`「空闲释放」。
- **结束进程只对登记过的进程组**：dev、live 和用户的 claude、codex 共机。Dispatcher 仅向自己登记且 pid、启动时间匹配的进程组发信号，不按命令行找、不扫全机。会话只按核过的进程号结束自己启动的进程。测试只停自起的替身，不清理 dev 或 live 的 `state_dir`。见 `kb/docs/dispatcher-internals.md`「进程登记与监控（v18）」。
- **worktree 以 git 为准**：Dispatcher 每次查 git 判断领先、改动、冲突和合并，Server 不维护状态机。合并会话的 Agent 执行合并，成败只认 git。见 `kb/docs/server-api.md`「worktree Issue 的 worktree」。
- **用户写的内容原样发送**：发给 Agent 的文字不改写、不裁剪首尾空白。Server 自己拼的只有固定几处，文字都在 `packages/prompts`；代发的消息在时间线上标 `origin`。新增或改动任何一处之前读 `kb/docs/agent-messages.md`。
- **Worker 低频功能**（查询、导出、诊断等）优先用 `vibench` CLI 加按需技能。仅必须经 Server 事务、审计或权限拦截的能力才加内置 MCP 工具。
- **HTTP 结构只在 `packages/http` 声明**：Server 的输出映射、Web 的 API client、Storybook 的 FakeServer 都引用它，不另声明。
- **改了 Web 与 Server 之间的接口就加 `API_VERSION`**：HTTP 请求、响应、错误，推送事件，Web Push 内容，加改字段或含义都算。同时更新 `apps/server/src/http/api-contract.ts`，在根目录运行 `pnpm api:contract --record --base HEAD`（只追加指纹，见 `packages/connection/AGENTS.md`）。版本不一致时 Web 停用，不做向后兼容。
- **改协议先改示例消息**：`fixtures/` 和测试 → zod 定义 → `pnpm gen:schema`。Server 和 Dispatcher 都引用 `@vibench/protocol`，不各自定义消息类型。
- **各模块只改自己的目录**。根目录的配置文件和 `packages/protocol`、`packages/http` 的改动单独提交，在提交说明里写明原因。

## 开发

- **改代码、写 plan 之前先查老坑**：`pnpm pitfalls <要改的文件或目录>`。
- Node 24、Bun 1.4 由 `mise.toml` 固定，装依赖只用 `pnpm add`。`apps/{server,dispatcher,cli,deputy-eval}` 和 `packages/{protocol,home,http,prompts,work-report,perf,sessions,coordinator}` 仅跑 `bun test`，`packages/{connection,noise,test-kit}` 先 Vitest 再 `bun test`，`apps/{web,relay,e2e}` 用 Vitest。
- 包之间直接引用 TypeScript 源码，没有构建步骤，import 路径带 `.ts` 后缀。
- 改了 Server 的会话逻辑、Dispatcher、协议，或升级了 Claude Code、Agent SDK，plan 的验证一节要写明按 `kb/docs/verification-steps.md` 对着真实的 claude 走哪几步（用 `pnpm stack`，不用 `dev` 组）。
- 压缩连续的 docs 提交用 `squash-docs` skill，加 `--files-pattern '(?:\.md$|^kb/)'`。
- **协议是 AGPL-3.0-only，另有 Claude Agent SDK 的第 7 条例外**（`LICENSE`）。新增依赖先看协议：会打进 Dispatcher、CLI 二进制或 Web 的必须和 AGPL 兼容，专有的先问用户、在 `LICENSE` 里加例外。收费的企业功能文件开头标 `@license Enterprise`，外部贡献按 `.github/CLA.md`。

## 测试

测试时机和失败处理只写在本节。写测试、修偶发失败、写 `Verified:` 尾注前读 `kb/docs/testing.md`。

- **开发时**在包目录跑 `pnpm test test/<文件>`，只跑 1–3 个相关文件。
- **收尾**在根目录跑下表的命令和 `pnpm typecheck`。命令结尾会说还要跑什么、核对什么，照做。

| 根目录命令 | 什么时候跑 |
|---|---|
| `pnpm test --changed` | 每次收尾。提交以后再跑要带基准：`--changed <改动前的提交>` |
| `pnpm test:stories` | 改了核心页面或相关交互 |
| `pnpm test:all` | 只在分期工作的最终验证跑 |

- **测试不能把这台 Mac 占满**：整组测试由命令自己发到测试机，晚上也一样；没有要跑的测试时（如只改文档）在本机几秒查完。放后台跑，一个任务一次只跑一组，不连跑，不叠着跑。`--local` 会占满这台 Mac，先问用户。退出 75 是没有结果，照它打印的做。
- **失败**照摘要打印的命令在本机补跑那个文件，改好后再跑原来那条命令，只会跑没通过的包。没改过的文件失败、单独补跑通过，记进 `kb/flaky-tests.md`，不排查。同一失败改三轮还不过，停下报告。
- **不跳过测试，不加等待，不放宽时限，不加重试。**
- **总结固定三行**：验证（命令和结果）、核对（命中项和结果）、没验证（内容和原因），没有写「无」。改代码的提交带 `Verified:` 尾注，照命令通过时打印的写；只改文档的提交和 merge 不用带。

## 本地开发环境

根 `process-compose.yaml` 分 `dev`（真实 Server 和 Dispatcher，启动 Issue 会跑真实 claude）与 `storybook`。使用、起停、更新、排查前读 `kb/docs/dev-env.md`（端口、入口、登录、起停、日志）。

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

开发主机上有 dev 和 live。接入子设备先问用户，实机测试前先核对当前配对。接入新 Mac、安装或升级 Dispatcher、排查设备离线、操作其他机器、授权访问主设备或本机、改 `tailscale serve` 前读 `kb/docs/multi-device.md`。

### 正式环境（live）

用户真实在用的安装版：根目录 `~/.vibench`，由 launchd 的 `com.vibench.server`、`com.vibench.dispatcher` 运行。Server 4630，入口 `https://vibench-live.localhost`（4638）。发布、升级、回滚见 `kb/docs/deployment.md`「一次发布全部」「安装版」。

- **用 `~/.vibench/bin/vibench` 管它**：会话里可查 `status [--json]`。`logs [server|dispatcher]` 和 `config list`（密钥已遮住）在会话外运行。
- **经批准的命令行客户端读写 live 是正常用途**，不算「改 live 的数据」。
- **会结束会话的操作先问用户**：`./deploy_all.sh`、`vibench upgrade|rollback|setup|uninstall`、停止或重启 live 的 Dispatcher（`vibench service stop|restart|disable`）。会话里先加 `--dry-run` 查计划，用户同意后加 `--detach --yes`。
- **合入 master 就等于可以公开**：谁发布都带上 master 的全部改动，没做完的、要等用户看过的先不合入。`./deploy_all.sh` 升级本机后就公开给所有用户，先运行 `pnpm release prepare`；只升级本机加 `--local-only`。见 `kb/docs/deployment.md`「发布稳定版」。
- **live 的库可以直接读，不用先问**：在 `apps/server` 里用 `pnpm coordinator:inspect <ID> thread --short --db ~/.vibench/data/vibench.sqlite` 看 Thread，`pnpm session:inspect <会话 ID> --db <路径>` 看会话，别的用 `sqlite3 -readonly 'file:<路径>?mode=ro'`。
- **改 live 的数据先经用户明确同意**：直接写库、`vibench import-issues`、`remove-verification --apply`、`stop-session` 都算。先说清改哪些、为什么；直接写库前先用 `VACUUM INTO` 备份到外接备份盘（目录见 `kb/confidential/local-operations.md`「手工备份」），盘没接上就先问用户。`~/.vibench` 里不放备份，也不删文件。
- **要在 live 页面上做验证**：用 agent 专用的通行密钥（`apps/e2e` 里 `pnpm live-browser open`），先读 `kb/docs/live-browser.md`。登不上、说主机不认识这把钥匙，是用户撤销了，不要自己重建。
- **不读密钥和主机身份**：`config.toml`、`dispatcher.toml`、`live.env`、`relay/`、`backups/identity-*`。
- **托管 Web 与中转**都在 vibench-hosted。按发布计划部署托管 Web 或中转无需单独确认。其他 VPS 改动仍先问用户。服务器配置在外部 deploy 仓库改，见 `kb/docs/deployment.md`「托管 Web 与中转的发布」。

## Documentation

模块专文见各 `AGENTS.md`，跨模块另按以下场景预读。

- `kb/docs/performance.md` — 查卡顿、启动慢、报错变多或生成性能报告。
- `kb/docs/public-snapshot.md` — 新建顶层目录、根目录文件或 `scripts/` 下的文件，发公开快照，公开方案和笔记之前读。
- 起名、写文案或文档前读 `kb/docs/glossary.md` 和 `landing-design/blog/FORMAT.md`。改枚举值、显示名或含义时同提交更新术语表。
- `kb/docs/server-api.md` — 开发 Web、写 e2e 检查或调用 Server 接口之前读。
- `kb/docs/session-context/index.md` — 给 Router 或 Worker 加减工具、改工具说明，决定做成常驻、按需还是命令行，或看会话的上下文花在哪之前读。
- `kb/docs/dispatcher-protocol.md` — 开发 Dispatcher 网关、Dispatcher 或改 `packages/protocol` 之前读。
- `kb/docs/claude-safety.md` — 修改 Claude 代理、halt 检查或暂停恢复行为之前读。
- `kb/docs/claude-code-behavior.md` — 设计要依赖 claude 的某个行为之前，或 Claude Code、Agent SDK 升级之后读。
- `kb/docs/server-cli.md` — 分析 Coordinator、Router 或 Thread（在 `apps/server` 用 `pnpm coordinator:inspect`）、排查一条会话里 claude 为什么这样做（`pnpm session:inspect`），导出导入 Issue、停掉会话之前读。
- `kb/docs/verification.md` — 派验证任务、写验证 brief 或做验证之前读。走查各步在 `verification-steps.md`，`pnpm stack` 在 `stack.md`。
- `kb/docs/reliability-checklist.md` — 开发任务收尾、写 plan 的验证一节或填验证 brief 之前，按改动对一遍。修完难查的 bug，看要不要写短复盘。
- `kb/docs/deployment.md` — 发布、回滚、排查 live，改 `deploy/`、`deploy_all.sh`，发布托管 Web 或中转，处理主机身份文件的备份或设备库之前读。
- `kb/docs/worktrunk.md` — 在终端里用 `wt` 接手 Vibench 建的 worktree，或设计 worktree 初始化阶段之前读。
- `kb/docs/deputy-eval.md` — 看 deputy 测试结果、评测它或改它的内置提示词之前读。
- `kb/known-issues.md` — 当前已知的问题和有意的简化。
- `landing-design/AGENTS.md`、`video/AGENTS.md` — 接着做 landing page、介绍视频之前读。
