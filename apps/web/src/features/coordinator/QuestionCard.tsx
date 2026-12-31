import { Undo2 } from 'lucide-react';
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
  isReturned,
  isUnsure,
  optionKey,
  questionState,
  type QuestionGroup,
  type QuestionState,
  returnedWords,
  STATE_WORDS,
} from '../../lib/coordinator-question.ts';
import type { ThreadEntry } from '../../lib/coordinator-thread.ts';
import { shortSpan } from '../../lib/coordinator-work.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { feedbackOf, feedbackWords, trialLine } from '../../lib/question-feedback.ts';
import { ChangeQuestion, GoQuestion, Inline, RecordLinks, WorkerRef } from './parts.tsx';
import { QuestionTrial } from './QuestionFeedback.tsx';
import './deputy.css';

// The group card, the 「等你回答」 bar and what one Question is asked with (ui/02-work.md「答题卡」「底部」).
// The Questions of one call are a group: where the Router asked, and in the session of the Worker they
// were asked for, stands one small card that only shows them; they are answered on the panel
// (AnswerPanel.tsx), which the card and a row of the bar open. Display only, like the rest of the page.

/** One Thread entry in full: a Worker or Router reply behind the group. */
export type ReadEntry = (seq: number) => Promise<ThreadEntry>;

const NO_WORKERS: readonly WorkerView[] = [];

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
  returned: 'g-back',
  left: 'si si-todo',
  unsent: 'si si-todo',
  skipped: 'si si-todo',
  cancelled: 'si si-dropped',
};

/** After what the deputy chose without being sure of it. */
export function Unsure({ question }: { question: CoordinatorQuestion }) {
  return isUnsure(question) ? <em className="dd-unsure">没把握</em> : null;
}

export function QuestionIcon({ state }: { state: QuestionState }) {
  if (state === 'returned')
    return (
      <span className={STATE_ICON.returned} role="img" aria-label={STATE_WORDS.returned}>
        <Undo2 size={14} aria-hidden />
      </span>
    );
  return <span className={STATE_ICON[state]} role="img" aria-label={STATE_WORDS[state]} />;
}

export function GroupCard({
  group,
  all,
  ended,
  workers,
  onWorker,
  onOpen,
}: {
  group: QuestionGroup;
  /** Every Question there is: one sent back names the one it was asked again as. */
  all?: readonly CoordinatorQuestion[];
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
  const phone = useContext(RecordLinks)?.phone;
  // The whole card opens the panel; its own links and buttons do what they say.
  const clicked = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest('button, a, .g-try')) open?.();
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
          const back = isReturned(question);
          const words = closedWords(question, ended) ?? deputyWords(question);
          const why = back ? null : cancelWords(question);
          const look = `g-row ${question.status}`;
          const closed = question.status === 'answered' || question.status === 'skipped';
          const said = closed ? feedbackWords(question, question.answer, feedbackOf(question)) : [];
          const tried = trialLine(question) !== null;
          const took = !ended && change && changeable(question);
          const opens = took || open ? undefined : read;
          // The numbers in the deputy's reason open, as anywhere: a Decision, the Question asked again. Such a row is not
          // one button: its Question is, and a press beside the numbers does the same.
          const linked = words && question.deputy && !question.deputy.look && !question.answer?.text;
          const row = (
            <>
              <QuestionIcon state={ended && !back ? question.status : questionState(question, ended)} />
              <span className="id">Q{question.n}</span>
              <span className="g-words">
                {linked && opens ? (
                  <button
                    type="button"
                    className="g-q"
                    aria-label={`Q${question.n} ${question.question}`}
                    aria-haspopup="dialog"
                    onClick={() => opens(question.n)}
                  >
                    {question.question}
                  </button>
                ) : (
                  <span className="g-q">{question.question}</span>
                )}
                {words ? (
                  <span className="g-a">
                    {linked ? (
                      <Inline text={back ? `${words}：${returnedWords(question, all)}` : words} workers={NO_WORKERS} />
                    ) : (
                      words
                    )}
                    <Unsure question={question} />
                  </span>
                ) : null}
                {why ? <span className="g-why">{why}</span> : null}
                {said.length > 0 ? <span className="g-why">标注：{said.join(' · ')}</span> : null}
              </span>
            </>
          );
          if (!took && !opens && !tried)
            return (
              <li key={question.n} className={look} data-question={question.n}>
                {row}
              </li>
            );
          return (
            <li key={question.n} className={took ? 'g-took' : undefined} data-question={question.n}>
              {!opens ? (
                <div className={look}>{row}</div>
              ) : linked ? (
                <div
                  className={`${look} opens`}
                  onClick={(event) => {
                    if (!(event.target as HTMLElement).closest('button, a')) opens(question.n);
                  }}
                >
                  {row}
                </div>
              ) : (
                <button type="button" className={look} aria-haspopup="dialog" onClick={() => opens(question.n)}>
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
              {tried ? <QuestionTrial question={question} phone={phone} /> : null}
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
