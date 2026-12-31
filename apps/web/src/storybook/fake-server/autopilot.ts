import { DEPUTY_PROMPT, DEPUTY_PROMPT_FIXED } from '@vibench/prompts';
import type { ApiClient } from '@/lib/api/client.ts';
import type {
  AutopilotLevel,
  AutopilotNow,
  AutopilotSettings,
  DayPart,
  DeputyPrompt,
  UpdateCoordinatorInput,
} from '@/lib/api/types.ts';
import { clockOf } from '@/lib/autopilot.ts';
import { autopilotNow, DEFAULT_DAY, normalizeDay } from '../../../../../packages/coordinator/src/autopilot/day.ts';
import { systemEvent } from '../coordinator/build.ts';
import { nextSeq, type WorkDemo } from '../coordinator/work-demo.ts';
import type { DemoCoordinator } from '../coordinator/home-demo.ts';
import { apiError, type Stage } from './stage.ts';

// autopilot 和工作时段 as the server has it (packages/coordinator/src/autopilot): the day every Coordinator follows, what
// the user wrote for the deputy (world.autopilot), and which level a Coordinator is on. Nothing happens by the clock
// here: a story plays it with a record of its own. The levels are worked out by the server's own day.ts.

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

type Manual = { level: AutopilotLevel; until: string } | null;

/** What a Coordinator is on now, `day` without one as after the update: no rest turns it on. */
export const levelNow = (day: readonly DayPart[] = DEFAULT_DAY, manual: Manual = null, now = new Date(), zone = ZONE) =>
  autopilotNow(day, manual, now.getTime(), zone);

const dayOf = (stage: Stage): DayPart[] => stage.world.autopilot?.day ?? DEFAULT_DAY;
const zoneOf = (stage: Stage) => stage.world.autopilot?.timeZone ?? ZONE;
const manualOf = ({ autopilot }: DemoCoordinator): Manual => (autopilot?.by === 'user' ? autopilot : null);
const openOnes = (stage: Stage) =>
  (stage.world.coordinators ?? []).filter(({ demo }) => demo.work.life.state === 'open');

export function autopilotOf(stage: Stage): AutopilotSettings {
  const { day: _day, timeZone: _zone, ...own } = stage.world.autopilot ?? {};
  const now = Date.now();
  return structuredClone({
    always: false,
    preferences: '',
    preferencesBy: null,
    deputy: { ready: true, reason: null },
    ...own,
    day: dayOf(stage),
    timeZone: zoneOf(stage),
    coordinators: openOnes(stage).flatMap((record) => {
      const manual = manualOf(record);
      if (!manual || Date.parse(manual.until) <= now) return [];
      return [{ id: record.id, title: record.demo.work.title, level: manual.level, until: manual.until }];
    }),
  });
}

/** Has a Coordinator be on what `manual`, or else the day, says; its Thread says so when that is another level. */
function put(record: DemoCoordinator, next: AutopilotNow): (demo: WorkDemo) => WorkDemo {
  const was = record.autopilot?.level ?? 'off';
  record.autopilot = next;
  if (next.level === was) return (demo) => demo;
  return (demo) => {
    const { level, by, until } = next;
    const said = systemEvent(nextSeq(demo), demo.now.toISOString(), { event: 'autopilot_switched', level, by, until });
    return { ...demo, work: { ...demo.work, entries: [...demo.work.entries, { ...said, expects: 'info' }] } };
  };
}

/** The user moved the slider of this one, or put it back (Coordinators.setAutopilot). */
export function changeAutopilot(
  stage: Stage,
  record: DemoCoordinator,
  change: NonNullable<UpdateCoordinatorInput['autopilot']>,
): (demo: WorkDemo) => WorkDemo {
  const [day, zone, now] = [dayOf(stage), zoneOf(stage), new Date()];
  const auto = levelNow(day, null, now, zone);
  if ('level' in change && change.level !== 'off' && !autopilotOf(stage).deputy.ready)
    throw apiError({
      status: 409,
      code: 'deputy_unavailable',
      message: '没有能运行 deputy 的模型，autopilot 没有打开',
    });
  if ('follow' in change || change.level === auto.level) return put(record, auto);
  const until = change.minutes ? new Date(now.getTime() + change.minutes * 60_000).toISOString() : auto.until;
  return put(record, levelNow(day, { level: change.level, until }, now, zone));
}

