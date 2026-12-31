---
created: 2026-11-26
updated: 2026-12-16
tags:
  - coordinator
  - foundation
---

# 01 全景

**Coordinator** 是这整个功能的名字；被当作服务调用时叫 **Coordinator Server**。它不依赖 Issue，可以从 Vibench 拆出去。

## 定位

**一个 Coordinator 是有目标、会结束的一次协作**（D289，`../tech-design-1.md` 第 21 节）。它跟着一个目标走（Status 的 `goal`），可以跨几天、分几个阶段，做完由用户 end。Thread、component、简报都按「几天、几十个 Task」的量设计。

几周地跟着一摊事、跨任务，不往 Coordinator 上加。那是 long running 那一层的事：一个长期的 Agent 拿着 Issue，需要时开 Coordinator（`../requirements/long-running.md`、`../vs-orca/04-bot-vs-long-running.md`）。遇到「Coordinator 跑了几周之后怎么办」这类问题，先看它是不是该交给那一层。

那一层现在有了名字和位置：每个 Project 的 **Bot**（`14-bot.md`），它和 Coordinator、Issue 一起出现在主界面 **Deck** 上（`13-deck.md`）。Deck 已经上线，Bot 还没有实现。

## 两层

| 层 | 是谁 | 自己的东西 |
|---|---|---|
| 控制层 | Router | Thread、送达、agent loop |
| 工作层 | Worker | role、对话记录 |

Router 是用户的入口和全局的序点，流程、数据、接口自成一层，在 Worker 之上。两层只有执行的底座相同：一条 harness 会话。两层共用的数据是六个 component：Status、Tasks、Decisions、Flags、Questions、Artifacts。

Router 的 agent loop 可以换：现在用 harness，以后可以是自己写的。Thread 存着它全部的输入、动作和返回，换了不丢。现在一切 Agent 都经 harness 运行，Server 不直接调模型。

## 谁做什么

分工的依据是一条 session 活多久，不是它看不看得见项目。

| 这件事 | 归谁 |
|---|---|
| 重大决策 | 有界的 Worker，或者用户 |
| 流转上的判断：交给谁、先后、记什么 | Router |
| 没有判断的成分：按观测到的数据就能定 | 程序 |

- **重大决策**：后面的工作要以它为前提、定错了就得返工或收不回来的判断。这样的判断 Router 不自己做：交给为它开的 Worker，或者问用户。交给谁做、先做哪个、记下什么，是 Router 自己定的。
- 依据不是 Router 能力弱：任何超长生命周期的 session 到对话后期都不能保证还做得对重大决策。所以 Router 自己也定期靠简报换 session（`12-sessions-clock-faults.md`）。
- **有界**：接重大决策的 Worker，生命周期跟着一个问题或一个阶段，不跟着整个 Coordinator。几轮紧密耦合的权衡交给同一个，阶段完了再归档。
- 交出去的结论回来之后，Router 照着执行或转给用户定，不自己重新评判内容。觉得有问题就追问那个 Worker 或问用户。
- 这是提示词上的引导，不是机制：一件事算不算重大决策只能由 Router 自己判断。提示词里只给定义，不列情形、不举例。

## 设计的纲领

六条，做任何设计时先对一遍。

1. **Agent 之间的约束是轻量的**（`brainstorm-3.md` D42）。靠给它什么工具、地址和提示词来引导，不加只为防绕过的机制。
2. **Agent 自己会做的事不建抽象**（D53）。要让用户看得见、要有结构的数据时，才做成工具和功能。
3. **重大决策交给有界的 Worker session**（`brainstorm-9.md` D185）。见上一节。
4. **没有判断成分的事归程序**（D186）。Router 不用为它做决定，也不用懂这个机制才能工作；它造成的变化作为事实记进 Thread；对 Router 透明不等于对用户隐藏，用户该看见的在界面上写明。程序层的做法守三条：机制不分 role，只按 role 开关；按观测到的数据触发；留一条记录。
5. **component 和数据结构是工具**（D189）。它们为工作和协作更顺畅服务，不为它们追求强控制；维护它成了负担，这个设计就是错的。遇到「怎么让某个结构和实际的工作保持一致」，先找不需要保持一致的做法（定成不可改、让 Agent 直接说话），再考虑同步的规则。
6. **界面就是效率**（`brainstorm-11.md` D266）。内核的设计最终都要落到界面上才有价值。这个界面是整个工作台唯一的入口：用户要做一个判断，需要看的东西都能在这里看完。一个设计让用户去开 Finder、开终端或者翻一条 session 才能做判断，就是没做完。设计一个机制时，同时回答「用户在哪里看到它、看到之后在哪里做下一步」。

## 代码

- `packages/coordinator`：核心的接口和实现。
- `packages/sessions`：开和管理 Agent 会话，Coordinator 直接 import。
- `apps/server`：把两个包接到现有 Server 上的 HTTP handler，和 host interface 的实现。

**host interface**（宿主接口）：包要用的外部能力（数据库连接、通知、时钟、SessionRunner）由包声明，host 实现。包不引用 `apps/server`。

## 通道

- Agent 找 Coordinator：调 MCP 工具，直连 Server。Router 和每个 Worker 都连。
- Coordinator 找 Agent：经会话包往会话里送一条输入。Agent 正在工作时，输入在回合中送达。
- turn end（回合结束）：会话包发事件，Coordinator 订阅。
