/**
 * Measures the production page in Chromium against a Server on a throwaway copy of live's data. How to use and read
 * it: kb/docs/ui-bench.md. Live and dev are only read (the copy); no Dispatcher and no Agent runs.
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { type Browser, type BrowserContext, chromium } from 'playwright';
import type { Run } from '../run.ts';
import { sleep } from '../wait.ts';
import { type Chosen, chooseCoordinators, copyDatabase, waitForTurn } from './data.ts';
import { answerToFront, isTheJob, runAsJob } from './interactive.ts';
import { switches } from './visits.ts';
import { type Place, open, type, visit } from './measure.ts';
import { CONDITIONS, type Conditions, SHOWN } from './page.ts';
import { renderScenes } from './scenes.ts';
import {
  type BenchReport,
  ENOUGH_CORE_PERCENT,
  GROUP_WORDS,
  type GroupName,
  type GroupReport,
  type OpenedPage,
  type SideName,
  type SideReport,
  printReport,
} from './report.ts';
import { REPO, type Side, buildWeb, checkoutOf, localSide, privateRun, relaySide } from './side.ts';

const USAGE = `用法（在 apps/e2e 运行）
  pnpm ui-bench                          桌面、手机、经中转各量一组
  pnpm ui-bench --only phone             只量一组：desk、phone、relay，逗号分隔可以选几组
  pnpm ui-bench --compare <提交或目录>   和另一份代码新旧交替跑，这个目录是「新」

  --steps open,visit,type   只量打开、站内切换（含离开 6 分钟）、打字里的几样
  --steps renders           单独数重画、查原因和内存，桌面、手机各一遍
  --pages home,big,small    打开哪些页面，默认 home,big
  --runs 5                  每样量几次；默认是一分钟里能量几次就几次，2 到 5 次
  --delay 150               手机和经中转时的单程延迟，毫秒
  --db <数据库>             从哪个库做副本，默认是 live 的
  --json                    只输出 JSON
  --out <文件>              另存一份 JSON`;

const GROUPS = ['desk', 'phone', 'relay'] as const satisfies GroupName[];
const STEPS = ['open', 'visit', 'type', 'renders'] as const;
const PAGES = ['home', 'big', 'small'] as const;

interface Options {
  groups: GroupName[];
  steps: (typeof STEPS)[number][];
  pages: (typeof PAGES)[number][];
  /** Without it, what fits into a minute. */
  runs?: number;
  delayMs: number;
  compare: string | null;
  db?: string;
  json: boolean;
  out?: string;
}

