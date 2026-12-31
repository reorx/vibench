import type { AgentPreset, AgentPresetState } from './api/types.ts';
import type { AgentEntry, AgentModel, AgentSelection } from './api/types.ts';
import { beingChecked } from './agent-directory.ts';
import { agentLabel, modelInWords } from './labels.ts';
import { directoryEntry, providerLabel, providerOf } from './claude-provider.ts';

// The shared agent picker (follow-up PRD「共用的 Agent 选择组件」, redrawn by
// kb/plans/2026-11-12-model-picker-redesign/index.md, its cards made small by
// kb/plans/2026-11-17-picker-cards-compact/index.md): a row of the presets used last, the list of them
// all, and a dialog for the full choice. Which preset a choice is, what a card says and how wide it
// is, which cards the row draws, and how a choice reads on them. A choice with no effort runs with
// the model's default, so it is the preset that names that default: the device's directory tells
// which one it is.

/**
 * What execution runs on, and a new issue's initial session, when nobody chose (the server's BUILT_IN_EXECUTION):
 * the newest Opus. Kept as it is, a name without a version, wherever it is saved: the server makes it a model as a
 * session opens (kb/plans/2026-12-23-issue-default-model/index.md).
 */
export const BUILT_IN_EXECUTION = {
  agent: 'claude',
  model: 'opus',
  effort: 'xhigh',
} as const satisfies AgentSelection;

/** Claude's names without a version, as they read. */
const LATEST_NAMES: Record<string, string> = { opus: '最新的 Opus', sonnet: '最新的 Sonnet' };

/** How a name without a version reads (最新的 Opus), where the version it is now is not known; none for any other model. */
export function latestName({ agent, model }: { agent: string; model: string }): string | undefined {
  return agent === 'claude' && Object.hasOwn(LATEST_NAMES, model) ? LATEST_NAMES[model] : undefined;
}

/** The model a selection names in the device's directory, when the device has it; opus, the one the server says it is now. */
export function modelOf(entries: AgentEntry[] | undefined, selection: AgentSelection): AgentModel | undefined {
  const entry = directoryEntry(entries, selection);
  const find = (id: string | undefined) => entry?.inspection?.models.find((model) => model.id === id);
  return find(selection.model) ?? find(entry?.latest?.[selection.model]);
}

/**
 * What a selection runs on the device now, as the server opens a session with it: the model its name stands for
 * (`modelOf`), and for the built-in default an effort that model has (`newIssueEffort`). As it is, when it names a
 * version or the directory does not say.
 */
export function currentSelection(entries: AgentEntry[] | undefined, selection: AgentSelection): AgentSelection {
  const model = modelOf(entries, selection);
  if (!model || model.id === selection.model) return selection;
  const builtIn = selection.model === BUILT_IN_EXECUTION.model && selection.effort === BUILT_IN_EXECUTION.effort;
  return { ...selection, model: model.id, ...(builtIn && { effort: newIssueEffort(model.efforts) }) };
}

/** `currentSelection`, with no effort read as the model's default; still none when the directory does not say. */
export function resolvedSelection(entries: AgentEntry[] | undefined, selection: AgentSelection): AgentSelection {
  const current = currentSelection(entries, selection);
  return { ...current, effort: current.effort ?? modelOf(entries, current)?.defaultEffort ?? null };
}

/** The preset a choice is, compared with its effort resolved; none when it is no preset's. */
export function presetOf(
  presets: AgentPreset[],
  selection: AgentSelection | null,
  entries: AgentEntry[] | undefined,
): AgentPreset | undefined {
  if (!selection) return undefined;
  const resolved = resolvedSelection(entries, selection);
  return presets.find((preset) => sameSelection(preset, resolved));
}

/**
 * An agent's configuration wherever it is written out, as the mockups write it: the agent's name, the
 * model's id (最新的 Opus for a name without a version) and the effort (Claude 订阅 · claude-opus-5-5 · high),
 * 默认 for an effort nobody names. The select here and the prompts list both say it so. `providerLocked`,
 * here and below: the Provider is not chosen where this is shown, so it is left out (Claude Code ·
 * claude-opus-5-5 · high).
 */