/** What the user wrote was changed somewhere else: by a Coordinator the user asked, unless said otherwise. */
export function preferencesWrittenElsewhere(
  stage: Stage,
  preferences: string,
  by: AutopilotSettings['preferencesBy'],
): void {
  stage.world.autopilot = { ...stage.world.autopilot, preferences, preferencesBy: by };
  stage.push({ type: 'autopilot.updated' });
}

export function autopilotCalls(
  stage: Stage,
): Pick<
  ApiClient,
  'getAutopilot' | 'saveAutopilotDay' | 'saveDeputyPreferences' | 'getDeputyPrompt' | 'saveDeputyPrompt'
> {
  return {
    getAutopilot: () => stage.answer('getAutopilot', () => autopilotOf(stage)),
    saveAutopilotDay: ({ day, was }) => {
      stage.autopilotWrites.push(structuredClone({ day }));
      return stage.answer('saveAutopilotDay', () => {
        if (day.some(({ from }, index) => index > 0 && day[index - 1]!.from >= from))
          throw apiError({ status: 400, code: 'invalid_request', message: '时段要按时间排列' });
        if (JSON.stringify(was) !== JSON.stringify(dayOf(stage)))
          throw apiError({ status: 409, code: 'autopilot_day_changed', message: '工作时段刚在别处改过' });
        stage.world.autopilot = { ...stage.world.autopilot, day: normalizeDay(day) };
        for (const record of openOnes(stage)) {
          const change = put(record, levelNow(dayOf(stage), manualOf(record), new Date(), zoneOf(stage)));
          record.demo = change(record.demo);
        }
        stage.push({ type: 'autopilot.updated' });
        return autopilotOf(stage);
      });
    },
    saveDeputyPreferences: ({ text, was }) => {
      stage.autopilotWrites.push({ text });
      return stage.answer('saveDeputyPreferences', () => {
        if (was !== autopilotOf(stage).preferences)
          throw apiError({ status: 409, code: 'deputy_preferences_changed', message: '判断偏好刚在别处改过' });
        if ([...text].length > 10_000)
          throw apiError({ status: 400, code: 'invalid_request', message: '判断偏好最多 10,000 字' });
        preferencesWrittenElsewhere(stage, text, { by: 'user', coordinatorId: null, at: stage.now() });
        return autopilotOf(stage);
      });
    },
    getDeputyPrompt: () => stage.answer('getDeputyPrompt', () => promptOf(stage)),
    saveDeputyPrompt: ({ text, was }) => {
      stage.autopilotWrites.push({ prompt: text });
      return stage.answer('saveDeputyPrompt', () => {
        if (was !== promptOf(stage).text)
          throw apiError({ status: 409, code: 'deputy_prompt_changed', message: '系统提示词刚在别处改过' });
        if (!text.trim())
          throw apiError({ status: 400, code: 'invalid_deputy_prompt', message: '系统提示词不能是空的' });
        promptWrittenElsewhere(stage, text);
        return promptOf(stage);
      });
    },
  };
}

function promptOf(stage: Stage): DeputyPrompt {
  const own = { text: DEPUTY_PROMPT, builtin: DEPUTY_PROMPT, changedAt: null, outdated: false };
  return { ...own, fixed: [...DEPUTY_PROMPT_FIXED], ...stage.world.deputyPrompt };
}

/** Saved on another page of the user's. What was counted was judged with the one before. */
export function promptWrittenElsewhere(stage: Stage, text: string): void {
  stage.world.deputyPrompt = text === DEPUTY_PROMPT ? {} : { text, changedAt: stage.now() };
  delete stage.world.deputyAccuracy;
  stage.push({ type: 'autopilot.updated' });
}

/** The next whole hours from now on, as the clock of a story's day: `at(-2)` began two hours ago. */
export const hourFromNow = (hours: number): string => clockOf((new Date().getHours() + hours + 24) * 60);
