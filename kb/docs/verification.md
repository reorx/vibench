---
created: 2026-09-29
updated: 2026-12-24
tags:
  - verification
  - testing
---

# 验证：规则与 brief 模板

写给做验证的人（多半是 Codex）和派验证的协调者。读完这一页就该知道：这次验什么、跑什么、拍几张图、什么时候停。测试命令和时机在根 `AGENTS.md`「测试」；真实走查每一步怎么做在 `kb/docs/verification-steps.md`。

## 范围

- plan 的验证一节说了算。项目文档只讲某一步怎么做，不决定做多少。
- 没有 plan：只验这次改动，加几项它直接影响的功能。
- 完整走查只在 Issue、额外验收要求或 plan 明确要求时做。
- 按改动要核对的项在 `kb/docs/reliability-checklist.md`：做事会话收尾时对过一遍，验证只复核 brief「清单」一行列出的、做事会话没给证据的那几项。
- 能自动判断的交给单元测试和 `pnpm e2e`；界面在 dev 组或核心页面的故事里看一眼；真实走查（`pnpm stack`）只用来确认用户看到的和 Agent 实际收到的一致。

## 测试

- 先看做事会话在同一份代码上跑过什么：用 `git log`、`git diff <那次的 commit>` 确认代码没再变。结果有效就引用它的日志，不重跑。
- 只跑 brief 列出的命令，跑法和失败后怎么办照根 `AGENTS.md`「测试」。
- 命令都经 `mise exec --` 运行：Codex 的 shell 不加载 mise，默认的 Node 版本不对。
- `pnpm test` 不跑真实 Agent，不能拿它说明走查做过了。
- 改动动了判它的东西，要在报告里单独列出、逐条写原因站不站得住：删掉或跳过了测试、放宽了断言或时限、改了 `scripts/test-run.ts`、测试配置、本文或核对清单。这样的改动通过了测试不说明什么。

## 预算与停下

- 测试一般 15 分钟以内跑完。
- 命令卡住会被 `scripts/test-run.ts` 的时限结束。自己写的等待（轮询页面、等会话记录写完）也要有上限，超时就存下最后一次的状态，停下记录。
- 额度用完：保留原始报错和重置时间，把依赖真实回复的项标「阻塞」，继续做不依赖额度的项，不循环重跑。
- 一次故障注入之后接连失败（例如一串 `dispatcher_offline`）：先恢复环境，首因和连带的失败分开记。
- 同一项不通过，返工后再验，到第三轮还不过就停下：把三轮各改了什么、现在的输出写进报告，交给用户，不再开第四轮。
- 页面和预期不符时，先排除操作和取证的问题（认错元素、截早了、弹层没关），再判产品。

## 证据

- 一份报告，加不超过 6 张关键截图。plan 另有要求时照 plan。
- 默认只拍手机 390×844 浅色。改了桌面布局才加桌面宽度，改了主题才加深色。
- 页面上的文字用 `snapshot` 的文本核对；截图只给要看样子的地方，用看图工具打开看过才算。
- 核对的依据独立于页面和 Agent 的自述：Agent 自己的会话记录（`pnpm stack check-transcripts --agent claude|codex`）、git 的输出、只读接口。不改数据库或 DOM 造证据。
- 都放在主仓库的 `tmp/<日期>-<任务>/`，在 worktree 里工作也一样。文件名是两位序号加英文短语，例如 `03-not-a-repo.png`。

## 真实走查

plan 要求时才做。各步的操作见 `kb/docs/verification-steps.md`，其中「准备」和「结束时的清理」两节每次都用。

- 用 `pnpm stack`，不用 dev、live 或 Orbit。状态文件（`VIBENCH_STACK_STATE`）放在本轮的归档目录里，所有命令用同一个。
- **会动到 Vibench 服务的升级演练，只在用户在场时跑**，装在隔离目录里的也算。2026-12-24，一次升级走查用了隔离的 `HOME` 和假的 `launchctl`（`VIBENCH_LAUNCHCTL`），但 `service-run` 启动自动恢复时没把这个变量传下去，`vibench upgrade --recover` 调了真的 `launchctl`，把 live 的 `com.vibench.server` 和 `com.vibench.dispatcher` 卸掉，换成了演练的那份。没有人在场，过了几个小时才发现，进行中的会话全部结束。
- agent-browser 用唯一的 session 名。
- 验证可能跨过凌晨时，先在后台 `caffeinate -is -t <秒>`。
- 先用一个最小的真实回合确认账号和额度，再进长流程。
- `stack down` 会删掉临时仓库，要留的证据先复制出来。
- 只清理自己启动的东西：已在运行的 dev、Storybook，别人的 stack 和浏览器不动。

## 升级的走查：临时安装的主机

