# experiments

PRD 第 10 节技术点的验证脚本。结论见 `kb/notes/2026-09-28-tech-verification.md`。

仅 `bun-compile/minimal.ts` 显式传 claude 路径。其余脚本使用本目录锁定的 SDK 自带 claude（2.1.283），不读 `PATH`。复查升级后的 claude 不能用这些脚本，按 `kb/docs/claude-code-behavior.md` 第 2 节做。

本目录独立于根 pnpm workspace，自带 `package.json` 和 `mise.toml`。

## 准备

```bash
cd experiments
pnpm install
export VIBENCH_SANDBOX=/path/to/临时目录
```

`VIBENCH_SANDBOX` 必须指向仓库之外的临时目录。每个场景在此新建仅含两文件的 git 仓库，供 Claude Code 以最大权限运行。

日志写 `logs/`，不入库。

## 场景（T1、T2、T3、T5）

```bash
pnpm tsx run.ts <场景名> [--hold 秒数]
./run-batch.sh <场景名>...        # 并发运行多个场景
```

| 场景 | 验证什么 |
|---|---|
| `t1-ask-bypass` | 最大权限下，提问是否交给回调 |
| `t1-ask-default` | 对照组：默认权限模式 |
| `t1-ask-bypass-hook-only` | 不传回调，只用工具调用前的 hook |
| `t1-ask-bypass-user-settings` | 加载用户自己的 Claude Code 设置后是否一样 |
| `t2-slash-plan-bypass` | 发送 `/plan ` 前缀能否进入 plan mode |
| `t2-slash-plan-user-settings` | 同上，加载用户设置 |
| `t2-plan-mode-option` | 用 plan 权限模式启动 |
| `t2-plan-then-bypass` | 批准 plan 时切到最大权限 |
| `t3-plan-to-file` | 用户指定 plan 文件路径 |
| `t5-hold --hold N` | 回调挂起 N 秒后再回答 |

辅助脚本：

```bash
pnpm tsx lib/summarize.ts logs/<场景>.jsonl      # 打印一次运行的摘要
pnpm tsx lib/inspect-plan.ts logs/<场景>.jsonl   # 列出能得到 plan 文件路径的位置
```

## 用 Bun 编译成单个二进制（T6）

```bash
bun build --compile bun-compile/minimal.ts --outfile logs/bun/dispatcher-bin
logs/bun/dispatcher-bin <沙盒仓库路径> "$(command -v claude)"
```

第二个参数是 `claude` 的路径，必须传，原因见结论文档。
