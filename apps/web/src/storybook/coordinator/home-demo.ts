import type { CoordinatorWork } from '../../features/coordinator/CoordinatorWorkPage.tsx';
import type { ProjectChoice } from '../../lib/coordinator-view.ts';
import type {
  CoordinatorAcceptancePage,
  CoordinatorAcceptancePageResponse,
  CoordinatorEntryVNext,
  CoordinatorMeta,
  CoordinatorRouterMode,
  CoordinatorSummary,
} from '../../lib/api/types.ts';
import { flagWaits } from '../../lib/coordinator-flags.ts';
import type { CoordinatorRow, HomeAttention, HomeTarget, InboxTarget } from '../../lib/coordinator-home.ts';
import { deputyDecided } from '../../lib/coordinator-question.ts';
import { flag, idle, itemsOf, routerCall, routerReply, task, userSays, worker, workerReply, working } from './build.ts';
import {
  demoAdvance,
  demoEnd,
  demoNext,
  demoRename,
  demoReopen,
  demoRetry,
  demoSend,
  demoStart,
  done,
  nextSeq,
  playing,
  replyAdvance,
  replyNext,
  registerRouter,
  routerAt,
  setTask,
  setWorker,
  takeQueued,
  VIBENCH,
  wakesRouter,
  type WorkDemo,
} from './work-demo.ts';

// The Coordinator home page's story: several Coordinators, the user going between the home page and
// their work pages. One is going (Issue 全文搜索, the work page's own story), one has its Router stopped
// and a blocking Flag, one ended yesterday; the user creates a new one in a project and walks it from
// the first words to an End and a Reopen. The fixture plays the server: it holds every Coordinator,
// projects the home page's rows from them, and plays each one's steps through the 「演示」 panel.

type Script = 'search' | 'halted' | 'fresh' | 'none';

export interface DemoCoordinator {
  toolConfirmations?: CoordinatorMeta['toolConfirmations'];
  preference?: CoordinatorMeta['preference'];
  /** The guidelines of its own; none: it has none. */
  ownGuidelines?: string[];
  notifyRouter?: boolean;
  workerMessages?: boolean;
  /** Whether its quota alerts are on; none: they are. */
  quotaAlerts?: boolean;
  /** Autopilot as the user set it; none: off, 30 minutes. */
  autopilot?: CoordinatorMeta['autopilot'];
  /** Its notifications are silenced, as `noticeMute` of the summary; none: they are not. */
  noticeMute?: CoordinatorSummary['noticeMute'];
  issueIds?: string[];
  readSeq?: number;
  /** Up to which entry the user looked at what the deputy took. */
  deputySeenSeq?: number;
  settledReply?: CoordinatorSummary['settledReply'];
  id: string;
  projectId: string;
  deviceId: string;
  createdAt: string;
  script: Script;
  demo: WorkDemo;
  /** The models once chosen; none: both on Sonnet (project.ts). */
  defaults?: CoordinatorMeta['defaults'];
  /** The setting for the next Router session; none: isolated. A session not stamped with its own runs on it. */
  routerMode?: CoordinatorRouterMode;
  /** What a Router session was opened with, kept once the models change under it (fake-server/coordinators.ts). */
  routerChoice?: { sessionId: string; choice: CoordinatorMeta['defaults']['router'] };
  /**
   * The mode each Router session was opened with, by its n (fake-server/coordinators.ts keeps it when the
   * setting changes and when a session opens); one not in it runs on routerMode.
   */
  routerSessionModes?: Record<number, string>;
  /** What each version of an acceptance page (`A4-1`) says (coordinator/acceptance-pages.ts). */
  pages?: Record<string, CoordinatorAcceptancePage>;
  /** Who checked a version; none: the Worker that submitted it. */
  pageChecks?: Record<string, CoordinatorAcceptancePageResponse['checked']>;
  /** What of a version no Worker looked at; none: nothing. */
  pageMarks?: Record<string, CoordinatorAcceptancePageResponse['unmatched']>;
  /** A new Router session cannot be opened (say the isolated directory cannot be made): why, as start_failed. */
  routerStartFails?: string;
}

