# vibench.dev 整站

用 Node 24，在本目录执行 `pnpm --ignore-workspace install --frozen-lockfile`。Worker 独立锁定 typeid-js 1.2.0（Apache-2.0），间接依赖 uuid 10.0.0（MIT，上游已停止维护）。页面测试还用仓库已有的 Playwright。调查页文案、题目、选项和意图都在 `../survey/form.json`。改题或改邮箱旁的同意说明要递增 version，保留旧选项编号的含义。旧版答卷按原始编号显示，按 Git 历史查当时的文字。

## 准入码格式

默认继续签发 `ri_`。只有 Worker 变量 `ACCESS_CODE_FORMAT` 严格等于 `typeid` 时，公开和受限申请的新授权才会签发 29 字符的 `vb_` 码。用 TypeID 编码独立的 16 字节随机数，不使用带时间戳的默认生成器。手工邀请不变。邮件模板仍为 v2，无需迁移数据库。

发布本版调查站及开启新格式均须另行批准。先确认兼容中转已部署，兼容稳定版及匹配的托管 Web 已公开，安装、升级均可用，双格式兼容矩阵已通过。1.1.1、1.1.2 或仅 live/nightly 都不满足条件。还要用原反馈的邮件客户端打开本地纯文本样信，分别双击前缀和后缀，复制粘贴均得到完整 29 字符才可切换。未验或选区截断时保持关闭。

回退只移除 `ACCESS_CODE_FORMAT`，保留双格式接收、D1 和原密钥。排队、重试和重发仍使用原码与原七天期限。已有新码的收件人仍需兼容版本。切换前后只核对登记、投递、失败汇总，不记录明文码。

## 只在本地预览

整站包含文档和博客。拼站前先按[文档说明](../docs/README.md)和[博客说明](../blog/README.md)生成正式版。草稿、过期或博客还没有文章时拼站会退出，原有 dist 不会更新。只看文档草稿用 `uv run ../docs/build.py --draft --serve`。

```sh
uv run --no-project python -B assemble.py
node --test test/*.test.ts
pnpm dlx wrangler@4 d1 migrations apply DB --local
pnpm dlx wrangler@4 dev --local --port 8787
```

