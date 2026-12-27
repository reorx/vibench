import type { AgentId, AgentEntry, AgentModel, ProtocolError } from './api/types.ts';
import { deviceErrorWords, isPrivacyCode } from './device-error.ts';
import { AGENT_NAMES, accountText } from './devices.ts';
import { changedWhen } from './prompts.ts';
import { byProvider } from './pi-models.ts';
import { ANSWERED, GUIDE_AGENTS, LOGIN } from './setup-guide.ts';

// What the model page says of one agent on one device, and what a refresh of it found
// (kb/plans/2026-12-22-model-refresh/index.md, 「界面」). The page only draws it. Texts mark `code` as Markdown does.

/** The agents the page has a card for: the setup guide's, and Pi, which the guide does not mention. */
export const PAGE_AGENTS: readonly AgentId[] = [...GUIDE_AGENTS, 'pi'];

export type Tone = 'ok' | 'amber' | 'red' | 'gray';

export interface PageDevice {
  name: string;
  online: boolean;
  lastDisconnectedAt: string | null;
}

export interface CatalogRow {
  /** The provider and the ID: the same model stands in both of Claude's catalogs. */
  key: string;
  name: string;
  id: string;
  isDefault: boolean;
  /** 「low · medium · high」, null for a model without efforts. */
  efforts: string | null;
  defaultEffort: string;
}

export interface CatalogView {
  key: string;
  title: string;
  about: string;
  rows: CatalogRow[];
  /** The API's catalog is the subscription's: one line until it is opened. */
  same: boolean;
  /** One of several providers of Pi, each with many models: open, and it can be folded. */
  foldable: boolean;
  /** Why there is no catalog. */
  fault?: string;
}

export interface AgentCard {
  agent: AgentId;
  name: string;
  chip: { tone: Tone; words: string };
  when: string;
  /** What stands below is from before a check that did not succeed. */
  old: boolean;
  /** Beside the version, which lib/agent-versions.ts says. */
  facts: { label: string; value: string; quiet?: boolean }[];
  notice: { tone: 'amber' | 'red'; text: string } | null;
  /** Said where the catalog would be. */
  empty: string | null;
  catalogs: CatalogView[];
  /** Why it cannot be refreshed now. */
  blocked: string | null;
}

export type RefreshOutcome =
  | { kind: 'failed'; reason: string }
  | {
      kind: 'changed' | 'same' | 'read' | 'logged_out' | 'missing';
      title: string;
      /** Goes on after the title, in the same line. */
      tail?: string;
      text?: string;
      note?: string;
      /** The rows the refresh brought (CatalogRow.key). */
      added: string[];
    };

const REFRESH = '点「刷新模型目录」';

/** 「3 分钟前」 inside a sentence: 「 3 分钟前的结果」, 「刚才的结果」. */
function resultOf(checkedAt: string, now: Date): string {
  const when = changedWhen(checkedAt, now);
  if (when === '刚刚') return '刚才的结果';
  return `${/^\d/.test(when) ? ' ' : ''}${when}的结果`;
}

const own = (entries: readonly AgentEntry[] | undefined, provider: 'main' | 'api') =>
  entries?.find((entry) => (entry.provider === 'api') === (provider === 'api'));

/** Claude's subscription entry, another agent's only one. */
export const mainEntry = (entries: readonly AgentEntry[] | undefined) => own(entries, 'main');

const errorOf = (entry: AgentEntry | undefined) => entry?.error ?? entry?.inspection?.error;

/** What kept the check from answering. Not installed and not logged in are answers. */
export function checkFault(entry: AgentEntry | undefined): ProtocolError | undefined {
  const error = errorOf(entry);
  return error && !ANSWERED.includes(error.code) ? error : undefined;
}

/** Why a check gave nothing, without a full stop; what to do comes with it when macOS waits for the user. retry: after 再. */
export function faultWords(error: ProtocolError, agent: AgentId, device: string, retry = REFRESH): string {
  const words = deviceErrorWords(error, { device, agent, retry });
  if (words && isPrivacyCode(error.code)) return bare(`${words.title}。${words.hint ?? ''}`);
  return bare(words?.title ?? error.message);
}

/** It holds what a check found: not installed and logged out included, a check that broke off not. */
const hasResult = (entry: AgentEntry | undefined) =>
  !!entry?.inspection && (!entry.inspection.error || ANSWERED.includes(entry.inspection.error.code));

const bare = (text: string) => text.trim().replace(/[。.]+$/, '');

