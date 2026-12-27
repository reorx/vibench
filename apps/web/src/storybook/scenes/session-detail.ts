import { paths } from '@/app/paths.ts';
import { idle, worker } from '../coordinator/build.ts';
import type { DeviceContext, World } from '../fake-server/world.ts';
import { coordinatorWorld } from './coordinators.ts';

// The sessions 「会话详情」 is looked at with: one of each Agent, one that was compacted, and one of the Coordinator.
// The numbers are of real sessions, the names and commands made up; the parts of each add up to what is used.

type Available = Extract<DeviceContext, { state: 'available' }>;

const part = (kind: 'system' | 'tools' | 'instructions', name: string, tokens: number, loaded = true) => ({
  kind,
  name,
  tokens,
  loaded,
});
const returned = (name: string, calls: number, tokens: number, ...largest: [string, number][]) => ({
  name,
  calls,
  tokens,
  largest: largest.map(([text, tokens]) => ({ text, tokens })),
});

export const WORKER: Available = {
  state: 'available', usedTokens: 332382, windowTokens: 1000000,
  start: { tokens: 39525, parts: [
    part('system', 'system_prompt', 5619),
    part('tools', 'system_tools', 5774),
    part('tools', 'mcp__coordinator__submit_artifact', 1476),
    part('tools', 'mcp__coordinator__create_worktree', 551),
    part('tools', 'mcp__coordinator__message_worker', 343),
    part('tools', 'mcp__coordinator__propose_questions', 398),
    part('tools', 'mcp__coordinator__read', 275),
    part('tools', 'mcp__coordinator__notify_router', 253),
    part('tools', 'mcp__coordinator__comment_issue', 231),
    part('tools', 'mcp__coordinator__read_issue', 201),
    part('tools', 'mcp__coordinator__list', 199),
    part('tools', 'mcp__coordinator__add_task_note', 187),
    part('tools', 'mcp__coordinator__use_worktree', 148),
    part('tools', 'mcp__coordinator__list_issues', 145),
    part('tools', 'mcp__coordinator__read_status', 73),
    part('tools', 'mcp__context7__query-docs', 980),
    part('tools', 'mcp__context7__resolve-library-id', 967),
    part('tools', 'mcp_instructions', 582),
    part('tools', 'mcp__coordinator__set_issue_state', 318, false),
    part('tools', 'mcp__coordinator__create_issue', 254, false),
    part('tools', 'mcp__coordinator__read_issue_file', 220, false),
    part('tools', 'system_tools_deferred', 18045, false),
    part('instructions', 'other_instructions', 7392),
    part('instructions', '/Users/me/.claude/projects/vibench/memory/MEMORY.md', 4400),
    part('instructions', '/Users/me/.claude/CLAUDE.md', 3200),
    part('instructions', '/Users/me/.claude/rules/context7.md', 624),
    part('instructions', 'skills', 5292),
    part('instructions', 'custom_agents', 215),
  ] },
  input: 3443, output: 67646, summary: 0,
  tools: [
    returned('Bash', 46, 180326, ['cat apps/server/test/worktree-remove.test.ts apps/server/test/worktree-recycle.test.ts apps/server/src/domain/worktrees.ts', 12319], ['grep -n "worktree_failed|worktree_dirty|worktree_gone" -r packages apps', 11188], ['cat apps/server/src/domain/issue-sessions/worktrees.ts', 10862]),
    returned('Read', 1, 17476, ['kb/docs/coordinator/ui/03-workers.md', 17476]),
    returned('mcp__coordinator__read_status', 1, 14663, ['', 14663]),
    returned('mcp__coordinator__read', 2, 3068, ['T231', 1890], ['A171-1', 1178]),
    returned('Edit', 6, 1420, ['apps/server/src/domain/worktrees.ts', 390], ['apps/server/test/worktree-remove.test.ts', 310], ['packages/http/src/worktrees.ts', 240]),
    returned('mcp__coordinator__list', 2, 1310, ['worktrees', 890], ['tasks', 420]),
    returned('mcp__coordinator__read_issue', 1, 1240, ['#128', 1240]),
    returned('mcp__coordinator__message_worker', 3, 760, ['page-timing', 270], ['page-timing', 250], ['blog-launch', 240]),
    returned('mcp__coordinator__add_task_note', 3, 610, ['T231', 210], ['T231', 200], ['T231', 200]),
    returned('Write', 1, 395, ['apps/server/test/worktree-gone.test.ts', 395]),
    returned('mcp__coordinator__submit_artifact', 1, 300, ['worktree-removal.acceptance.json', 300]),
    returned('ToolSearch', 1, 200, ['select:TaskStop', 200]),
  ],
};