改了 `apps/cli/src/admin/` 里的升级、后台更新程序、launchd，Server 的更新接口，或者网页上的更新时用。脚本在 `apps/e2e/upgrade-walk/`，每份开头写着用法，产物都在 checkout 的 `tmp/upgrade-walk/`。

**先问用户两件事**：用证书签名打包，和走查本身（上面「只在用户在场时跑」对它也有效）。自检、不签名的编译不用问。

- **主机**：根目录在 `/private/tmp/vb-w3`，有自己的 `HOME`，端口 51979–51981。装的是编译、签名过的包，数据和会话都是真的，Agent 是 `fake-claude.mjs` 和 `fake-pi.mjs`（记得住说过的话，不花额度）。`walk.mjs` 用网页的接口登录、发消息、下载、重启更新，`site.mjs` 充当下载站，能限速、断网。
- **隔离**：每个场景都经 `run.sh` 在 macOS 沙箱里跑：里面运行不了真实的 `launchctl`，写不了 `~/.vibench`，连不上本机以外的地址和已经有人监听的端口。它在前后各记一次 live 两个服务的进程号，**变了就以 90 退出：停下来，马上告诉用户**。
- **Vibench 建的 worktree 在 `~/.vibench` 下面，沙箱不许读那里**，在那种 worktree 里只能编译和打包，走查报 `Operation not permitted`：复制到测试机上跑，或者换一个别处的 checkout。
- **步骤**（在要验的 checkout 里，先提交，没提交的改动编不进去）：
  1. `apps/e2e/upgrade-walk/self-check.sh`，约一分钟，要 `0 wrong`。
  2. `build.sh compile [提交 [旧版]]`，每份约一分钟，机器忙时要两分钟：这个提交编一份，`broken-version.py` 改出来的「起不来的版本」编一份；写了旧版（例如 `HEAD source/v1.6.1`）再编一份，给下面的 C 用。
  3. `build.sh pack`：签名，打成 9.9.0–9.9.4，其中 9.9.2 起不来。要写成稳定版并用 Developer ID 签名，否则网页的更新按「自己构建的」拒绝。只走 C 时用 `build.sh pack 9.8.0 9.9.1 9.9.2`，9.8.0 是那份旧版。
  4. 跑下面的 A、B、C，或者开着给浏览器用。
  5. `build.sh clean`，再删掉 `/private/tmp/vb-w3`。**这些包带着我们的签名，写着是稳定版，走查完就删，不放到别处。**
- **A，替身 `launchctl`**：`walk-all.sh` 从空主机连走七个场景，约 3 分半，每个打印一行：装 9.9.0；同时发 10 个下载，停、启两个服务（等于注销再登录），在回合中间同时发 10 个重启；起不来的包；下载时杀更新程序，再断网 20 秒；换版本时杀更新程序；确认后关掉终端；会话里的 Agent 发起升级。
- **B，真实的 `launchd`**：只在测试机上跑，约 20 秒。`broker.py` 认测试机的标志（`scripts/remote-test-host.sh` 建的 `~/vibench-remote/repo.git`），别处直接拒绝，没有开关。只有它能在沙箱外调 `launchctl`，标签写死为 `dev.vibench.p3a-probe.{server,dispatcher,updater}`，任务本身也在沙箱里，结束或被杀都会全部 `bootout` 并删掉 plist。远程测试也在那台上跑，不动它们的东西。在 checkout 的根目录：

  ```bash
  H=$(git config vibench.remoteTestHost)
  ssh "$H" 'umask 077; mkdir ~/vb-upgrade-walk'
  rsync -aR apps/e2e/upgrade-walk deploy/release/install.sh mise.toml tmp/upgrade-walk/packages/vibench-9.9.[01]-* "$H:vb-upgrade-walk/"
  ssh "$H" 'cd ~/vb-upgrade-walk/apps/e2e/upgrade-walk && ./self-check.sh &&
    ./run.sh /bin/bash $PWD/walk.sh install && ./run.sh --launchd /bin/bash $PWD/walk.sh probe 9.9.0 9.9.1'
  # 跑完，不管成没成：
  ssh "$H" 'find ~/vb-upgrade-walk /private/tmp/vb-w3 -delete
    for n in updater dispatcher server; do launchctl print gui/$(id -u)/dev.vibench.p3a-probe.$n > /dev/null 2>&1 && echo "还在：$n"; done'
  ```
