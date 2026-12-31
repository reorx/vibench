import { useMutation } from '@tanstack/react-query';
import { cn } from 'cn';
import { ChevronDown } from 'lucide-react';
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { useAgentPresets } from '@/app/queries.ts';
import { api, sync } from '@/app/runtime.ts';
import { ApiFault, CautionBox } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import type { useAgentDirectory } from '@/features/session/AgentSelector.tsx';
import {
  type CardFace,
  cardFace,
  cardWidth,
  currentSelection,
  currentText,
  inOrder,
  modelOf,
  moreBarNote,
  moreWidth,
  narrowRow,
  presetOf,
  type RowCard,
  type RowPin,
  resolvedSelection,
  rowCards,
  rowFit,
  shortText,
  stableOrder,
} from '@/lib/agent-picker.ts';
import type { AgentPreset, AgentSelection } from '@/lib/api/types.ts';
import { providerOf, selectionRequest } from '@/lib/claude-provider.ts';
import { selectionIssue } from '@/lib/selection-problem.ts';
import { AgentPickerDialog } from './AgentPickerDialog.tsx';
import { EffortGauge } from './EffortGauge.tsx';
import { LINK_BUTTON, PresetList } from './PresetList.tsx';
import { ProviderLogo } from './ProviderLogo.tsx';
import { GeminiQuota, ProviderStatus, useProviderStatus } from './ProviderStatus.tsx';

/** The agents and models of the device the choice is for (useAgentDirectory, or useDeviceDirectory). */
export type AgentDirectory = ReturnType<typeof useAgentDirectory>;

export interface AgentPickerProps {
  directory: AgentDirectory;
  /** null: the row follows `follow` (with no `follow`, nothing is chosen yet). */
  value: AgentSelection | null;
  onChange: (value: AgentSelection | null) => void;
  /**
   * The first card, chosen by null: what it follows (跟随提示词页, 与执行相同, 跟随最新的 Opus), and what that is now,
   * said on a line under the row while it follows.
   */
  follow?: { label: string; current: AgentSelection | null };
  /** The agents offered, presets of the others left out (the side agent's model is Claude only). */
  agents?: AgentSelection['agent'][];
  planMode?: boolean;
  /** No effort is a choice of its own (the model's default), as for the side agent. */
  effortOptional?: boolean;
  /** The Provider is not chosen here: Claude presets on the subscription only, and no Provider written anywhere. */
  providerLocked?: boolean;
  /** Greyed out, and not checked: a row turned off, or a sheet while it sends. */
  disabled?: boolean;
  /** What the choice is for: the row's name and the dialog's title. */
  label: string;
  /** The label is for screen readers only: the row around the picker names it already (后续会话's rows). */
  labelHidden?: boolean;
  /** Beside the label, on its line: a word on the row or a link. */
  labelAside?: ReactNode;
}

/**
 * 共用的 Agent 选择组件 (kb/plans/2026-11-12-model-picker-redesign/index.md): one row of cards, the presets
 * used last first, then 更多 with how many it leaves out; 全部 N on the title line and 更多 open the
 * list of them all under the row, where a preset is picked or removed (with 撤销). On a phone
 * (narrower than 640px, issue 80's design A) the cards stand two by two, each name on one line, and
 * 更多 is a bar under them (全部 preset N · 还有 M 个), the only way to the list: no 全部 on the title
 * line, and the open list hangs from the bar, which is its title. The order is the
 * server's when the picker first reads the presets and stays while it is shown (`stableOrder`), and so
 * do the cards: choosing one on the row only chooses it. What is chosen is always on the row
 * (`rowCards`): the value it opened with or one picked from the list, a preset further down or a
 * choice that is no preset's (自定义, with 存为 preset under it), takes the last card's place and
 * keeps it until something else chosen is not on the row (`pin`). A row that follows has
 * the follow card first, and what that is now on a line under it. 细选 opens the full choice in a
 * dialog. The picker only chooses: whoever confirms records the preset used. Under it, why the choice
 * cannot run on this device, checked against what the row runs: what it follows, while it follows;
 * when the device's model directory is what is wrong, with 刷新模型目录 beside it, as the full
 * choice has.
 */