const installed = (entry: AgentEntry | undefined) =>
  !!entry?.inspection?.installed && errorOf(entry)?.code !== 'agent_not_found';

/** A check found that it is not there: a check that broke off does not say so. */
export const notInstalled = (entry: AgentEntry | undefined) => hasResult(entry) && !installed(entry);

const loggedIn = (entry: AgentEntry | undefined) =>
  installed(entry) && !!entry?.inspection?.authenticated && errorOf(entry)?.code !== 'agent_not_authenticated';

/** The models an entry stands for. A logged out agent may still list some, which it cannot run. */
const modelsOf = (entry: AgentEntry | undefined): AgentModel[] => (loggedIn(entry) ? entry!.inspection!.models : []);

/** The offline line under the tabs. */
export function offlineWords(device: PageDevice, checked: boolean, now: Date): string {
  const since = device.lastDisconnectedAt ? `${changedWhen(device.lastDisconnectedAt, now)}离线` : '离线';
  const held = checked ? '下面是它最后一次检查的结果' : '还没有检查过它上面的 Agent';
  return `${device.name} ${since}，${held}。连上以后才能刷新、检查新版本。`;
}

export function agentCard({
  agent,
  entries,
  device,
  keyPreview,
  now,
  checking = false,
  failed = false,
  updating = false,
  unread,
}: {
  agent: AgentId;
  /** The agent's entries, Claude's subscription and API ones; undefined until they are read. */
  entries: readonly AgentEntry[] | undefined;
  device: PageDevice;
  /** The account's saved API key, shortened; null without one, and the API's catalog is not shown. */
  keyPreview: string | null;
  now: Date;
  checking?: boolean;
  /** A refresh has just failed and says so itself. */
  failed?: boolean;
  /** Its command line is being updated, which refreshes it at the end. */
  updating?: boolean;
  /** Why the entries could not be read. */
  unread?: string;
}): AgentCard {
  const name = AGENT_NAMES[agent] ?? agent;
  const main = own(entries, 'main');
  const inspection = main?.inspection ?? null;
  const fault = checkFault(main);
  const halted = fault?.code === 'claude_halted';
  // The push says a device left before the directory is read again.
  const offline = !device.online || fault?.code === 'dispatcher_offline';
  const broken = unread !== undefined || (!!fault && !halted && !offline);
  // The check ran but could not tell anything: what it answered is no result to fall back on.
  const answered = hasResult(main);
  const card: AgentCard = {
    agent,
    name,
    chip: chipOf({ main, halted, broken, answered, checking }),
    when: whenOf(main, answered, checking, now),
    old: answered && !checking && (offline || !!fault),
    facts: [],
    notice: null,
    empty: null,
    catalogs: [],
    blocked: !device.online
      ? `${device.name} 离线，连上以后才能刷新`
      : halted
        ? 'Claude 保护暂停期间不能刷新'
        : updating
          ? '更新完成后会自动刷新'
          : null,
  };
  const held = answered && main?.checkedAt ? `下面是${resultOf(main.checkedAt, now)}` : '';
  if (halted) {
    card.notice = {
      tone: 'amber',
      text: `Claude 保护暂停中：${device.name} 上有 \`~/.halt.claude\`。暂停期间不检查、不刷新，也不能更新${answered ? '；下面是暂停前的结果' : ''}。`,
    };
  } else if (broken && !failed) {
    const reason = unread ?? faultWords(fault!, agent, device.name);
    card.notice = {
      tone: 'red',
      text: held ? `刚才没有检查成功：${reason}。${held}。` : `没有检查成功：${reason}。`,
    };
  }
  if (inspection && (answered || inspection.installed)) {
    if (!installed(main)) {
      card.empty =
        agent === 'pi'
          ? '这台设备没有装 Pi。装好以后在终端运行 `pi`，输入 `/login` 登录一家供应商，再点刷新。'
          : `${device.name} 上没有找到 ${name} 的命令行 \`${agent}\`。装好并登录以后，${REFRESH}。没有安装，也就不能在这里更新。`;
      return card;
    }
    card.facts = [
      loggedIn(main)
        ? { label: '账号', value: accountText(inspection.account ?? null) }
        : { label: '账号', value: '没有登录', quiet: true },
      { label: 'Coordinator', value: main!.canRunCoordinator ? '能运行' : '不能运行' },
    ];
  }
  const api = agent === 'claude' && keyPreview !== null ? own(entries, 'api') : undefined;
  if (answered) card.empty = emptyWords(main!, agent, device.name, !!api);
  card.catalogs = catalogsOf(main, api, keyPreview, agent, device.name);
  return card;
}