export const ROUTER: Available = {
  state: 'available', usedTokens: 347255, windowTokens: 1000000,
  start: { tokens: 16118, parts: [
    part('system', 'system_prompt', 5880),
    part('tools', 'mcp__coordinator__open_worker', 1484),
    part('tools', 'mcp__coordinator__search', 647),
    part('tools', 'mcp__coordinator__ask_user', 558),
    part('tools', 'mcp__coordinator__create_worktree', 550),
    part('tools', 'mcp__coordinator__list', 497),
    part('tools', 'mcp__coordinator__message_worker', 472),
    part('tools', 'mcp__coordinator__read', 448),
    part('tools', 'mcp__coordinator__record_decision', 404),
    part('tools', 'mcp__coordinator__create_task', 403),
    part('tools', 'mcp__coordinator__request_review', 366),
    part('tools', 'mcp__coordinator__mute_check', 363),
    part('tools', 'mcp__coordinator__set_task_status', 351),
    part('tools', 'mcp__coordinator__write_status', 299),
    part('tools', 'mcp__coordinator__update_flag', 298),
    part('tools', 'mcp__coordinator__open_flag', 286),
    part('tools', 'mcp__coordinator__comment_issue', 249),
    part('tools', 'mcp__coordinator__remove_worktree', 239),
    part('tools', 'mcp__coordinator__read_issue', 217),
    part('tools', 'mcp__coordinator__interrupt_worker', 213),
    part('tools', 'mcp__coordinator__create_issue', 208),
    part('tools', 'mcp__coordinator__set_reminder', 196),
    part('tools', 'mcp__coordinator__archive_worker', 167),
    part('tools', 'mcp__coordinator__list_issues', 156),
    part('tools', 'mcp__coordinator__cancel_question', 144),
    part('tools', 'mcp__coordinator__read_status', 109),
    part('tools', 'mcp__coordinator__cancel_reminder', 93),
    part('tools', 'system_tools', 821),
    part('tools', 'mcp__coordinator__write_recap', 1708, false),
    part('tools', 'mcp__coordinator__set_preference', 890, false),
    part('tools', 'mcp__coordinator__write_overview', 384, false),
    part('tools', 'mcp__coordinator__set_issue_state', 340, false),
    part('tools', 'mcp__coordinator__get_recap_materials', 283, false),
    part('tools', 'mcp__coordinator__read_issue_file', 235, false),
    part('tools', 'mcp__coordinator__withdraw_review', 229, false),
    part('tools', 'mcp__coordinator__drop_task', 166, false),
    part('tools', 'mcp__coordinator__initial_instructions', 102, false),
    part('tools', 'mcp__coordinator__get_overview_materials', 76, false),
  ] },
  input: 127214, output: 107879, summary: 0,
  tools: [
    returned('mcp__coordinator__read', 24, 42117, ['A171-1', 6240], ['T231', 4310], ['A168-2', 3980]),
    returned('mcp__coordinator__read_status', 1, 17209, ['', 17209]),
    returned('mcp__coordinator__read_issue', 6, 9324, ['#128', 3120], ['#131', 1960], ['#97', 1540]),
    returned('mcp__coordinator__list_issues', 1, 6752, ['', 6752]),
    returned('mcp__coordinator__set_task_status', 58, 4980, ['T3 submitted', 140], ['T2 done', 130], ['T5 doing', 120]),
    returned('mcp__coordinator__message_worker', 46, 3610, ['search-api', 110], ['search-index', 100], ['search-api', 100]),
    returned('mcp__coordinator__write_status', 24, 2890, ['标题、目标和进展', 160], ['标题、目标和进展', 150], ['标题、目标和进展', 150]),
    returned('mcp__coordinator__open_worker', 9, 2120, ['search-api', 260], ['search-index', 250], ['search-web', 240]),
    returned('mcp__coordinator__create_task', 11, 1640, ['T4', 170], ['T3', 160], ['T2', 160]),
    returned('mcp__coordinator__ask_user', 6, 1180, ['3 题', 240], ['2 题', 210], ['1 题', 190]),
    returned('mcp__coordinator__list', 4, 1050, ['tasks', 420], ['decisions', 340], ['workers', 180]),
    returned('mcp__coordinator__set_reminder', 6, 720, ['12:19', 130], ['15:00', 120], ['16:30', 120]),
    returned('mcp__coordinator__record_decision', 4, 560, ['D4', 150], ['D3', 140], ['D2', 140]),
    returned('mcp__coordinator__request_review', 3, 490, ['A12-1', 170], ['A9-2', 160], ['A9-1', 160]),
    returned('mcp__coordinator__update_flag', 2, 310, ['F1', 160], ['F1', 150]),
    returned('mcp__coordinator__open_flag', 2, 270, ['F1', 140], ['F2', 130]),
    returned('mcp__coordinator__archive_worker', 1, 210, ['search-index', 210]),
    returned('mcp__coordinator__create_issue', 1, 200, ['#133', 200]),
    returned('mcp__coordinator__cancel_reminder', 2, 160, ['R1', 80], ['R2', 80]),
    returned('mcp__coordinator__comment_issue', 1, 140, ['#128', 140]),
    returned('mcp__coordinator__cancel_question', 1, 112, ['Q7', 112]),
  ],
};

