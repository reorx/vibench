import { Bell, BellOff, Check, ChevronLeft, Gauge, Pin, PinOff, RotateCcw } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { MuteMark, MutePicks, useMute } from '@/features/coordinator/NoticeMute.tsx';
import { PhoneSheet } from '@/features/coordinator/PhoneSheet.tsx';
import '@/features/coordinator/annotations.css';
import type { DeckCoordinatorRow } from '@/lib/api/types.ts';
import { quotaAlertsAct } from '@/lib/coordinator-quota.ts';
import { redrawn } from '@/lib/redraws.ts';
import { rowLook } from '@/lib/sidebar-words.ts';
import { nameOf, RowLink } from './CoordinatorRow.tsx';
import type { Keep } from './EndConfirm.tsx';
import { Count, StateIcon } from './parts.tsx';
import { useLongPress } from './use-long-press.ts';
import { useRowActs } from './use-row-acts.ts';

interface RowProps {
  row: DeckCoordinatorRow;
  here: boolean;
  pin?: { on: boolean; toggle: () => void };
  keep?: Keep;
  /** While something of it is open or on its way, its place in the list is to stay. */
  hold: (on: boolean) => void;
}

/** A Coordinator on the phone: a tap opens it, held it has the menu that ⋯ has on a desktop. */
export function PhoneRow({ row, here, pin, keep, hold }: RowProps) {
  redrawn('PhoneRow', row.id);
  const [menu, setMenu] = useState<'acts' | 'mute' | null>(null);
  const acts = useRowActs(row, keep);
  const { end, act, ready } = acts;
  const busy = menu !== null || acts.busy;
  useEffect(() => {
    if (!busy) return;
    hold(true);
    return () => hold(false);
  }, [busy, hold]);
  const press = useLongPress(() => !acts.busy && setMenu('acts'));
  const title = nameOf(row);
  const ended = row.state === 'ended';
  const justEnded = ended && keep !== undefined;
  const { icon, count, words } = rowLook(row);
  const shown = act && !ready ? act : justEnded ? '刚刚结束' : undefined;
  return (
    <>
      <div
        className={[
          'sb-r',
          here && 'cur',
          ended ? 'ended' : row.phase?.kind !== 'idle' && 'run',
          row.unread && !ended && 'fresh',
        ]
          .filter(Boolean)
          .join(' ')}
        data-key={row.id}
        data-busy={busy || undefined}
        {...press}
      >
        <RowLink row={row} here={here} status={shown}>
          <StateIcon icon={icon} />
          <span className="nm">{title}</span>
          <span className="sr-only">{words}</span>
          {!ended && <MuteMark mute={row.noticeMute} size={14} />}
          <Count n={count} />
        </RowLink>
        {justEnded && ready && (
          <button type="button" className="ph-act" onClick={acts.startReopen}>
            重新打开
          </button>
        )}
        {/* For who cannot hold a row: a screen reader, the keyboard. */}
        <button type="button" className="sr-only" aria-haspopup="dialog" onClick={() => setMenu('acts')}>
          「{title}」的操作
        </button>
      </div>
      {acts.failure && (
        <p className="sb-err" role="alert">
          {acts.failure}
        </p>
      )}
      <RowMenu row={row} title={title} pin={pin} acts={acts} view={menu} show={setMenu} />
      <PhoneSheet
        title={`结束「${title}」？`}
        open={end.asked !== null}
        onClose={() => end.answer(false)}
        foot={
          <div className="ph-yesno">
            <button type="button" onClick={() => end.answer(false)}>
              取消
            </button>
            <button type="button" className="yes" onClick={() => end.answer(true)}>
              结束
            </button>
          </div>
        }
      >
        {end.asked?.map((line) => (
          <p key={line} className="ph-say">
            {line}
          </p>
        ))}
      </PhoneSheet>
    </>
  );
}

function Item({ icon, run, off, children }: { icon: ReactNode; run: () => void; off?: boolean; children: ReactNode }) {
  return (
    <button type="button" disabled={off} onClick={run}>
      {icon}
      {children}
    </button>
  );
}

function RowMenu({
  row,
  title,
  pin,
  acts,
  view,
  show,
}: {
  row: DeckCoordinatorRow;
  title: string;
  pin: RowProps['pin'];
  acts: ReturnType<typeof useRowActs>;
  view: 'acts' | 'mute' | null;
  show: (view: 'acts' | 'mute' | null) => void;
}) {
  const muted = useMute(row.noticeMute);
  const close = () => show(null);
  const done = (run: () => void) => () => {
    close();
    run();
  };
  return (
    <PhoneSheet title={view === 'mute' ? '静音多久' : title} open={view !== null} onClose={close}>
      <div className="ph-menu" role="group" aria-label={`「${title}」的操作`}>
        {view === 'mute' ? (
          <MutePicks
            mute={row.noticeMute}
            disabled={acts.mute.isPending}
            choose={(next) => done(() => acts.setMute(next))()}
          >
            <Item icon={<ChevronLeft aria-hidden size={19} />} run={() => show('acts')}>
              返回
            </Item>
          </MutePicks>
        ) : row.state === 'ended' ? (
          <Item icon={<RotateCcw aria-hidden size={19} />} off={!acts.ready} run={done(acts.startReopen)}>
            重新打开
          </Item>
        ) : (
          <>
            {pin && (
              <Item
                icon={pin.on ? <PinOff aria-hidden size={19} /> : <Pin aria-hidden size={19} />}
                run={done(pin.toggle)}
              >
                {pin.on ? '取消固定' : '固定在最上面'}
              </Item>
            )}
            <Item
              icon={muted ? <Bell aria-hidden size={19} /> : <BellOff aria-hidden size={19} />}
              off={acts.mute.isPending}
              run={() => show('mute')}
            >
              {muted ? '已静音' : '静音通知'}
              {muted && <small>{muted.ends}</small>}
            </Item>
            {row.quotaAlerts !== null && (
              <Item icon={<Gauge aria-hidden size={19} />} off={acts.alerts.isPending} run={done(acts.turnAlerts)}>
                {quotaAlertsAct(row.quotaAlerts === 'on')}
              </Item>
            )}
            <Item icon={<Check aria-hidden size={19} />} run={done(acts.startEnd)}>
              结束
            </Item>
          </>
        )}
      </div>
    </PhoneSheet>
  );
}
