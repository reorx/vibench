# 录制的原生消息素材

用真实的 claude、codex、agy、pi 录下来的一条会话的消息序列。`replica-triggers`、`proxy-parity` 和会话包自己的测试按它回放。每份是一个 JSON：`{ agent, source, note, steps }`，`source` 写哪个 claude 版本、怎么录的，`note` 写这是什么场景。`fixtures.test.ts` 检查每一份：路径只剩占位符、没有本机名字、最多一个 `session.started`。

## 步骤

| 步骤 | 意思 |
|---|---|
| `{ send, text, inputId }` | 会话包的一次 `send`；`inputId` 是交给 claude 的输入 ID（Codex 没有）；agy 和 Pi 的由脚本编号 |
| `{ receipt }` / `{ receiptFailed, error }` | 这次 `send` 的结果：成功，或被驱动拒绝 |
| `{ interrupt }` / `{ interruptReceipt }` | `interrupt` 和它的结果 |
| `{ event: { name, ts, payload } }` | 协议事件：`session.started`、`session.message`，以及下面几种 |
| `{ compact }` / `{ compactReceipt }` | `compact` 和它的结果（第 6 期 A0 加） |
| `{ answer: <requestId>, response }` / `{ answerReceipt: <requestId> }` | 会话包对一个请求交的原生答复（SDK 的 permission result：`allow` 带 `updatedInput`，或 `deny` 带 `message`）和它的结果（第 6 期 A0 加） |
| `{ stopTask: <taskId> }` / `{ stopTaskReceipt }` | `stopTask` 和它的结果（第 6 期 A0 加） |
| `{ stop }` / `{ stopReceipt }` | `stop` 和它的结果；之后的 `session.ended` 原因是 `stopped`（第 6 期 A0 加） |

事件除了 `session.started`、`session.message`，还有 `session.request`（`requestId`、`name`、`toolUseId`、`input`）、`session.request_cancelled`（`requestId`、`reason`）、`session.ended`（只在录了 `stop` 的素材里有，是 Dispatcher 对驱动退出的报告）。驱动自己的 `spawned`、`exited` 和 claude 的 `stream_event` 不收。

## 谁录的

- 前 11 份（`claude-idle` 到 `codex-no-phase`）：第 3 期，`tmp/2026-12-01-coordinator-backend/scripts/p3-record/`。
- 第 6 期 A0（2026-12-09，Claude Code 2.1.337，`claude-sonnet-5` 走开发代理；Codex 用 `gpt-6.1-sol`）：请求、plan、压缩、后台任务。录制脚本 `record.ts`、`record-codex.ts`、转换脚本 `make-fixtures.py` 在 `tmp/2026-12-07-runtime-layering/rl-p6-a0/`（任务结束后和别的 tmp 一起归档，要重录就照 `私有归档·2026-12-09-rl-p6-a0.md`「素材」的做法）。
- `claude-resume-lost-task`（2026-12-22，Claude Code 2.1.354）：不是录制脚本录的，从 live 设备库的 `as_events` 里取出一条真实会话恢复后的消息，由 `tmp/2026-12-22-claude-empty-turn/make_fixture.py` 换掉正文、ID 和路径，回合中间的消息省去。`send` 放在它的 `queued` 之前，原始事件里没有这一步。
- `claude-task-outputs`（2026-12-22，Claude Code 2.1.354，`claude-sonnet-5`）：四种后台任务的命令和输出文件。录制脚本 `record.ts`、转换脚本 `make_fixture.py` 在 `tmp/2026-12-22-wait-data/`，占位符的规则沿用第 6 期 A0 的脚本。
- `agy-*`（2026-12-16，agy 1.5.32，`gemini-4-hydrogen-low`）：原始录音在 `tmp/2026-12-16-agy-integration/lab/out/`，由 `tmp/2026-12-16-agy-device/fixtures/make-fixtures.ts` 经 Dispatcher 的 `UpdateFilter` 和 `Turns` 重放得到，所以是驱动筛过的消息，不是 agy 的原文。改了那两个文件就重新生成。
- `pi-*`（2026-12-25，Pi 1.10.0，替身模型和替身 MCP server，HOME 和工作目录都是临时的）：在 `apps/dispatcher` 里运行 `mise exec -- bun scripts/pi-surface.ts --record=../../packages/sessions/test/fixtures`，约 3 秒，不花钱。录的是真实的 Pi 经驱动和 `SessionManager` 交出来的事件。ID、时间、用时和路径换成固定的，所以重录以后的差异就是 Pi 或驱动的变化。场景在 `scripts/pi-record.ts`。

转换时本机的路径、名字和 Codex 的安装 ID 换成占位符，用户自己的 skills、插件、MCP 服务和 hook 输出清空，原来的消息顺序不动。