function chipOf({
  main,
  halted,
  broken,
  answered,
  checking,
}: {
  main: AgentEntry | undefined;
  halted: boolean;
  broken: boolean;
  answered: boolean;
  checking: boolean;
}): AgentCard['chip'] {
  if (halted) return { tone: 'amber', words: '已暂停' };
  if (!answered) {
    if (broken) return { tone: 'red', words: '检查失败' };
    return { tone: 'gray', words: checking ? '正在检查' : '还没检查过' };
  }
  if (!installed(main)) return { tone: 'gray', words: '没安装' };
  return loggedIn(main) ? { tone: 'ok', words: '已登录' } : { tone: 'amber', words: '没登录' };
}

function whenOf(main: AgentEntry | undefined, answered: boolean, checking: boolean, now: Date): string {
  const at = answered ? main?.checkedAt : null;
  if (checking) return at ? `正在检查 · 下面是${resultOf(at, now)}` : '正在检查';
  return at ? `上次检查：${changedWhen(at, now)}` : '还没检查成功过';
}

function emptyWords(main: AgentEntry, agent: AgentId, device: string, api: boolean): string | null {
  if (!loggedIn(main)) {
    if (agent === 'pi') return 'Pi 还没有登录任何供应商。在设备的终端运行 `pi`，输入 `/login` 登录，再点刷新。';
    const what = api ? '订阅没有登录，读不到订阅的模型目录' : '没有登录，读不到模型目录';
    return `${what}。在 ${device} 的终端运行 \`${LOGIN[agent as keyof typeof LOGIN] ?? agent}\`，然后${REFRESH}。`;
  }
  if (main.inspection!.models.length > 0) return null;
  // Kept over a restart of the Server: the version and the account, not the catalog.
  return main.stale || errorOf(main)
    ? '这里没有存下模型目录：Vibench 重启以后还没有检查成功过。'
    : `${AGENT_NAMES[agent] ?? agent} 没有报出任何模型。`;
}

function catalogsOf(
  main: AgentEntry | undefined,
  api: AgentEntry | undefined,
  keyPreview: string | null,
  agent: AgentId,
  device: string,
): CatalogView[] {
  const views: CatalogView[] = [];
  const models = modelsOf(main);
  if (agent === 'pi') return providerCatalogs(models);
  const account = main?.inspection?.account;
  if (models.length > 0) {
    views.push({
      key: 'main',
      title: api ? 'Claude 订阅' : '模型目录',
      about: [api && account ? accountText(account) : '', `${models.length} 个模型`].filter(Boolean).join(' · '),
      rows: rowsOf('main', models),
      same: false,
      foldable: false,
    });
  }
  if (!api) return views;
  const key = `Key ${keyPreview}`;
  const listed = modelsOf(api);
  const fault = checkFault(api);
  // The device being offline or paused is said once, above.
  const broken = fault && !['claude_halted', 'dispatcher_offline'].includes(fault.code) ? fault : undefined;
  const same = models.length > 0 && listed.length > 0 && sameModels(models, listed);
  if (listed.length === 0 && !broken) return views;
  views.push({
    key: 'api',
    title: 'Claude API',
    about: [key, same ? '和订阅的模型目录相同' : listed.length > 0 ? `${listed.length} 个模型` : '']
      .filter(Boolean)
      .join(' · '),
    rows: rowsOf('api', listed),
    same,
    foldable: false,
    ...(broken ? { fault: `没有检查成功：${faultWords(broken, agent, device)}。` } : {}),
  });
  return views;
}

/** Pi's models by the provider they come from, whose ID is what the user writes in the config file. */
function providerCatalogs(models: readonly AgentModel[]): CatalogView[] {
  const groups = byProvider(models);
  return groups.map(([provider, held]) => ({
    key: `main/${provider}`,
    title: provider,
    about: `${held.length} 个模型`,
    rows: rowsOf('main', held),
    same: false,
    foldable: groups.length > 1,
  }));
}

const rowsOf = (provider: 'main' | 'api', models: readonly AgentModel[]): CatalogRow[] =>
  models.map((model) => ({
    key: `${provider}/${model.id}`,
    name: model.displayName,
    id: model.id,
    isDefault: model.isDefault,
    efforts: model.efforts.length > 0 ? model.efforts.join(' · ') : null,
    defaultEffort: (model.efforts.length > 0 && model.defaultEffort) || '—',
  }));

const effortsOf = (model: AgentModel) => [model.defaultEffort ?? '', ...model.efforts].join(' ');

