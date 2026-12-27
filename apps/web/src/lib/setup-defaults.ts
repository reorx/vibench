import type { AgentId, CoordinatorModelChoice, DeviceCoordinatorPreferenceResponse } from './api/types.ts';
import { problemWords } from './coordinator-models.ts';
import { AGENT_NAMES } from './devices.ts';
import { homePath } from './start-preference.ts';

// The third step of 设置向导: what the Coordinator and its Workers run on, read from the configuration of the
// device before there is a project (kb/plans/2026-12-17-onboarding/setup-guide.md「第 3 步」). The fallbacks are
// the Server's: nothing is worked out again here.

type AgentLogin = DeviceCoordinatorPreferenceResponse['agents'][number]['login'];

/** What the built-in roles do, for someone who has not met them. A role of the user's own says it in its file. */
const ROLES: Record<string, string> = {
  plan: '讨论需求、查原因、写技术方案',
  design: '做视觉设计和原型',
  advisor: '给 Coordinator 出主意，只看不改',
  develop: '写代码',
  'ui-develop': '写界面',
  'core-develop': '难的改动和重构',
  review: '结果拿不准时，再审一遍代码',
  verify: '做完以后验证',
  chore: '杂活，比如发布、清理磁盘',
};
export const BUILT_IN_ROLES = Object.keys(ROLES);
const LEAD = { work: '和你对话，安排并跟进工作', role: 'Coordinator' };
const REST = { work: '没有分工的 Worker', role: 'Worker' };

export interface DefaultsRow {
  work: string;
  role: string;
  /** undefined while it is looked up; null when there is none to use. */
  choice: CoordinatorModelChoice | null | undefined;
}

/** The table, the Coordinator first. Without a model for it the other roles have none either, so it stands alone. */
export function defaultsRows(read: DeviceCoordinatorPreferenceResponse | undefined): DefaultsRow[] {
  if (!read)
    return [
      { ...LEAD, choice: undefined },
      ...Object.entries(ROLES).map(([role, work]) => ({ role, work, choice: undefined })),
      { ...REST, choice: undefined },
    ];
  const { models, preference } = read;
  if (!models) return [{ ...LEAD, choice: null }];
  return [
    { ...LEAD, choice: models.coordinator },
    ...models.roles.map(({ name, choice }) => ({
      role: name,
      work: ROLES[name] ?? (preference.roles.find((role) => role.name === name)?.description || name),
      choice,
    })),
    { ...REST, choice: models.worker },
  ];
}

export type DefaultsFile =
  /** None yet: 就用这些 makes it. */
  | { kind: 'new'; path: string }
  | { kind: 'kept'; path: string }
  /** Wrong somewhere, so the built-in configuration stands in. */
  | { kind: 'broken'; path: string; problems: string }
  /** There, and cannot be read: not the same as none. */
  | { kind: 'unreadable'; path: string; problems: string }
  /** Nothing it names for the Coordinator can be used here. */
  | { kind: 'no_model'; path: string; problems: string[]; login: boolean };

export interface DefaultsView {
  lede: string;
  file: DefaultsFile | null;
  /** An agent has not answered: the table is without it, and can be asked for again. */
  recheck: boolean;
  foot: { why: string; ready: boolean };
}

