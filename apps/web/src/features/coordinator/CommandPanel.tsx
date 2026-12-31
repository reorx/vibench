import { Dialog, Popover } from 'radix-ui';
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useCoordinatorCards } from '@/app/coordinator-queries.ts';
import { useKeyboardInset } from '@/components/use-keyboard-inset.ts';
import type { CoordinatorMessageInput } from '../../lib/api/types.ts';
import { type Command, type CommandKey, COMMANDS } from '../../lib/coordinator-mention.ts';
import { Wheel } from '../autopilot/AutopilotIcon.tsx';
import { CommandHistory, HistoryRow } from './CommandHistory.tsx';
import { Ic } from './parts.tsx';
import { commandLayer, type MobileWork } from './use-mobile-work.ts';
import './recap.css';
import './overview-card.css';
import './command-panel.css';

// The window of a command by the input (kb/plans/2026-12-25-recap-overview-panel/index.md): what asks for one on
// top (RecapStart.tsx, OverviewStart.tsx), the way to those made before under it, and their list as its second
// level. It stands on the input box, on the phone at the bottom of the screen. The draft in the input is never
// touched.

/** Sends a command's words. Resolves with why they did not go, null when they went. */
export type CommandSend = (
  text: string,
  /** Whether the window that can say so still is open; when not, the page says it above the input. */
  open?: () => boolean,
  /** `/btw` alone: the model of this one, and its name, by which the same one sent again is told. */
  extra?: Pick<CoordinatorMessageInput, 'model' | 'sendId'>,
) => Promise<string | null>;

/** The cards made so far, for the second level. */
export interface CardsAccess {
  coordinatorId: string;
  now: Date;
  /** The block of the newest one written, as the page has it: another one, and the list is read again. */
  newest: Record<'recap' | 'overview', number | null>;
  /** Takes the reader to the card of an entry; the window is closed. */
  onPick: (seq: number) => void;
}

/** What every command's window is given by the input. */
export interface PanelPlace {
  mobile?: MobileWork;
  /** What the window stands above. */
  box: RefObject<HTMLElement | null>;
  /** The input: where the focus goes once the words went. */
  field: RefObject<HTMLTextAreaElement | null>;
  /** On the desktop, whether the window is open. The phone's is its layer. */
  opened: boolean;
  onOpened: (open: boolean) => void;
  cards: CardsAccess;
}

const NAMED = Object.fromEntries(COMMANDS.map((command) => [command.key, command])) as Record<CommandKey, Command>;

/** Where the focus goes as a window closes: to its button, the input, or where the reader was taken. */
type Leave = 'button' | 'input' | 'thread';

/** The state of a command's window, for what is in it: open, at which level, and sending from it. */
export function useCommandPanel(kind: CommandKey, place: PanelPlace, onClosed?: () => void) {
  const { mobile, opened, onOpened } = place;
  const open = mobile ? commandLayer(mobile.layers) === kind : opened;
  const shown = useRef(open);
  shown.current = open;
  const leave = useRef<Leave>('button');
  const [past, setPast] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // The next render is too late for a second press in the same frame.
  const pending = useRef(false);
  // Made ready for the next time once closed, not as it opens: the focus goes to the first thing chosen then.
  const closed = useEffectEvent(() => {
    setPast(false);
    setFailure(null);
    onClosed?.();
  });
  useEffect(() => {
    if (!open) closed();
  }, [open]);
  const close = (to: Leave = 'button') => {
    leave.current = to;
    if (mobile) mobile.closeToWork();
    else onOpened(false);
  };
  const afterSend = () => close(mobile ? 'button' : 'input');
  const sent = useRef(afterSend);
  sent.current = afterSend;
  useEffect(() => {
    shown.current = open;
    return () => {
      shown.current = false;
    };
  }, [open]);
  return {
    command: NAMED[kind],
    place,
    open,
    leave,
    /** The second level: those made before. */
    past: mobile ? open && mobile.layer === 'history' : past,
    showPast: (show: boolean) => {
      if (!mobile) setPast(show);
      else if (show) mobile.open('history');
      else mobile.close();
    },
    close,
    failure,
    sending,
    /** Sends once at a time. Closed once it went; else it stays and says why. */
    send: async (ask: (open: () => boolean) => Promise<string | null>): Promise<boolean> => {
      if (pending.current) return false;
      pending.current = true;
      setSending(true);
      setFailure(null);
      const failed = await ask(() => shown.current);
      pending.current = false;
      setSending(false);
      if (failed !== null && shown.current) setFailure(failed);
      if (failed === null && shown.current) sent.current();
      return failed === null;
    },
  };
}

