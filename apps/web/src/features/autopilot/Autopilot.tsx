import { ChevronRight } from 'lucide-react';
import { Dialog, Popover } from 'radix-ui';
import { type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useAutopilot } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { Sheet, useOpener } from '@/features/coordinator/CommandPanel.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import type { MobileWork } from '@/features/coordinator/use-mobile-work.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import type { AutopilotLevel, AutopilotNow, AutopilotSettings } from '@/lib/api/types.ts';
import {
  type AutopilotChange,
  changed,
  type Length,
  LENGTHS,
  lengthKept,
  lengthName,
  LEVELS,
  levelAt,
  levelName,
  nextWords,
  opensItself,
  partEnds,
  partName,
  tipWords,
  wholePart,
} from '@/lib/autopilot.ts';
import { autopilotFailure } from '@/lib/coordinator-error.ts';
import { formatClock } from '@/lib/format.ts';
import { Wheel } from './AutopilotIcon.tsx';
import { Capsule } from './Capsule.tsx';
import { LevelSlider } from './LevelSlider.tsx';
import './autopilot.css';

// Autopilot under the input (kb/plans/2026-12-30-autopilot-levels/index.md「页面」): the button is a capsule that
// shows the level it is on (Capsule.tsx); its card stands over the input, which does not move. On a phone the 「命令」 menu
// has a row for it, and the card comes from the bottom.

/** Puts this Coordinator on another level, or back to what the working hours say; rejects with why not. */
export type AutopilotSend = (change: AutopilotChange) => Promise<unknown>;

/**
 * Another level shows at once. One change is on its way at a time; of those made meanwhile only the last one goes.
 * What did not work is said in the card, and what holds is shown again.
 */
function useChanging(auto: AutopilotNow, send: AutopilotSend) {
  const [coming, setComing] = useState<AutopilotNow | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  // Which time was chosen: the Server only says until when it is.
  const [length, setLength] = useState<Length | null>(null);
  const waiting = useRef<AutopilotChange | null>(null);
  const busy = useRef(false);
  const run = async () => {
    busy.current = true;
    while (waiting.current) {
      const change = waiting.current;
      waiting.current = null;
      const error = await send(change).then(
        () => null,
        (reason: unknown) => reason ?? new Error('没有回应'),
      );
      if (error !== null && !waiting.current) setFailure(autopilotFailure(error));
      // What was saved reaches the page in a task of its own: let go of before that, the old level would flash up.
      await new Promise((done) => setTimeout(done));
    }
    busy.current = false;
    setComing(null);
    // Who was changed by hand is read with the working hours.
    sync.refreshAutopilot();
  };
  return {
    auto: coming ?? auto,
    failure,
    length,
    change: (change: AutopilotChange, settings: AutopilotSettings | undefined) => {
      setFailure(null);
      setLength(('minutes' in change && change.minutes) || null);
      setComing(changed(coming ?? auto, change, settings, new Date()));
      waiting.current = change;
      if (!busy.current) void run();
    },
  };
}

type Changing = ReturnType<typeof useChanging>;

