---
created: 2026-11-26
updated: 2026-12-16
tags:
  - coordinator
  - foundation
  - data-flow
---

# 11 主循环

一条 entry 从产生到被 Router 处理。

## 送达

升级前的 Router 会话缺少 Overview 工具时，首次收到 `/overview` 换一次会话。与 Recap 同批时只换一次。首次写入就保存快照，有遗漏或跨线重复时标 `returned`，下一次只合并补写的行，带 `highlight` 则整份替换。未补写便结束仍可读取首稿。通知优先取 `highlight`，否则取回复，不覆盖 `settledReply`。

有 `/recap` 且当前会话尚未调用过取材料工具时，换 Router 会话以载入新工具。以本批最后一条请求为截止点，只用 Router 可见的记录。只接受本次尝试最后一次成功取材料的范围，同一批跨尝试只写一张卡。材料先把每行从 160 字压到 60 字，再省略 Worker 回复并给出编号。

- Router 空闲，且有 `reply` 或 `act` 的 entry 没送：立刻送一个 batch。不加人为的等待。
- batch 里是所有没送的 entry，含攒着的 `info`。`info` 自己不触发送达。`worker.call` 不送。
- Router 在忙：entry 只写进 Thread，等它这个 turn 结束再合成一个 batch。不自动打断，用户的话也一样；要它停下由用户自己打断。
- 用户打断了 Router（`08-thread.md`「打断 Router」）：排着用户的话，立刻送下一个 batch。没有就先等用户说话，最多 5 分钟，到时间照平常的规则送。
- 用户的话在进 batch 之前可以取消（`08-thread.md`「取消还没送出的话」）。取消的不送。剩下的只有 `info` 时不叫醒 Router。
- 同一时刻只处理一个 batch，Thread 的顺序就是全局的顺序。
- batch 有条数上限，定得大，只作防御：超过时先送最早的。

顺便问的附件单独排队，不挡 Router。成功的问答只随下一批送，失败、打断、手动归档记录和重新启用都不会叫醒 Router。它交的 Artifact 不触发审阅提醒或定期的未读文件提醒。Recap 的默认起点跳过顺便问。

## batch 的格式

batch 由 Composer 拼。

- batch 带送出的时间，每条 entry 带它发生的时间。Router 因此知道每条消息是多久之前到的。
- 标签带一个每个 batch 不同的随机后缀，免得 Worker 回复里长得像标签的文字被读成 entry 的边界。
- 每条 entry 送多少内容，见 `08-thread.md`「存和送」。
- 发给 Router 的 `worker.message` 标明是回合中发的、那个 Worker 还在工作，免得 Router 当成它做完了来处理。

## Router 的一个 turn

读 batch，调工具，最后给一段回复。

- 每次调用记一条 `router.call`。MCP 工具都立刻返回：开 Worker 返回「已启动」，结果以后作为 entry 送来。`in-project` 的 Router 还有内置工具（读文件、Bash），它们的调用同样记进 Thread。
- `in-project` 的 Router 一个 turn 可能有几分钟。这期间新来的话都排着，用户可以打断它，让排着的立刻送到。
- 回复记成 `router.turn_end`。batch 里有用户的话时，它是给用户的，发通知；否则是处理说明，不通知，除非这条回复之后事情都停下来了（`prd.md` 5.8，D245）。两种在 Thread 上都清楚地显示。
- **每个 turn 收尾时把这一轮说清楚。** 一个 batch 里可能有几条消息。Router 在回复里逐件说明：了解到了什么（哪个 Worker 做完了什么、结论是什么），自己做了什么。用户往回翻时只读它的回复就知道发生过什么。这是对 Router 提示词的要求。
- Worker 用 `propose_questions` 提题，回合结束时随回复交给 Router。Router 用 `ask_user` 放行或 `cancel_question` 取消，没提题时仍能自己写题（见 `10-components.md`）。要用户看文件时，Worker 在 `submit_artifact` 里写 `for_user`，Router 用 `request_review` 请。

## 到 Worker，再回来

1. **Router 给 Worker 一段话。** 跟进当前 Task 时只送原话。分派时带 Task 的 ID，创建 Worker 时附全文，已有 Worker 只附编号、标题和按需 `read` 的提示。程序在同一事务里排入输入并记录实际分派，`todo` 的 Task 变成 `doing`。重复传编号的判定见 `09-task.md`，第一条输入见 `05-composer.md`。
2. **Worker 正在工作时也能给它发话。** 话在回合中送达，它不停（`03-sessions.md`）。
3. **打断是另一个工具。** 要打断之后改派，就调两次：先打断，再发话。
4. **Worker turn end。** 会话包发事件，包据此写一条 `worker.turn_end`，带着它的回复、git 的事实、这一回合动过的 Task、这一回合交的 Artifact。回合结束时它还有后台任务在跑，也照常写这一条、照常叫醒 Router，上面附着还有几个在跑；它的 state 这时还是 `working`（`07-coordinator-worker.md`「状态」）。
5. **Router 读回复，定去向。** Worker 手上有 Task、Router 判断它交了，就把 Task 改成 `submitted`；工具的返回里写明哪些 Task 因此 ready。