export const COMPACTED: Available = {
  state: 'available', usedTokens: 301053, windowTokens: 1000000,
  start: { tokens: 39525, parts: [
    part('system', 'system_prompt', 5619),
    part('tools', 'system_tools', 5774),
    part('tools', 'mcp__coordinator__submit_artifact', 1476),
    part('tools', 'mcp__coordinator__create_worktree', 551),
    part('tools', 'mcp__coordinator__message_worker', 343),
    part('tools', 'mcp__coordinator__propose_questions', 398),
    part('tools', 'mcp__coordinator__read', 275),
    part('tools', 'mcp__coordinator__notify_router', 253),
    part('tools', 'mcp__coordinator__comment_issue', 231),
    part('tools', 'mcp__coordinator__read_issue', 201),
    part('tools', 'mcp__coordinator__list', 199),
    part('tools', 'mcp__coordinator__add_task_note', 187),
    part('tools', 'mcp__coordinator__use_worktree', 148),
    part('tools', 'mcp__coordinator__list_issues', 145),
    part('tools', 'mcp__coordinator__read_status', 73),
    part('tools', 'mcp__context7__query-docs', 980),
    part('tools', 'mcp__context7__resolve-library-id', 967),
    part('tools', 'mcp_instructions', 582),
    part('tools', 'mcp__coordinator__set_issue_state', 318, false),
    part('tools', 'mcp__coordinator__create_issue', 254, false),
    part('tools', 'mcp__coordinator__read_issue_file', 220, false),
    part('tools', 'system_tools_deferred', 18045, false),
    part('instructions', 'other_instructions', 7392),
    part('instructions', '/Users/me/.claude/projects/vibench/memory/MEMORY.md', 4400),
    part('instructions', '/Users/me/.claude/CLAUDE.md', 3200),
    part('instructions', '/Users/me/.claude/rules/context7.md', 624),
    part('instructions', 'skills', 5292),
    part('instructions', 'custom_agents', 215),
  ] },
  input: 4293, output: 39538, summary: 35651,
  tools: [
    returned('Bash', 38, 171063, ['cat apps/web/src/lib/sync.ts apps/web/src/lib/coordinator-sync.ts', 21740], ['sqlite3 -readonly perf.sqlite "select at, name, ms from operations order by at"', 14210], ['git diff master --stat && git diff master -- apps/web/src/lib', 12980]),
    returned('mcp__coordinator__read', 4, 5053, ['A182-1', 2140], ['T256', 1320], ['T258', 980]),
    returned('mcp__coordinator__list_issues', 1, 4868, ['', 4868]),
    returned('mcp__coordinator__notify_router', 1, 358, ['T256 可以先合入', 358]),
    returned('Write', 2, 331, ['apps/web/test/reconnect.test.ts', 180], ['kb/plans/2026-12-26-reconnect/index.md', 151]),
    returned('mcp__coordinator__message_worker', 2, 148, ['page-timing', 78], ['perf-records', 70]),
    returned('mcp__coordinator__add_task_note', 3, 127, ['T256', 44], ['T256', 42], ['T258', 41]),
    returned('Read', 1, 98, ['apps/web/package.json', 98]),
  ],
};

export const CODEX: Available = {
  state: 'available', usedTokens: 196503, windowTokens: 258400,
  start: { tokens: 23895, parts: [
    part('system', 'system_prompt', 4900),
    part('tools', 'system_tools', 8600),
    part('instructions', 'AGENTS.md', 7410),
    part('instructions', 'skills', 2985),
  ] },
  input: 1240, output: 55890, summary: 0,
  tools: [
    returned('commandExecution', 71, 107473, ['sed -n 1,400p kb/docs/deployment.md', 8420], ['rg -n "release|publish" kb scripts deploy', 7310], ['cat blog/2026-12-launch/draft.md', 6150]),
    returned('mcp__coordinator__list_issues', 1, 3176, ['', 3176]),
    returned('mcp__coordinator__read', 3, 1751, ['T266', 820], ['A184-1', 540], ['D31', 391]),
    returned('fileChange', 9, 1557, ['blog/2026-12-launch/draft.md', 310], ['blog/2026-12-launch/draft.md', 280], ['blog/2026-12-launch/index.md', 210]),
    returned('mcp__coordinator__list', 2, 1022, ['artifacts', 610], ['tasks', 412]),
    returned('mcp__coordinator__add_task_note', 3, 343, ['T266', 120], ['T266', 113], ['T266', 110]),
    returned('mcp__coordinator__message_worker', 1, 134, ['blog-draft-neon', 134]),
    returned('imageView', 1, 22, ['screenshots/hero.png', 22]),
  ],
};