export interface AppDemo {
  coordinators: DemoCoordinator[];
  projects: ProjectChoice[];
  view: { kind: 'home' } | { kind: 'work'; id: string; focus: HomeTarget | null };
  created: number;
}

export const PROJECTS: ProjectChoice[] = [
  choice('p-vibench', 'vibench', 'Atlas'),
  choice('p-notes', 'notes-site', 'Atlas'),
  choice('p-mobile', 'mobile-app', 'Orbit', 'Orbit 离线'),
];

/** The demo's projects are on two devices, so each row names its own. */
function choice(id: string, name: string, device: string, unavailable: string | null = null): ProjectChoice {
  return { id, name, device, path: `~/code/${name}`, note: unavailable ?? device, unavailable };
}

const t = (hour: number, minute = 0, day = 3) => new Date(Date.UTC(2026, 11, day, hour, minute)).toISOString();

export function appStart(): AppDemo {
  return {
    coordinators: [
      { id: 'c-search', ...VIBENCH_IDS, createdAt: t(7, 0), script: 'search', demo: demoStart() },
      { id: 'c-proc', ...VIBENCH_IDS, createdAt: t(5, 30), script: 'halted', demo: haltedStart() },
      { id: 'c-release', ...VIBENCH_IDS, createdAt: t(2, 0, 2), script: 'none', demo: releaseStart() },
    ],
    projects: PROJECTS,
    view: { kind: 'home' },
    created: 0,
  };
}

/** The app's clock: the latest of the Coordinators' own. */
export function appNow(app: AppDemo): Date {
  return new Date(Math.max(...app.coordinators.map((each) => each.demo.now.getTime())));
}

export function current(app: AppDemo): DemoCoordinator | null {
  const view = app.view;
  return view.kind === 'work' ? (app.coordinators.find((each) => each.id === view.id) ?? null) : null;
}

/** What the server's list gives the home page, one row per Coordinator. */
export function appRows(app: AppDemo): CoordinatorRow[] {
  return app.coordinators.map(({ id, createdAt, demo, autopilot, noticeMute, deputySeenSeq }) => {
    const work = demo.work;
    const ended = work.life.state === 'ended';
    const last = work.entries.reduce<string | null>(
      (latest, entry) => (!latest || entry.at > latest ? entry.at : latest),
      null,
    );
    const attention: HomeAttention[] = ended
      ? []
      : [
          ...(work.router.state === 'stopped' ? [{ kind: 'router' as const, since: work.router.since }] : []),
          ...work.flags
            .filter(flagWaits)
            .map((each) => ({
              kind: 'flag' as const,
              n: each.n,
              title: each.title,
              impact: each.impact,
              since: each.blockingSince ?? each.createdAt,
            })),
        ];
    return {
      id,
      title: work.title,
      project: work.where.project ?? '',
      state: work.life.state,
      createdAt,
      lastActivityAt: last,
      endedAt: work.life.endedAt,
      started: work.entries.some((entry) => entry.kind === 'user.message'),
      working: work.workers.filter((each) => each.status !== 'archived' && each.state?.state === 'working').length,
      router: work.router,
      attention,
      attentionCount: attention.length,
      autopilot: autopilot?.on ?? false,
      noticeMute: noticeMute ?? null,
      deputyUnseen: deputyDecided(work.questions, deputySeenSeq ?? null).questions.length,
    };
  });
}

export function appHome(app: AppDemo): AppDemo {
  return { ...app, view: { kind: 'home' } };
}

export function appOpen(app: AppDemo, id: string, target: InboxTarget | null = null): AppDemo {
  return { ...app, view: { kind: 'work', id, focus: target?.kind === 'review' ? null : target } };
}