export function AgentPicker({
  directory,
  value,
  onChange,
  follow,
  agents = ['claude', 'codex', 'agy'],
  planMode = false,
  effortOptional = false,
  providerLocked = false,
  disabled = false,
  label,
  labelHidden = false,
  labelAside,
}: AgentPickerProps) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const presets = useAgentPresets();
  const status = useProviderStatus(directory.deviceId);
  const entries = directory.data;
  const [refining, setRefining] = useState(false);
  const [open, setOpen] = useState(false);
  /** The preset removed last, while it can be undone (until the next thing done here). */
  const [removed, setRemoved] = useState<AgentPreset | null>(null);
  /** Where focus goes once the row or the list has redrawn, the first of these there: a card, 更多, a 移除, 撤销. */
  const refocus = useRef<string[] | null>(null);
  /**
   * Counts what is done here. A removal or an undo carries the count it started at, and its answer
   * offers 撤销 and moves focus only while nothing else was done since (`settle` counts on).
   */
  const turn = useRef(0);

  const offered = presets.data?.presets.filter(
    (preset) => agents.includes(preset.agent) && !(providerLocked && providerOf(preset) === 'api'),
  );
  const order = useStableOrder(offered);
  const listed = offered ? inOrder(order, offered) : [];
  const width = useWidth(root);
  const more = listed.length > 0;
  const phone = !useMediaQuery(WIDE_SCREEN);
  /** Smaller type and padding on a narrow picker; not on a phone's cards, two by two and so twice as wide (issue 80). */
  const narrow = narrowRow(width) && !phone;
  /** What a card says, and how wide it is on this row: the row is filled by these widths, and drawn with them. */
  const faceOf = (card: RowCard) =>
    cardFace(card, { entries, followLabel: follow?.label ?? '', known: Boolean(presets.data), providerLocked });
  const widthOf = (card: RowCard) => cardWidth(faceOf(card), narrow);
  const reading = presets.isPending || (!entries && !directory.error);
  /** What holds the row's last place (`rowCards`). */
  const [pin, setPin] = useState<RowPin>();
  const row = rowCards({
    presets: listed,
    value,
    follow: Boolean(follow),
    ...rowFit(width, more, phone, widthOf),
    entries,
    pin,
  });
  // Kept from the first draw with the presets and the directory read: until then a new issue's value
  // is still being worked out (IssueForm's defaultExecution), and what it was on the way holds nothing.
  if (!reading && row.pin !== pin) setPin(row.pin);
  const chosen = presetOf(listed, value, entries);
  const runs = value ?? follow?.current ?? null;
  const canPick = (choice: AgentSelection) => providerOf(choice) !== 'api' || status.apiAvailable;
  const cardAvailable = (card: RowCard) =>
    card.kind === 'follow' || canPick(card.kind === 'preset' ? card.preset : card.selection);
  // A row turned off is not checked; following what is not known here (与执行相同 on the prompts page) has nothing to check.
  const problem =
    disabled || (value === null && follow && !follow.current)
      ? undefined
      : selectionIssue(entries, runs, { planMode, effortOptional, device: directory.device });
  const current = value === null && follow ? currentText(follow, entries, providerLocked) : undefined;
  const custom = presets.data && value && !chosen ? value : undefined;
  const customModel = custom && modelOf(entries, custom);

  const remove = useMutation({
    mutationFn: async ({ preset }: { preset: AgentPreset; next: string | undefined; at: number }) => {
      await api.deleteAgentPreset(preset.id);
      // Gone from the list once it is read again, every picker on the page with it.
      await sync.refreshAgentPresets();
    },
    onSuccess: (_, { preset, next, at }) => {
      if (at !== turn.current) return;
      setRemoved(preset);
      refocus.current = [...(next ? [`[data-remove="${CSS.escape(next)}"]`] : []), '[data-undo]'];
    },
  });
  const restore = useMutation({
    mutationFn: async ({ preset }: { preset: AgentPreset; at: number }) => {
      await api.restoreAgentPreset(preset.id);
      await sync.refreshAgentPresets();
    },
    onSuccess: (_, { preset, at }) => {
      if (at !== turn.current) return;
      setRemoved(null);
      refocus.current = [`[data-remove="${CSS.escape(preset.id)}"]`, ...BACK];
    },
  });
  const save = useMutation({
    mutationFn: async ({ selection, modelName }: { selection: AgentSelection; modelName: string }) => {
      await api.saveAgentPreset({ ...selectionRequest(resolvedSelection(entries, selection)), modelName });
      await sync.refreshAgentPresets();
    },
  });
  const busy = remove.isPending || restore.isPending || save.isPending;

  /**
   * Something else done here: what was removed can no longer be undone, and the failures said go. A
   * request on its way is not forgotten: it stays busy, and so locks 移除, 撤销 and 存为 preset, until
   * it answers; a failure is still said then, but no 撤销 is offered and focus stays where it is.
   */
  const settle = () => {
    turn.current += 1;
    setRemoved(null);
    for (const mutation of [remove, restore, save]) if (!mutation.isPending) mutation.reset();
  };
  /** `back`: folded from inside the list (its 收起), so focus goes back to 更多. */
  const toggle = (next: boolean, back = false) => {
    settle();
    setOpen(next);
    if (back) refocus.current = BACK;
  };
  const choose = (next: AgentSelection | null) => {
    settle();
    onChange(next);
  };

  useLayoutEffect(() => {
    if (!refocus.current || !root.current) return;
    focusFirst(root.current, refocus.current);
    refocus.current = null;
  });
  // Esc folds the list as its 收起 does. Caught before a sheet around the picker sees it (Radix
  // listens on the document, capturing), so that it folds the list and leaves the sheet open.
  const fold = useRef(() => {});
  fold.current = () => toggle(false, true);
  useEffect(() => {
    if (!open) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !root.current?.contains(event.target as Node)) return;
      event.preventDefault();
      fold.current();
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [open]);

  // ← → between the cards and 更多; Enter or space chooses, as the buttons do.
  const across = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ({ ArrowRight: 1, ArrowLeft: -1 } as Record<string, number>)[event.key];
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-card]:enabled, [data-more]:enabled')];
    const at = stops.indexOf(event.target as HTMLElement);
    if (!step || at < 0) return;
    event.preventDefault();
    stops[Math.min(stops.length - 1, Math.max(0, at + step))]?.focus();
  };

  /** 存为 preset for a value that is no preset's, when the device's directory names its model. */
  const saveCustom = custom && customModel && (
    <button
      type="button"
      className={LINK_BUTTON}
      disabled={disabled || busy || !canPick(custom)}
      onClick={() => {
        settle();
        save.mutate({ selection: custom, modelName: customModel.displayName });
      }}
    >
      {save.isPending ? '正在保存…' : '存为 preset'}
    </button>
  );
  const tabbable = row.cards.find((card) => card.chosen && cardAvailable(card)) ?? row.cards.find(cardAvailable);
  const pickCard = (card: RowCard) => {
    if (card.kind === 'follow') choose(null);
    else if (card.kind === 'preset') choose(selectionRequest(card.preset));
    // A 自定义 card stays on the row when something else is chosen: clicked, it is chosen again.
    else choose(card.selection);
  };

  /** 全部 preset, under the row; on a phone hanging from its 更多 bar, which is its title. */
  const list = (
    <PresetList
      id={`${id}-list`}
      phone={phone}
      providerLocked={providerLocked}
      presets={listed}
      chosenId={chosen?.id}
      entries={entries}
      disabled={disabled}
      canPick={canPick}
      removing={remove.isPending ? remove.variables.preset.id : undefined}
      busy={busy}
      onPick={(preset) => {
        choose(selectionRequest(preset));
        setOpen(false);
        refocus.current = ['[data-card][aria-checked="true"]', ...BACK];
      }}
      onRemove={(preset, next) => {
        settle();
        // The row keeps its value and shows it as 自定义. A new issue's value is worked out from
        // the preset used last until the user chooses (IssueForm's defaultExecution), and removing
        // that preset would move it: so the value is handed back as chosen first.
        if (value && preset === chosen) onChange(value);
        remove.mutate({ preset, next, at: turn.current });
      }}
      onRefine={() => {
        settle();
        setRefining(true);
      }}
      onClose={() => toggle(false, true)}
    />
  );

  return (
    <div ref={root} data-agent-picker aria-busy={reading || undefined} className="min-w-0 space-y-2">
      <div className="flex min-h-8 min-w-0 items-center gap-2">
        <div className={labelHidden ? 'sr-only' : 'flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5'}>
          <span id={`${id}-label`} className="text-sm font-semibold">
            {label}
          </span>
          {labelAside}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-3.5">
          {(more || open) && !phone && (
            <button
              type="button"
              data-all
              className={LINK_BUTTON}
              aria-expanded={open}
              aria-controls={open ? `${id}-list` : undefined}
              disabled={disabled}
              onClick={() => toggle(!open)}
            >
              {open ? (
                '收起'
              ) : (
                <>
                  全部 <span className="font-mono text-xs font-normal text-muted-foreground">{listed.length}</span>
                </>
              )}
            </button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled}
            onClick={() => {
              settle();
              setRefining(true);
            }}
          >
            细选
          </Button>
        </div>
      </div>
      {(row.cards.length > 0 || more || (phone && open)) && (
        <div className={cn('min-w-0 gap-1.5', phone ? 'grid' : 'flex items-stretch')} onKeyDown={across}>
          <div
            role="radiogroup"
            aria-labelledby={`${id}-label`}
            aria-describedby={current ? `${id}-current` : undefined}
            className={cn('min-w-0 flex-1 gap-1.5', phone ? 'grid grid-cols-2' : 'flex')}
          >
            {row.cards.map((card) => (
              <Card
                key={card.kind === 'preset' ? card.preset.id : card.kind}
                card={card}
                face={faceOf(card)}
                width={widthOf(card)}
                narrow={narrow}
                phone={phone}
                tabbable={card === tabbable}
                disabled={disabled || !cardAvailable(card)}
                onPick={() => pickCard(card)}
              />
            ))}
          </div>
          {more && !phone && (
            <button
              type="button"
              data-more
              aria-expanded={open}
              aria-controls={open ? `${id}-list` : undefined}
              aria-label={row.hidden ? `更多，还有 ${row.hidden} 个 preset 没露出来` : '更多：全部 preset'}
              disabled={disabled}
              onClick={() => toggle(!open)}
              style={{ width: moreWidth(width) }}
              className={cn(
                'flex min-h-[42px] shrink-0 flex-col items-center justify-center gap-px rounded-lg border px-0.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-45',
                open ? 'pressed-in border-foreground' : 'border-dashed border-input enabled:hover:bg-secondary',
              )}
            >
              <span className="inline-flex items-center gap-0.5 text-xs leading-4 font-bold whitespace-nowrap">
                更多
                <ChevronDown className={cn('size-2.5', open && 'rotate-180')} aria-hidden />
              </span>
              {row.hidden > 0 && (
                <span className="font-mono text-[0.6875rem] leading-[14px] text-muted-foreground">+{row.hidden}</span>
              )}
            </button>
          )}
          {phone && (more || open) && (
            <div className="grid min-w-0">
              <button
                type="button"
                data-more
                aria-expanded={open}
                aria-controls={open ? `${id}-list` : undefined}
                disabled={disabled}
                onClick={() => toggle(!open)}
                className={cn(
                  'flex min-h-10 min-w-0 items-center justify-between gap-2 rounded-lg border px-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-45',
                  open
                    ? 'pressed-in rounded-b-none border-foreground'
                    : 'border-dashed border-input enabled:hover:bg-secondary',
                )}
              >
                <span id={`${id}-list-title`} className="text-sm font-bold">
                  全部 preset{' '}
                  <span className="font-mono text-xs font-normal text-muted-foreground">{listed.length}</span>
                </span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 text-[0.8125rem] font-semibold whitespace-nowrap',
                    open ? 'text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {moreBarNote(open, row.hidden)}
                  <ChevronDown className={cn('size-3', open && 'rotate-180')} aria-hidden />
                </span>
              </button>
              {open && list}
            </div>
          )}
        </div>
      )}
      {open && !phone && list}
      {removed && (
        <p
          role="status"
          className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem] text-muted-foreground"
        >
          <span>
            已移除 <b className="font-semibold text-foreground">{shortText(removed, entries, providerLocked)}</b>
          </span>
          <button
            type="button"
            data-undo
            className={LINK_BUTTON}
            disabled={disabled || busy}
            onClick={() => {
              turn.current += 1;
              restore.mutate({ preset: removed, at: turn.current });
            }}
          >
            {restore.isPending ? '正在撤销…' : '撤销'}
          </button>
        </p>
      )}
      {remove.error && (
        <ApiFault error={remove.error} title={`没有移除 ${shortText(remove.variables.preset, entries, providerLocked)}`} />
      )}
      {restore.error && <ApiFault error={restore.error} title="没有撤销" />}
      {custom && more ? (
        <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem] text-muted-foreground">
          <span>这个组合不在 preset 里。</span>
          {saveCustom}
        </p>
      ) : presets.data && !more && saveCustom ? (
        // No preset left, or none yet: the value can still be saved right here, the last one removed included.
        <p className="text-[0.8125rem] text-muted-foreground">
          <span>还没有 preset。</span>
          <span>把这个组合</span>
          {saveCustom}
          <span>，以后就排在这一行。</span>
        </p>
      ) : (
        presets.data &&
        !more &&
        !open && (
          <p className="text-[0.8125rem] text-muted-foreground">
            还没有 preset。按「细选」挑一个组合，存为 preset 后就排在这一行。
          </p>
        )
      )}
      {save.error && <ApiFault error={save.error} title="未能保存 preset" />}
      {!disabled && runs?.agent === 'agy' && <GeminiQuota status={status} />}
      {!disabled && runs?.agent === 'claude' && (
        <ProviderStatus
          status={status}
          providerLocked={providerLocked}
          showMissing={providerOf(runs) === 'api' || listed.some((preset) => !canPick(preset))}
        />
      )}
      {current && (
        <p id={`${id}-current`} className="text-[0.8125rem] text-muted-foreground">
          {current}
        </p>
      )}
      {presets.error && (
        <ApiFault error={presets.error} title="读不到 presets，仍可细选">
          <Button type="button" variant="secondary" onClick={() => void presets.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      )}
      {directory.error ? (
        <ApiFault error={directory.error} title="无法读取模型目录">
          <Button type="button" variant="secondary" disabled={directory.refreshing} onClick={directory.recheck}>
            再试一次
          </Button>
        </ApiFault>
      ) : reading ? (
        <p role="status" className="text-[0.8125rem] text-muted-foreground">
          {presets.isPending ? '正在读取 presets…' : '正在读取设备的 Agent 和模型…'}
        </p>
      ) : problem ? (
        <CautionBox>
          <p>{problem.text}</p>
          {problem.hint && <p className="mt-1">{problem.hint}</p>}
          {problem.detail && (
            <pre className="mt-1 overflow-auto font-mono text-xs break-words whitespace-pre-wrap">{problem.detail}</pre>
          )}
          {problem.recheck && (
            <Button
              type="button"
              variant="secondary"
              className="mt-2"
              disabled={directory.refreshing}
              onClick={directory.recheck}
            >
              {directory.refreshing ? '正在刷新…' : '刷新模型目录'}
            </Button>
          )}
        </CautionBox>
      ) : null}
      {refining && (
        <AgentPickerDialog
          directory={directory}
          initial={runs && currentSelection(entries, runs)}
          agents={agents}
          planMode={planMode}
          effortOptional={effortOptional}
          providerLocked={providerLocked}
          label={label}
          onClose={() => setRefining(false)}
          onPick={(next) => {
            setRefining(false);
            onChange(next);
          }}
        />
      )}
    </div>
  );
}