export function Autopilot({ auto, send, mobile }: { auto: AutopilotNow; send: AutopilotSend; mobile?: MobileWork }) {
  const changing = useChanging(auto, send);
  const [opened, setOpened] = useState(false);
  // Kept while another page is in front, it is closed when the reader comes back.
  useEffect(() => () => setOpened(false), []);
  const opener = useOpener(opened, setOpened);
  const { level } = changing.auto;
  if (mobile)
    return (
      <Dialog.Root open={mobile.layer === 'autopilot'} onOpenChange={() => mobile.closeToWork()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
          <Sheet
            className="crd rc-pop au-card"
            // The phone's keyboard stays down, and no ring on what a finger opened.
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).focus({ preventScroll: true });
            }}
          >
            <Card changing={changing} Title={Dialog.Title} />
          </Sheet>
        </Dialog.Portal>
      </Dialog.Root>
    );
  return (
    <Popover.Root open={opened} onOpenChange={setOpened}>
      <Popover.Anchor virtualRef={opener.button.ref as RefObject<HTMLElement>} />
      <HoverTip tip={opened ? null : <Tip auto={changing.auto} />}>
        <button
          {...opener.button}
          className="autopilot au-button"
          aria-haspopup="dialog"
          aria-label={`Autopilot：${levelName(level)}`}
        >
          <Capsule level={level} />
        </button>
      </HoverTip>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Autopilot"
          className="crd rc-pop au-card"
          onInteractOutside={opener.onInteractOutside}
          onCloseAutoFocus={opener.refocus}
        >
          <Card changing={changing} Title="h2" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Mounted as the hint opens: the working hours are read only then. */
function Tip({ auto }: { auto: AutopilotNow }) {
  const settings = useAutopilot().data;
  return tipWords(auto, settings, new Date(useNow()));
}

/** Where the button will be while the Coordinator is read, or in its place where nothing can be changed. */
export function AutopilotStill() {
  return (
    <span className="autopilot" role="img" aria-label="Autopilot" aria-disabled="true">
      <Capsule level="off" />
    </span>
  );
}

/** First in the phone's 「命令」 menu. */
export function AutopilotRow({ level, onOpen }: { level: AutopilotLevel; onOpen: () => void }) {
  return (
    <button
      type="button"
      role="menuitem"
      className="cmd au-row"
      aria-label={`Autopilot：${levelName(level)}`}
      onClick={onOpen}
    >
      <Capsule level={level} />
      <b>Autopilot</b>
      <span className="au-name">{levelName(level)}</span>
      <ChevronRight size={18} aria-hidden />
    </button>
  );
}

function Card({ changing, Title }: { changing: Changing; Title: typeof Dialog.Title | 'h2' }) {
  const { auto, change, failure, length } = changing;
  const settings = useAutopilot().data;
  const now = new Date(useNow());
  const [preview, setPreview] = useState<AutopilotLevel | null>(null);
  const words = LEVELS[levelAt(preview ?? auto.level)]!;
  const ends = partEnds(auto, settings, now);
  const whole = wholePart(auto, ends);
  const byHand = auto.by === 'user';
  const on = auto.level !== 'off';
  const how = byHand && !on ? '关多久' : '开多久';
  // Nothing to answer with: it cannot be turned on, only off.
  const unable = settings?.deputy.ready === false && !on;
  const never = settings !== undefined && !opensItself(settings.day);
  const pick = (level: AutopilotLevel) => {
    const minutes = lengthKept(auto, ends, length, now);
    change(minutes ? { level, minutes } : { level }, settings);
  };
  const lengthButton = (words: string, pressed: boolean, minutes?: Length) => (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={!byHand}
      onClick={() => change({ level: auto.level, ...(minutes && { minutes }) }, settings)}
    >
      {words}
    </button>
  );
  return (
    <>
      <header>
        <Title>
          <Wheel on={on} />
          Autopilot
        </Title>
        <span>
          现在是{partName(auto)}
          {ends && `，到 ${formatClock(ends.toISOString())}`}
        </span>
      </header>
      <LevelSlider
        level={auto.level}
        label="Autopilot 开到哪一档"
        disabled={unable}
        onPreview={setPreview}
        onPick={pick}
      />
      <dl className="au-what">
        <div>
          <dt>替你定</dt>
          <dd>{words.takes}</dd>
        </div>
        <div>
          <dt>仍然等你</dt>
          <dd>{words.leaves}</dd>
        </div>
      </dl>
      <div className="au-for" role="group" aria-label={how}>
        <span>{how}</span>
        {lengthButton(`整个${partName(auto)}`, whole && (byHand || on))}
        {LENGTHS.map((minutes) => (
          <Keyed key={minutes}>
            {lengthButton(lengthName(minutes), byHand && !whole && length === minutes, minutes)}
          </Keyed>
        ))}
      </div>
      {failure ? (
        <p className="au-fault" role="alert">
          {failure}
        </p>
      ) : null}
      <footer>
        <div>
          {unable ? (
            <>
              <p>现在打不开：没有能运行 deputy 的模型</p>
              <p>先在「模型」里登录一个 Agent</p>
            </>
          ) : (
            <>
              <p>{never ? 'autopilot 不会自己开，只在你手动时开' : 'autopilot 平时跟随工作时间自动开关'}</p>
              <p>{nextWords(auto, settings, now) ?? ' '}</p>
            </>
          )}
        </div>
        {unable ? (
          <Link to={paths.models()}>查看模型</Link>
        ) : byHand && (on || !never) ? (
          <button type="button" onClick={() => change({ follow: true }, settings)}>
            {never ? '现在就关掉' : '现在就回到自动'}
          </button>
        ) : (
          <Link to={paths.autopilot()}>设置工作时段</Link>
        )}
      </footer>
    </>
  );
}

const Keyed = ({ children }: { children: ReactNode }) => children;