export function agentLine(
  agent: string,
  model: string,
  effort: string | null | undefined,
  provider?: string | null,
  providerLocked = false,
): string {
  const name = agent === 'claude' && !providerLocked ? providerLabel(provider ?? 'subscription') : agentLabel(agent);
  return `${name} · ${latestName({ agent, model }) ?? model} · ${effort ?? '默认'}`;
}

/** A choice in full, for a card's tooltip and screen readers: agentLine of what it runs on now. */
export function selectionText(
  selection: AgentSelection,
  entries: AgentEntry[] | undefined,
  providerLocked = false,
): string {
  const resolved = resolvedSelection(entries, selection);
  return agentLine(resolved.agent, resolved.model, resolved.effort, resolved.provider, providerLocked);
}

/** A preset in full, for its card's tooltip and screen readers, and the list's. */
export function presetText(preset: AgentPreset, providerLocked = false): string {
  return agentLine(preset.agent, preset.model, preset.effort, preset.provider, providerLocked);
}

/** A choice on a card: a preset (with the name it was saved with) or one that is no preset's. */
type Shown = AgentSelection & { modelName?: string };

/**
 * The model's name on a card and in 当前：: a preset's the name it was saved with (Opus 5.5), any
 * other choice's the device's directory's; when neither has one 最新的 Opus for a name without a version,
 * and the model's id for the rest.
 */
export function modelLabel(selection: Shown, entries: AgentEntry[] | undefined): string {
  return (
    selection.modelName || modelOf(entries, selection)?.displayName || latestName(selection) || selection.model
  );
}

/** The model where words are all there is: `modelLabel`, with Pi named before it (`modelInWords`). */
export const plainModel = (selection: Shown, entries: AgentEntry[] | undefined): string =>
  modelInWords(selection.agent, modelLabel(selection, entries));

/**
 * The effort a card writes: a preset's as saved, any other choice's resolved to the model's
 * default; null (默认, no gauge) when nobody names one.
 */
function shownEffort(selection: Shown, entries: AgentEntry[] | undefined): string | null {
  return (selection.modelName === undefined ? resolvedSelection(entries, selection).effort : selection.effort) ?? null;
}

/** The Provider for Claude, the model's name (Pi's with Pi before it) and the effort, as shown on the cards. */
export function shortText(selection: Shown, entries: AgentEntry[] | undefined, providerLocked = false): string {
  const provider =
    selection.agent === 'claude' && !providerLocked ? `${providerLabel(selection.provider ?? 'subscription')} · ` : '';
  return `${provider}${plainModel(selection, entries)} · ${shownEffort(selection, entries) ?? '默认'}`;
}

/**
 * The line under the row while it follows: what that is now, when it is known (当前：Claude 订阅 · Opus 5.5 · xhigh).
 * The follow card itself only says what it follows.
 */
export function currentText(
  follow: { label: string; current: AgentSelection | null },
  entries: AgentEntry[] | undefined,
  providerLocked = false,
): string | undefined {
  return follow.current ? `当前：${shortText(follow.current, entries, providerLocked)}` : undefined;
}

/**
 * The small line of the follow card, under 跟随: whom it follows. The callers' labels say it whole
 * (跟随提示词页, 与执行相同, 跟随最新的 Opus), so a leading 跟随 is dropped.
 */
export function followNote(label: string): string {
  return label.replace(/^跟随/, '');
}

/** The efforts the gauge knows, lowest first. */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'];

/** How many of the gauge's five bars an effort lights: low 1 … max 5; 0, no gauge, for none or one it does not know. */
export function effortLevel(effort: string | null | undefined): number {
  return effort ? EFFORT_LEVELS.indexOf(effort) + 1 : 0;
}

/**
 * Whether the device's directory says it has no such model (设备没有): the agent missing from it, or
 * its models without this one. Not knowing (the directory not read yet, the agent's check failed
 * with nothing kept, an older list being checked again) is not saying so.
 */
export function missingModel(entries: AgentEntry[] | undefined, selection: AgentSelection): boolean {
  if (!entries) return false;
  const entry = directoryEntry(entries, selection);
  if (!entry) return true;
  return Boolean(entry.inspection) && !beingChecked(entry) && !modelOf(entries, selection);
}

/**
 * The order the picker shows the presets in, fixed when it first reads them (`previous` undefined):
 * a later read keeps it and adds the presets new since at the end. A preset removed keeps its place
 * here, so one restored comes back where it was; `inOrder` leaves out those not listed now.
 */