/** POST /api/coordinators in a project: an empty Coordinator, straight into its work page. */
export function appCreate(app: AppDemo, projectId: string): AppDemo {
  const project = app.projects.find((each) => each.id === projectId)!;
  const now = appNow(app);
  const id = `c-new-${app.created + 1}`;
  const where = { project: project.name, device: project.device, cwd: project.path };
  const record = freshCoordinator(id, projectId, 'dev_local', where, now);
  return {
    ...app,
    created: app.created + 1,
    coordinators: [...app.coordinators, record],
    view: { kind: 'work', id, focus: null },
  };
}

/** Changes the Coordinator open now. */
function appUpdate(app: AppDemo, change: (demo: WorkDemo) => WorkDemo): AppDemo {
  const open = current(app);
  if (!open) return app;
  return {
    ...app,
    coordinators: app.coordinators.map((each) => (each === open ? { ...each, demo: change(each.demo) } : each)),
  };
}

/**
 * POST /api/coordinators/:id/messages: lands in the Coordinator it was sent from, whichever page is
 * open by then (a held receipt may be let go from the home page or another Coordinator).
 */
export function appSend(app: AppDemo, id: string, text: string, sendId?: string): AppDemo {
  return {
    ...app,
    coordinators: app.coordinators.map((each) =>
      each.id === id ? { ...each, demo: demoSend(each.demo, text, [], [], [], sendId) } : each,
    ),
  };
}

export const appRename = (app: AppDemo, text: string) => appUpdate(app, (demo) => demoRename(demo, text));
export const appEnd = (app: AppDemo) => appUpdate(app, demoEnd);
export const appReopen = (app: AppDemo) => appUpdate(app, demoReopen);
export const appRetry = (app: AppDemo) => appUpdate(app, demoRetry);

export function appNext(app: AppDemo): string | null {
  const open = current(app);
  return open ? recordNext(open) : null;
}

export function appAdvance(app: AppDemo): AppDemo {
  const open = current(app);
  if (!open || appNext(app) === null) return app;
  return appUpdate(app, recordAdvance(open.script));
}

// A new Coordinator in notes-site: the user asks for a small feature, the Router names it and adds a
// Task, opens footer-date to do it, footer-date finishes, the Router reports.

const FRESH_REPLY = 'T1 做完了：页脚写「最后更新于 2026-12-03」，日期取 `git log -1 --format=%cs`，构建过了。';

const VIBENCH_IDS = { projectId: 'p-vibench', deviceId: 'dev_local' };

/** A Coordinator just made, with the small piece of work its demo plays (the footer's date). */
export function freshCoordinator(
  id: string,
  projectId: string,
  deviceId: string,
  where: CoordinatorWork['where'],
  now: Date,
): DemoCoordinator {
  return { id, projectId, deviceId, createdAt: now.toISOString(), script: 'fresh', demo: freshStart(now, where) };
}

/** The step a demo's Coordinator can play next, and playing it. */
export function recordNext({ script, demo }: DemoCoordinator): string | null {
  if (script === 'search') return demoNext(demo);
  if (script === 'fresh') return freshNext(demo);
  if (script === 'halted') return haltedNext(demo);
  return replyNext(demo);
}

export function recordAdvance(script: DemoCoordinator['script']): (demo: WorkDemo) => WorkDemo {
  if (script === 'search') return demoAdvance;
  if (script === 'fresh') return freshAdvance;
  if (script === 'halted') return haltedAdvance;
  return (demo) => replyAdvance(demo);
}

function freshStart(now: Date, where: CoordinatorWork['where']): WorkDemo {
  return {
    now,
    step: 0,
    fresh: [],
    sessions: {},
    work: {
      title: null,
      titleSetBy: null,
      life: { state: 'open', endedAt: null },
      where,
      router: routerAt('idle', now.toISOString(), null),
      status: { goal: null, summary: null, next: null, updatedAt: null },
      flags: [],
      tasks: [],
      decisions: [],
      artifacts: [],
      reviews: [],
      workers: [],
      entries: [],
      questions: [],
      blocks: [],
    },
  };
}

