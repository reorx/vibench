import { useMutation } from '@tanstack/react-query';
import { Bell, BellOff, Check, ChevronRight } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { type ReactNode, useEffect, useReducer, useState } from 'react';
import type { CoordinatorNoticeMute, UpdateCoordinatorInput } from '@/lib/api/types.ts';
import { muteFailure } from '@/lib/coordinator-error.ts';
import { type MuteState, mutePresets, muteState, nextMuteChange } from '@/lib/coordinator-mute.ts';
import { HoverTip } from './HoverTip.tsx';
import './notice-mute.css';

// A Coordinator whose notices the user muted (kb/plans/2026-12-25-notification-sound/coordinator-mute.md): the
// crossed-out bell beside its name in every list, and the choices of how long, in the menu of a row and in the
// title menu. The row itself stays as it is: what waits in it still waits.

type Mute = CoordinatorNoticeMute | null | undefined;
/** `null` turns its notices on again. */
export type MuteChoice = Exclude<UpdateCoordinatorInput['noticeMute'], undefined>;
type Choose = (mute: MuteChoice) => void;

/** The time now, and drawn again when what is said of these changes by itself: one of them ends, or the day does. */
export function useMuteClock(mutes: readonly (CoordinatorNoticeMute | null)[]): Date {
  const [drawn, again] = useReducer((n: number) => n + 1, 0);
  const now = new Date();
  const next = nextMuteChange(mutes, now);
  useEffect(() => {
    if (next === null) return;
    const timer = setTimeout(again, next - Date.now());
    return () => clearTimeout(timer);
    // `drawn`: a timer that rang a moment early is set again.
  }, [next, drawn]);
  return now;
}

export const useMute = (mute: Mute): MuteState | null => muteState(mute ?? null, useMuteClock([mute ?? null]));

/** In a list the browser draws the hint, as it does the row's own. */
function Mark({ state: { tip }, size = 13 }: { state: MuteState; size?: number }) {
  return (
    <span className="mute-mark" role="img" aria-label={tip} title={tip}>
      <BellOff aria-hidden size={size} />
    </span>
  );
}

export function MuteMark({ mute, size }: { mute: Mute; size?: number }) {
  const state = useMute(mute);
  return state && <Mark state={state} size={size} />;
}

/** In one line: a name and what goes on after it, of which the end is cut first, then the name, never the mark. */
export function MutedLine({ mute, name, rest }: { mute: Mute; name: string; rest: string }) {
  const state = useMute(mute);
  if (!state) return name + rest;
  return (
    <span className="muted-line">
      <span className="mute-cut">{name}</span>
      <Mark state={state} />
      {rest && <span className="mute-rest">{rest}</span>}
    </span>
  );
}

/** Until when, at the end of a row's second line. */
export function MuteWords({ mute }: { mute: Mute }) {
  const state = useMute(mute);
  return state && <span className="sep-dot whitespace-nowrap">{state.words}</span>;
}

/** After the title of the work page, with room for the words. */
export function TitleMute({ mute }: { mute: Mute }) {
  const state = useMute(mute);
  return (
    state && (
      <HoverTip tip={`${state.tip}。静音时它的事不弹、不响、不推送`}>
        <span className="title-mute">
          <BellOff aria-hidden size={13} />
          <span className="w">{state.words}</span>
        </span>
      </HoverTip>
    )
  );
}