export function readOptions(args: string[]): Options {
  const { values } = parseArgs({
    args,
    options: {
      only: { type: 'string' },
      steps: { type: 'string', default: 'open,visit,type' },
      pages: { type: 'string' },
      runs: { type: 'string' },
      delay: { type: 'string', default: String(CONDITIONS.phone.link.delayMs) },
      compare: { type: 'string' },
      db: { type: 'string' },
      json: { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const steps = listed('--steps', values.steps, STEPS);
  const renders = steps.includes('renders');
  const groups = listed('--only', values.only ?? (renders ? 'desk,phone' : GROUPS.join()), GROUPS);
  if (
    renders &&
    (steps.length > 1 ||
      groups.includes('relay') ||
      values.compare !== undefined ||
      values.runs !== undefined ||
      values.pages !== undefined)
  )
    throw new Error('--steps renders 单独跑，只支持 desk 和 phone，不能和 --compare、--runs、--pages 一起用');
  return {
    groups,
    steps,
    pages: listed('--pages', values.pages ?? 'home,big', PAGES),
    ...(values.runs !== undefined && { runs: whole('--runs', values.runs, 1) }),
    delayMs: whole('--delay', values.delay, 0),
    compare: values.compare ?? null,
    db: values.db,
    json: values.json,
    out: values.out,
  };
}

function listed<T extends string>(name: string, given: string, known: readonly T[]): T[] {
  const asked = given.split(',').map((word) => word.trim());
  const unknown = asked.filter((word) => !known.includes(word as T));
  if (unknown.length) throw new Error(`${name} 不认识 ${unknown.join('、')}，只有 ${known.join('、')}`);
  return known.filter((word) => asked.includes(word));
}

function whole(name: string, given: string, least: number): number {
  const value = Number(given);
  if (!Number.isSafeInteger(value) || value < least) throw new Error(`${name} 需要不小于 ${least} 的整数`);
  return value;
}

/** On stderr, with the seconds since the start: stdout is the report's. */
const say = (line: string) => console.error(`${Math.round(performance.now() / 1000)} 秒  ${line}`);

/** What is closed at the end, or when interrupted: the last opened first. */
class Closing {
  private readonly open: (() => unknown)[] = [];
  private ending?: Promise<void>;

  add(close: () => unknown): void {
    this.open.push(close);
  }

  all(): Promise<void> {
    this.ending ??= (async () => {
      for (const close of this.open.splice(0).reverse())
        await Promise.resolve(close()).catch((error: unknown) => say(`清理时出错：${String(error)}`));
    })();
    return this.ending;
  }
}

async function bench(options: Options, closing: Closing): Promise<BenchReport> {
  closing.add(await waitForTurn(say));
  const run = privateRun();
  closing.add(async () => {
    await run.stopAll();
    run.remove();
  });
  const data = join(run.root, 'data.sqlite');
  say('做数据库副本……');
  copyDatabase(data, options.db);
  const coordinators = chooseCoordinators(data);
  const checkouts = await prepareCheckouts(run, options);
  const browser = await launchIn(run);
  closing.add(() => browser.close());
  const groups: GroupReport[] = [];
  for (const kind of [
    options.groups.filter((group) => group !== 'relay'),
    options.groups.filter((group) => group === 'relay'),
  ]) {
    if (!kind.length) continue;
    const relay = kind[0] === 'relay';
    say(relay ? '构建托管页面，启动中转和 Server……' : '启动 Server……');
    const sides = new Map<SideName, Side>();
    const close = async () => {
      const all = [...sides.values()];
      sides.clear();
      await Promise.all(all.map((side) => side.close()));
    };
    closing.add(close);
    for (const [name, { checkout, dist }] of checkouts)
      sides.set(
        name,
        relay
          ? await relaySide(browser, { checkout, data })
          : await localSide(browser, { checkout, dist: dist!, data }),
      );
    for (const group of kind) {
      const { desk, phone } = CONDITIONS;
      const conditions: Conditions =
        group === 'desk' ? desk : { ...phone, link: { ...phone.link, delayMs: options.delayMs } };
      const places = new Map<SideName, Place>();
      for (const [name, side] of sides) places.set(name, await side.place(conditions));
      if (options.steps.includes('renders')) {
        const started = performance.now();
        const corePercent = await calmEnough();
        const renders = await renderScenes(places.get('new')!, coordinators, data, (scene) =>
          say(GROUP_WORDS[group] + ' · ' + scene),
        );
        groups.push({
          group,
          runs: 1,
          corePercent,
          tookMs: performance.now() - started,
          sides: { new: { opened: [], visited: [], typed: [], renders } },
        });
      } else groups.push(await measureGroup(group, places, coordinators, options));
    }
    await close();
  }
  return {
    at: new Date().toISOString(),
    compare: options.compare,
    delayMs: options.delayMs,
    coordinators: coordinators.map(({ label, workers, entries }) => ({ label, workers, entries })),
    groups,
  };
}

/** Chromium with its profile in the run's directory: also gone when this process is killed. */
async function launchIn(run: Run): Promise<Browser> {
  const { TMPDIR } = process.env;
  process.env.TMPDIR = run.root;
  try {
    return await chromium.launch({ headless: true });
  } finally {
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
  }
}

interface Checkout {
  checkout: string;
  /** Its production page; the hosted one is built by its relay side, for that side's ports. */
  dist?: string;
}

async function prepareCheckouts(run: Run, { compare, groups, steps }: Options): Promise<Map<SideName, Checkout>> {
  const roots: [SideName, string][] = [];
  if (compare !== null) {
    say(`取出 ${compare}……`);
    roots.push(['old', await checkoutOf(run, compare)]);
  }
  roots.push(['new', REPO]);
  const local = groups.some((group) => group !== 'relay');
  if (local) say('构建页面……');
  const built = roots.map(
    async ([name, checkout]): Promise<[SideName, Checkout]> => [
      name,
      { checkout, ...(local && { dist: await buildWeb(run, checkout, `dist-${name}`, steps.includes('renders')) }) },
    ],
  );
  return new Map(await Promise.all(built));
}

/** What a side is measured with: a browser that has used the page before, as people's have. */
interface Used {
  place: Place;
  context: BrowserContext;
  report: SideReport;
}

/**
 * Every step again and again, the two sides in turns and each round in the other order: what drifts hits both.
 * Without --runs, as many rounds as a minute per side takes, from two to five.
 */
async function measureGroup(
  group: GroupName,
  places: Map<SideName, Place>,
  coordinators: Chosen[],
  { runs, steps, pages }: Options,
): Promise<GroupReport> {
  const started = performance.now();
  const sides = new Map<SideName, Used>();
  for (const [name, place] of places) sides.set(name, await warmUp(place, coordinators[0]!));
  const enough = MINUTE * places.size;
  let corePercent = 100;
  let round = 0;
  for (let tookMs = 0; round < (runs ?? MOST_ROUNDS); round++) {
    const from = performance.now();
    if (!runs && round >= 2 && from - started + tookMs > enough) break;
    say(`${GROUP_WORDS[group]}：第 ${round + 1} 次`);
    corePercent = Math.min(corePercent, await calmEnough());
    const turn = [...sides.values()];
    for (const used of round % 2 ? turn.reverse() : turn) await measureOnce(used, round, coordinators, steps, pages);
    tookMs = performance.now() - from;
  }
  for (const { context } of sides.values()) await context.close();
  return {
    group,
    runs: round,
    tookMs: performance.now() - started,
    corePercent,
    sides: Object.fromEntries([...sides].map(([name, { report }]) => [name, report])),
  };
}

const MOST_ROUNDS = 5;
const MINUTE = 60_000;

/** Waits for a moment this Mac has a core to spare, but not for long: what it gets then, in percent. */
async function calmEnough(): Promise<number> {
  for (const until = performance.now() + 10_000; ; await sleep(1000)) {
    const percent = shareOfCore();
    if (percent >= ENOUGH_CORE_PERCENT || performance.now() > until) return percent;
  }
}

/** What part of a core this process gets just now, in percent. */
function shareOfCore(): number {
  const [from, before] = [performance.now(), process.cpuUsage()];
  while (performance.now() - from < 100);
  const { user, system } = process.cpuUsage(before);
  return Math.min(100, Math.round((user + system) / 10 / (performance.now() - from)));
}

/** At full speed: the Server's code is compiled, the database's pages are read, and the browser has the page's files. */
async function warmUp(place: Place, { id }: Chosen): Promise<Used> {
  const context = await place.context();
  const fast = { ...place, conditions: { ...place.conditions, cpu: 1 } };
  place.hinder(false);
  for (const [path, shown] of [
    ['/', SHOWN.home],
    [`/coordinators/${id}`, SHOWN.work(id)],
  ] as const) {
    const { tab } = await open(fast, context, path, shown);
    await tab.page.close();
  }
  place.hinder(true);
  return { place, context, report: { opened: [], visited: [], typed: [] } };
}

async function measureOnce(
  { place, context, report }: Used,
  round: number,
  coordinators: Chosen[],
  steps: Options['steps'],
  pages: Options['pages'],
): Promise<void> {
  const [big] = coordinators;
  const note = (page: string, cache: OpenedPage['cache'], { opened, requests }: Awaited<ReturnType<typeof open>>) => {
    const held = report.opened.find((other) => other.page === page && other.cache === cache);
    if (held) {
      held.runs.push(opened);
      held.requests = requests;
    } else report.opened.push({ page, cache, runs: [opened], requests });
  };
  // Over a slow connection it takes ten seconds, and a phone does it once per version: one is enough. A paired phone
  // has the files already.
  if (steps.includes('open') && pages.includes('home') && !place.tunnel && !(place.conditions.link && round)) {
    const fresh = await place.context();
    note('home', 'first', await open(place, fresh, '/', SHOWN.home));
    await fresh.close();
  }
  for (const page of PAGES) {
    const chosen = coordinators.find(({ label }) => label === page);
    const counted = steps.includes('open') && pages.includes(page);
    const goesOn = (page === 'home' && steps.includes('visit')) || (page === 'big' && steps.includes('type'));
    if ((!counted && !goesOn) || (page !== 'home' && !chosen)) continue;
    const [path, shown] = chosen ? [`/coordinators/${chosen.id}`, SHOWN.work(chosen.id)] : ['/', SHOWN.home];
    const found = await open(place, context, path, shown);
    if (counted) note(page, 'again', found);
    if (goesOn && page === 'home') report.visited.push(await visit(place, found.tab, big!));
    if (goesOn && page === 'big') report.typed.push(await type(found.tab));
    await found.tab.page.close();
  }
  if (steps.includes('visit') && !place.tunnel)
    (report.switches ??= []).push(await switches(place, context, big!, coordinators[1]));
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) return console.log(USAGE);
  const options = readOptions(args);
  if (process.platform === 'darwin' && !isTheJob()) process.exit(await runAsJob(import.meta.filename, args));
  const closing = new Closing();
  if (isTheJob()) answerToFront(() => closing.all());
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      say('中断，正在停掉自己起的进程、删掉副本……');
      void closing.all().finally(() => process.exit(130));
    });
  let report: BenchReport;
  try {
    report = await bench(options, closing);
  } finally {
    await closing.all();
  }
  if (options.out) writeFileSync(resolve(options.out), `${JSON.stringify(report, null, 1)}\n`);
  console.log(options.json ? JSON.stringify(report) : printReport(report));
}

if (import.meta.main)
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