function freshNext(demo: WorkDemo): string | null {
  if (!playing(demo)) return null;
  const queued = demo.work.entries.some(wakesRouter);
  if (demo.step === 0) return queued ? 'Coordinator 收下这一句，起名、建 T1' : null;
  if (demo.step === 1) return 'Coordinator 开 footer-date 做 T1，回复';
  if (demo.step === 2) return 'footer-date 做完 T1，回复 Coordinator';
  if (demo.step === 3) return 'Coordinator 汇报 T1';
  return replyNext(demo);
}

function freshAdvance(demo: WorkDemo): WorkDemo {
  if (freshNext(demo) === null) return demo;
  if (demo.step >= 4) return replyAdvance(demo);
  const now = new Date(demo.now.getTime() + 60_000 * (demo.step === 2 ? 3 : 1));
  const iso = now.toISOString();
  const work = demo.work;
  const seq = nextSeq(demo);
  const batch = Math.max(0, ...work.blocks.map((block) => block.n)) + 1;
  const step = { ...demo, now, step: demo.step + 1 };

  if (demo.step === 0) {
    const taken = takeQueued(work, batch, iso);
    const title = work.titleSetBy === 'user' ? work.title : '页脚显示最后更新时间';
    return {
      ...step,
      fresh: [1],
      work: {
        ...taken,
        title,
        titleSetBy: work.titleSetBy ?? 'router',
        // What it was opened with is the projection's to say (project.ts).
        router: registerRouter(taken.router, 'as_notes_router'),
        status: {
          ...work.status,
          goal: '站点页脚显示最后更新时间，取 git 最后一次提交的日期。',
          summary: '一件小事，拆成一个 Task。',
          next: '开一个 Worker 做 T1。',
          updatedAt: iso,
        },
        entries: [
          ...taken.entries,
          routerCall(seq, iso, batch, 'write_status', {}),
          routerCall(seq + 1, iso, batch, 'create_task', {}, ['T1']),
        ],
        tasks: [task(1, '页脚显示最后一次提交的日期', { status: 'todo', statusSince: iso, createdAt: iso })],
      },
    };
  }
  if (demo.step === 1) {
    const block = batch - 1;
    const footer = itemsOf('as_footer-date');
    return {
      ...step,
      fresh: [1],
      work: {
        ...work,
        router: { ...work.router, state: 'idle', since: iso },
        entries: [
          ...work.entries,
          routerCall(
            seq,
            iso,
            block,
            'open_worker',
            { name: 'footer-date', role: 'execute', task: 'T1', message: '做 T1：页脚显示最后一次提交的日期' },
            ['footer-date', 'T1'],
          ),
          routerReply(
            seq + 1,
            iso,
            block,
            '拆成一个 Task：T1。开了 footer-date 去做，日期从 `git log -1` 取，做完我再告诉你。',
          ),
        ],
        blocks: done(work.blocks, block),
        tasks: setTask(work.tasks, 1, { status: 'doing', statusSince: iso, workers: ['footer-date'] }),
        workers: [
          worker('footer-date', working(iso), {
            role: 'execute',
            cwd: work.where.cwd,
            activity: { text: 'Read templates/footer.html', since: iso },
          }),
        ],
        status: { ...work.status, next: '等 footer-date 交 T1。', updatedAt: iso },
      },
      sessions: {
        'as_footer-date': [
          footer.input(iso, '做 T1：页脚显示最后一次提交的日期'),
          footer.step(iso, 'Read', 'templates/footer.html', 'running'),
        ],
      },
    };
  }
  if (demo.step === 2) {
    const before = demo.sessions['as_footer-date'] ?? [];
    const footer = itemsOf('as_footer-date', before.length);
    const withReply: WorkDemo['work'] = {
      ...work,
      entries: [
        ...work.entries,
        workerReply(seq, iso, 'footer-date', FRESH_REPLY, {
          task: 'T1',
          git: { branch: 'main', head: null, dirty: 2, headChanged: false },
          role: 'execute',
        }),
      ],
    };
    const taken = takeQueued(withReply, batch, iso);
    return {
      ...step,
      fresh: [1],
      sessions: {
        'as_footer-date': [
          ...before.map((item) =>
            item.kind === 'tool_call' && item.state === 'running' ? { ...item, state: 'done' } : item,
          ),
          footer.step(iso, 'Edit', 'templates/footer.html'),
          footer.step(iso, 'Edit', 'scripts/build.mjs'),
          footer.step(iso, 'Bash', 'npm run build'),
          footer.text(iso, FRESH_REPLY),
          footer.end(iso),
        ],
      },
      work: {
        ...taken,
        tasks: setTask(work.tasks, 1, { status: 'submitted', statusSince: iso, note: '页脚改好了，构建过了' }),
        workers: setWorker(work.workers, 'footer-date', idle(iso)),
      },
    };
  }
  const block = batch - 1;
  return {
    ...step,
    fresh: [],
    work: {
      ...work,
      router: { ...work.router, state: 'idle', since: iso },
      entries: [
        ...work.entries,
        routerCall(seq, iso, block, 'set_task_status', {}, ['T1']),
        routerReply(
          seq + 1,
          iso,
          block,
          'footer-date 交了 T1：页脚写「最后更新于 2026-12-03」，构建过了，改动还没提交。\n\n- T1 改成 submitted，等你看一眼\n- 要提交的话说一声，我让它提交',
        ),
      ],
      blocks: done(work.blocks, block),
      status: {
        ...work.status,
        summary: 'T1 交了，改动还没提交。',
        next: '等你看过 T1，再让 footer-date 提交。',
        updatedAt: iso,
      },
    },
  };
}

