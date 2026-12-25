import { type MouseEvent, useContext } from 'react';
import type { CoordinatorQuestion } from '../../lib/api/types.ts';
import {
  answerRange,
  askBar,
  cancelWords,
  cardHead,
  changeable,
  closedWords,
  deputyWords,
  groupHead,
  groupWaiting,
  groupWaits,
  optionKey,
  questionState,
  type QuestionGroup,
  type QuestionState,
  STATE_WORDS,
} from '../../lib/coordinator-question.ts';
import type { ThreadEntry } from '../../lib/coordinator-thread.ts';
import { shortSpan } from '../../lib/coordinator-work.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { ChangeQuestion, GoQuestion, WorkerRef } from './parts.tsx';

// The group card, the 「等你回答」 bar and what one Question is asked with (ui/02-work.md「答题卡」「底部」).
// The Questions of one call are a group: where the Router asked, and in the session of the Worker they
// were asked for, stands one small card that only shows them; they are answered on the panel
// (AnswerPanel.tsx), which the card and a row of the bar open. Display only, like the rest of the page.

/** One Thread entry in full: a Worker or Router reply behind the group. */
export type ReadEntry = (seq: number) => Promise<ThreadEntry>;

export const groupRange = (group: QuestionGroup) => answerRange(group.questions.map(({ n }) => `Q${n}`));

/** The Worker a group was asked for, leading to its session. */
export function AskedFor({
  name,
  workers,
  onWorker,
}: {
  name: string;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
}) {
  return <WorkerRef name={name} workers={workers} onWorker={onWorker} />;
}

const STATE_ICON: Record<QuestionState, string> = {
  proposed: 'si si-todo',
  open: 'si si-waiting_user',
  judging: 'si si-working',
  answered: 'si si-done',
  decided: 'si si-done',
  left: 'si si-todo',
  unsent: 'si si-todo',
  skipped: 'si si-todo',
  cancelled: 'si si-dropped',
};

export function QuestionIcon({ state }: { state: QuestionState }) {
  return <span className={STATE_ICON[state]} role="img" aria-label={STATE_WORDS[state]} />;
}

export function GroupCard({
  group,
  ended,
  workers,
  onWorker,
  onOpen,
}: {
  group: QuestionGroup;
  /** The Coordinator ended: nothing can be answered. */
  ended: boolean;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  /** Opens the panel for this group; without it the card only shows. */
  onOpen?: (group: QuestionGroup) => void;
}) {
  const open = !ended && onOpen && groupWaits(group) ? () => onOpen(group) : undefined;
  // Once nothing of it can be answered, each Question opens for itself.
  const read = useContext(GoQuestion);
  const change = useContext(ChangeQuestion);
  // The whole card opens the panel; its own links and buttons do what they say.
  const clicked = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest('button, a')) open?.();
  };
  return (
    <section
      className={`gcard${open ? ' open' : ''}`}
      aria-label={`问题组 ${groupRange(group)}`}
      data-group={group.askedEntry}
      tabIndex={-1}
      onClick={clicked}
    >
      <div className="g-head">
        <span>{cardHead(group.questions.length)}</span>
        {group.forWorker ? (
          <span>
            · 来自 <AskedFor name={group.forWorker} workers={workers} onWorker={onWorker} />
          </span>
        ) : null}
      </div>
      <ul className="g-rows">
        {group.questions.map((question) => {
          const words = closedWords(question, ended) ?? deputyWords(question);
          const why = cancelWords(question);
          const row = (
            <>
              <QuestionIcon state={ended ? question.status : questionState(question, ended)} />
              <span className="id">Q{question.n}</span>
              <span className="g-words">
                <span className="g-q">{question.question}</span>
                {words ? <span className="g-a">{words}</span> : null}
                {why ? <span className="g-why">{why}</span> : null}
              </span>
            </>
          );
          const look = `g-row ${question.status}`;
          const took = !ended && change && changeable(question);
          if (!took && (open || !read))
            return (
              <li key={question.n} className={look} data-question={question.n}>
                {row}
              </li>
            );
          return (
            <li key={question.n} className={took ? 'g-took' : undefined} data-question={question.n}>
              {open || !read ? (
                <div className={look}>{row}</div>
              ) : (
                <button type="button" className={look} aria-haspopup="dialog" onClick={() => read(question.n)}>
                  {row}
                </button>
              )}
              {took ? (
                <button
                  type="button"
                  className="g-change"
                  aria-label={`改 Q${question.n}`}
                  onClick={() => change(question.n)}
                >
                  改
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {open ? (
        <button type="button" className="g-go" onClick={open}>
          去回答
        </button>
      ) : null}
    </section>
  );
}

export function OptionWords({ question, index }: { question: CoordinatorQuestion; index: number }) {
  const option = question.options[index]!;
  return (
    <>
      <span className="key">{optionKey(index)}</span>
      <span className="o-words">
        <span className="o-label">{option.name}</span>
        {question.recommend === option.name ? <span className="rec">建议</span> : null}
        {option.description ? <span className="o-desc">{option.description}</span> : null}
      </span>
    </>
  );
}

/** 「等你回答」: right above the input, a line for each of the three groups that waited longest (D140). */
export function AskBar({
  questions,
  now,
  onOpen,
}: {
  questions: readonly CoordinatorQuestion[];
  now: Date;
  onOpen?: (group: QuestionGroup) => void;
}) {
  const { rows, more } = askBar(questions);
  if (rows.length === 0) return null;
  return (
    <div className="asks" role="group" aria-label="等你回答">
      {rows.map((group) => {
        const head = groupHead(groupWaiting(group));
        return (
          <button key={group.askedEntry} type="button" className="ask" onClick={() => onOpen?.(group)}>
            <span className="si si-waiting_user" aria-hidden="true" />
            <span className="ask-t">
              <span className="w">{head.who}</span>
              {head.question}
            </span>
            <span className="ask-tm">{shortSpan(group.since, now)}</span>
          </button>
        );
      })}
      {more > 0 ? <p className="ask-more">还有 {more} 组</p> : null}
    </div>
  );
}