export const AGY: Available = {
  state: 'available', usedTokens: 336646, windowTokens: 1048576,
  start: { tokens: 28214, parts: [] },
  input: 1900, output: 6560, summary: 0,
  tools: [
    returned('read_file', 31, 229094, ['kb/docs/coordinator/ui/02-work.md', 58210], ['kb/docs/deployment.md', 24380], ['apps/web/DESIGN.md', 11940]),
    returned('run_command', 22, 49535, ['git log --stat -40', 9120], ['ls -R blog', 6480], ['cat blog/2026-11-relay/draft.md', 5870]),
    returned('call_mcp_tool', 6, 19840, ['read_status', 14310], ['read T265', 2380], ['read A184-1', 1620]),
    returned('edit_file', 3, 1053, ['blog/2026-12-launch/neon.md', 420], ['blog/2026-12-launch/neon.md', 340], ['blog/2026-12-launch/neon.md', 293]),
    returned('write_file', 1, 450, ['blog/2026-12-launch/neon.md', 450]),
  ],
};

/** The same session with the total only of what was there before the work began. */
export const TOTAL_ONLY: Available = { ...WORKER, start: { ...WORKER.start, parts: [] } };

const AT = new Date(Date.now() - 9000).toISOString();
const STARTED = new Date(Date.now() - 2 * 3_600_000).toISOString();
export const usageOf = ({ usedTokens, windowTokens }: { usedTokens: number; windowTokens: number | null }, at = AT) => ({
  usedTokens,
  windowTokens,
  percent: windowTokens && Math.round((usedTokens / windowTokens) * 1000) / 10,
  at,
});

export const DETAIL_ID = 'c-search';
export const detailUrl = (name?: string) => paths.coordinator(DETAIL_ID) + (name ? `?worker=${name}` : '');

const made = (name: string, context: Available, fields: Parameters<typeof worker>[2] = {}) =>
  worker(name, idle(AT), {
    model: 'claude-opus-5-6',
    observedEffort: 'xhigh',
    lastActivityAt: AT,
    contextUsage: usageOf(context),
    contextSwitch: { tokens: 400_000, cacheTokens: 30_000 },
    sessions: [{ n: 1, id: `as_${name}`, startedAt: STARTED, endedAt: null, endedReason: null }],
    ...fields,
  });

export function detailWorld(): World {
  const world = coordinatorWorld();
  const record = world.coordinators!.find(({ id }) => id === DETAIL_ID)!;
  const { work } = record.demo;
  record.routerChoice = {
    sessionId: work.router.session!.id,
    choice: { agent: 'claude', model: 'claude-opus-5-6', effort: 'high' },
  };
  const session = {
    ...work.router.session!,
    startedAt: STARTED,
    lastActivityAt: AT,
    observedEffort: 'high',
    contextUsage: usageOf(ROUTER),
    contextSwitch: { defaultTokens: 300_000, overrideTokens: 350_000, tokens: 350_000, measured: true },
  };
  record.demo.work = {
    ...work,
    router: { ...work.router, session },
    questions: [],
    workers: [
      // One that has both buttons in its card, and a session before this one.
      made('worktree-removal', WORKER, {
        role: 'core-develop',
        fullContext: true,
        currentSession: { n: 2, id: 'as_worktree-removal' },
        sessions: [
          { n: 1, id: 'as_worktree-removal_1', startedAt: STARTED, endedAt: STARTED, endedReason: 'tokens' },
          { n: 2, id: 'as_worktree-removal', startedAt: STARTED, endedAt: null, endedReason: null },
        ],
      }),
      made('reconnect-speed', COMPACTED, { role: 'core-develop' }),
      made('blog-draft-astra', CODEX, { agent: 'codex', model: 'gpt-6.3-astra', observedEffort: 'high' }),
      made('blog-draft-neon', AGY, { agent: 'agy', model: 'gemini-4-neon', observedEffort: null }),
      made('viewer-tabs', TOTAL_ONLY, { status: 'archived', archivedAt: AT }),
    ],
  };
  return {
    ...world,
    contexts: {
      [session.id]: ROUTER,
      'as_worktree-removal': WORKER,
      'as_reconnect-speed': COMPACTED,
      'as_blog-draft-astra': CODEX,
      'as_blog-draft-neon': AGY,
      'as_viewer-tabs': { state: 'expired', usedTokens: 218_940, windowTokens: 1_000_000 },
    },
  };
}
