# deputy-eval

本机工具：把 deputy 历次测试收在一处，算每个数，一路看到每道题发出去和返回的原文。不进安装版。给人看的说明在 `kb/docs/deputy-eval.md`，设计见 `kb/plans/2026-12-31-deputy-eval/index.md`。

## 命令

在本目录运行：

```bash
pnpm eval list [--json]                 # 每次测试和它的几个数
pnpm eval show <题号或旧编号> [--arm <组>]  # 一道题的全部原文
pnpm eval serve                         # 本机服务，127.0.0.1:4640（DEPUTY_EVAL_PORT 可改）
pnpm eval run --must --prompt <名或文件> --changed <改了什么>   # 整批跑必过题；练习题用 --batch <批>，只看估价加 --dry-run
pnpm eval run --resume <次> | --stop <次>
pnpm eval try --question <题号> --prompt <名或文件> [--times 5]  # 一道题试跑，不算成绩
pnpm test test/<文件>
```

`run`、`try` 只下单和看进度，跑是服务做的，先开着 `serve`。

## 数据

全在 `~/.vibench.deputy-eval/`（`DEPUTY_EVAL_HOME` 可改，目录 0700、文件 0600），不在仓库里，也不放 `~/.vibench`：

- `eval.sqlite`：全部数据。表和逐级升级在 `src/db/schema.ts`，发布过的那一条不改，只追加；升级前自动复制一份。
- `import/`：历史导入用过的一次性脚本和对账脚本。它们读维护者本机的旧文件，不进仓库。仓库里只有接收它们产出的 `src/import/bundle.ts`：有一次原文和当时的指纹对不上，整包不收。

## 规矩

- **题目、回答、Decision、偏好是私人内容**：只在数据目录和 `tmp/`，不进 git、测试、提交说明和 Issue 评论，除了被测和标注用的模型不发给任何服务。测试只用 `test/support.ts` 编的题。代码里不写维护者的题号、日期、路径。
- **读库只经 `src/db/read.ts`**：没考的批次只给道数，拿题面只有 `examQuestions`（要给出考它的那次）；试跑（`purpose = try`）不进任何数。新的读接口登记进 `src/api.ts` 的 `ROUTES`，`test/private.test.ts` 会逐个问它要没考的题。
- **每一档会不会替用户定，只问 `settle`**（`@vibench/coordinator`）。每个数连同算进去的题和说明一起从 `scoreArm` 返回，页面和命令不另算。`test/accuracy.test.ts` 拿它和设置页的准确率对照。
- **页面（`web/`）不另算**：数和点开的题取同一份 `scoreArm` 的 `keys`（`web/filters.ts`）。页面只能从 `src/` 引类型、`src/labels/kinds.ts` 和 `src/run/wording.ts`，引别的会把数据库代码打进浏览器。
- **标注只追加**（`src/labels/`）：复制这批最近一份成新的一份，只改一道题；考过的那次仍按它的 `label_set` 算。必过题单里的标注跟着题目原来那批改。
- **切开的提示词填回去要一字不差**：`src/import/split.ts`，填占位符只用产品的 `filled`。
- **服务只监听 127.0.0.1、检查 `Host`**。会改数据或花钱的请求（`WRITES`）还要核对同源。
- **调模型只经 `src/run/model.ts`**：Claude 的代理先取 `VIBENCH_CLAUDE_PROXY`，再取 `~/.vibench.dev/dispatcher.toml` 的 `claude_proxy`，两处都没写就不跑；每次请求前查 `~/.halt.claude`（`kb/docs/claude-safety.md`）。测试用 `test/fake-model.ts`，不调真模型。
- **一批题同时只跑一次**，跨两个服务也一样（数据目录的 `batch.lock`）；每条返回即存，接着跑只问没答的。服务重启会接着跑它自己开的那一批。

## 踩过的坑

做跑模型、页面、考试流程时各条都要挡住；还没做到的也列在这里。

| 坑 | 怎么挡 |
|---|---|
| 只拿用户改选的题算，数字很高，实际不如全照建议选 | 每批必须含照建议选的题，页面同时写「全照建议选会有多少不同」 |
| 取数读错字段名，选项名全是空的 | 取题只有 `deputy:samples` 一处；空的选项名直接报错 |
| 样本多抽了没照建议选的题，直接相除 | 权重存在 `batch_items`，计分必须带权 |
| 超过上限的数四舍五入后像是过了 | 按未取整的数判，贴线的多给一位 |
| 同一批题改了几轮词，数字越来越好看 | 分考题、练习题、必过题；`runs` 对一批题只能考一次（`exam_run` 唯一） |
| 偏好和考题出自同一段时间，成绩偏乐观 | 偏好记来源题，来源不明的组标「偏乐观」 |
| 标注的人看过结果 | 先标后跑，指纹先提交 |
| 达标与否取决于几道有歧义的题 | 歧义单列，两种算法都报 |
| 两批题的短编号相同 | 主键是完整的 `key`，短编号只当别名 |
| 模型回填了别的题号 | 按题的位置收判断 |
| 离线一题一判，产品里几题一起判 | `run --must` 带四道走查题两种判法各跑一遍（`src/run/walk.ts`，存 `walks` 表，不进任何数） |
| 额度中断、超时，结果没收下 | 每条返回即存，断点续跑，留原始返回 |
| Autopilot 开着时简单的题已被答掉，剩下的偏难 | 取题时排除 |