export function stableOrder(previous: readonly string[] | undefined, ids: readonly string[]): string[] {
  if (!previous) return [...ids];
  const known = new Set(previous);
  const added = ids.filter((id) => !known.has(id));
  return added.length ? [...previous, ...added] : (previous as string[]);
}

/** The presets listed now, in the picker's order (`stableOrder`). */
export function inOrder(order: readonly string[], presets: AgentPreset[]): AgentPreset[] {
  const byId = new Map(presets.map((preset) => [preset.id, preset]));
  return order.flatMap((id) => byId.get(id) ?? []);
}

/** A picker narrower than this is narrow (a phone, a narrow sheet): smaller names, padding and 更多. */
const NARROW_ROW = 480;
/** The gap between the cards, and before 更多 (`gap-1.5`). */
export const ROW_GAP = 6;

/** Whether a picker this wide is narrow. */
export function narrowRow(width: number): boolean {
  return width < NARROW_ROW;
}

/** The width of 更多 on a picker this wide. */
export function moreWidth(width: number): number {
  return narrowRow(width) ? 44 : 52;
}

/** The width the row leaves its cards: all of it, less 更多 and the gap before it when there are presets (`more`). */
export function rowRoom(width: number, more: boolean): number {
  return more ? width - moreWidth(width) - ROW_GAP : width;
}

/** A phone's row: two columns of two. */
const PHONE_CARDS = 4;

/**
 * The room the row has and how wide each card is in it, as `rowCards` takes them. Anywhere but a
 * phone one line of cards each as wide as it says (`widthOf`, `cardWidth`), 更多 at its end
 * (`rowRoom`). On a phone (narrower than 640px, whatever the picker's own width) two columns of two
 * (issue 80's design A), whatever the names: four places, every card counted alike, the cards as
 * wide as their column, and 更多 a bar under them.
 */
export function rowFit(
  width: number,
  more: boolean,
  phone: boolean,
  widthOf: (card: RowCard) => number,
): { room: number; widthOf: (card: RowCard) => number } {
  if (phone) return { room: PHONE_CARDS + (PHONE_CARDS - 1) * ROW_GAP, widthOf: () => 1 };
  return { room: rowRoom(width, more), widthOf };
}

/** The right of a phone's 更多 bar (全部 preset N …): how many the row leaves out, 展开 when none, 收起 while open. */
export function moreBarNote(open: boolean, hidden: number): string {
  if (open) return '收起';
  return hidden ? `还有 ${hidden} 个` : '展开';
}

/** A card of the row: what it follows, a preset, or a choice that is no preset's (自定义). */
export type RowCard = { chosen: boolean } & (
  | { kind: 'follow' }
  | { kind: 'preset'; preset: AgentPreset }
  | { kind: 'custom'; selection: AgentSelection }
);

/** What a card says: AgentPicker's Card draws it and cardWidth measures it, so the two never differ. */
export interface CardFace {
  /** Whose mark leads the name; none on the follow card. */
  agent?: string;
  /** The model's name (`modelLabel`), or 跟随. */
  name: string;
  /** The small line: the effort (默认 when nobody names one), or whom the follow card follows. */
  second: string;
  /** The effort the gauge lights before the small line; null when it draws none. */
  gauge: string | null;
  /** The tags after the small line: 自定义 (once the presets are read), 设备没有. */
  notes: string[];
  /** The device lacks the model: the card dashed, its name faded. */
  missing: boolean;
  /** The choice in full, for the tooltip and screen readers (Codex · gpt-6.1-sol · high). */
  full: string;
}

/**
 * What a card of the row says. A preset says the name it was saved with and its effort as saved, a
 * choice that is no preset's the directory's name and its effort resolved; the follow card says 跟随
 * and whom (`followNote`), with no mark: it follows someone, not a model.
 */