const LATER = '之后可以让 Coordinator 随时调整。';
const named = (agents: readonly AgentId[]) => joined(agents.map((agent) => AGENT_NAMES[agent] ?? agent));
/** Claude Code 和 Codex; Claude Code、Codex 和 Antigravity. */
const joined = (names: readonly string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join('、')} 和 ${names.at(-1)}` : (names[0] ?? '');

export function defaultsView(read: DeviceCoordinatorPreferenceResponse | undefined): DefaultsView {
  if (!read)
    return {
      lede: '正在查每个角色能用哪个模型，第一次可能要二十几秒。',
      file: null,
      recheck: false,
      foot: { why: '查完就能继续。', ready: false },
    };
  const { preference, agents, models } = read;
  const held = preference.files.find(({ scope }) => scope === 'global')!;
  const path = homePath(held.path, preference.files);
  const by = (login: AgentLogin) => agents.filter((agent) => agent.login === login).map(({ agent }) => agent);
  const ready = by('ready');
  const silent = by('unknown');
  if (held.state === 'unreadable')
    return {
      lede: `下面是内置的配置，不是你文件里的。${LATER}`,
      file: { kind: 'unreadable', path, problems: held.problems.join('；') },
      recheck: false,
      foot: { why: '读不了你已有的配置文件，这一步还没完成', ready: false },
    };
  if (!models)
    return {
      lede:
        held.state === 'ok'
          ? '这是你自己的配置。先给 Coordinator 一个能用的模型，才排得出其他角色用什么。'
          : '先给 Coordinator 一个能用的模型，才排得出其他角色用什么。',
      file: {
        kind: 'no_model',
        path,
        problems: candidateWords(read),
        login: !preference.router.models.some(({ problem }) => problem === 'catalog_unknown'),
      },
      recheck: false,
      foot: { why: 'Coordinator 有了能用的模型才能继续。', ready: false },
    };
  const missed = silent.length ? `${named(silent)} 还没有答复，下面先按 ${named(ready)} 排。它能用的话，有几行会换成它的模型。` : null;
  const arranged =
    missed ??
    (ready.length === 1
      ? `现在只登录了 ${named(ready)}，所以都用它的模型。以后再登录别的 Agent，会自动按配置里的先后选用。`
      : `按你登录的 ${named(ready)} 排好了。看一眼，觉得行就用。`);
  const view = { recheck: silent.length > 0 };
  if (held.state === 'ok')
    return {
      ...view,
      lede: (missed ?? '这是你自己的配置，在这台 Mac 上会这样用。') + LATER,
      file: { kind: 'kept', path },
      foot: { why: '用你已有的配置，不改文件', ready: true },
    };
  if (held.state === 'invalid')
    return {
      ...view,
      lede: arranged + LATER,
      file: { kind: 'broken', path, problems: held.problems.join('；') },
      foot: { why: '先用内置配置，不改你的文件', ready: true },
    };
  return { ...view, lede: arranged + LATER, file: { kind: 'new', path }, foot: { why: `会新建 ${path}`, ready: true } };
}

const LOGIN_WORDS: Record<AgentLogin, string> = {
  ready: '已登录',
  not_installed: '没装',
  not_logged_in: '没登录',
  unknown: '没有答复',
};

/**
 * Why none of the models written for the Coordinator can be used, a sentence each, and who is not logged in.
 * A model written without its agent is not guessed at: the Server does not say whose it would be.
 */
function candidateWords({ preference, agents }: DeviceCoordinatorPreferenceResponse): string[] {
  const own = preference.files.some(({ scope, state }) => scope === 'global' && state === 'ok');
  const { models } = preference.router;
  if (!models.length) return [`${own ? '你的文件' : '内置配置'}没有给 Coordinator 写模型。`];
  const ready = agents.filter(({ login }) => login === 'ready').map(({ agent }) => agent);
  const silent = agents.filter(({ login }) => login === 'unknown').map(({ agent }) => agent);
  const loginOf = (agent: string) => agents.find((held) => held.agent === agent)?.login;
  const why = (problem: (typeof models)[number]['problem'], text: string) => {
    // Pi is in no list here: nothing of the setup asks for it.
    if (/^pi\//i.test(text)) return problem === 'catalog_unknown' ? '没问到 Pi' : problemWords(problem!, text);
    if (problem === 'unknown_model') return ready.length ? `已登录的 ${named(ready)} 里没有它` : '没有一家登录了，用不了它';
    if (problem === 'catalog_unknown') return silent.length ? `没问到 ${named(silent)}` : problemWords(problem, text);
    if (problem === 'agent_unavailable') {
      const agent = text.split('/')[0]!;
      const login = loginOf(agent);
      return login && login !== 'ready' ? `${AGENT_NAMES[agent] ?? agent} ${LOGIN_WORDS[login]}` : problemWords(problem, text);
    }
    return (problem && problemWords(problem, text)) || '现在用不了';
  };
  const lines = models.map(({ text, problem }) => `${text}：${why(problem, text)}。`);
  const away = agents.filter(({ login }) => login !== 'ready');
  const standing = away.map(({ agent, login }) => `${AGENT_NAMES[agent] ?? agent} ${LOGIN_WORDS[login]}`).join('，');
  return [
    `${own ? '你的文件' : '内置配置'}给 Coordinator 写了 ${models.length} 个模型，现在都用不了。`,
    ...lines,
    ...(standing ? [`${standing}。`] : []),
  ];
}
