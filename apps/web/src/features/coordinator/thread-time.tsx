import { Check, Copy } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { TimeMark } from '../../lib/coordinator-time-marks.ts';
import { COPY_FAILED, copyText } from '../../lib/copy-text.ts';
import { clockOn, dayLine, formatClock, fullTime } from '../../lib/format.ts';

// The Thread's times (kb/docs/coordinator/ui/02-work.md「时间」): each entry's, shown on hover or always
// (the view setting, CSS alone), the marks where the day changes or an hour went by, and the reply's copy button.
// The full time and the copy button's words are the one hint of the Thread (HoverTip.tsx `ThreadTips`).

/**
 * The day the Thread is read on, the same object all day: the blocks are skipped while their props stay, and
 * only the times read it (apps/web/AGENTS.md: `now` stays out of what every block reads).
 */
export const ThreadToday = createContext<Date>(new Date());

/** Today, changing only as the day does. */
export function useToday(now: Date): Date {
  const day = now.toDateString();
  return useMemo(() => new Date(day), [day]);
}

/** An entry's time: 「14:32」, 「昨天 14:32」…; the full time on hover. */
export function When({ at }: { at: string }) {
  const today = useContext(ThreadToday);
  return (
    <time className="tm" dateTime={at} data-full={fullTime(at)}>
      {clockOn(at, today)}
    </time>
  );
}

/** Room as wide as `When` at the same time, for what stands beside it in a layer over the row. */
export function WhenRoom({ at }: { at: string }) {
  const today = useContext(ThreadToday);
  return <span className="tm-room" data-time={clockOn(at, today)} aria-hidden />;
}

/** Above a piece: the day's line, or the time a block began an hour or more after what came before it. */
export function TimeMarkLine({ mark }: { mark: TimeMark }) {
  const today = useContext(ThreadToday);
  return mark.kind === 'day' ? (
    <div className="th-mark day" role="separator">
      <span>{dayLine(mark.at, today)}</span>
    </div>
  ) : (
    <div className="th-mark" role="separator">
      <span>{formatClock(mark.at)}</span>
    </div>
  );
}

const COPIED_MS = 1500;

function realWait(ms: number, done: () => void): () => void {
  const timer = setTimeout(done, ms);
  return () => clearTimeout(timer);
}

/**
 * Copies the reply as written (its Markdown), or the user's own words. A tick says it went, for a moment; `wait` is the timer, given
 * by a test so that no real time passes.
 */
export function CopyReply({
  text,
  label = '复制这条回复',
  wait = realWait,
}: {
  text: string;
  label?: string;
  wait?: (ms: number, done: () => void) => () => void;
}) {
  const [result, setResult] = useState<{ tip: string; copied: boolean }>();
  useEffect(() => (result ? wait(COPIED_MS, () => setResult(undefined)) : undefined), [result, wait]);
  return (
    <button
      type="button"
      className={`cp${result?.copied ? ' done' : ''}`}
      aria-label={label}
      data-tip={result?.tip ?? '复制'}
      onClick={() => {
        void copyText(text).then(
          () => setResult({ tip: '已复制', copied: true }),
          () => setResult({ tip: COPY_FAILED, copied: false }),
        );
      }}
    >
      {result?.copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
    </button>
  );
}
