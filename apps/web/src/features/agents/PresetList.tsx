import { cn } from 'cn';
import type { KeyboardEvent } from 'react';
import { Button } from '@/components/ui/button';
import { missingModel, modelLabel, shortText } from '@/lib/agent-picker.ts';
import type { AgentEntry, AgentPreset } from '@/lib/api/types.ts';
import { providerLabel } from '@/lib/claude-provider.ts';
import { agentLabel } from '@/lib/labels.ts';
import { EffortGauge } from './EffortGauge.tsx';
import { ProviderLogo } from './ProviderLogo.tsx';

/** The agents' groups of the list, in this order. */
const GROUPS = ['claude', 'codex', 'agy', 'pi'] as const;

/** A button that reads like a link: 收起 here, 全部 and 撤销 in the picker. */
export const LINK_BUTTON =
  'rounded-sm px-0.5 py-1 text-sm font-semibold whitespace-nowrap text-foreground underline decoration-input underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45';

/**
 * 全部 preset of the agent picker, opened under its row of cards (the mockup's list, after design
 * B's 常用模型): the presets offered here grouped by agent, each group in the picker's order (the
 * one used last first). A row names the model after its maker's mark, its id and the effort with
 * its gauge, 当前 on the one chosen and 设备没有 on one the device lacks; picking a row chooses it.
 * 移除 stands at every row's right, never on hover; it takes effect at once and the picker offers to
 * undo it. ↑ ↓ move between the rows; 细选 at the foot opens the full choice. It grows with its
 * rows, no height of its own. On a phone (`phone`, issue 80's design A) it hangs from the picker's
 * 更多 bar, which is its title and folds it (`${id}-title` is there), and each row is two lines of
 * fixed places: the mark, the name and 当前 or 设备没有; the gauge, the effort and the model's id.
 */
