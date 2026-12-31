// Each expression consumes just the permitted fragment. File-specific rules precede shared vocabulary.
export const oldTerm = /acceptance|验收/i;

// These sources preserve history, append-only contracts, recorded sessions or generated prompt snapshots.
export const excludedPaths = [
  'apps/server/drizzle/**',
  'packages/connection/contracts/api-history.json',
  ...['sessions', 'plans', 'reviews', 'notes', 'refs', 'articles'].map(dir => `kb/${dir}/**`),
  // Design discussions are records from the moment they are written. Their conclusions live in the checked prd, foundation and ui files.
  'kb/docs/coordinator/archive/**',
  'kb/docs/coordinator/brainstorm-*.md',
  'kb/docs/coordinator/design/thread/**',
  'kb/docs/coordinator/history.md',
  // One-off experiments and their raw output. The code is checked once it moves into apps/ or packages/.
  'experiments/**',
  // Drafts and source material for the launch article, not product text or documentation.
  'launch-post/**',
  'apps/web/src/storybook/data/*.json',
  'packages/prompts/test/messages/**',
];

type Exemption = {
  files?: string[];
  reason: string;
  pattern: RegExp;
};

export const exemptions: Exemption[] = [
  {
    reason: '验收页：做完以后交给用户判断的一页，和它的文件名',
    pattern: /验收页|acceptance[ -]?page|\.acceptance\.json\b/gi,
  },
  {
    files: [
      'packages/http/src/coordinators.ts',
      'packages/prompts/src/coordinator/acceptance-page.ts',
      'packages/prompts/src/coordinator/clocks.ts',
      'packages/prompts/test/artifacts.test.ts',
      'packages/prompts/test/coordinator-clocks.test.ts',
      'packages/coordinator/src/files/acceptance-page.ts',
      'packages/coordinator/src/index.ts',
      'packages/coordinator/test/acceptance-page.property.test.ts',
      'packages/coordinator/test/clock-records.test.ts',
      'packages/coordinator/test/file-check.test.ts',
      'packages/coordinator/test/support/pages.ts',
      'apps/server/src/cli/coordinator-inspect.ts',
      'apps/server/src/http/api-contract.ts',
      'apps/server/test/coordinator-reviews.test.ts',
      'apps/web/src/lib/acceptance-page.ts',
      'apps/web/src/storybook/scenes/coordinator-acceptance-page.ts',
      'apps/web/src/storybook/scenes/coordinator-marks.ts',
      'apps/web/src/storybook/scenes/coordinator-plan-page.ts',
      'apps/web/src/storybook/scenes/coordinator-unopened.ts',
      'apps/web/test/acceptance-page.test.ts',
      'apps/web/test/coordinator-artifacts.test.ts',
      'apps/web/test/coordinator-fake-contract.test.ts',
      'apps/web/test/coordinator-reviews.test.ts',
      'kb/docs/server-api.md',
    ],
    reason: '页的种类 kind：acceptance 是验收页，plan 是 plan 页',
    pattern: /(['"])acceptance\1|\bacceptance(?=\|plan\b| or plan page\b|: \{$|:$|: \['done'|: what a Task changed\b)/g,
  },
  {
    files: ['CHANGELOG.md'],
    reason: '更新说明用「验收说明」向用户称呼验收页',
    pattern: /验收说明/g,
  },
  {
    files: ['scripts/residual-exemptions.ts'],
    reason: '检查器在规则定义里列出要识别的拼法和理由',
    pattern: /^(?:export const oldTerm = |    pattern: )\/.+\/[a-z]*[,;]$|^    reason: '[^']+',$/g,
  },
  {
    files: ['scripts/test/residual.test.ts'],
    reason: '残留检查的正反例',
    pattern: /'pending_acceptance \/ Agent 验收'/g,
  },
  {
    files: ['scripts/public-snapshot/redaction.ts', 'scripts/test/public-snapshot.test.ts'],
    reason: '公开快照用验收机代替设备名',
    pattern: /'验收机'|设备名替换为验收机(?=')/g,
  },
  {
    files: ['kb/next-up.md'],
    reason: '稳定版补验时保留的设备',
    pattern: /已安装候选包的验收机(?=，)/g,
  },
  {
    files: [
      'packages/prompts/src/coordinator/deputy.ts',
      'packages/coordinator/test/messages/deputy.txt',
      'kb/docs/agent-messages.md',
    ],
    reason: 'deputy 判断线上操作时提到的专用验收机',
    pattern: /dedicated acceptance test machine\b|专用验收机|定验收范围/g,
  },
  {
    files: ['apps/cli/src/render.ts', 'apps/cli/test/reports.test.ts', 'kb/docs/cli-internals.md'],
    reason: '旧 Server 返回的用户验收标准字段',
    pattern: /\bacceptanceCriteria\b/g,
  },
  {
    files: ['apps/cli/src/legacy.ts', 'apps/cli/test/support/fixtures.ts'],
    reason: '旧 Server 的 record 种类和字段值',
    pattern: /'acceptance'/g,
  },
  {
    files: ['apps/cli/test/reads.test.ts', 'apps/cli/test/support/fake-server.ts'],
    reason: '旧 Server 的 records 读路由',
    pattern: /records\/acceptance\b|records\\\/\(acceptance\|review/g,
  },
  {
    files: ['apps/server/test/migration.test.ts'],
    reason: '迁移机制的旧库字段和主分支排队迁移的历史会话来源',
    pattern: /\bacceptanceCriteria\b|'acceptance'|\bacceptance:(?= 1, merge: 1)|执行、验收、合并/g,
  },
  {
    files: ['apps/server/test/fixtures/decoupling/legacy.sql'],
    reason: '合成旧库的 Drizzle 迁移记录必须保留原目录名',
    pattern: /'(?:20261024154101_agent_acceptance|20261027120000_self_acceptance_note|20261027130000_self_acceptance_files|20261027150000_acceptance_turns|20261027160000_acceptance_boundaries|20261104134718_acceptance_plans)'/g,
  },
  {
    files: ['apps/server/test/fixtures/exit-plan-mode.json', 'apps/server/test/fixtures/live-plan-mode-question.json', 'packages/prompts/test/fixtures/clear-context-first-message.json'],
    reason: '从原生会话逐字截取的输入样本',
    pattern: /验收|acceptance/gi,
  },
  {
    files: ['apps/server/test/fixtures/background-tasks-55.json', 'apps/server/test/background-tasks.test.ts'],
    reason: '原样记录的后台任务命令行',
    pattern: /2026-11-11-plan-as-issue-data-acceptance/g,
  },
  {
    files: ['apps/e2e/test/transcript-check-commands.test.ts'],
    reason: '已归档的原生会话记录路径',
    pattern: /2026-10-26-session-context-usage\/acceptance\//g,
  },
  {
    files: ['kb/next-up.md'],
    reason: '历史走查证据的真实路径',
    pattern: /tmp\/2026-10-11-ki-61-acceptance\/|该目录的 `acceptance\.md`/g,
  },
  {
    files: ['kb/next-up.md'],
    reason: '引用原始记录的小节或旧版本实际使用的命令',
    pattern: /验收 (?:22|9)\b|`vibench record acceptance`|0\.12\.0，会话里 `vibench submission acceptance`/g,
  },
  {
    files: ['kb/known-issues.md', 'kb/docs/claude-code-behavior.md'],
    reason: '历史走查证据的目录、文件和小节名',
    pattern: /tmp\/2026-11-09-auto-queue-acceptance\/|process-monitor-acceptance\.md`「验收 4 的细节」/g,
  },
  {
    files: ['kb/next-up.md'],
    reason: '用户在自己的设备上验收',
    pattern: /iPhone 验收|iPhone 上验收离线外壳|滑动看历史改按下一条验收|offline-shell\.md\) 的验收/g,
  },
  {
    files: [
      'apps/dispatcher/src/agents/claude/sdk-driver.ts', 'apps/dispatcher/src/agents/codex/contracts.ts',
      'apps/dispatcher/src/agents/codex/driver.ts', 'apps/dispatcher/src/agents/interface.ts',
      'apps/dispatcher/test/agent-contract.test.ts', 'apps/dispatcher/test/sdk-driver.real.test.ts',
    ],
    reason: '原生 Agent 接收输入',
    pattern: /native (?:lifecycle )?acceptance|prove acceptance|(?:input|leaves) acceptance unknown|Resolve on acceptance|waits for acceptance|acceptanceMs/gi,
  },
  {
    files: ['apps/web/src/features/home/WaitingBlock.tsx', 'apps/web/src/lib/home.ts', 'apps/web/test/home.test.ts'],
    reason: '首页用户确认动作',
    pattern: /\bAcceptanceRow\b|HomeAction = 'plan' \| 'acceptance'|case 'acceptance'|return 'acceptance';|toBe\('acceptance'\)/g,
  },
  {
    files: ['kb/docs/coordinator/design/canvas/project/Shapes.dc.html'],
    reason: '从冻结的 Thread 画布照搬的画框',
    pattern: /还没验收/g,
  },
  {
    files: ['kb/docs/orchestrator/draft.md'],
    reason: '用户原稿的措辞',
    pattern: /验证和验收/g,
  },
  {
    files: [
      'landing-design/blog/posts/what-agents-bring-you/index.md', 'landing-design/blog/html/what-agents-bring-you.html',
      'landing-design/blog/html/index.html', 'landing-design/blog/html/feed.xml',
    ],
    reason: '博客文章里说用户自己收下结果',
    pattern: /三十秒内?完成验收|设计验收体验|写验收总结/g,
  },
  {
    files: ['LICENSE'],
    reason: '许可证原文',
    pattern: /acceptance/gi,
  },
  {
    files: ['packages/noise/LICENSE.paseo', 'packages/noise/LICENSE.snow-apache'],
    reason: '第三方许可证原文',
    pattern: /acceptance of support/g,
  },
  {
    reason: '历史文档路径和小节名',
    pattern: /(?:[\w./-]*(?:plans|reviews|sessions|notes|refs)\/[\w./-]+\.(?:md|html))(?:#[^\s)]+)?(?:`?「[^」]+」)?|(?:self-acceptance|M3)(?: PRD| spec)?「[^」]+」/g,
  },
  {
    reason: '用户定义的要求或等待用户验收的状态',
    pattern: /\bpending_acceptance\b|待验收|额外验收要求|验收标准|\bacceptance (?:criteria|requirements)\b/gi,
  },
  {
    reason: '用户验收概念',
    pattern: /等你验收|用户用手机验收|验收、完成/g,
  },
];
