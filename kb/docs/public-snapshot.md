# 发布公开快照

开发留在私有仓库。公开仓库里的每个提交，是私有仓库某个提交按名单过滤后的文件树。不要添加公开远端，绝不从 master 或任何 worktree 直接推送到公开仓库。需要 Node 24、Git 和 gitleaks 8（支持 `dir`）。

**平时不单独发快照**：`pnpm release prepare` 准备它，`pnpm release public` 在本机升级成功后推送它，见[发布说明](deployment.md)「发布稳定版」。只想更新公开仓库、不发版本时，才用下面「单独发一次」。

## 公开什么

三份名单都在 `scripts/public-snapshot/`，和要发布的提交一起提交，以那个提交里的为准。**没有登记的文件不会被悄悄公开，也不会被悄悄漏掉：准备时会停下来问。**

| 名单 | 写什么 |
|---|---|
| `include.txt` | 可以公开的位置，每行一个路径和原因，结尾带斜线的是整个目录。根目录的文件逐个登记，目录登记到顶层，`scripts/` 登记到下一层，`kb/` 只登记 `kb/docs/` |
| `reviewed.txt` | 批准公开的方案、笔记、审阅记录和参考资料（`kb/plans/`、`kb/notes/`、`kb/reviews/`、`kb/refs/`），每行一个 Git 对象号和路径。公开的是批准时的那一版，之后改了也不跟着变。用命令改，不手写 |
| `exclude.txt` | 登记过的目录里不公开的例外，和以后都不公开的方案 |

- **新建了顶层目录、根目录文件或 `scripts/` 下的文件**：准备时会列出来并停下。能公开的登记进 `include.txt`，不能的写进 `exclude.txt`。
- **新写的方案和笔记**不用登记，没批准就一直不公开，也不拦发布。
- **待办、想法和问题清单**（`next-up.md`、`todo.md`、`ideas.md`、`known-issues.md`、`flaky-tests.md`）不公开。
- **测试不要读方案和笔记**：公开仓库里没有新的方案，GitHub 上的检查会因此失败。非读不可就在文件不在时跳过（`test.skipIf`）。
- **README 和 `CHANGELOG.md`** 里指向没公开的文件的链接会被拦下。代码注释和别的文档里可以有，在公开仓库里点不开。

### 不公开的例外

`kb/confidential/` 整目录禁止公开，写死在代码里，哪份名单都放不出来。源提交含该目录时，`exclude.txt` 仍要保留这条规则。脚本会再检查过滤后的文件树，有残留就停止。

`exclude.txt` 的第一条排除它自己。每条规则前紧贴一行或多行以 `#` 开头的原因，例如

```text
# 内部评审附件，未取得公开许可
kb/reviews/internal/
```

路径相对仓库根，目录以斜线结尾。星号匹配一层内的字符，独立的双星号匹配任意层，包含隐藏文件。禁止绝对路径、`..` 和 `!` 反选。每条都必须命中文件。只需排除一节时，先拆到同目录独立文件，在新文件开头和原位置说明原因和去向，再按路径排除。其他文件逐字保留。

登记过的目录里排除哪些文件，另有一份批准的名单 `scripts/public-snapshot/approved.ts`，多排除或漏排除都拒绝。增减它们要经维护者同意，并在同一个提交里改这份名单。`scripts/test/snapshot-approval.test.ts` 核对两边一致。

## 读什么

`prepare` 在 `tmp/release/X.Y.Z/snapshot/`（单独发时是 `tmp/<日期>-public-snapshot/<树前 12 位>/`）留下几份文件，只供私下看：

| 文件 | 内容 |
|---|---|
| `prose.diff` | 改动过的 `.md`、`.txt`、`.html`、`.toml`，和新增、改过的图片清单。**每次都由 Agent 读完** |
| `code.diff` | 其余改动。扫描有命中时才看 |
| `report.md` | 排除项、没批准的方案、告警和来源。扫描有命中时先看它 |
| `message.txt` | 快照的提交说明 |