export function PresetList({
  id,
  phone = false,
  providerLocked = false,
  presets,
  chosenId,
  entries,
  disabled,
  canPick,
  removing,
  busy,
  onPick,
  onRemove,
  onRefine,
  onClose,
}: {
  /** The list's id: 全部 and 更多 control it. */
  id: string;
  /** On a phone: no title of its own, rows of two fixed lines. */
  phone?: boolean;
  /** The Provider is not chosen here: no row names it. */
  providerLocked?: boolean;
  /** The presets offered here, in the picker's order. */
  presets: AgentPreset[];
  /** The preset the row's value is, if any. */
  chosenId: string | undefined;
  entries: AgentEntry[] | undefined;
  disabled: boolean;
  canPick: (preset: AgentPreset) => boolean;
  /** The preset being removed: its 移除 says so. */
  removing: string | undefined;
  /** A removal, an undo or a save is on its way: no row is removed until it has answered. */
  busy: boolean;
  onPick: (preset: AgentPreset) => void;
  /** `next`: the row after it (or before, at the end), where focus goes once it is gone. */
  onRemove: (preset: AgentPreset, next: string | undefined) => void;
  onRefine: () => void;
  onClose: () => void;
}) {
  const groups = GROUPS.map((agent) => [agent, presets.filter((preset) => preset.agent === agent)] as const).filter(
    ([, held]) => held.length > 0,
  );
  const flat = groups.flatMap(([, held]) => held);
  // ↑ ↓ between the rows' picks, across the groups.
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = ({ ArrowDown: 1, ArrowUp: -1 } as Record<string, number>)[event.key];
    const picks = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-pick]:enabled')];
    const at = picks.indexOf(event.target as HTMLElement);
    if (!step || at < 0) return;
    event.preventDefault();
    picks[Math.min(picks.length - 1, Math.max(0, at + step))]?.focus();
  };
  return (
    <div
      id={id}
      role="region"
      aria-labelledby={`${id}-title`}
      data-preset-list
      className={cn(
        'grid min-w-0 overflow-hidden border border-panel-edge bg-card',
        phone ? 'rounded-b-lg border-t-0' : 'rounded-lg',
      )}
      onKeyDown={move}
    >
      {!phone && (
        <div className="flex items-baseline justify-between gap-2 px-3 pt-2.5 pb-1.5">
          <h4 id={`${id}-title`} className="text-sm font-bold">
            全部 preset {presets.length}
          </h4>
          <button type="button" className={LINK_BUTTON} onClick={onClose}>
            收起
          </button>
        </div>
      )}
      {groups.map(([agent, held], at) => (
        <div
          key={agent}
          role="group"
          aria-labelledby={`${id}-${agent}`}
          className={cn('pb-1', (!phone || at > 0) && 'border-t border-rule')}
        >
          <p id={`${id}-${agent}`} className="px-3 pt-2 pb-1 text-xs font-bold tracking-[0.08em] text-muted-foreground">
            {agentLabel(agent)}
          </p>
          <ul>
            {held.map((preset) => {
              const missing = missingModel(entries, preset);
              const chosen = preset.id === chosenId;
              const at = flat.indexOf(preset);
              const next = (flat[at + 1] ?? flat[at - 1])?.id;
              return (
                <li
                  key={preset.id}
                  data-preset-row={preset.id}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-0.5 pr-2 pl-1"
                >
                  {phone ? (
                    <button
                      type="button"
                      data-pick={preset.id}
                      disabled={disabled || !canPick(preset)}
                      onClick={() => onPick(preset)}
                      className="grid min-h-12 min-w-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-x-1.5 gap-y-0.5 rounded-md px-2 py-1.5 text-left text-[0.9375rem] outline-none enabled:hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45"
                    >
                      <span className={cn('flex justify-center', missing && 'text-muted-foreground')}>
                        <ProviderLogo agent={preset.agent} inline />
                      </span>
                      <span className="flex min-w-0 items-center gap-2 leading-snug font-bold whitespace-nowrap">
                        <span className={cn('min-w-0 truncate', missing && 'text-muted-foreground')}>
                          {modelLabel(preset, entries)}
                          {!providerLocked && preset.provider && ` · ${providerLabel(preset.provider)}`}
                        </span>
                        {chosen && (
                          <span className="rounded-sm border border-foreground px-1 text-[0.6875rem] leading-[15px] font-normal">
                            当前
                          </span>
                        )}
                        {missing && (
                          <span className="rounded-sm border border-input px-1 text-[0.6875rem] leading-[15px] font-normal text-muted-foreground">
                            设备没有
                          </span>
                        )}
                      </span>
                      <span className="col-start-2 flex min-w-0 items-center gap-1.5 text-xs leading-snug whitespace-nowrap text-muted-foreground">
                        <EffortGauge effort={preset.effort} missing={missing} />
                        <span>{preset.effort ?? '默认'}</span>
                        <span aria-hidden>·</span>
                        <span className="min-w-0 truncate font-mono">{preset.model}</span>
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-pick={preset.id}
                      disabled={disabled || !canPick(preset)}
                      onClick={() => onPick(preset)}
                      className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-md px-2 py-1 text-left outline-none enabled:hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45"
                    >
                      <span
                        className={cn(
                          'text-[0.9375rem] leading-snug font-bold wrap-anywhere',
                          missing && 'text-muted-foreground',
                        )}
                      >
                        <ProviderLogo agent={preset.agent} />
                        {modelLabel(preset, entries)}
                        {!providerLocked && preset.provider && ` · ${providerLabel(preset.provider)}`}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground wrap-anywhere">{preset.model}</span>
                      <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                        <EffortGauge effort={preset.effort} missing={missing} />
                        {preset.effort ?? '默认'}
                      </span>
                      {chosen && (
                        <span className="rounded-sm border border-foreground px-1 text-[0.6875rem] leading-[15px]">
                          当前
                        </span>
                      )}
                      {missing && <span className="text-xs text-muted-foreground">设备没有</span>}
                    </button>
                  )}
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    data-remove={preset.id}
                    aria-label={`移除 preset ${shortText(preset, entries, providerLocked)}`}
                    disabled={disabled || busy}
                    onClick={() => onRemove(preset, next)}
                  >
                    {removing === preset.id ? '正在移除…' : '移除'}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-rule px-3 py-2.5 text-[0.8125rem] text-muted-foreground">
        <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={onRefine}>
          细选
        </Button>
        <span>从设备的模型目录加一个</span>
      </div>
    </div>
  );
}