/** The same models with the same names, efforts and defaults, whatever their order. */
export function sameModels(a: readonly AgentModel[], b: readonly AgentModel[]): boolean {
  const words = (models: readonly AgentModel[]) =>
    models
      .map((model) => [model.id, model.displayName, model.isDefault, effortsOf(model)].join('\n'))
      .sort()
      .join('\n\n');
  return a.length === b.length && words(a) === words(b);
}

/**
 * What a refresh found, against what the page held when it was asked for. null when the card says it
 * itself: the device's protection paused Claude meanwhile.
 */
export function refreshOutcome({
  agent,
  before,
  after,
  device,
  keyPreview,
}: {
  agent: AgentId;
  before: readonly AgentEntry[] | undefined;
  after: readonly AgentEntry[];
  device: string;
  keyPreview: string | null;
}): RefreshOutcome | null {
  const main = own(after, 'main');
  const fault = checkFault(main);
  if (fault?.code === 'claude_halted') return null;
  if (fault) return { kind: 'failed', reason: faultWords(fault, agent, device) };
  const providers = (['main', 'api'] as const).filter((provider) => provider === 'main' || keyPreview !== null);
  const pairs = providers.flatMap((provider) => {
    const now = own(after, provider);
    if (checkFault(now) || modelsOf(now).length === 0) return [];
    return [{ provider, was: modelsOf(own(before, provider)), now: modelsOf(now) }];
  });
  if (pairs.length === 0) {
    if (!installed(main)) return { kind: 'missing', title: '刚刚刷新 · 没有安装', added: [] };
    if (!loggedIn(main)) return { kind: 'logged_out', title: '刚刚刷新 · 没有登录', added: [] };
    return { kind: 'same', title: '刚刚刷新 · 没有读到模型', added: [] };
  }
  // Without a catalog from before there is nothing to compare with, and nothing in it is new.
  const known = pairs.filter(({ was }) => was.length > 0);
  if (known.length === 0) return { kind: 'read', title: '刚刚刷新 · 读到了模型目录', added: [] };
  // Two providers of Pi have models of one name.
  return compared(known, agent === 'pi' ? ({ id }) => id : ({ displayName }) => displayName);
}

/** How many models a line names before it only counts them: one more provider of Pi brings hundreds. */
const NAMED = 8;
const list = (names: ReadonlySet<string>) =>
  [...names].slice(0, NAMED).join('、') + (names.size > NAMED ? ` 等 ${names.size} 个` : '');

function compared(
  pairs: { provider: 'main' | 'api'; was: AgentModel[]; now: AgentModel[] }[],
  nameOf: (model: AgentModel) => string,
): Exclude<RefreshOutcome, { kind: 'failed' }> {
  const added: string[] = [];
  const names = { added: new Set<string>(), gone: new Set<string>(), efforts: new Set<string>() };
  let differs = false;
  for (const { provider, was, now } of pairs) {
    differs ||= !sameModels(was, now);
    const held = new Map(was.map((model) => [model.id, model]));
    for (const model of now) {
      const old = held.get(model.id);
      held.delete(model.id);
      if (!old) {
        added.push(`${provider}/${model.id}`);
        names.added.add(nameOf(model));
      } else if (effortsOf(old) !== effortsOf(model)) names.efforts.add(nameOf(model));
    }
    for (const model of held.values()) names.gone.add(nameOf(model));
  }
  if (!differs) return { kind: 'same', title: '刚刚刷新 · 模型目录没有变化', added };
  const text = [
    names.added.size > 0 ? `新增 ${list(names.added)}。之后按别名开的会话会用新模型。` : '',
    names.gone.size > 0 ? `不在目录里了：${list(names.gone)}。` : '',
    names.efforts.size > 0 ? `${list(names.efforts)} 的 effort 变了。` : '',
  ].join('');
  return {
    kind: 'changed',
    title: '刚刚刷新 · 模型目录有变化',
    // A name or the default alone.
    text: text || '有模型的名字或默认模型变了。',
    ...(added.length > 0
      ? { note: '正在跑的会话不变。别名的指向变了的 Coordinator，Thread 里各记了一行。' }
      : {}),
    added,
  };
}

/** The second line of a refresh that failed: what is still below. */
export function stillBelow(entries: readonly AgentEntry[] | undefined, now: Date): string | null {
  const main = own(entries, 'main');
  return hasResult(main) && main!.checkedAt ? `下面还是${resultOf(main!.checkedAt, now)}。` : null;
}
