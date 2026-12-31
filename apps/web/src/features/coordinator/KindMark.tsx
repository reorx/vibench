import { REPORT_KINDS, type ReportKind } from '@/lib/report-kinds.ts';
import './kind-mark.css';

const BOX =
  'M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z';

/**
 * A plan or a result, wherever a file is listed: a pair of compasses, hollow, still being drawn; a box, solid, made and
 * handed over.
 * What it is and no more: what the user did with it stands after its title. `waits`: for the user. `named`: the words
 * are beside it already.
 */
export function KindMark({ kind, waits, named }: { kind: ReportKind; waits?: boolean; named?: boolean }) {
  return (
    <span
      className={`kd${waits ? ' amber' : ''}`}
      {...(named ? { 'aria-hidden': true } : { role: 'img', 'aria-label': REPORT_KINDS[kind].name })}
    >
      <svg viewBox="0 0 24 24" aria-hidden>
        {kind === 'plan' ? (
          <>
            <path className="line" d="m12.99 6.74 1.93 3.44" />
            <path className="line" d="M19.136 12a10 10 0 0 1-14.271 0" />
            <path className="line" d="m21 21-2.16-3.84" />
            <path className="line" d="m3 21 8.02-14.26" />
            <circle className="line" cx="12" cy="5" r="2" />
          </>
        ) : (
          <>
            <path className="solid" d={BOX} />
            <path className="edge" d="M12 21V12" />
            <path className="edge" d="M4.2 7.5 12 12l7.8-4.5" />
          </>
        )}
      </svg>
    </span>
  );
}