export function cardFace(
  card: RowCard,
  {
    entries,
    followLabel,
    known,
    providerLocked = false,
  }: { entries: AgentEntry[] | undefined; followLabel: string; known: boolean; providerLocked?: boolean },
): CardFace {
  if (card.kind === 'follow')
    return { name: '跟随', second: followNote(followLabel), gauge: null, notes: [], missing: false, full: followLabel };
  const shown: Shown = card.kind === 'preset' ? card.preset : card.selection;
  const missing = missingModel(entries, shown);
  const effort = shownEffort(shown, entries);
  return {
    agent: shown.agent,
    name: modelLabel(shown, entries),
    second:
      shown.agent === 'claude' && shown.provider && !providerLocked
        ? `${providerLabel(shown.provider).replace(/^Claude /, '')} · ${effort ?? '默认'}`
        : (effort ?? '默认'),
    gauge: effortLevel(effort) ? effort : null,
    notes: [card.kind === 'custom' && known && '自定义', missing && '设备没有'].filter((note) => note !== false),
    missing,
    full:
      card.kind === 'preset'
        ? presetText(card.preset, providerLocked)
        : selectionText(card.selection, entries, providerLocked),
  };
}

/**
 * A card's measures, as AgentPicker's Card draws them in its classes: change one there and here
 * together. Pixels unless said; the name 12px (`text-xs`), 11px on a narrow picker.
 */
const CARD = {
  /** The name's size, and on a narrow picker. */
  name: 12,
  narrowName: 11,
  /** The small line's and its tags' size (`text-[0.6875rem]`). */
  small: 11,
  /** Padding either side (`px-2`, narrow `px-1.5`), and the border either side. */
  pad: 8,
  narrowPad: 6,
  border: 1,
  /** The space after the mark (its `mr-[0.3em]`), in em of the name. */
  markGap: 0.3,
  /** EffortGauge compact: five 3px bars, 1.5px apart. */
  gauge: 5 * 3 + 4 * 1.5,
  /** Between the gauge, the effort and each tag (`gap-x-1.5`). */
  gap: 6,
  /** A tag's padding (`px-1`, either side) and border, both sides together. */
  notePad: 4 * 2,
  noteBorder: 2,
  /** A name longer than this many characters wraps in a card this wide. */
  nameCap: 20,
};

/** A Latin character's advance in Overpass Mono, in em: 1232 of its 2000 units. */
const MONO_ADVANCE = 0.616;

/** East Asian wide characters: CJK and fullwidth forms, drawn by the system's Chinese face, 1em each. */
const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꥠ-꥿가-힣豈-﫿︰-﹏＀-｠￠-￦\u{20000}-\u{3fffd}]/u;

/** How wide a text is in the mono face at `px`: Latin characters 0.616em each, wide ones (Chinese) 1em. */
export function textWidth(text: string, px: number): number {
  let width = 0;
  for (const char of text) width += WIDE.test(char) ? px : px * MONO_ADVANCE;
  return width;
}

/** How wide the agent's mark is before a name, in em of the name (`ProviderLogo`); 0 for an agent with none. */
export function markWidth(agent: string): number {
  return ({ claude: 1, codex: 0.8615, agy: 0.8136, pi: 0.7563 } as Record<string, number | undefined>)[agent] ?? 0;
}

/**
 * How wide a card is in the mono face, whole pixels: its name line (the mark, the space after it, the
 * name, no wider than 20 characters) or its small line (the gauge, the effort or whom it follows,
 * the tags), whichever is wider, and the padding and the border. Its own width on the row, which the
 * row's room left over then widens.
 */
export function cardWidth(face: CardFace, narrow: boolean): number {
  const size = narrow ? CARD.narrowName : CARD.name;
  const mark = face.agent ? markWidth(face.agent) : 0;
  const name =
    (mark ? (mark + CARD.markGap) * size : 0) +
    Math.min(textWidth(face.name, size), CARD.nameCap * MONO_ADVANCE * size);
  const notes = face.notes.map((note) => CARD.gap + CARD.notePad + CARD.noteBorder + textWidth(note, CARD.small));
  const second =
    (face.gauge ? CARD.gauge + CARD.gap : 0) +
    textWidth(face.second, CARD.small) +
    notes.reduce((sum, note) => sum + note, 0);
  return Math.ceil(Math.max(name, second) + 2 * (narrow ? CARD.narrowPad : CARD.pad) + 2 * CARD.border);
}

/**
 * What holds the row's last place while the picker is shown: a preset, by its id, or a choice that
 * is no preset's (自定义). The picker keeps the one `rowCards` hands back and gives it to the next.
 */
