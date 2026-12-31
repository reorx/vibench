import { createContext, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react';
import { useEntryState } from '../../app/entry-memory.ts';
import { type PeerMessage, PEERS_KEPT, splitRun } from '../../lib/coordinator-fold.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { clockOn, formatClock, fullTime } from '../../lib/format.ts';
import { CallFolds } from './CallFold.tsx';
import { Ic, WorkerName } from './parts.tsx';
import { useRowSelection } from './Reply.tsx';
import { ThreadToday, When } from './thread-time.tsx';

export const PeerNavigation = createContext<{
  phone: boolean;
  target?: number;
  onPeer?: (entry: PeerMessage) => void;
}>({ phone: false });

interface Names {
  workers: readonly WorkerView[];
  onWorker: (name: string, session?: number) => void;
}

export function PeerRun({
  entries,
  wrap,
  ...names
}: Names & {
  entries: PeerMessage[];
  wrap: (entry: PeerMessage, child: ReactNode) => ReactNode;
}) {
  const { target } = useContext(PeerNavigation);
  const { settle } = useContext(CallFolds);
  // Keep these together so closing the middle can close just its expanded rows, even after a batch moves.
  const key = 'peer-run:' + entries[0]!.seq;
  const [expanded, setExpanded] = useEntryState(key, false);
  const [held, setHeld] = useEntryState(key + ':lines', '');
  const opened = new Set(held.split(' ').filter(Boolean).map(Number));
  const keep = expanded ? undefined : entries.find((e, i) => i >= PEERS_KEPT && opened.has(e.seq));
  const { head, middle, tail } = splitRun(entries, keep?.seq);
  const inside = middle.some((e) => e.seq === target);
  if (inside && !expanded) setExpanded(true);
  if (target && !opened.has(target) && entries.some((e) => e.seq === target)) {
    setHeld([...opened, target].join(' '));
  }
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!pressed.current) return;
    settle();
    if (
      pressed.current.getBoundingClientRect().top <
      (pressed.current.closest('.scroll')?.getBoundingClientRect().top ?? 0)
    )
      pressed.current.scrollIntoView({ block: 'start' });
    pressed.current = null;
  }, [held, expanded, settle]);
  const line = (entry: PeerMessage) =>
    wrap(
      entry,
      <PeerLine
        key={entry.seq}
        {...names}
        entry={entry}
        open={opened.has(entry.seq)}
        toggle={(node) => {
          pressed.current = node;
          if (!opened.delete(entry.seq)) opened.add(entry.seq);
          setHeld([...opened].join(' '));
        }}
      />,
    );
  return (
    <>
      {head.map(line)}
      {middle.length > 0 && (
        <div
          data-anchor={expanded ? undefined : middle[0]!.seq}
          data-holds={expanded ? undefined : middle.map((e) => e.seq).join(' ')}
        >
          <button
            type="button"
            className="th-row th-fold"
            aria-expanded={expanded}
            onClick={(event) => {
              pressed.current = event.currentTarget;
              if (expanded) {
                for (const e of middle) opened.delete(e.seq);
                setHeld([...opened].join(' '));
              }
              setExpanded(!expanded);
            }}
          >
            <Ic name="chev" />
            <span className="n">
              {expanded ? '收起中间' : '中间还有'} {middle.length} 条消息
            </span>
            <span className="end">
              <span className="tm">
                {formatClock(middle[0]!.at)}–{formatClock(middle.at(-1)!.at)}
              </span>
            </span>
          </button>
        </div>
      )}
      {expanded && middle.map(line)}
      {tail.map(line)}
    </>
  );
}

function PeerLine({
  entry,
  workers,
  onWorker,
  open,
  toggle,
}: Names & {
  entry: PeerMessage;
  open: boolean;
  toggle: (node: HTMLElement) => void;
}) {
  const { phone, onPeer } = useContext(PeerNavigation);
  const words = useRef<HTMLSpanElement>(null);
  const selection = useRowSelection();
  const text = entry.content.text;
  const [cut, setCut] = useState(false);
  useLayoutEffect(() => {
    const node = words.current;
    if (!node || open || phone) return;
    const measure = () => setCut(node.scrollWidth > node.clientWidth || /[\r\n]/.test(text));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [open, phone, text]);
  const active = phone || cut || open;
  const time = clockOn(entry.at, useContext(ThreadToday));
  const visit = entry.inputSession && onPeer ? () => onPeer(entry) : undefined;
  return (
    <div className="rw">
      <div
        className={'th-row peer-line' + (open ? ' open' : active ? ' expandable' : '')}
        onPointerDown={selection.remember}
        onClick={(event) => {
          if (active && !selection.ignore(event)) toggle(event.currentTarget);
        }}
      >
        <Ic name="peers" />
        <div className="wl">
          <WorkerName
            name={entry.from}
            className="who"
            workers={workers}
            onWorker={(name) => onWorker(name, entry.session?.n)}
          />
          <span className="to">→</span>
          <WorkerName
            name={entry.to}
            className="who"
            workers={workers}
            onWorker={(name) => onWorker(name, entry.inputSession?.n)}
          />
          <span className="colon">：</span>
          <span
            className="words full"
            ref={words}
            role={active ? 'button' : undefined}
            tabIndex={active ? 0 : undefined}
            aria-expanded={active ? open : undefined}
            onKeyDown={(event) => {
              if (active && (event.key === 'Enter' || event.key === ' ')) {
                event.preventDefault();
                toggle(event.currentTarget.closest<HTMLElement>('.peer-line')!);
              }
            }}
          >
            {text}
          </span>
        </div>
        {visit ? (
          <button
            type="button"
            className="tm"
            onClick={visit}
            data-tip={fullTime(entry.at) + '\n点一下，在 ' + entry.to + ' 的会话里看这条'}
            aria-label={time + '，在 ' + entry.to + ' 的会话里看这条'}
          >
            <time dateTime={entry.at}>{time}</time>
          </button>
        ) : (
          <When at={entry.at} />
        )}
      </div>
      {open && phone && visit && (
        <div className="tapbar">
          <button type="button" onClick={visit}>
            在 {entry.to} 的会话里看
          </button>
        </div>
      )}
    </div>
  );
}
