import {
  AlignLeft,
  Files,
  Flag,
  ListTodo,
  type LucideIcon,
  MessageCircleQuestion,
  PanelLeft,
  PanelRight,
  Signpost,
} from 'lucide-react';
import {
  type FocusEvent,
  type PointerEvent,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { CoordinatorQuestion, CoordinatorTaskVNext } from '@/lib/api/types.ts';
import { artifactFiles } from '@/lib/coordinator-artifacts.ts';
import { flagWaits } from '@/lib/coordinator-flags.ts';
import { openGroups } from '@/lib/coordinator-question.ts';
import { waitingFiles, workerReview } from '@/lib/coordinator-reviews.ts';
import type { WorkerView } from '@/lib/coordinator-view.ts';
import { flagRows, railWorkers, stateWords, taskRows } from '@/lib/coordinator-work.ts';
import { RAIL_SPAN, type RailSide } from '@/lib/work-rails.ts';
import { Grip } from '@/components/Grip.tsx';
import { HoverTip } from './HoverTip.tsx';
import { LeftPart, type Part, type PartProps } from './LeftColumn.tsx';
import { Artifacts, RecordLinks, Unfolded, WorkerIcon } from './parts.tsx';
import { useStable } from './stable.ts';
import type { WorkRails } from './use-work-rails.ts';
import { WorkerContext, WorkerSetup } from './WorkerCard.tsx';
import { WorkerRow } from './WorkersColumn.tsx';
import './work-rails.css';

// The columns beside the Thread while they are narrow (kb/docs/coordinator/ui/00-layout.md「两边的窄条」): an icon for
// each part of the Coordinator on the left, one for each Worker on the right. Under the mouse an icon shows on a card
// what the open column has of it; pressed, it opens the column there.

const LEAVE_MS = 150;
const EDGE = 12;

const SIDES: readonly RailSide[] = ['components', 'workers'];
const NAMES: Record<RailSide, string> = { components: '左栏', workers: ' Workers' };

/** Opens a column and makes it narrow again: in the same corner of either. */
export function RailToggle({ side, rails }: { side: RailSide; rails: WorkRails }) {
  const open = rails.shown[side];
  const label = `${open ? '收起' : '展开'}${NAMES[side]}`;
  const Icon = side === 'components' ? PanelLeft : PanelRight;
  const button = useRef<HTMLButtonElement>(null);
  // The one pressed is gone with its column: this one stands for it.
  useEffect(() => {
    if (rails.pressed === side && document.activeElement === document.body)
      button.current?.focus({ preventScroll: true });
  }, []);
  return (
    <HoverTip tip={label} named>
      <button
        ref={button}
        type="button"
        className="ib link wr-toggle"
        aria-expanded={open}
        aria-label={label}
        onClick={() => (open ? rails.close(side) : rails.open(side, 'user'))}
      >
        <Icon size={16} />
      </button>
    </HoverTip>
  );
}

/** The lines the open columns are pulled by: beside them, so that what a column holds and how far it is scrolled is nothing to them. */
export function RailGrips({ rails }: { rails: WorkRails }) {
  return SIDES.filter((side) => rails.shown[side]).map((side) => (
    <Grip
      key={side}
      name={side === 'components' ? '左栏的宽度' : 'Workers 栏的宽度'}
      className={`rail-grip of-${side}`}
      edge={side === 'components' ? 'right' : 'left'}
      width={rails.widths[side]}
      {...RAIL_SPAN[side]}
      most={rails.most[side]}
      change={(width) => rails.resize(side, width)}
      keep={(width) => rails.keep(side, width)}
    />
  ));
}

/** A rail of a Coordinator that is not read yet: where the icons will be. Whose Workers, nothing says. */
export function StillRail({ side }: { side: RailSide }) {
  const Icon = side === 'components' ? PanelLeft : PanelRight;
  return (
    <aside className={`col ${side === 'components' ? 'left' : 'right'} wr`} aria-hidden="true">
      <header className="head">
        <span className="ib wr-toggle">
          <Icon size={16} />
        </span>
      </header>
      <div className="wr-in">
        {side === 'components' &&
          (['status', 'flags', 'tasks', 'artifacts', 'decisions'] as const).map((part) => {
            const { Icon } = PARTS[part];
            return (
              <span key={part} className="wr-ic none">
                <Icon size={16} />
              </span>
            );
          })}
      </div>
    </aside>
  );
}

/** The one card of a rail, beside the icon it is open for. */
function useRailCard() {
  const [open, setOpen] = useState<{ key: string; top: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stop = () => clearTimeout(timer.current);
  const hide = useStable(() => {
    stop();
    setOpen(null);
  });
  const leave = useStable(() => {
    stop();
    timer.current = setTimeout(() => setOpen(null), LEAVE_MS);
  });
  useEffect(() => stop, []);
  const icon = (key: string) => ({
    'data-on': open?.key === key ? '' : undefined,
    onPointerEnter: (event: PointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'mouse' || event.buttons !== 0) return;
      stop();
      setOpen({ key, top: event.currentTarget.getBoundingClientRect().top });
    },
    onPointerLeave: leave,
  });
  return { open, icon, stop, leave, hide };
}

function RailCard({
  side,
  label,
  card,
  children,
}: {
  side: RailSide;
  label: string;
  card: ReturnType<typeof useRailCard>;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const top = card.open!.top;
  useLayoutEffect(() => {
    const node = box.current;
    const page = node?.closest<HTMLElement>('.crd');
    if (!node || !page) return;
    const place = () => {
      const from = top - page.getBoundingClientRect().top - 6;
      const least = Math.max(EDGE, Math.min(from, page.clientHeight - node.offsetHeight - EDGE));
      // Clear of the window's own buttons, where they are on the page.
      node.style.top = `max(${least}px, var(--win-h) + 4px)`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(node);
    return () => observer.disconnect();
  }, [top]);
  // What is pressed on it opens elsewhere, and takes the focus there: the card is done. A menu of its own is still it.
  const away = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(away.current), []);
  const blur = (event: FocusEvent) => {
    if (event.relatedTarget) away.current = setTimeout(card.hide);
  };
  return (
    <div
      ref={box}
      role="group"
      aria-label={label}
      className={`wr-card ${side === 'components' ? 'left' : 'right wk-card'}`}
      onPointerEnter={card.stop}
      onPointerLeave={card.leave}
      onBlur={blur}
      onFocus={() => clearTimeout(away.current)}
    >
      <Unfolded value={true}>{children}</Unfolded>
    </div>
  );
}

const PARTS: Record<Part, { name: string; Icon: LucideIcon }> = {
  status: { name: 'Status', Icon: AlignLeft },
  flags: { name: 'Flags', Icon: Flag },
  questions: { name: 'Questions', Icon: MessageCircleQuestion },
  tasks: { name: 'Tasks', Icon: ListTodo },
  artifacts: { name: 'Artifacts', Icon: Files },
  decisions: { name: 'Decisions', Icon: Signpost },
};

interface Standing {
  part: Part;
  /** How many there are now; null where a number says nothing. */
  count: number | null;
  /** Nothing in it. */
  none: boolean;
  /** Something in it waits for the user. */
  waits: boolean;
}

/** What the icons say of each part, top to bottom. Never asked anything, no Questions. */
function standings({ status, flags, questions, tasks, artifacts, decisions }: PartProps, waiting: number): Standing[] {
  const open = flagRows(flags);
  const asked = openGroups(questions).length;
  const files = artifactFiles(artifacts).length;
  const at = (part: Part, count: number | null, none: boolean, waits = false) => ({ part, count, none, waits });
  return [
    at('status', null, !status.goal && !status.summary && !status.next),
    at('flags', open.length, open.length === 0, open.some(flagWaits)),
    ...(questions.length > 0 ? [at('questions', asked, false, asked > 0)] : []),
    at('tasks', taskRows(tasks).open.length, tasks.length === 0),
    at('artifacts', files, files === 0, waiting > 0),
    at('decisions', decisions.length, decisions.length === 0),
  ];
}

export function ComponentsRail({
  rails,
  onPart,
  settings,
  ...props
}: PartProps & {
  rails: WorkRails;
  /** An icon was pressed: the column opens at this part. */
  onPart: (part: Part) => void;
  settings: ReactNode;
}) {
  const card = useRailCard();
  const { reviews, list } = useContext(Artifacts);
  const shown = card.open?.key as Part | undefined;
  return (
    <aside className="col left wr" aria-label="Coordinator 的 component">
      <header className="head">
        <RailToggle side="components" rails={rails} />
      </header>
      <div className="scroll wr-in">
        {standings(props, waitingFiles(reviews, list).length).map(({ part, count, none, waits }) => {
          const { name, Icon } = PARTS[part];
          return (
            <button
              key={part}
              type="button"
              className={`wr-ic${waits ? ' amber' : none ? ' none' : ''}`}
              aria-label={`${name}${count ? ` ${count}` : ''}${waits ? '，等你处理' : ''}`}
              onClick={() => onPart(part)}
              {...card.icon(part)}
            >
              <Icon size={16} />
              {count ? <span aria-hidden="true">{count}</span> : null}
            </button>
          );
        })}
        {settings}
      </div>
      {shown && (
        <RailCard key={shown} side="components" label={PARTS[shown].name} card={card}>
          <div className="scroll lbody">
            <LeftPart part={shown} {...props} />
          </div>
        </RailCard>
      )}
    </aside>
  );
}

export function WorkersRail({
  rails,
  workers,
  tasks,
  questions,
  ended,
  endedAt,
  now,
  onWorker,
  onSwitch,
}: {
  rails: WorkRails;
  workers: readonly WorkerView[];
  tasks: readonly CoordinatorTaskVNext[];
  questions: readonly CoordinatorQuestion[];
  ended: boolean;
  endedAt: string | null;
  now: Date;
  /** An icon was pressed: the column opens in this Worker's session. */
  onWorker: (name: string) => void;
  onSwitch?: (name: string) => Promise<void>;
}) {
  const card = useRailCard();
  const { reviews, list } = useContext(Artifacts);
  const records = useContext(RecordLinks);
  const standing = railWorkers(workers);
  const shown = standing.find(({ name }) => name === card.open?.key);
  return (
    <aside className="col right wr" aria-label="Workers">
      <header className="head">
        <RailToggle side="workers" rails={rails} />
      </header>
      <div className="scroll wr-in">
        {standing.map((worker) => (
          <button
            key={worker.name}
            type="button"
            className="wr-ic"
            aria-label={`${worker.name}，${stateWords(worker)}`}
            onClick={() => onWorker(worker.name)}
            {...card.icon(worker.name)}
          >
            <WorkerIcon worker={worker} />
          </button>
        ))}
      </div>
      {shown && (
        <RailCard key={shown.name} side="workers" label={shown.name} card={card}>
          <WorkerRow
            worker={shown}
            {...{ workers, tasks, questions, now }}
            review={workerReview(shown.name, waitingFiles(reviews, list))?.words}
            onOpen={onWorker}
            onTask={records ? (n) => records.open(`T${n}`) : undefined}
            showTools
          />
          <WorkerContext worker={shown} ended={ended} endedAt={endedAt} onSwitch={onSwitch} />
          <dl className="wc-dl">
            <WorkerSetup worker={shown} />
          </dl>
        </RailCard>
      )}
    </aside>
  );
}