打开 [首页](http://127.0.0.1:8787/) 或 [调查页](http://127.0.0.1:8787/survey)。只看样式可直接打开 dist/survey.html。改了源文件要重新拼站。构建只读已生成的首页、共享样式和字体，不带校对页与文案清单。dist 会清空重建。

用全新本地状态，在另一个终端运行 `node test/local.ts`。默认验证跨源 403、无效字段 400、超长 413、重发和两次提交均 403、共享限流 429，答卷不变。停掉预览进程后可做如下对照。用同一份 Wrangler 4 本地可执行文件（`WRANGLER` 指向其 node_modules/.bin/wrangler）和同一全新状态目录，首次迁移和 dev 均加 `--persist-to "$STATE"`。只传测试目录，禁用远程绑定。

```sh
mise exec -- node --test test/trial.test.ts test/access.test.ts
mise exec -- node --test test/survey.test.ts test/mail-template.test.ts test/survey-ui.test.ts
mise exec -- node test/local-d1.ts "$WRANGLER" "$STATE"
# Wrangler 会持久化上轮限流。停服后只复制测试 D1 到另一个全新目录。
mkdir -p "${PUBLIC_STATE:?}/v3"
cp -R "${STATE:?}/v3/d1" "$PUBLIC_STATE/v3/"
"$WRANGLER" dev --local --port 8787 --persist-to "$PUBLIC_STATE" --var SURVEY_MODE:public
# 在另一终端
mise exec -- node test/local.ts --public-paused
```

在 publish 目录运行 `WRANGLER="$WRANGLER" mise exec -- node --test test/workerd.mjs`，用 Wrangler 随附的 Miniflare、workerd 和内存 D1 验证签名登记、Cron 首试与假投递。可指定 `TRIAL_BUNDLE` 为本地预演生成的 Worker 入口文件。所有出站都由测试接管。受限试发在首试前只记录固定异常类别 `trial_unseal`、`trial_render`、`trial_sql_depth`、`trial_consume`，不写原始异常。首试提交后的异常仍按可能已发处理。

问卷 v4 的 `tools` 和 `orchestration` 选填，提交时必须带数组。统计时将这两题的空数组与旧版的 `["none"]` 都计为「都没用过」。`personal_agents` 必须非空，`none` 只能单选。未来意向 `personal_agent_intent` 独立必答。旧答卷不回填，统计新增题目或选项时排除未提供它们的版本。邮件模板仍为 v2。v6 与 v5 题目相同，只改了调查页的隐私说明（新增答卷同步到 Google 表格），所以版本递增、旧页面提交会收到 400 并提示刷新。v7 沿用 v6 的题目，更新隐私和同意说明，允许同步邮箱并就留言回复，旧页面需要刷新后重新同意。

local-d1 通过 Wrangler 的本地 D1 绑定跑真实 SQL、签名请求和假发送器，验证漏写回滚、并发、时间戳和一次投递，然后模拟兑换并切本地 public。公开暂停时 v4 三次业务请求均为 503，多两份答卷，任务数不变。每轮用新目录。

## 问卷 v7、带邮箱的导出和 Discord 入口（T209、T178）

2026-12-22 版本 `db13462e` 全量上线，回退点 `dd0ecf47`。master 的远程访问页还有【待写】，仍不能整站正式生成，做法是先复原线上那一版，再只叠加要发的改动：

1. 另开 worktree 到 `b892380d8`，`git revert -n beef9f9d0`。把主工作区的 `apps/web/node_modules` 软链进来（生成器读字体），生成文档并拼站，结果与线上逐字节相同。
2. 叠加 `59d920a3b`（`git cherry-pick -n`，方案文件在基线上不存在的冲突删掉即可），重新生成和拼站，只有 `survey.html`、`survey.js`、`docs/privacy.html` 变化。
3. 首页和 `_redirects` 直接取 `9cf63a7cd` 提交里的文件，不重跑 `site/build.py`。
4. 复制 T15 留下的隔离副本（它带线上变量），换掉 `dist/`、`worker/` 里导出的两个文件和 `survey/form.json`，`cf deploy --dry-run` 后 `cf deploy`。

回读：首页、调查页、`survey.js`、`survey.css`、`og.png` 和各文档页与组装结果逐字节相同；`/discord` 和 `/install.sh` 都是 302；`POST /survey/capacity` 回 `{"state":"open"}`；线上版本的绑定、密钥名、兼容设置和路由与上一版相同；D1 计数前后相同。导出接口不带或错令牌仍是空 404，带令牌 200，`version` 为 1，「答卷」最后一列是「邮箱」，「选项」表头不变。当时没有 v6 和 v7 答卷，只核对到表头。首页控制台无报错，点「复制」后出现 Discord 提示。v6 请求体返回 400（发布前在本地用同一份 Worker 验证）。`cf` 1.1.0 读不到线上的 Cron，以部署输出的 `* * * * *` 为准。

下次沿用的隔离副本在 `tmp/2026-12-22-remote-access-publish/site/public/`（T252 单独发布远程访问页，之前的副本已过期）。

## 官网加 FAQ（T203）

2026-12-22 在干净 worktree 里从 `b52d7a26c` 摘取 `a7f056e74`（不含当时未发布的 `54c2a1e4d` 账号说明），重新生成文档后拼站，版本 `8075f9b2` 全量上线，回退点 `0babd589`。沿用上一版隔离副本做法：复制 T195 留下的副本（它带线上变量），只替换 `dist/`，`cf deploy`（要设 `XDG_CONFIG_HOME=$HOME/.config`）。只多了 `/docs/faq`、文档首页入口和各页侧栏链接。

回读：首页、FAQ、文档首页、安装、设置、调查页和 `og.png` 与组装结果逐字节相同，首页两处描述无星号，`POST /survey/capacity`（带 `Origin` 和 JSON 类型）回 `{"state":"open"}`，D1 计数前后相同。下次从 master 拼站会带上 `54c2a1e4d`。

## 1.2.5 官网发布

2026-12-22 从 `f2d8e896e` 组装整站（含 T175 的 `5e612c394`），版本 `76c120ec` 全量上线，回退点 `64bb7b01`。只换静态文件：首页（版本号 1.2.5、演示里手机「下一件」的样式）和术语、安装、手机、隐私、升级五页文档的版本号。Worker、问卷 v5、绑定和每分钟 Cron 与上一版相同，没有 D1 迁移。沿用 T175 留在 `tmp/2026-12-21-og-description-fix/public/` 的隔离副本做法：复制后只替换 `dist/`，`cf deploy`（要设 `XDG_CONFIG_HOME=$HOME/.config`）。

回读：首页、各文档页和调查页与组装结果逐字节相同，`og.png` 200、PNG、1200×630，首页四项 meta 和两处描述（无星号）都在，安装地址单跳到 app 站。`POST /survey/capacity`（要带 `origin`）回 `{"state":"open"}`。

## 1.2.4 官网发布

2026-12-21 从 `d9712976f` 组装整站，版本 `ec6037ed` 全量上线，回退点 `96bc80eb`。没有 D1 迁移，Worker、问卷 v5、绑定和每分钟 Cron 与上一版相同，只换了静态文件：首页（版本号 1.2.4、分享图 meta）、新增 `og.png`，以及术语、安装、手机、隐私、排障、卸载、升级七页文档。发布前后核对 D1：0006 迁移仍只有一条，在途任务 0，容量 300、已用 3，公开状态 open。

回读首页 `og:image`、`twitter:image`、`twitter:card`、`og:site_name` 四项 meta 都在，图片地址是完整网址。`https://vibench.dev/og.png` 返回 200，PNG，1200×630，与仓库里的文件逐字节相同。首页、文档各页和调查页与组装结果逐字节相同，安装地址单跳到 app 站。

## 1.2.3 官网发布

2026-12-21 从 `30b05baf8` 组装整站。确认投递和中转回传均无在途任务后，在 D1 留下恢复点，执行一次 `0006_queue.sql`，随即从 `fa18c086` 切到 `96bc80eb`。全程开放收件。问卷 v5 的十条业务路由、每分钟 Cron、到达序号、首码期限和安装跳转均已核对。

公开模式继续发 `ri_`，保留邮件投递，滚动 24 小时防洪上限为 2000 封。绑定里的 `MAIL_DAILY_LIMIT=8` 只对受限试发生效。启用 300 后保留四条中转接口和 D1 数据，恢复同版或向前修复。严重故障才用 v5 受限包止损，届时 claim 返回 503，容量上报暂停。

## 1.1.2 官网发布

2026-12-21 从 `1038a01ea` 组装首页和文档，版本 `c554d46e` 全量上线，回退点为 `326f3427`。两版的 Worker、问卷 v3 和开放配置相同。已核对 D1 public、邮件投递开启、滚动 24 小时限额 8、四条业务路由和每分钟 Cron。安装地址仍单跳至 app 站。

## 1.1.1 正式开放与停发恢复

2026-12-20 09:15:59.644 UTC 开放。`c1912d763` 的隔离发布副本使用 `SURVEY_MODE=public`、`MAIL_ENABLED=true`、`MAIL_DAILY_LIMIT=8`，Worker `d9211e16` 承接全部流量。官方中转常开同步，不加载试发观测。仅保留 `/survey/submit`、`/survey/resend`、`/access/claim` 和 `/access/ack` 四条业务优先路由。每分钟执行一次 Cron，`GET /_ops/clock` 已撤除。

- **后续发布**请先核对线上版本、变量和 D1 状态。仓库默认值仍为 restricted、false/0。沿用正式配置时在隔离副本显式设置获批值，核对预演差异。滚动 24 小时的 8 个任务包含显式重发，入队和首试分开计数。开放时三轮历史占入队 3 个、首试 2 个，尚可新增 5 个任务。
- **应急停发**先发布已验的无取时受限包，静态源取 `17f1b5702`，Worker 取 `dfaf09ebc`。核对单版、restricted、false/0、暂停页、双入口 403、取时 404 和每分钟任务，再由中转维护者停同步并核重连。不要直接回退到含取时入口的 `16635a67`。保留 D1 和中转数据，核对在途、租约、晚到结果及普通待发任务，未对清不得重开。
- **D1 public 是终态。** 0005 已应用，不能重置或重复执行下文的首次开放 SQL。此后换回公开配置即会重新开放，须另获授权。重新启用同步所需的时钟证据和窗口也须重新确认。

## 人工发码（历史流程）

并行人工签发已冻结。以下工具只保留作存量核对，不得与自动发码并行使用。

```sh
node answers.ts list
node answers.ts done 12
```

默认只看本地。正式使用时分别执行 `node answers.ts list --remote` 和 `node answers.ts done 12 --remote`，把 12 换成实际答卷编号。这组命令只在终端看答卷，不转存。作者看过再按中转管理说明使用 `invite create --note '调查 #12'`，备注不放邮箱。发邮件时才生成，一码一台 Mac，七天有效，发完再标记。暂不接 listmonk。答卷同步已按问卷版本和同意说明实施，见「答卷导出」和 `kb/plans/2026-12-22-survey-sheet-email.md`（公开快照不含）。

迁移 0002 保留旧答卷，不回填成员或发信任务。list 和 done 仅处理 v1，已进入成员流程的地址不再列入。对旧人工签发的邀请逐笔核对，已标记的地址提交新版时列为 legacy_conflict，不猜测主机归属。官方自动流程启用前须停止并发手工签发，核清已发未标记的记录。保留旧人工工具用于存量核对。

## 受限切站和分轮试发（首次开放前）

**默认暂停普通收卷。** `SURVEY_MODE=restricted`、`MAIL_ENABLED=false`、`MAIL_DAILY_LIMIT=0`，D1 初始为 locked。两个调查 POST 都先检查协议、同源、限流、大小和字段。受限拒绝一律空体 403、no-store，答卷、成员、授权、任务均不写入。协议错误和限流仍按原码。不要把 503 当作隔离。签名同步独立，停发时签名 claim 503，状态 ack 仍可 204，签名错误或 nonce 重放 401。无公网开关。

`survey/src/index.html` 是唯一表单入口。仓库中的默认配置仍会拒绝新申请和重发，线上状态以发布记录为准。正式换版前先在仍提供取时的版本完成同版核时及同步启用。开放包使用获批的公开配置，受限恢复包必须使用停发版的暂停页、首页和文档，不能只把开放版的变量改回默认值。两个包都不含临时取时分支和第五条优先路由。

### 停发切站

1. 1.1.1 由 Router 逐项授权。锁定站点来源和回退版本，核旧答卷、邀请、旧版兼容、未标记人工记录，停人工签发、保持同步关。先备份 D1，核迁移历史，保留 0001，先后应用 0002、0003。确认旧答卷内容不变、零回填，控制行唯一且 locked，迁移中的触发器齐全。任何差异都停下核对。
2. 组合已核准的隔离提交、暂停页和临时取时分支。核单版本 100%、四条业务路由及临时取时路由、每分钟定时、日志关闭、restricted 和 false/0。用虚构地址及无效身份对两个入口核 403，对照前后行数与控制行，确认旧页也无法提交。换版后重取香港三组时差。禁止用真实申请验证停发。
3. 试发前确认历史冲突和其他活动任务为零、站内过去 24 小时没有其他入队或首试（下文限额 2 的已核历史除外），核对目标无撤回记录，已有成员只允许下述旧资格已释放的情况。备妥停发权限、异常停同步安排，核准两个独立安装、发件域和唯一收件人。外部维护者负责同步开关和重启。

### 0004、0005 与试发历史

按序应用迁移。每轮先备份并核对旧任务，远程预演确认仅新增预期迁移。0004 冻结首轮 `survey_trial`，0005 冻结第二轮 `survey_trial_next`，两行都须 locked 或 stopped。原表与触发器保留。新控制行 `survey_trial_current` 初始 locked。三轮都经 `survey_trial_all` 排除在普通领取、重发和投递之外，并计入滚动配额。禁止重置旧轮次、删除原尝试、覆盖旧资格或复用标识。

各轮单独批准。只有中转以新版本回传 open、旧授权已关闭且无活动授权时才能复用该成员。仅站点到期或单方面改库均不算双方确认。保持单轮一封、零重发、零重试。限额 1 要求滚动 24 小时没有占用。另批限额 2 时，首轮须已停发且仅尝试一次，标记 manual/uncertain、无邮件 ID。若第二轮已使用，还须为同一成员、已停发并登记、manual/uncertain、无首试时间、无请求摘要、无邮件 ID、尝试 0 次。两轮旧资格均须已关闭并清除密文，第三轮从 open v4 开始。按两次历史入队、一次实际尝试核算，第三轮最多新增一次，其他任务不得占用。先核对历史与滚动占用，再换最终配置、重新采集香港三组。五分钟试发窗口从主库条件更新开始计算。

### 私有开窗

保持 locked。用 envops 单独生成 32 随机字节，转为 64 位小写 hex 文本。只由执行人持有原令牌。Worker secrets 新增 `TRIAL_TOKEN_HASH`（令牌文本的 SHA-256）、`TRIAL_EMAIL`（唯一目标）。`TRIAL_ID` 用新的小写 UUID v4。绑定值为上述 ID、摘要、去首尾空白转小写的目标地址，依次用单个 LF 连接、末尾无 LF 后取 SHA-256。摘要均按 UTF-8 输入、小写 hex 输出。不要复用同步、加密或发信凭据。禁止在页面、查询、历史、日志或报告里放敏感值。

保留 restricted，按下节备齐常规发信配置，发件人严格匹配 wrangler.jsonc，改为 true/1 或上述获批的 true/2。此时仍不可收卷或投递。复验拒绝与时差，通过后才由外部维护者开同步、验重连。以下开窗 SQL 仅适用限额 1。限额 2 须在私有执行器中同时核对上述旧任务、成员和释放条件，禁止直接放宽时间范围。SQL 只在获批私有 D1 通道绑定参数执行，时间均为服务端 UTC Unix 毫秒。登记起止，最多 600000 毫秒，含起不含止。开窗必须恰好返回一行。

```sql
UPDATE survey_trial_current SET state='armed', round_id=?, binding=?, starts_at=?, ends_at=?
WHERE id=1 AND state='locked'
AND NOT EXISTS (SELECT 1 FROM mail_jobs WHERE state IN ('waiting','claimed','ready','sending')
  OR created_at>round(unixepoch('subsec')*1000)-86400000
  OR first_attempt_at>round(unixepoch('subsec')*1000)-86400000)
AND NOT EXISTS (SELECT 1 FROM survey_trial_all WHERE queued_at>round(unixepoch('subsec')*1000)-86400000
  OR attempted_at>round(unixepoch('subsec')*1000)-86400000)
RETURNING state, starts_at, ends_at;
```

专用 HTTPS 客户端仅发一次同源新版合格申请，带 `Authorization: Bearer <令牌文本>`，禁跳转、日志、重试。凭据只证明持有者，泄露即停。只有成功预留唯一首发并核对答卷、成员、授权和任务才回 204、进入 queued。重发始终 403。签名 claim 只取这一项，登记 ack 后才可发。按 claimed_at、registered_at、attempted_at、任务状态和对端观测核次序，时间可相同。单靠 ready 不证明对端收到 204。剩余时间不足或等于 10 秒不发。

### 首试即停、对账及回退

首次占用即 spent。首试、异常、超时、版本变化或证据失效立即停，不延窗。用本轮 ID 条件停发，零行先回读状态，不能据此认定已停。

```sql
UPDATE survey_trial_current SET state='stopped', stopped_at=round(unixepoch('subsec')*1000)
WHERE id=1 AND round_id=? AND state IN ('armed','queued','spent')
RETURNING state, claimed_at, registered_at, attempted_at, stopped_at;
```

立即恢复 restricted、false/0。清理试发凭据及轮次配置。抢先占用的一次视为在途，已发起请求无法撤回。attempted_at 记的是机会消耗，即使随后越窗未调用也不能重试。未发任务停止，sending 不重领，租约过期后转 manual。超时、冲突、临时故障、迟到响应、进程中断、写回失败均人工对账，不重置行、不补发。核服务商受理、实收、七天期限、首次兑换、拒绝复用和原主机重连。保留签名状态回传、有效已发码和耗用事实。异常协调外部停同步并验重连，保留 v2、D1 和快照，恢复已验受限停发版，禁止退到忽略控制表的代码。退人工版会恢复收卷并失去同步，须另批、无在途、已停同步且旧版兼容。

首次正式开放前，先确认无积压、已兑换或双方已确认失效、试发配置已清除，核正式额度及页面。D1 保持 stopped，先换 Worker 为 public，回读单版本、四条业务路由、表单、取时 404、双入口 403 和签名轮询。全部通过后才执行私有条件更新，核主库恰好一行变为 public。public 为终态，试发任务和授权永久排除在重发、回收、投递之外，24 小时内仍占额度。紧急关闭收卷须换回 restricted、false/0。仅停发仍会保存答卷。

开放包与受限恢复包都必须只保留四条业务优先路由，原 `GET /_ops/clock?n=…` 应为 404。预演后可在受限配置的源码目录用 `OPENING_BUNDLE` 和 `RECOVERY_BUNDLE` 指定两个预演产物的入口文件，运行上述 workerd 测试。两包共用隔离测试库，验第三轮停止、成员释放、正式开放与恢复。已 public 的库保持 public，恢复 restricted 时 Cron 不会立即把普通待发任务全转为 manual。先核实在途和租约，未处理完毕不得重新开放。

```sql
UPDATE survey_trial_current SET state='public' WHERE id=1 AND state='stopped' AND round_id=?
AND NOT EXISTS (SELECT 1 FROM mail_jobs WHERE state IN ('waiting','claimed','ready','sending'))
AND NOT EXISTS (SELECT 1 FROM grants WHERE id IN (SELECT grant_id FROM survey_trial_all) AND state!='closed')
RETURNING state;
```

## 公开模式的新版申请和投递

以下行为仅在 Worker 与 D1 同为 public 时生效。

- 同源 JSON POST /survey/submit 保留原字段，version 与 `../survey/form.json` 一致。v1 永远不自动投递，v2 起必须额外传 `consent: true`。旧页面收到 400 且 fields 含 form 时提示刷新。POST /survey/resend 只收 `{email}`。两个入口共享按 IP 的每分钟五次限制，超限返回 429。地址去首尾空格、忽略 ASCII 大小写，保留点和加号。
- 204 表示已收请求。重复、停用、已兑换、可疑、超过邮箱或全局配额等统一回应。诱捕字段非空或用时不足三秒只进待核。暂停时新版答卷仍入库，两个入口均返回 503，不积压补发。恢复后须重新申请或对现有资格显式重发。
- 邮件配置读取表单顶层 `mail: {version: 2, subject: string, text: string}`，每次改文案递增邮件版本。换版前核对旧模板的在途任务，版本不匹配时投递会转入人工核查（manual/configuration）。正文只允许 `{{code}}` 和 `{{expiresAt}}` 各一次，码独占一行，到期时间为 UTC ISO 字符串，地址写成固定文字。模板只接收这两个值。测试用 `createWorker({version, template, now, send})` 注入假时钟、模板及发送器，见 test/access.test.ts。
- 发信默认关闭。`wrangler.jsonc` 中的 `MAIL_FROM` 为 `Vibench <vibench@intake.llc>`。`intake.llc` 是维护者的公司，其基础设施可供旗下各产品共用。先核对中转、备份和调查说明已就绪，在 Resend 确认发件域 `intake.llc` 已验证，受限试发仍要配置获批的 MAIL_DAILY_LIMIT；公开模式不读它。通过 Worker secrets 分别提供仅发送的 RESEND_API_KEY、中转专用 ACCESS_SYNC_SECRET 和独立随机 32 字节的小写 hex ACCESS_KEY。ACCESS_KEY_VERSION 与临时副本匹配，轮换前处理存量七天有效码。环境文件操作只用 envops。经授权完成指定收件人测试后再开启正式 MAIL_ENABLED（字符串 true）。保持请求日志关闭，禁止记录请求体、签名、邮箱、码和服务错误原文。
- 每个邮箱五分钟一次，滚动 24 小时最多三次。登记和显式重发使用同一有效码，重发另建投递任务。每次发送前中转重新确认。每分钟定时处理最多五封。超时、限流和临时故障以 1、2、4、8 分钟退避，最多五次，首试后 24 小时前一分钟截止。任务 ID 是 [Resend 幂等键](https://resend.com/docs/dashboard/emails/idempotency-keys)。重试核对完整请求摘要。关闭发信后保留定时清理，待发任务转 manual，不自动追发。中转状态回传仍开启。停用与投递同时发生时可能收到一封已经无法使用的邮件。

### 核对和删除

在私密终端运行。以下命令默认本地，可追加 `--persist-to <本地状态目录>` 与 Wrangler 对齐。正式操作单独授权后用 `--remote`，不与本地目录混用。lookup 和 erase 从标准输入读一个邮箱，另起一行按 Ctrl-D 结束输入。不要把邮箱放在命令参数或 shell 历史里。

| 命令 | 用途 |
|---|---|
| `node answers.ts review` | 列出新版待核编号和原因。suspect、paused、legacy_conflict、budget 分别是可疑、暂停、历史冲突、配额限制。核实后请本人重新提交，不能把旧答卷改成自动申请。 |
| `node answers.ts lookup` | 按邮箱看迁移后答卷编号、成员、资格及投递状态。迁移前答卷仍用人工路径。用 member_id 在中转私有管理工具查主机。waiting、claimed、ready、sending 依次为待核对、租约中、已确认、投递中。accepted 仅代表受理。failed 停止重试，manual 需人工核查服务记录，cancelled 已失效。时间戳单位为毫秒。 |
| `node answers.ts delete-answer 12` | 仅删除指定未标记答卷，不改变成员、邮件和主机。已人工发码的旧记录须先单独核对资格关联。 |
| `node answers.ts erase` | 核实本人确实要求退出后，按成员编号先在中转停用。等 lookup 确认 suspended 再执行。删除同地址答卷、收件地址、资格副本和投递记录，保留不可用于发信的地址 SHA-256 摘要以防绕过停用。摘要仍属敏感数据。表格按 `sheets/README.md` 清理。另行处理邮件服务已有记录及备份保留期，不会关闭主机自己的直连。 |

## 中转队列（迁移 0006，随队列版发布）

一条队列，成员唯一：`queue` 表每个成员一行，状态 `unchecked`（容量未知，保留原顺序）、`waiting`、`offering`（通知已排队、未获受理）、`held`（名额保留，`hold_until` 到期不再占位）、`timeout`、`failed`（通知未能送出，等运维核对）。顺序全在 `worker/queue.ts` 的 `order()`：优先队列是 `apply_seq <= 300` 且 `now < first_expires_at` 的成员，按 `pkey`、入队时间；其余按普通排位时间，其中从优先转来的是 `first_expires_at`（从队尾开始），其余是入队时间。`first_expires_at` 只在首次建成员时写，之后换码、重填都不改。`reference()` 是按时间线重放的独立实现，测试用固定种子对照。

- **入队**：提交时中转已满（容量报告 3 分钟内有效，且已用数达上限、没有未许诺空位，或已有人在等）就入队；报告过期则记 `unchecked`，之后报告到达时按原顺序转 `waiting` 或在未满时删除。有效码到中转遇满由 `POST /access/admit` 入队。同一成员只有一行，重复请求不多排。
- **放行**：`POST /access/admit` 只回 `admit` 或 `queued`。有未过期保留的人、或没有人排在前面且有未被许诺的空位的新人可放行，其余入队。样例见中转仓库 `apps/relay/test/fixtures/admission-sync.json`（只读，两端共用）。`POST /access/capacity` 报告上限和已用数。
- **递补**：每分钟 Cron 先结束到期保留，再按「上限 − 已用 − 已许诺」通知对应人数。通知经邮件服务受理才开始 48 小时；没受理不占时间。通知失败转 `failed`，名次保留，用 `node answers.ts queue` 看数量，核对后 `node answers.ts queue-retry <成员编号>`。
- **查看申请**：`POST /survey/lookup`（始终 204，只有该邮箱的主人收到 6 位验证码，15 分钟，最多错 5 次，单次有效；同邮箱 2 分钟冷却、每小时 5 次）、`POST /survey/status`（邮箱 + 验证码，或票据；票据 15 分钟）、`POST /survey/act`（`resend`、`replace`、`resume`）。失败回应一律相同的空 403。`POST /survey/capacity` 只回 `full`/`open`/`checking`，提交的 204 在响应头 `X-Queue` 里带同一个值，旧页面不读它。
- **邮件**：验证码和放行通知在 `notices` 表，用同一个 Cron、同一个 Resend 和 `Idempotency-Key`；模板在 `form.json` 的 `notices`，只含验证码或不含占位符，不含准入码。
- **去掉固定任务门槛**：公开模式不再读 `MAIL_DAILY_LIMIT`（它只用于受限试发）。保留同邮箱 5 分钟冷却、24 小时 3 封、每 IP 每分钟 5 次、服务商退避和受限停发；另有全站 24 小时 2000 封的防洪上限（`Settings.ceiling`），只防刷，不是配额。
- **迁移 0006** 为成员回填到达序号 `apply_seq`（按成员行先后，排除试发成员）和首枚码期限（该成员最早一枚码的到期时间）。不入队、不发信、不改答卷。重复执行会因列已存在而失败，不会重新编号。恢复旧备份后执行本迁移得到同样的编号。
- **同步已使用与撤销**：中转的 `redeemed`、`suspended` 事件删除该成员的排位；`erase` 删除成员时排位、验证码、票据、通知随外键一起清除。

## 答卷导出

把答卷变成可读行，有三个出口，共用 `worker/export.ts` 的一个纯函数。方案见 `kb/plans/2026-12-22-survey-sheet-mirror.md` 和 `kb/plans/2026-12-22-survey-sheet-email.md`，公开快照不含这两份。

**输出两张表**（第一行是表头，所有单元格都是文本）：

- 「答卷」：一行一份。编号、提交时间（UTC）、问卷版本、是否可疑，之后每题一列（选项文字，多选用顿号连接；数量题写成「Mac × 1、Linux（含云服务器） × 2」，台数为 0 的不写），再是每个带「其他」的多选题一列手写内容，再是留言。接口在留言后追加「邮箱」列，只有问卷 v7 起有值。
- 「选项」：一行一个被选中的选项，列为编号、问卷版本、题目、选项、台数（只有数量题有）。在表格里对它插透视表，就是每题每个选项的人数。

**口径**：

- 列和选项文字取当前 `../survey/form.json`；答案里的选项编号在当前表单里找不到，就原样输出。当前表单里已没有的题不导出。
- `tools`、`orchestration` 的空数组和旧版的 `["none"]` 都写成「都没用过」，在「选项」里也记同一行。该版本没有的题，「答卷」里留空，「选项」里没有行，不补零。
- 两个查询都选 `id,created_at,form_version,answers,suspect`，接口另选 `CASE WHEN form_version>=? THEN email ELSE '' END AS email`（`MIN_EMAIL_VERSION = 7`），v6 的邮箱留在数据库里。都不选邮箱摘要、`review`、`invited_at`，不关联成员、准入码和投递记录。「选项」页不加邮箱列。用户自己写进「其他」或留言里的邮箱不识别，会原样出现。
- 公式防护：手写内容去掉控制字符（只留换行）；以 `=`、`+`、`-`、`@`、制表符或回车开头的单元格前面加一个 `'`。表格一侧再把两个标签页设成纯文本，两层都做。

**本机命令**：`node answers.ts export > 答卷.csv`。输出全部版本（含 v1 到 v5）按「答卷」那张表排的 CSV，不带邮箱列，UTF-8 带 BOM，Numbers、Excel 和 Google 表格能直接打开。本地库用 `--persist-to <目录>`，`--remote` 读线上库（要单独获得用户许可）。

**接口** `POST /survey/export`：

- `Authorization: Bearer <令牌>`，令牌是 64 位小写十六进制。Worker 只存它的 SHA-256，密钥名 `EXPORT_TOKEN_HASH`（`printf %s "$TOKEN" | shasum -a 256` 得到）。仓库默认不配，接口关闭。令牌泄露会暴露 v6 起的答卷和 v7 起的邮箱名单，怀疑泄露就立即更换令牌并更新 Worker 摘要和脚本属性。
- 没配密钥、没带令牌、令牌不对，一律返回同一个空的 404（`no-store`）；非 POST 是 405；之后依次是查询串 400、`content-type` 非 `application/json` 415、超过 8192 字节 413、请求体不是 `{}` 400。
- 不做同源检查（调用方是脚本），也不用按 IP 的 `LIMIT`：令牌已经挡住外人，错令牌只花一次 SHA-256。
- 只导出 `form_version >= 6`（常量 `MIN_EXPORT_VERSION`，6 是写明表格同步的那一版）；旧答卷不进表格，只能用本机命令看。可疑答卷也导出，靠「是否可疑」列区分。
- 返回 `{"version":1,"generatedAt":"<ISO 时间>","tabs":[{"name":"答卷","rows":[…]},{"name":"选项","rows":[…]}]}`，`no-store`。只读：不写库、不发邮件、不加出站请求，不改提交、重发、查看申请、中转同步和每分钟任务的任何逻辑，无 D1 迁移。
- 这是第 11 条业务优先路由（`wrangler.jsonc` 的 `run_worker_first`）。核对线上路由数应读这份清单，不写死数字。

**表格脚本**：`sheets/Code.gs` 和 `sheets/README.md`。用户在表格里要做的步骤：新建表格，贴脚本，在脚本属性填 `EXPORT_URL` 和 `EXPORT_TOKEN`，点菜单「立即同步」授权，再点「建立每小时同步」。脚本在本仓库里没法实跑，接通时和用户一起验。

**打开接口**（线上）要先发布这版 Worker，再写入 `EXPORT_TOKEN_HASH`，两步都要先问用户；令牌原文只给表格的脚本属性，不进仓库和日志。

测试：`node --test test/export.test.ts test/clock.test.ts`（纯函数、性质测试、接口、路由清单），workerd 一组里还有一条真实 D1 上的接口用例。

## 官方中转同步 v1

两端测试共用 [test/access-sync.json](test/access-sync.json)，仅含虚构数据。中转主动向固定站点 HTTPS POST，禁止跟随跳转，Content-Type 为 application/json，无查询参数。用 UTF-8 文本专用密钥 ACCESS_SYNC_SECRET（至少 32 个随机字节生成）作 HMAC-SHA256，签名输入按下列顺序用单个 LF 连接，结尾无 LF。请求头 X-Access-Time 是十进制 Unix 毫秒，X-Access-Nonce 是每次新生成的小写 UUID v4，X-Access-Signature 是小写十六进制签名。样例 body 用 JSON.stringify 紧凑序列化。

```text
v1
POST
/access/claim 或 /access/ack（只写实际路径）
X-Access-Time 的值
X-Access-Nonce 的值
原始 JSON
```

时差最多 60 秒，D1 跨路由去重，签名错误、过期或重放返回 401。业务重试重新签名并更换 nonce。未知版本或结构错误返回 400。服务未配置返回 503。

- /access/claim 发送 claim.body。200 返回 claim.response 格式，grants 最多 5 条，可为空。每条租约 60 秒，所有 ID 均为小写 UUID v4。七天期限以 UTC ISO 毫秒表示。tokenHash 沿用中转 hashSecret('invite', code)，即 SHA-256(UTF-8("vibench-relay:invite:v1" + NUL + code)) 小写 hex。code 为 ri_ 加 32 随机字节的无填充 base64url。
- /access/admit 和 /access/capacity 是同一份签名与重放保护：[中转仓库的样例](../../apps/relay/test/fixtures/admission-sync.json)含请求体、签名和答复形状，只有编号和计数。admit 的 body 严格五个字段，不认的成员或资格回 404，从不猜一个答案。
- /access/ack 每次发一个对象。登记成功发 ack.body，revision 必须为 expectedRevision + 1。重发、重试或租约回收会再次领取相同 grantId、摘要、期限和原始 expectedRevision。先核对原请求内容和当前资格，仍然有效才按原 revision 回 registered。其余发 rejected（带当前 revision，允许 0），结束本次申请。若版本更高，Worker 记为 unknown，允许同版本的状态事件补全，只有新提交才能使用新版本登记。丢回执后不得重新创建资格。
- events 是独立的成员状态回传，不带租约和 grantId。兑换发 redeemed，停用发 suspended，恢复、撤旧换机或撤销后允许新申请发 open。若主动推进版本处理到期也发 open。状态变更必须在中转持久化后逐条重试至 204。revision 为成员单调递增安全整数，登记以外事件从 1 起。Worker 只应用更新的版本，清除旧码且不自动申请。成功、重复、已删除、迟到或租约失效均回 204。失效租约由下一次 claim 恢复。

## 发布任务使用

正式站 `vibench.dev` 是 Worker `vibench-site`，D1 是 `vibench-survey`。远端答卷命令使用 `cf` 的登录身份，先用 `cf auth whoami` 核对账号。更换配置里的数据库 ID 后，本地库也会换，重新执行上面的本地迁移即可。线上每分钟五次是每个 Cloudflare 节点的近似限额，计数传递期间可能多放行请求。

### 自动发布

由私有仓库的 `.github/workflows/site-deploy.yml` 发布，脚本在 `ci/`。2026-12-24 随 1.3.1 第一次真实发布，`all` 从上传、切流量到回读都通过；自动只发 Worker、迁移拦截和退回还没有真实发生过。公开仓库有同一份文件，在那里全部跳过。

| 怎么触发 | 发什么 |
|---|---|
| master 的推送改到 `landing-design/publish/worker/**` | 只发 Worker 代码，页面保持线上那一版 |
| 手动，`action=all`，`commit` 写提交 | 这个提交的页面和 Worker 代码 |
| 每个正式版公开后自动触发（`pnpm release public` 或 `switch-app`） | 同上，内容没有改动也发，发完再做[公布前核对](../../kb/docs/deployment.md)，通过后发 Discord 公告 |
| 手动，`action=worker` | 和推送一样，可以用 `commit` 指定提交 |
| 手动，`action=check` | 不发布，核对线上和它记下的提交一致 |
| 手动，`action=rollback` | 退回上一个版本，或 `target` 写的版本 |

```sh
gh workflow run site-deploy.yml --repo reorx/vibench-full --ref master -f action=check
gh workflow run site-deploy.yml --repo reorx/vibench-full --ref master -f action=all -f commit=<提交>
```

依次是 `plan`（核对该不该发）、`build`（生成文档、拼站、跑本目录的测试）、`publish`（上传新版本、切流量、回读）。同一时间只跑一次，后来的排队。结果写在运行页面的摘要里。

**这些情况会停下，不发布：**

- 线上的变量或密钥名和[声明](#正式变量的声明)不一致。
- 要发的提交有 D1 迁移线上还没应用，见[有新的 D1 迁移](#有新的-d1-迁移)。
- 只发 Worker 时，`survey/form.json` 和线上页面的不同。改用 `action=all`。
- 线上的 Worker 代码不在要发的提交里。发出去会把 Worker 换回旧的。急修分支上发稳定版会碰到，先把线上的 Worker 代码并进分支。
- 线上的定时任务和 `wrangler.jsonc` 不同。本流程不改定时任务，由人改。
- 只发 Worker 时，线上页面和它记下的提交拼出来的不同。
- `action=all` 时，提交里的 `docs/html/` 不是由源文件生成的。master 里有「先不发」的文档时就是这样，见[文档说明](../docs/README.md)「局域网 IP」。

**回读**看这些：新版本拿到全部流量；每个页面、分享图和跳转与拼出的逐字节一致；`run_worker_first` 里的每条地址由 Worker 回答；每分钟的定时任务还在；容量接口能用；首页四项分享信息都在；D1 的迁移条数、公开状态和中转上限没变。新版本传到各地要几秒，所以不对的会再看，最多两分钟。没通过就切回原来的版本，运行显示失败。

**线上的页面来自哪个提交**写在 Worker 版本自己的说明里：`worker=<提交> pages=<提交>`。退回旧版本后读到的就是旧版本的，不会和线上对不上。改用本流程之前手工发的版本没有这行，登记在 `ci/state.ts` 的 `byHand`。自动发布的版本不用再往「发布记录」加行，说明和运行摘要就是记录。

只想改一处页面文字、不等下一个功能版，而 master 上有先不发的内容时：从线上页面的提交开分支，把先不发的源文件改成线上的写法，改好文字，重新生成并提交 `docs/html/` 或 `site/index.html`，推送后用 `action=all` 指定这个提交。

### 正式变量的声明

私有仓库的 Actions 变量 `SITE_BINDINGS` 写着线上应有的变量值和密钥名，发布前拿线上的来比，不同就停下列出差异。

```json
{"vars":{"SURVEY_MODE":"public","ACCESS_CODE_FORMAT":null},"secrets":["ACCESS_KEY","EXPORT_TOKEN_HASH"]}
```

- 这只是写法示例，全部内容用 `gh variable get SITE_BINDINGS --repo reorx/vibench-full` 看。第一次写这个变量时，内容照 `test/fake-cloudflare.ts` 的 `DECLARED`（2026-12-23 和线上一致）。
- 变量写成 `null` 表示线上不该有它。密钥只写名字，值谁也读不到，新版本沿用原来的。
- **改正式变量**（开放状态、发信开关、额度）：由人先在线上改好，再改声明。流程不会替人改线上的值。
- 新增变量或密钥时两边都要加，例如导出令牌 `EXPORT_TOKEN_HASH`。
- `wrangler.jsonc` 里的默认值保持受限、停发。它给本地预览、测试和手工运行 Wrangler 的人用，少了声明时宁可关着，也不能误开放。发布时变量全部取自声明，不用这里的。

### 有新的 D1 迁移

流程只检查，不应用。迁移由人做：先取得授权，再备份和预演。`d1 migrations apply` 按文件名应用全部还没应用的，所以先确认没有别的迁移在等。

1. 从要发的提交运行 `cf d1 migrations apply "$(jq -r '.d1_databases[0].database_id' wrangler.jsonc)" --dir worker/migrations`（要设 `XDG_CONFIG_HOME=$HOME/.config`）。
2. 核对旧版 Worker 在新表结构上仍正常。
3. 重新触发：推送触发的运行点 Re-run all jobs，手动的再触发一次。

迁移必须兼容旧版 Worker：它比代码先上线，代码没通过回读时也会退回旧版，数据库不会退。

### 退回旧版本

`gh workflow run site-deploy.yml --repo reorx/vibench-full --ref master -f action=rollback`，要更早的就加 `-f target=<版本 ID>`。旧版本的变量和声明不一致时会拒绝，免得把旧开关带回来。退回只换 Worker 和页面，D1 不动。急用时在 Cloudflare 控制台直接切也行，本流程下次会照线上的版本来。

### 手工发布

Actions 用不了时才用。取得授权后，在干净的 worktree 里运行同样的脚本，顺序和 workflow 相同：

```sh
export CLOUDFLARE_ACCOUNT_ID=<账号 ID> CLOUDFLARE_API_TOKEN=<临时令牌，权限见下>
export SITE_BINDINGS="$(gh variable get SITE_BINDINGS --repo reorx/vibench-full)"
ACTION=all COMMIT=<提交> node landing-design/publish/ci/plan.ts      # 得到 worker、pages、live
bash landing-design/publish/ci/build.sh all . . <产物目录>
WORKER=<worker> PAGES=<pages> LIVE=<live> node landing-design/publish/ci/publish.ts upload <产物目录>
node landing-design/publish/ci/publish.ts serve <新版本>
node landing-design/publish/ci/readback.ts all <产物目录> <新版本>    # 没通过就 serve <live>
```

只能用别的办法发时，要带上 `--message "worker=<提交> pages=<提交>"`，变量照声明写全。忘了带就把版本登记进 `byHand`，否则下一次只发 Worker 会拒绝。然后在 [AGENTS.md](../AGENTS.md)「发布记录」加一行。

不要重复建库或绑定域名。保持请求日志、预览地址和 workers.dev 关闭。

### 令牌和工具

- **令牌** `CLOUDFLARE_API_TOKEN` 只放在私有仓库的 Actions 密钥里，账号 ID 是变量 `CLOUDFLARE_ACCOUNT_ID`。用账号级令牌，两项权限：只对 `vibench-site` 的 Individual Workers Editor，和 D1 Read。Cloudflare 的 D1 权限不能限定到一个数据库，所以它能读账号里所有的 D1，但都不能写。只有 `plan` 和 `publish` 拿得到它，装依赖、跑测试的 `build` 拿不到。
- **用 Wrangler，不用 `cf`**（2026-12-23 查 Cloudflare 文档并试过）：`wrangler versions upload` 上传的版本没有流量，核对过再用 `versions deploy` 切，退回也是同一条命令。两条都不碰域名、定时任务、密钥和 D1。`cf` 1.1.0 要先转换配置，读不到定时任务。版本固定在 `package.json`。
- 只发 Worker 时重新拼一遍线上的页面，不用 `keep_assets`：它沿用的是最近上传的版本，退回过旧版后就不是线上那一版，也不会更新业务优先路由。
- **改了 `ci/` 的脚本**：跑 `node --test deploy/test/site-deploy.test.ts deploy/test/site-workflow.test.ts`，再用真实的 Wrangler 在本机演练，不连 Cloudflare：

  ```sh
  bash landing-design/publish/ci/build.sh worker . . <产物目录>
  node landing-design/publish/test/rehearse-deploy.ts <产物目录>
  ```