type Panel = ReturnType<typeof useCommandPanel>;

export function CommandPanel({
  panel,
  title,
  first,
  children,
}: {
  panel: Panel;
  /** What its first level asks or answers. */
  title: string;
  /** What has the focus as it opens on the desktop, so that Enter goes on; the window itself without one. */
  first: string;
  /** The first level, between its title and the way to the second. */
  children: ReactNode;
}) {
  const { command, open, past, leave, close } = panel;
  const { mobile, box, field, onOpened } = panel.place;
  const content = useRef<HTMLDivElement>(null);
  const opener = useOpener(open, onOpened);
  // From one level to the other what was pressed is gone: the focus goes to the way back.
  const level = useRef(past);
  useEffect(() => {
    if (level.current === past) return;
    level.current = past;
    content.current?.querySelector<HTMLElement>('.cp-back, .cp-more')?.focus({ preventScroll: true });
  }, [past]);
  const inside = {
    ref: content,
    onOpenAutoFocus: (event: Event) => {
      event.preventDefault();
      const whole = event.currentTarget as HTMLElement;
      // The phone's keyboard stays down.
      const start = mobile ? null : whole.querySelector<HTMLElement>(first);
      (start ?? whole).focus({ preventScroll: true });
    },
    onCloseAutoFocus: (event: Event) => {
      const to = leave.current;
      leave.current = 'button';
      if (to === 'button') return mobile ? undefined : opener.refocus(event);
      event.preventDefault();
      if (to === 'input') field.current?.focus({ preventScroll: true });
    },
  };
  const body = (
    <Levels panel={panel} title={title} Title={mobile ? Dialog.Title : 'p'}>
      {children}
    </Levels>
  );
  const look = `crd rc-pop${past ? ' cp-list' : ''}`;
  if (mobile)
    return (
      // Opened from the 「命令」 menu (CommandMenu): no button of its own.
      <Dialog.Root open={open} onOpenChange={() => close()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
          <Sheet className={look} {...inside}>
            {body}
          </Sheet>
        </Dialog.Portal>
      </Dialog.Root>
    );
  return (
    <Popover.Root open={open} onOpenChange={onOpened}>
      <Popover.Anchor virtualRef={box as RefObject<HTMLElement>} />
      <button {...opener.button} className="rc-btn" aria-haspopup="dialog">
        <Ic name={command.icon} />
        {command.label}
      </button>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label={past ? pastTitle(command) : title}
          className={look}
          onInteractOutside={opener.onInteractOutside}
          {...inside}
        >
          {body}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The commands that leave cards of their own behind; the window of any other has one level and says its command. */
const hasHistory = (key: CommandKey): key is keyof CardsAccess['newest'] => key === 'recap' || key === 'overview';

const pastTitle = ({ label }: Command) => `${label} 历史`;

/** What stands in the window. Mounted as it opens: what was made is read each time. */
function Levels({
  panel,
  title,
  Title,
  children,
}: {
  panel: Panel;
  title: string;
  Title: typeof Dialog.Title | 'p';
  children: ReactNode;
}) {
  const { key } = panel.command;
  if (!hasHistory(key))
    return (
      <>
        <div className="bm-head">
          <Title className="pop-h">{title}</Title>
          <code>{panel.command.command}</code>
          <button type="button" aria-label="关闭" onClick={() => panel.close()}>
            ×
          </button>
        </div>
        {children}
      </>
    );
  return (
    <CardLevels panel={panel} kind={key} title={title} Title={Title}>
      {children}
    </CardLevels>
  );
}

function CardLevels({
  panel,
  kind,
  title,
  Title,
  children,
}: {
  panel: Panel;
  kind: keyof CardsAccess['newest'];
  title: string;
  Title: typeof Dialog.Title | 'p';
  children: ReactNode;
}) {
  const { command, past, showPast, close, place } = panel;
  const { coordinatorId, now, newest, onPick } = place.cards;
  const read = useCoordinatorCards(coordinatorId, kind, newest[kind]);
  if (past)
    return (
      <CommandHistory
        name={command.label}
        title={<Title className="cp-t">{pastTitle(command)}</Title>}
        read={read}
        now={now}
        onBack={() => showPast(false)}
        onPick={(seq) => {
          close('thread');
          onPick(seq);
        }}
      />
    );
  return (
    <>
      <Title className="pop-h">{title}</Title>
      {children}
      <HistoryRow name={command.label} count={read.data?.length} onOpen={() => showPast(true)} />
    </>
  );
}

/**
 * The button of a popover that stands on the input box rather than on the button. Not Popover.Trigger: in
 * development React attaches refs twice, the Trigger's own anchor (a button soon replaced) then wins over the
 * input box, and the popover opens at the window's top left.
 */
export function useOpener(open: boolean, change: (open: boolean) => void) {
  const button = useRef<HTMLButtonElement>(null);
  // Closed by a press elsewhere: the focus stays where that press put it.
  const elsewhere = useRef(false);
  return {
    button: {
      ref: button,
      type: 'button' as const,
      'aria-expanded': open,
      onClick: () => {
        elsewhere.current = false;
        change(!open);
      },
    },
    onInteractOutside: (event: Event) => {
      // The button closes it on its own click.
      if (button.current?.contains(event.target as Node)) event.preventDefault();
      else elsewhere.current = true;
    },
    /** Back to the button, as Popover.Trigger does. */
    refocus: (event: Event) => {
      event.preventDefault();
      if (!elsewhere.current) button.current?.focus({ preventScroll: true });
    },
  };
}

/**
 * 「命令」 (kb/plans/2026-12-17-overview-command/index.md「入口」, Q79): one button for every command, the menu
 * standing on the input's top edge. The phone's, in place of the old 「Recap」; the desktop's when the line under
 * the input has no room for a button each. A row opens the command's window.
 */
export function CommandMenu({
  items,
  first,
  autopilot,
  phone,
  open,
  onOpenChange,
  box,
  onPick,
}: {
  items: readonly Command[];
  /** Above the commands, what is not one: the phone's Autopilot. */
  first?: ReactNode;
  /** The level's name while Autopilot is on: the phone's button shows that it is. */
  autopilot?: string;
  phone: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What the menu stands above. */
  box: RefObject<HTMLElement | null>;
  onPick: (key: CommandKey) => void;
}) {
  const opener = useOpener(open, onOpenChange);
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Anchor virtualRef={box as RefObject<HTMLElement>} />
      <button
        {...opener.button}
        className={phone ? 'rc-ph' : 'rc-btn cmd-btn'}
        aria-haspopup="menu"
        aria-label={autopilot && `命令，Autopilot：${autopilot}`}
      >
        {autopilot ? <Wheel on /> : null}
        命令
      </button>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={phone ? 2 : 6}
          collisionPadding={phone ? 10 : 12}
          role="menu"
          aria-label="命令"
          className="crd cmds"
          style={{ width: 'var(--radix-popover-trigger-width)' }}
          // A finger opened it: no ring on the first row. Keys still move from the menu itself.
          onOpenAutoFocus={(event) => {
            if (!phone) return;
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={opener.onInteractOutside}
        >
          {first}
          {items.map(({ key, icon, label, about, menu }) => (
            <button key={key} type="button" role="menuitem" className="cmd" onClick={() => onPick(key)}>
              <Ic name={icon} />
              <span>
                <b>{label}</b>
                <span className="about">{menu ?? about}</span>
              </span>
            </button>
          ))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The phone's: at the bottom, above its keyboard. */
export function Sheet({ className, ...props }: React.ComponentProps<typeof Dialog.Content>) {
  const inset = useKeyboardInset();
  return (
    <Dialog.Content
      aria-describedby={undefined}
      className={`${className} sheet`}
      style={{ '--keyboard': `${inset}px` } as React.CSSProperties}
      {...props}
    />
  );
}
