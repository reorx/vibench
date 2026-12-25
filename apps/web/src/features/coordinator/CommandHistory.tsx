import type { ReactNode } from 'react';
import type { useCoordinatorCards } from '@/app/coordinator-queries.ts';
import { cardRow } from '../../lib/coordinator-cards.ts';
import { errorWords } from '../../lib/coordinator-error.ts';
import { Ic } from './parts.tsx';

// The Recaps or the Overviews made before, in the window of their command (CommandPanel.tsx): the row that leads
// to them, and the list it leads to.

/** The last row of the first level. It keeps its height with none made; `count` undefined: not known. */
export function HistoryRow({ name, count, onOpen }: { name: string; count: number | undefined; onOpen: () => void }) {
  if (count === 0)
    return (
      <button type="button" className="cp-more" disabled>
        还没有做过 {name}
      </button>
    );
  return (
    <button type="button" className="cp-more" onClick={onOpen}>
      查看历史
      {count === undefined ? null : <span className="n">{count} 条</span>}
      <Ic name="chev" />
    </button>
  );
}

/** The second level: every one of them, the latest on top, pressed to go to its card in the Thread. */
export function CommandHistory({
  name,
  title,
  read,
  now,
  onBack,
  onPick,
}: {
  name: string;
  title: ReactNode;
  read: ReturnType<typeof useCoordinatorCards>;
  now: Date;
  onBack: () => void;
  onPick: (seq: number) => void;
}) {
  const { data: cards, error, isFetching, refetch } = read;
  return (
    <>
      <div className="cp-head">
        <button type="button" className="cp-back" aria-label="返回" onClick={onBack}>
          <Ic name="chev" />
        </button>
        {title}
        {cards ? <span className="n">{cards.length} 条</span> : null}
      </div>
      {cards && cards.length > 0 ? (
        <ul className="cp-rows">
          {cards
            .map((card) => cardRow(card, now))
            .map(({ seq, time, text }) => (
              <li key={seq}>
                <button type="button" className="cp-row" onClick={() => onPick(seq)}>
                  <time>{time}</time>
                  <span className="h">{text}</span>
                </button>
              </li>
            ))}
        </ul>
      ) : cards ? (
        <p className="cp-none">还没有做过 {name}</p>
      ) : error && !isFetching ? (
        <p className="cp-none" role="alert">
          历史没读出来：{errorWords(error)}{' '}
          <button type="button" className="lnk" onClick={() => void refetch()}>
            再试一次
          </button>
        </p>
      ) : (
        <p className="cp-none" role="status">
          正在读历史
        </p>
      )}
    </>
  );
}