// Dispatcher 进程登记重构: the Router stopped on its second batch; F2 blocks T2. After a retry the
// Router answers that batch.

const RETRY_REPLY =
  'proc-registry 还在做 T1：登记表的迁移写完了，在改 Dispatcher 按登记找进程的地方。\n\n- T2 要在 node 上验，F2 还挡着：node 连不上，你方便时看一下它的网络\n- T1 交了我再告诉你';

function haltedStart(): WorkDemo {
  const now = new Date(Date.UTC(2026, 11, 3, 7, 22));
  const items = itemsOf('as_proc-registry');
  const entries: CoordinatorEntryVNext[] = [
    userSays(1, t(5, 31), '把 Dispatcher 的进程登记改成按会话包的登记来认，子设备上也要验。', 1),
    routerCall(2, t(5, 32), 1, 'write_status', {}),
    routerCall(3, t(5, 32), 1, 'create_task', {}, ['T1']),
    routerCall(4, t(5, 32), 1, 'create_task', {}, ['T2']),
    routerCall(
      5,
      t(5, 33),
      1,
      'open_worker',
      { name: 'proc-registry', role: 'execute', task: 'T1', message: '做 T1：进程登记按会话包认' },
      ['proc-registry', 'T1'],
    ),
    routerReply(6, t(5, 33), 1, '拆成两个 Task：T1 改登记，T2 在 node 上验。开了 proc-registry 做 T1。'),
    userSays(7, t(7, 15), '进度怎样了？', 2),
  ];
  return {
    now,
    step: 0,
    fresh: [],
    work: {
      title: 'Dispatcher 进程登记重构',
      titleSetBy: 'router',
      life: { state: 'open', endedAt: null },
      where: VIBENCH,
      router: {
        ...routerAt('stopped', t(7, 18), { n: 2, id: 'as_proc_router' }),
        reason: { code: 'turn_error', entry: 7, error: 'overloaded_error（529）', final: true },
        autoRetries: 2,
        currentBlock: 2,
      },
      status: {
        goal: 'Dispatcher 按会话包的登记认进程，不再按命令行找；主设备和 node 上都验过。',
        summary: 'proc-registry 在做 T1。T2 要在 node 上验，node 连不上（F2）。',
        next: '等 T1 交了，再看 node 能不能连上。',
        updatedAt: t(6, 40),
      },
      flags: [
        flag(2, 'node 连不上', {
          impact: 'T2 在子设备上验不了',
          blocking: true,
          blockingSince: t(6, 40),
          links: ['T2'],
          createdAt: t(6, 40),
        }),
      ],
      tasks: [
        task(1, '进程登记按会话包认', { status: 'doing', statusSince: t(5, 33), workers: ['proc-registry'] }),
        task(2, '在 node 上验', { status: 'todo', statusSince: t(5, 32), dependsOn: [1], ready: false }),
      ],
      decisions: [],
      artifacts: [],
      reviews: [],
      workers: [
        worker('proc-registry', working(t(5, 33)), {
          role: 'execute',
          activity: { text: 'Edit apps/dispatcher/src/processes.ts', since: t(7, 10) },
        }),
      ],
      entries,
      questions: [],
      blocks: [
        { n: 1, state: 'done' },
        { n: 2, state: 'processing' },
      ],
    },
    sessions: {
      'as_proc-registry': [
        items.input(t(5, 33), '做 T1：进程登记按会话包认'),
        items.step(t(5, 40), 'Read', 'apps/dispatcher/src/processes.ts'),
        items.step(t(6, 20), 'Write', 'apps/dispatcher/src/registry.ts'),
        items.step(t(7, 10), 'Edit', 'apps/dispatcher/src/processes.ts', 'running'),
      ],
    },
  };
}

