import { cn } from 'cn';
import {
  ArrowUp,
  ChevronRight,
  CircleArrowUp,
  CircleCheck,
  Clock,
  Hand,
  LoaderCircle,
  PencilLine,
  TriangleAlert,
  Undo2,
  Unplug,
} from 'lucide-react';
import { useState } from 'react';
import { COPY_FAILED, copyText } from '@/lib/copy-text.ts';
import { type Fact, notePieces, type Piece, type UpdateButton, type UpdateIcon } from '@/lib/update-view.ts';
import { useUpdateScope } from './update-scope.ts';
import './update.css';

// The pieces the update's strip, card and panel are made of. The words come with the view (lib/update-view.ts).

const ICONS = {
  up: CircleArrowUp,
  ring: LoaderCircle,
  ok: CircleCheck,
  bad: TriangleAlert,
  back: Undo2,
  pen: PencilLine,
};

export function StateIcon({ name }: { name: UpdateIcon }) {
  const Icon = ICONS[name];
  return <Icon aria-hidden className={cn('u-i', name === 'ring' && 'u-spin')} />;
}

const FACTS = { clock: Clock, cut: Unplug, hand: Hand, pen: PencilLine };

export function Facts({ facts }: { facts: Fact[] }) {
  return (
    <ul className="u-facts">
      {facts.map(({ icon, text, small, warn }) => {
        const Icon = FACTS[icon];
        return (
          <li key={icon} className={warn ? 'warn' : undefined}>
            <Icon aria-hidden className="u-i" />
            {text}
            {small && <small>{small}</small>}
          </li>
        );
      })}
    </ul>
  );
}

export function Pieces({ pieces }: { pieces: Piece[] }) {
  return pieces.map((piece, at) =>
    typeof piece === 'string' ? (
      piece
    ) : 'code' in piece ? (
      <code key={at}>{piece.code}</code>
    ) : 'strong' in piece ? (
      <b key={at}>{piece.strong}</b>
    ) : (
      <i key={at} className="wide">
        {piece.wide}
      </i>
    ),
  );
}

/** `short`: two lines each at most, on the card. */
export function Notes({ notes, short = false }: { notes: string[]; short?: boolean }) {
  return (
    <ul className={cn('u-notes', short && 'short')}>
      {notes.map((note) => (
        <li key={note}>
          <Pieces pieces={notePieces(note)} />
        </li>
      ))}
    </ul>
  );
}

/** percent null: it moves to and fro. */
export function Bar({ percent }: { percent: number | null }) {
  return (
    <div
      role="progressbar"
      aria-label="进度"
      aria-valuenow={percent ?? undefined}
      className={cn('u-bar', percent === null && 'any')}
    >
      {/* Two of them: the known one does not slide from where the other was. */}
      <i key={percent === null ? 'any' : 'known'} style={percent === null ? undefined : { width: `${percent}%` }} />
    </div>
  );
}

/** Does what it says; the one whose request is on its way turns, and none of them can be pressed again meanwhile. */
export function Act({ button, className }: { button: UpdateButton; className?: string }) {
  const { act, busy } = useUpdateScope();
  const { label, look } = button;
  const does = button.act;
  if (does.do === 'copy') return <Copy text={does.text} label={label} look={look} className={className} />;
  const turning = busy === does.do;
  const waits = busy !== undefined && does.do !== 'open' && does.do !== 'close';
  return (
    <button
      type="button"
      className={cn('u-b', look, className)}
      aria-disabled={waits || undefined}
      aria-busy={turning || undefined}
      onClick={() => act(does)}
    >
      {turning && <LoaderCircle aria-hidden className="u-i u-spin" />}
      {label}
    </button>
  );
}

export function Copy({
  text,
  label = '复制',
  look,
  className,
}: {
  text: string;
  label?: string;
  look?: UpdateButton['look'];
  className?: string;
}) {
  const [said, setSaid] = useState<string>();
  const copy = async () => {
    try {
      await copyText(text);
      setSaid('已复制');
    } catch {
      setSaid(COPY_FAILED);
    }
  };
  return (
    <button type="button" className={cn('u-b', look, className)} onClick={() => void copy()}>
      {said ?? label}
    </button>
  );
}

export function Command({ text, title }: { text: string; title?: string }) {
  return (
    <div>
      {title && <h3>{title}</h3>}
      <div className="u-cmd">
        <code title={text}>{text}</code>
        <Copy text={text} />
      </div>
    </div>
  );
}

export const More = () => <ChevronRight aria-hidden className="u-i" />;

/** A new version, not looked at yet: at the corner of the menu button, or of the way home. */
export const Badge = () => (
  <span className="u-badge" data-slot="update-dot">
    <ArrowUp aria-hidden />
  </span>
);

/** The same arrow, before the title of the card. */
export const Mark = () => (
  <span className="u-mark">
    <ArrowUp aria-hidden className="u-i" />
  </span>
);