- **C，从已发布的旧版更新，再退回**：`walk-all.sh colon`，替身 `launchctl`，从空主机连走八个场景：装旧版；写两份斜线写法的 `coordinator.yaml`，开 Coordinator 和 Worker；更新失败自动退回，文件没人动过；更新成功，文件换成冒号，选出来的模型不变；`vibench rollback`，文件和原来一字不差，再更新一次；Pi 的 Worker 在回合中间时退回；退回到一半被杀，自动恢复成新版，Pi 的 Worker 接着聊；Pi 的 Worker 在回合中间，设备端停不下来、被强制结束。**旧版要比验的提交早**：旧版的数据库迁移验的提交都得有，所以先合入 master，再拿 live 正在用的那一版当旧版。在测试机上走，照 B 建目录、复制和收尾，`rsync` 的包换成 `vibench-9.8.0-*`、`vibench-9.9.[12]-*`，中间跑：

  ```bash
  ssh "$H" 'cd ~/vb-upgrade-walk/apps/e2e/upgrade-walk && ./self-check.sh && ./walk-all.sh colon'
  rsync -a "$H:vb-upgrade-walk/tmp/upgrade-walk/walk-*.txt" tmp/upgrade-walk/ # 收尾之前拿回来
  ```
- **开着给浏览器用**：`run.sh /bin/bash $PWD/walk.sh install`，再 `run.sh /bin/bash $PWD/walk.sh open 9.9.1`（在 `apps/e2e/upgrade-walk/` 里，后一条放后台，一直开到叫它停）。浏览器打开 `http://127.0.0.1:51980`，账号 `probe`，密码 `walk-password-1`。出各种情况靠往 `/private/tmp/vb-w3/tell` 写一行，例如 `echo 'rate 2000000' > /private/tmp/vb-w3/tell`：

  | 写什么 | 出什么 |
  |---|---|
  | `offer 9.9.3`、`offer none` | 有新版本可下，或者没有 |
  | `rate <每秒字节数>`，`rate 0` 是不限速 | 下载慢得看得清进度 |
  | `down <秒>` | 下载站断网这么久。不能提前恢复，只能等到点。要试「网络回来后再试一次」用 `down 45`，约 36 秒后报失败 |
  | `kill` | 更新程序被杀：下载时是失败，换版本时是自动退回 |
  | `relogin` | 两个服务停了再起，等于重新登录 |
  | `vibench upgrade --yes` | 更新是从终端开始的，网页取消不了 |
  | `stop` | 收尾，核对什么都没留下 |

  起不来的版本用 `offer 9.9.2`。下载的包坏了，在 `offer` 之后改 `tmp/upgrade-walk/packages/` 里那个文件；准备好的那份坏了，改 `/private/tmp/vb-w3/home/.vibench/versions/.ready/package/` 里的文件。**磁盘满、新版本读不了现在的数据、新旧两个版本都起不来，它出不来**，用替身数据看界面。
- **改了 `run.sh`、`vibench.sb` 或 `broker.py`**：跑 `self-check.sh`，再请另一个 Agent 核对。它跑三份：`check.sh` 从里面试每一条出去的路，`probe-check.py` 用假的 `launchctl` 试 `broker.py`，`run-check.py` 试各种中断之后有没有留下东西。
- **容易看错的**：走查的几个包出自同一个提交，构建号相同，所以更新完网页不会自己刷新，要看刷新就从两个提交各打一个包；五分钟内自动恢复过的会话不会再自动恢复，所以要看「接着做」的场景都用新会话；同一项目的第二个 Issue 要排队等主目录，新会话开在 worktree 里；界面上「几条会话在工作」来自 30 秒一次的采样，刚开始的回合数不到；两版的设备库迁移一样时，退回以后设备会把更新期间说过的话补推上来，看「能不能接着聊」要认带记号的那一句（`walk.sh` 的 `goes_on`）。`run.sh --launchd` 退出 92 是 `broker.py` 没有好好结束，原因在它上面那一行。

## 报告

- 开头写结论：通过、不通过、要用户确认；接着写验的是哪个提交（`git rev-parse --short HEAD`）、工作区有没有没提交的改动。结论只对这个提交有效，之后代码变了要重新确认。
- 每一项写来源（描述、额外要求或 plan）、结果（通过、失败、阻塞、未执行）、证据路径。没发现问题不等于全部通过。
- 跑过的命令写退出码、用时、日志路径；复用的结果写来自哪次运行。
- 范围之外的问题写在「其他发现」，不影响结论。

## brief 模板

协调者派验证时照着填，十行以内：

```markdown
验证 <任务>（plan：<路径>）
- 代码：<commit 范围>；做事会话已跑：<命令 → 结果，日志路径>。代码没再变就复用，不重跑。
- 要验：<plan 验证一节的条目，或这次改动的几点>
- 要跑：<命令；不需要就写「无」>
- 清单：<reliability-checklist.md 命中的编号，各自做事会话有没有证据；没有命中就写「无」>
- 走查：<verification-steps.md 第几步；不需要就写「不走查」>
- 证据：tmp/<日期>-<任务>/，报告加不超过 6 张截图
- 时限：测试 15 分钟内；卡住或超时就停下报告
```
