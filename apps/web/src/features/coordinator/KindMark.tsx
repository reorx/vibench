import { REPORT_KINDS, type ReportKind } from '@/lib/report-kinds.ts';
import './kind-mark.css';

const DOC = 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z';

/**
 * A plan or a result, wherever a file is listed: hollow with a ring, nothing of it done yet; solid with a tick, done.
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
            <path className="doc" d={DOC} />
            <path className="doc" d="M14 3v5h5" />
            <circle className="doc" cx="12" cy="14.6" r="2.7" />
          </>
        ) : (
          <>
            <path className="solid" d={DOC} />
            <path className="tick" d="m8.6 14 2.5 2.5 4.5-4.7" />
          </>
        )}
      </svg>
    </span>
  );
}