正常结束的回合叫醒 Router，被打断的记 `info`。接管期间的私密回合两者都不送，具体见下文。

开 Worker 不要求有 Task，见 `09-task.md`「和 Worker 的关系」。

## Worker 在回合中

Worker 对 Router 有两个出口。区别在球在谁手里。

| | Worker 的状态 | 记成什么 | 叫醒 Router 吗 |
|---|---|---|---|
| turn end 的回复 | 停了，球交回来了 | `worker.turn_end` | 叫醒 |
| `notify_router` | 还在工作 | `worker.message` | `act`，叫醒 |
| `message_worker` | 直接协调 | `worker.message` | `info`，随下一批送到，接收方正常回合结束仍叫醒 |
| `add_task_note` | 还在工作 | 不记 entry，是 Task 上的一条 note | 不叫醒，也不送；Router 读 Task 时看得到 |

**中途通知默认关，互发默认开。** 能直接告诉其他 Worker 的事自己发，没送到或对方还没开就请 Router 转达。

- 只有自己能继续、同时 Router 必须现在处理时才发中途通知。
- 要等答复才能继续，或者做完了要汇报，都不用它，结束这个 turn。
- 它由 `features` 里的开关控制（`07-coordinator-worker.md`）。不加限流，被拿来报进度就调工具说明的措辞。
- **只是进度，写 Task 的 note**（D293）：「我做到哪了」用 `add_task_note` 记在手上的 Task 上，只给人看、谁读 Task 谁看得到；「这件事 Router 要现在处理」才用 `notify_router`。工具说明里写明这条分工。Orca 原来也有「送但不叫醒」的进度信，后来改成了不送的 note（`../vs-orca/03-task.md`）。

Worker 对 Task 的写操作记成 `worker.call`，不送给 Router，见 `09-task.md`「Worker 动了 Task，Router 怎么知道」。

## 直通

用户的话原样送进一个 Worker 的 session，不经 Router 加工。有两个入口，Router 看不看得到由有没有接管决定（D246，2026-12-16 改成要用户明确接管才私密）：

| 在哪说 | 这句话 | Worker 的回复 |
|---|---|---|
| Router 的输入框里写 `@名字` | Thread 上记一条 `user.message`，`info`：不叫醒 Router，它在下一个 batch 里看到 | 照常叫醒 Router，`links` 指向这句话 |
| 打开那个 Worker 的 session 直接说，没接管 | 同上，`info` | 照常叫醒 Router，`links` 指向这句话 |
| 接管之后在它的 session 里说 | Thread 上记一条，不送给 Router | 回合里只有这样的话时不送给 Router |

用户对 Question 的回答不直通，先到 Router。一组 Question 一起提交，是一条 `user.answer`，Router 为这一组只被叫醒一次，不是每题一次（D301）。

用户还能直接打断一个 Worker 正在进行的 turn，不经 Router。Thread 上记一条 `system.event`（`info`）；被打断的那个回合不叫醒 Router。

### `@名字`

用户人在 Router 这边，顺手带一句话给某个 Worker，事情还是经 Router 往下走。

1. 程序把话原样送进那个 Worker 的 session。
2. Thread 上记一条 `user.message`，`to` 是那个 Worker，`via` 是 `router`，`expects` 是 `info`。
3. Worker 的回复照常作为 `worker.turn_end` 叫醒 Router，`links` 指向用户的那句话。

### 在 session 里和 Worker 直接谈

用户发送时带上页面显示的接管状态。程序在写入前核对，若状态刚变，拒绝整次发送。附件排队时仍按记录消息时的状态决定可见性。

- 未接管时，话原样发给 Worker，Thread 记 `info`，不单独叫醒 Router，也不取消替它问的问题。回复指回这句话。
- 用户明确接管，记 `taken_over`。之后在会话里的话 `expects` 为空，自动取消替它问的 Question。Router 不能给它发话、打断或归档。用户仍能打断，`@名字` 仍然公开。
- 回合的可见性在记录时决定。此时仍在接管，且正常结束或被打断，所有输入都来自会话发话，才隐藏。接管前说的话也算，已经记录的回合不变。Codex 归属不明时看全部候选，无输入续跑沿用同会话上一回合的判断。含 Router 消息、点名或总结指令的回合照常送，省略私密输入的链接，注明用户也说过话。错误、额度仍照旧处理。
- Router 及 Worker 工具、Status 和简报都不能读到私密记录。两种状态下正常回应会话发话都通知用户。

### 交回（hand back）

交回立即结束接管，记一条 `handed_back` 给 Router 参考。直接交回写 `summary: false`，不送新输入，不叫醒 Router。仍在工作的那轮按记录时的状态判断。

要求总结时沿用旧记录格式，排在已有输入后给 Worker 发送 `coordinator_handback`，只总结接管期间 Router 没看到的部分。原文见 `packages/prompts/src/coordinator/worker.ts` 的 `WORKER_HANDBACK`。总结回合叫醒 Router 并指回交回记录。交回不改变旧记录的可见性。

## 以后

换成自己写的 agent loop 之后，可以在两次模型调用之间送达，不必等整个 turn 结束。