/**
 * A card of the row, a radio, in the mono face (the names are the machine's): the model's name led by
 * its maker's mark (`ProviderLogo`), the gauge and the effort under it, the agent's name left to its
 * tooltip and its name for screen readers (Codex · gpt-6.1-sol · high). What it says is `cardFace`'s;
 * it is as wide as `cardWidth` counts these classes (change a size in both), widened by the row's
 * room left over up to half as wide again. A name over 20 characters wraps; the rest fit on one line,
 * the card 42px high. The chosen one is pressed in as the initial session's kinds are, on the accent
 * ground under an ink rim (The Chosen Is Pressed Rule). The follow card says 跟随 and whom, with no
 * mark: it follows someone, not a model; a choice that is no preset's is tagged 自定义 once the
 * presets are read; a model the device lacks is dashed, its name faded, tagged 设备没有. On a phone
 * (`phone`) the cards stand two by two, as wide as their column whatever they say (issue 80), and the
 * name keeps to one line, the mark in the line before it, cut short with … should it still not fit
 * (the tooltip and the name read out stay whole).
 */
function Card({
  card,
  face,
  width,
  narrow,
  phone,
  tabbable,
  disabled,
  onPick,
}: {
  card: RowCard;
  face: CardFace;
  /** Its own width (`cardWidth`); a phone's cards are as wide as their column. */
  width: number;
  narrow: boolean;
  phone: boolean;
  tabbable: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      data-card={card.kind}
      aria-checked={card.chosen}
      aria-label={[face.full, ...face.notes].join('，')}
      title={face.full}
      tabIndex={tabbable ? 0 : -1}
      disabled={disabled}
      onClick={onPick}
      style={phone ? undefined : { flex: `1 1 ${width}px`, maxWidth: width * 1.5 }}
      className={cn(
        'flex min-h-[42px] min-w-0 flex-col items-start justify-center gap-0.5 rounded-lg border py-1 text-left font-mono outline-none [--logo-lift:0.1em] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-45',
        narrow ? 'px-1.5' : 'px-2',
        phone && 'w-full',
        card.chosen
          ? 'border-foreground bg-accent shadow-[inset_0_0_0_1px_var(--foreground)]'
          : 'border-input bg-card enabled:hover:bg-secondary',
        face.missing && 'border-dashed',
      )}
    >
      <span
        className={cn(
          'max-w-full font-semibold',
          // The line height after the size: tailwind-merge drops a leading-* that a text-* follows.
          narrow ? 'text-[0.6875rem] leading-4' : 'text-xs leading-4',
          phone ? 'flex min-w-0 items-center gap-[0.3em] whitespace-nowrap' : 'wrap-anywhere',
          face.missing && 'text-muted-foreground',
        )}
      >
        {face.agent && <ProviderLogo agent={face.agent} inline={phone} />}
        {phone ? <span className="min-w-0 truncate">{face.name}</span> : face.name}
      </span>
      <span className="flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.6875rem] leading-[14px] text-muted-foreground">
        <EffortGauge compact effort={face.gauge} missing={face.missing} />
        <span className="wrap-anywhere">{face.second}</span>
        {face.notes.map((note) => (
          <span key={note} className="rounded-sm border border-input px-1 leading-3 whitespace-nowrap">
            {note}
          </span>
        ))}
      </span>
    </button>
  );
}

/**
 * The order of the presets offered, fixed when they are first read and kept while the picker is
 * shown (`stableOrder`): presets new since go at the end, removed ones keep their place for 撤销.
 */
function useStableOrder(presets: AgentPreset[] | undefined): string[] {
  const [order, setOrder] = useState<string[]>();
  if (!presets) return order ?? [];
  const next = stableOrder(
    order,
    presets.map((preset) => preset.id),
  );
  if (next !== order) setOrder(next);
  return next;
}

/** Back from the list: 更多, or 全部 when no preset is left to make 更多. */
const BACK = ['[data-more]', '[data-all]'];

/** Focuses the first of these selectors found in the picker. */
function focusFirst(root: HTMLElement, selectors: string[]) {
  for (const selector of selectors) {
    const found = root.querySelector<HTMLElement>(selector);
    if (found) return found.focus();
  }
}

/** The element's width, measured before the first paint and again whenever it changes. */
function useWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const measure = () => setWidth(Math.round(node.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [element]);
  return width;
}