/** 静音通知 in the menu of a row, with the choices in a menu of its own. */
export function MuteItem({ mute, disabled, choose }: { mute: Mute; disabled: boolean; choose: Choose }) {
  const state = useMute(mute);
  return (
    <Drop.Sub>
      <Drop.SubTrigger className="mute-item" disabled={disabled}>
        {state ? (
          <>
            已静音<small>{state.ends}</small>
          </>
        ) : (
          '静音通知'
        )}
        <ChevronRight aria-hidden size={14} />
      </Drop.SubTrigger>
      <Drop.SubContent className="dk-menu of-row mute-sub" sideOffset={8} alignOffset={-6} collisionPadding={8}>
        {state && (
          <>
            <Drop.Item onSelect={() => choose(null)}>取消静音</Drop.Item>
            <Drop.Separator />
          </>
        )}
        <Drop.RadioGroup value={state?.preset ?? ''}>
          {mutePresets(new Date()).map(({ id, name, until, ends }) => (
            <Drop.RadioItem key={id} value={id} onSelect={() => choose({ until })}>
              <span className="tick" aria-hidden>
                {id === state?.preset && <Check size={14} />}
              </span>
              {name}
              <small>{id === state?.preset ? state.ends : ends}</small>
            </Drop.RadioItem>
          ))}
        </Drop.RadioGroup>
        <p>不弹、不响、不推送。它的事照样列在「等你处理」里。</p>
      </Drop.SubContent>
    </Drop.Sub>
  );
}

/** The same choices in the phone's menu of a row, one under another. `children`: the way back from them. */
export function MutePicks({
  mute,
  disabled,
  choose,
  children,
}: {
  mute: Mute;
  disabled: boolean;
  choose: Choose;
  children: ReactNode;
}) {
  const state = useMute(mute);
  return (
    <>
      {children}
      {state && (
        <button type="button" disabled={disabled} onClick={() => choose(null)}>
          <Bell aria-hidden size={19} />
          取消静音
        </button>
      )}
      {mutePresets(new Date()).map(({ id, name, until, ends }) => (
        <button
          key={id}
          type="button"
          aria-pressed={id === state?.preset}
          disabled={disabled}
          onClick={() => choose({ until })}
        >
          <span className="tick" aria-hidden>
            {id === state?.preset && <Check size={19} />}
          </span>
          {name}
          <small>{id === state?.preset ? state.ends : ends}</small>
        </button>
      ))}
      <p>不弹、不响、不推送。它的事照样列在「待处理」里。</p>
    </>
  );
}

/** The same choices in the title menu, one beside another. */
function Picks({ state, disabled, choose }: { state: MuteState | null; disabled: boolean; choose: Choose }) {
  return (
    <>
      <div className="mute-picks" role="group" aria-label="静音多久">
        {mutePresets(new Date()).map(({ id, name, until, ends }) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === state?.preset}
            aria-disabled={disabled}
            onClick={() => disabled || choose({ until })}
          >
            <b>{name}</b>
            <small>{id === state?.preset ? state.ends : ends}</small>
          </button>
        ))}
      </div>
      <p>静音时，这个 Coordinator 的事不弹、不响、不推送，照样列在「等你处理」里。</p>
    </>
  );
}

/** In the title menu: how it stands, what changes it, and why a change did not go. */
export function useTitleMute(mute: Mute, send: ((mute: MuteChoice) => Promise<unknown>) | undefined) {
  const state = useMute(mute);
  const [open, setOpen] = useState(false);
  const change = useMutation({
    mutationFn: async (next: MuteChoice) => send?.(next),
    networkMode: 'always',
    retry: false,
  });
  const choose = (next: MuteChoice) => {
    if (change.isPending) return;
    setOpen(false);
    change.mutate(next);
  };
  const toggle = { type: 'button', className: 'pf-link', 'aria-expanded': open, onClick: () => setOpen(!open) } as const;
  if (!send) return { link: null, line: null };
  return {
    link: !state && <button {...toggle}>静音通知</button>,
    line: (state || open || change.error) && (
      <section className="mute-line" aria-label="静音通知">
        {state && (
          <div className="now">
            <BellOff aria-hidden size={14} />
            <b>{state.tip}</b>
            <span>
              <button {...toggle}>{open ? '收起' : '换个时长'}</button>
              <button type="button" className="pf-link" aria-disabled={change.isPending} onClick={() => choose(null)}>
                取消静音
              </button>
            </span>
          </div>
        )}
        {open && <Picks state={state} disabled={change.isPending} choose={choose} />}
        {change.error && (
          <p className="red" role="alert">
            {muteFailure(change.error, change.variables === null)}
          </p>
        )}
      </section>
    ),
  };
}
