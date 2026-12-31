import { Ellipsis } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import {
  type DragEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { PageShellContext } from '@/features/cmd-bar/page-shell.ts';
import { MuteItem, MuteMark, useMute } from '@/features/coordinator/NoticeMute.tsx';
import type { DeckAttentionRow, DeckCoordinatorRow } from '@/lib/api/types.ts';
import { quotaAlertsAct } from '@/lib/coordinator-quota.ts';
import { attentionItem, attentionKey } from '@/lib/deck-work.ts';
import { redrawn } from '@/lib/redraws.ts';
import { listTime } from '@/lib/sidebar-list.ts';
import { phaseSpan, rowLook } from '@/lib/sidebar-words.ts';
import { EndConfirm, type Keep } from './EndConfirm.tsx';
import { Count, StateIcon, WaitIcon } from './parts.tsx';
import { type SidebarShared, useSidebar } from './sidebar-context.ts';
import { useRowActs } from './use-row-acts.ts';

export const nameOf = (row: DeckCoordinatorRow) => row.title ?? '新的 Coordinator';

interface RowProps extends Pick<SidebarShared, 'cards' | 'over'> {
  row: DeckCoordinatorRow;
  here: boolean;
  /** Not in its project's group: the name of that stands beside ⋯. */
  apart: boolean;
  /** Whether it is pinned, and changing that; none on one that has ended. */
  pin?: { on: boolean; toggle: () => void };
  /** Without it the row is under 最近结束. */
  keep?: Keep;
  /** Something else happens to the list: no card. */
  quiet: boolean;
  waits?: readonly DeckAttentionRow[];
  dragged?: boolean;
  onDragStart?: (event: DragEvent<HTMLElement>) => void;
}

/** Navigation and the clock update the link independently of the row's menu, actions and confirmations. */
export function RowLink({
  row,
  here,
  status,
  children,
}: {
  row: DeckCoordinatorRow;
  here: boolean;
  status?: string;
  children: ReactNode;
}) {
  const { phone, moving, search, link, uncover, prefetch, now } = useSidebar();
  const shell = useContext(PageShellContext);
  redrawn('RowLink', row.id);
  const time = row.state === 'ended' ? row.endedAt : row.phase?.since;
  return (
    <Link
      className="sb-hit"
      draggable={false}
      {...link(row.id)}
      {...prefetch(row.id)}
      aria-current={!phone && here ? 'page' : undefined}
      onClick={(event: MouseEvent) => {
        if (phone || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (here && !moving) {
          // Return to its Thread. A file or an Issue named in the address goes with the address.
          uncover();
          if (!['artifact', 'request', 'issue'].some((over) => search.has(over))) event.preventDefault();
        } else if (shell && !here) {
          event.preventDefault();
          shell.goBack(row.id, true);
        }
      }}
    >
      {children}
      <span className="when">{status ?? (time && listTime(time, now))}</span>
    </Link>
  );
}

export function CoordinatorRow({
  row,
  here,
  cards,
  over,
  apart,
  pin,
  keep,
  quiet,
  waits,
  dragged,
  onDragStart,
}: RowProps) {
  redrawn('CoordinatorRow', row.id);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  const acts = useRowActs(row, keep);
  const { end, act, ready, alerts, mute, failure } = acts;
  const title = nameOf(row);
  const ended = row.state === 'ended';
  const { back, ofButton, ofRow } = useRowFocus(button, act === null);
  const busy = menu || acts.busy;
  const { icon, count, words } = rowLook(row);
  const justEnded = ended && keep !== undefined;
  const { onPointerDownCapture: hideCard, ...rest } = cards.row(row.id);
  return (
    <>
      <div
        className={[
          'sb-r',
          here && 'cur',
          busy && 'busy',
          dragged && 'dragged',
          ended ? 'ended' : row.phase?.kind !== 'idle' && 'run',
          justEnded && 'just',
          row.unread && !ended && 'fresh',
        ]
          .filter(Boolean)
          .join(' ')}
        data-key={row.id}
        data-row={ended ? undefined : row.id}
        data-busy={busy || undefined}
        draggable={!ended || undefined}
        onDragStart={onDragStart}
        onContextMenu={(event) => {
          if (act !== null) return;
          event.preventDefault();
          cards.hide();
          setMenu(true);
        }}
        {...rest}
        {...ofRow}
        onPointerDownCapture={(event) => {
          hideCard(event);
          ofRow.onPointerDownCapture();
        }}
      >
        <RowLink row={row} here={here} status={justEnded ? '刚刚结束' : undefined}>
          <StateIcon icon={icon} />
          <span className="nm">{title}</span>
          <span className="sr-only">{justEnded ? '刚刚结束' : words}</span>
          {!ended && <MuteMark mute={row.noticeMute} size={12} />}
          <Count n={count} />
        </RowLink>
        <span className="sb-ops">
          {apart && !justEnded && <span className="cut">{row.projectName}</span>}
          {act === null ? (
            <>
              {count > 0 && (
                <span className="sb-n" aria-hidden>
                  {count}
                </span>
              )}
              <Drop.Root open={menu} onOpenChange={(open) => setMenu(open && !end.checking)}>
                <Drop.Trigger
                  ref={button}
                  type="button"
                  className="sb-dots"
                  aria-label={`「${title}」的操作`}
                  aria-disabled={end.checking}
                  {...ofButton}
                >
                  <Ellipsis aria-hidden size={16} />
                </Drop.Trigger>
                <Drop.Portal container={over}>
                  <Drop.Content
                    align="start"
                    sideOffset={4}
                    collisionPadding={8}
                    className="dk-menu of-row"
                    onCloseAutoFocus={(event) => {
                      event.preventDefault();
                      // The answer can be quicker than the menu is gone: the confirmation keeps the focus then.
                      if (!dialog.current) back();
                    }}
                  >
                    {pin && <Drop.Item onSelect={pin.toggle}>{pin.on ? '取消固定' : '固定在最上面'}</Drop.Item>}
                    <MuteItem mute={row.noticeMute} disabled={mute.isPending} choose={acts.setMute} />
                    {row.quotaAlerts !== null && (
                      <Drop.Item disabled={alerts.isPending} onSelect={acts.turnAlerts}>
                        {quotaAlertsAct(row.quotaAlerts === 'on')}
                      </Drop.Item>
                    )}
                    <Drop.Item onSelect={acts.startEnd}>结束</Drop.Item>
                  </Drop.Content>
                </Drop.Portal>
              </Drop.Root>
            </>
          ) : (
            <button
              ref={button}
              type="button"
              className="sb-act"
              aria-disabled={!ready}
              onClick={() => ready && acts.startReopen()}
              {...ofButton}
            >
              {act}
            </button>
          )}
        </span>
        {end.asked && (
          <EndConfirm
            title={title}
            lines={end.asked}
            at={button}
            over={over}
            dialog={dialog}
            onAnswer={end.answer}
            onClosed={back}
          />
        )}
        {cards.open === row.id &&
          !busy &&
          !quiet &&
          !ended &&
          cards.draw(title, <Facts row={row} waits={waits?.filter((wait) => wait.coordinatorId === row.id) ?? []} />)}
      </div>
      {failure && (
        <p className="sb-err" role="alert">
          {failure}
        </p>
      )}
    </>
  );
}

/** The card beside the row: what it has no room for, and each thing that waits, to go to. */
function Facts({ row, waits }: { row: DeckCoordinatorRow; waits: readonly DeckAttentionRow[] }) {
  const { current, link, uncover, now, cards } = useSidebar();
  const mute = useMute(row.noticeMute);
  const { icon, words } = rowLook(row);
  const about = [
    row.projectName,
    ...row.issues.map((issue) => `#${issue.number}`),
    ...(row.autopilot ? ['autopilot 开着'] : []),
    ...(row.deputyUnseen ? [`deputy 定了 ${row.deputyUnseen} 题`] : []),
    ...(mute ? [mute.words] : []),
  ];
  return (
    <>
      <p className="ttl">{nameOf(row)}</p>
      <p className="sub">{about.join(' · ')}</p>
      <p className="now">
        <StateIcon icon={icon} />
        <span>
          {words}
          <span className="c3"> · {phaseSpan(row, now)}</span>
        </span>
      </p>
      {row.progress && <p className="txt">{row.progress}</p>}
      {waits.map((wait) => {
        const { target, title } = attentionItem(wait);
        return (
          <Link
            key={attentionKey(wait)}
            className="sb-it"
            {...link(row.id, target)}
            onClick={() => {
              cards.hide();
              if (row.id === current && wait.kind !== 'review') uncover();
            }}
          >
            <WaitIcon row={wait} />
            <span>{title}</span>
          </Link>
        );
      })}
    </>
  );
}

/**
 * The focus of the row's button. ⋯ and the button with words are two elements in one place: the focus goes over with
 * the change. A menu or a confirmation gives it `back` to the keyboard only: given back after the mouse it would count
 * as :focus-visible, draw its ring and keep the ended rows in the list.
 */
function useRowFocus(button: RefObject<HTMLButtonElement | null>, more: boolean) {
  const focused = useRef(false);
  const byPointer = useRef(false);
  useLayoutEffect(() => {
    if (focused.current) button.current?.focus({ preventScroll: true });
  }, [button, more]);
  return {
    back: () => {
      if (!byPointer.current) button.current?.focus({ preventScroll: true });
    },
    ofButton: {
      onFocus: () => {
        focused.current = true;
      },
      onBlur: () => {
        focused.current = false;
      },
    },
    ofRow: {
      onPointerDownCapture: () => {
        byPointer.current = true;
      },
      onKeyDownCapture: () => {
        byPointer.current = false;
      },
    },
  };
}