- **读的时候找**：真实的人名、邮箱、机器名、路径、域名、没公开的计划，以及拐弯说出它们的句子。图片逐张打开看。扫描认不出没登记过的名字，这一步没有别的东西替它。
- **私有精确值**扫整棵树的路径和文本（含 gzip），跳过二进制正文。清单在私有工作区的 `kb/confidential/public-snapshot-scan.txt`，重放旧提交也读取当前清单。每行类别、一个 Tab、JavaScript 正则，可加前缀 `(?i)` 忽略大小写。用 `#` 注释，类别不要包含敏感值。读到一个扫描没认出来的，改好文件，再把它加进清单。
- **gitleaks** 扫新增及修改的文件。确认误报后才在根目录 `.gitleaks.toml` 加一条 `[[allowlists]]`，照已有的写法同时限定规则、完整路径和原值，`description` 写原因，单独提交。登记不看行号，文件里加减行不用改，换了值要重新确认。扫描读当前工作区的这份文件，登记后不用改要发布的提交。不用 `.gitleaksignore`，源提交里有也不生效。装了 gitleaks 的机器上，本地验证的测试会逐条核对登记没有多放行。

## 公开一批方案和笔记

每周一次，和发布分开问，不拦发布。`pnpm release prepare` 会写距上次几天、之后新写或改过几份，满 7 天才提醒。用户也可以随时点名公开某一份。

1. `pnpm release review-plans` 列出没批准过的和批准后改过的，以一份方案为单位，连同它的原型和图片。只想看最近的加 `--since 2026-12-24`。
2. Agent 逐份读一遍。改过的只读差别，命令会打印怎么比。
3. 问用户。每份一句话说明，建议公开或不公开，有疑点就指出在哪。用户逐份选。
4. `pnpm release review-plans --approve <路径…>` 把选中的写进 `reviewed.txt`，提交到 master，随下一次发布公开。**批准的是当时已提交的版本**，所以先提交再批准。
5. 没选的下次还会列出。以后都不公开的写进 `exclude.txt`。

批准过的文件在私有仓库里删掉或改名后，下一次发布会把它从公开仓库去掉，历史里仍在。

## 单独发一次

只更新公开仓库、不发版本时用，或者走「自动发布」时推快照。

1. `mise exec -- node scripts/public-snapshot/cli.ts prepare [--rev <提交>]`，默认读本地 master，工作区改动不参加。树相同就结束。退出 1 表示检查拦截，2 表示用法或环境异常，处理后重新准备。
2. 照「读什么」读完。在 `message.txt` 里把「待写」换成 1–8 行面向公开读者的变化说明，保留标题和 `Snapshot-Of` 尾注。不照搬私有标题，不写任务号、Issue 号、机器名。
3. 用 Question 给出树哈希、报告位置和完整提交说明，等用户明确同意。内容或来源变化后重新确认。
4. 推送：

   ```sh
   mise exec -- node scripts/public-snapshot/cli.ts publish --rev <私有提交> --message <目录>/message.txt --confirm <树前 12 位>
   ```

推送前会重算树、复查来源和公开父提交、重扫，只普通推送新生成的单父快照到公开 master。推送后匿名回读核对提交与树，结果追加到报告。

- 公开分支有外部改动时，先手工搬回私有仓库并核对来源，禁止强推。
- 网络失败时先查公开 master，避免重复操作。
- **推上去的收不回来。** 发现公开了不该公开的，先告诉用户。

## 推版本标签

`pnpm release public` 公开的版本由 GitHub 在公开 Release 时打标签 `v<X.Y.Z>`，不用推。

走「自动发布」时，快照推送并核对完再运行 `pnpm release tag <X.Y.Z>`，它把轻量标签按网址推到公开 master 最新的快照上，发布 workflow 随即开始。不加公开远端，不推别的标签。没公开过的版本可以加 `--replace` 换到新的快照上，公开之后不能再动。见[发布说明](deployment.md)「自动发布」。

## 本地验证

运行 `mise exec -- node --test scripts/test/public-snapshot.test.ts scripts/test/snapshot-approval.test.ts`。测试以 `VIBENCH_PUBLIC_REPO_URL` 指向本地裸库绝对路径，`VIBENCH_SNAPSHOT_SCAN_FILE` 指向假清单，正式操作前清除这两个。`review-plans` 的测试是 `deploy/test/review-plans.test.ts`。