export type RowPin = { kind: 'preset'; id: string } | { kind: 'custom'; selection: AgentSelection };

/** Whether two choices are the same, to the letter; Claude with no Provider named is on the subscription. */
export function sameSelection(a: AgentSelection, b: AgentSelection): boolean {
  return a.agent === b.agent && providerOf(a) === providerOf(b) && a.model === b.model && a.effort === b.effort;
}

/** The pin as the presets read now: a 自定义 one that a preset names (saved since, or just read) is that preset. */
function settledPin(pin: RowPin | undefined, presets: AgentPreset[], entries: AgentEntry[] | undefined) {
  const named = pin?.kind === 'custom' ? presetOf(presets, pin.selection, entries) : undefined;
  return named ? ({ kind: 'preset', id: named.id } as const) : pin;
}

/** The card a pin stands for: its preset while it is listed (none once removed), or the 自定义 card. */
function pinnedCard(
  pin: RowPin,
  presets: AgentPreset[],
  value: AgentSelection | null,
  chosen: AgentPreset | undefined,
): RowCard | undefined {
  if (pin.kind === 'custom')
    return {
      kind: 'custom',
      selection: pin.selection,
      chosen: Boolean(value && !chosen && sameSelection(value, pin.selection)),
    };
  const preset = presets.find((each) => each.id === pin.id);
  return preset && { kind: 'preset', preset, chosen: preset === chosen };
}

/** How wide these cards are side by side on the row, the gaps between them included. */
function spanOf(cards: RowCard[], widthOf: (card: RowCard) => number): number {
  return cards.reduce((sum, card, index) => sum + widthOf(card) + (index ? ROW_GAP : 0), 0);
}

/**
 * The cards of the row, how many presets it leaves to the list (更多 +N), and what holds its last
 * place (`pin`, handed back for the next draw). The follow card comes first when the row has one,
 * then the presets in the picker's order, from the left as many as fit in `room`, each as wide as
 * `widthOf` says (`cardWidth`); one that does not fit ends the row, though a narrower one after it
 * might. The pin takes the last place when it is not among them: after them when all of them fit, in
 * place of the last otherwise, and the ones before it give way, last first, while the row is too
 * wide; a pin narrower than what it took the place of brings in no more. Choosing a card on the row
 * changes none of this. What is chosen is always seen: when it is not on the row (the value the
 * picker opened with, one picked from the list or in the full choice, or the row grown narrower),
 * it becomes the pin, a preset further down or a choice that is no preset's (自定义), and keeps the
 * last place however the row is clicked after, until something else chosen is not on the row. A
 * preset removed gives its place back to the order, and takes it again on 撤销. The follow card stays
 * however narrow the row, since the list has no follow of its own: the row has at least one card,
 * two when it follows.
 */
export function rowCards({
  presets,
  value,
  follow,
  room,
  widthOf,
  entries,
  pin,
}: {
  /** The presets offered, in the picker's order. */
  presets: AgentPreset[];
  value: AgentSelection | null;
  follow: boolean;
  /** The width the row leaves its cards (`rowRoom`). */
  room: number;
  /** How wide a card is (`cardWidth` of its `cardFace`). */
  widthOf: (card: RowCard) => number;
  entries: AgentEntry[] | undefined;
  /** What held the last place on the draw before; none the first time. */
  pin?: RowPin;
}): { cards: RowCard[]; hidden: number; pin: RowPin | undefined } {
  const least = follow ? 2 : 1;
  const chosen = presetOf(presets, value, entries);
  const order: RowCard[] = [
    ...(follow ? [{ kind: 'follow' as const, chosen: value === null }] : []),
    ...presets.map((preset) => ({ kind: 'preset' as const, preset, chosen: preset === chosen })),
  ];
  let fit = 0;
  while (fit < order.length && spanOf(order.slice(0, fit + 1), widthOf) <= room) fit += 1;
  const natural = order.slice(0, Math.max(fit, least));
  const draw = (held: RowPin | undefined) => {
    const card = held && pinnedCard(held, presets, value, chosen);
    const there =
      card?.kind === 'preset' && natural.some((each) => each.kind === 'preset' && each.preset === card.preset);
    if (!card || there) return natural;
    const kept = natural.length === order.length ? natural : natural.slice(0, Math.max(natural.length, least) - 1);
    const cards = [...kept, card];
    while (cards.length > least && spanOf(cards, widthOf) > room) cards.splice(-2, 1);
    return cards;
  };
  let held = settledPin(pin, presets, entries);
  let cards = draw(held);
  if (value && !cards.some((card) => card.chosen)) {
    held = chosen ? { kind: 'preset', id: chosen.id } : { kind: 'custom', selection: value };
    cards = draw(held);
  }
  return { cards, hidden: presets.length - cards.filter((card) => card.kind === 'preset').length, pin: held };
}