function haltedNext(demo: WorkDemo): string | null {
  if (!playing(demo)) return null;
  if (demo.step === 0) return demo.work.router.state === 'processing' ? 'Coordinator 回复停下的那一批' : null;
  return replyNext(demo);
}

function haltedAdvance(demo: WorkDemo): WorkDemo {
  if (haltedNext(demo) === null) return demo;
  return replyAdvance(demo, (said) => (demo.step === 0 ? RETRY_REPLY : `收到「${said ?? ''}」，记下了。`));
}

// Release 0.9 发布清单: ended yesterday, read only until reopened.

function releaseStart(): WorkDemo {
  const now = new Date(Date.UTC(2026, 11, 2, 9, 30));
  return {
    now,
    step: 0,
    fresh: [],
    sessions: {},
    work: {
      title: 'Release 0.9 发布清单',
      titleSetBy: 'router',
      life: { state: 'ended', endedAt: t(9, 30, 2) },
      where: VIBENCH,
      router: routerAt('idle', t(9, 20, 2), { n: 1, id: 'as_release_router' }),
      status: {
        goal: '0.9 的发布清单走完：改动说明、升级说明、发布。',
        summary: '三项都做完了。',
        next: null,
        updatedAt: t(9, 20, 2),
      },
      flags: [],
      tasks: [
        task(1, '改动说明', { status: 'done', statusSince: t(8, 0, 2) }),
        task(2, '升级说明', { status: 'done', statusSince: t(8, 40, 2) }),
      ],
      decisions: [],
      artifacts: [],
      reviews: [],
      workers: [worker('release-notes', idle(t(8, 40, 2)), { role: 'execute' })],
      entries: [
        userSays(1, t(7, 0, 2), '把 0.9 的发布清单走完。', 1),
        routerReply(2, t(9, 20, 2), 1, '清单都走完了：改动说明和升级说明在 docs/releases/0.9.md，已经发布。'),
      ],
      questions: [],
      blocks: [{ n: 1, state: 'done' }],
    },
  };
}