/** The effort the built-in default runs at: xhigh, or the model's highest when it has no xhigh; none when it has none. */
export function newIssueEffort(efforts: string[]): string | null {
  return efforts.includes('xhigh') ? 'xhigh' : (efforts.at(-1) ?? null);
}

/** Whether a choice runs on the device: its agent signed in there, its model there, its effort one the model has. */
function runsOn(entries: AgentEntry[], selection: AgentSelection): boolean {
  const entry = directoryEntry(entries, selection);
  const inspection = entry?.inspection;
  const model = modelOf(entries, selection);
  if (!inspection?.installed || !inspection.authenticated) return false;
  // Not in an older list: kept until the check going on has said so.
  if (!model) return beingChecked(entry);
  const { effort } = currentSelection(entries, selection);
  if (effort) return model.efforts.includes(effort);
  return !model.efforts.length || Boolean(model.defaultEffort);
}

/** Whether the device said Claude is not signed in or not there; no answer is not that. */
function withoutClaude(entries: AgentEntry[]): boolean {
  const inspection = directoryEntry(entries, BUILT_IN_EXECUTION)?.inspection;
  return Boolean(inspection && !(inspection.installed && inspection.authenticated));
}

/** The preset of another agent than Pi that was used last; none when none ever was. */
function usedBeforePi(presets: AgentPreset[]): AgentPreset | undefined {
  const when = ({ usedAt }: AgentPreset) => (usedAt ? Date.parse(usedAt) : 0);
  return presets
    .filter((preset) => preset.agent !== 'pi' && preset.usedAt)
    .reduce<AgentPreset | undefined>((held, preset) => (held && when(held) >= when(preset) ? held : preset), undefined);
}

/**
 * A new issue's initial session before the user chooses: what the last new issue chose (`last`,
 * 上次新建 Issue 的选择), then the preset used last. An API choice stays selected even if it cannot
 * start on the device. Other choices must run there, otherwise use the account's default for
 * execution (`execute`, 提示词页) where Claude is not signed in and that one runs, and else follow
 * the newest Opus (BUILT_IN_EXECUTION). Until the directory is read either is taken to run. The last
 * choice that a preset is (`presetOf`: no effort read as the model's default) is that preset's,
 * effort and all, so that saving the issue marks it used: the server knows a preset only to the
 * letter. One that follows the newest Opus stays so, whichever preset that is now. Pi runs Coordinators
 * and their Workers only, never an issue: when the preset used last is Pi's, the one used last before it is taken.
 */
export function defaultExecution(
  presets: AgentPresetState | undefined,
  entries: AgentEntry[] | undefined,
  last?: AgentSelection | null,
  execute?: AgentSelection | null,
): AgentSelection {
  const latest = presets?.presets.find((preset) => preset.id === presets.lastUsedId);
  const recent = latest?.agent === 'pi' ? usedBeforePi(presets!.presets) : latest;
  const chosenFields = ({ agent, provider, model, effort }: AgentSelection) => ({
    agent,
    model,
    effort,
    ...(provider !== undefined && { provider }),
  });
  const used = recent && chosenFields(recent);
  const follows = last && sameSelection(last, BUILT_IN_EXECUTION);
  const named = !follows && presets && presetOf(presets.presets, last ?? null, entries);
  const lastChoice = named ? chosenFields(named) : last;
  for (const chosen of [lastChoice, used]) {
    if (chosen && (providerOf(chosen) === 'api' || !entries || runsOn(entries, chosen))) return chosen;
  }
  if (entries && execute && withoutClaude(entries) && runsOn(entries, execute)) return chosenFields(execute);
  return BUILT_IN_EXECUTION;
}
