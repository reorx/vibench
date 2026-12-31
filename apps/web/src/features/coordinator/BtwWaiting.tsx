import { type RefObject, useContext, useState } from 'react';
import { type BtwQuestion, questionLine, waitingWords } from '../../lib/coordinator-btw.ts';
import { first, type Outgoing } from '../../lib/coordinator-outbox.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { useNow } from '../workbench/use-now.ts';
import { Sending, usePending } from './PendingSaid.tsx';
import './btw.css';

// Over the input while questions asked on the side wait for their answers (kb/plans/2026-12-30-btw/index.md
// 「等回答的时候」): a line each, the first asked on top, those still on their way to the host at the end. Pressed,
// a line leads to the Worker that answers. Drawn as 「等你回答」, without its amber: nothing here waits for the user.

/** More than these are folded into one line. */
const SHOWN = 3;

interface Props {
  questions: readonly BtwQuestion[];
  /** Those not in the Thread yet. */
  rows: readonly Outgoing[];
  /** Everything on its way from the same input, which goes one after another. */
  lane: readonly Outgoing[];
  sendKey: string;
  field: RefObject<HTMLTextAreaElement | null>;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
}

export function BtwWaiting(props: Props) {
  return props.questions.length + props.rows.length > 0 ? <Lines {...props} /> : null;
}

function Lines({ questions, rows, lane, sendKey, field, workers, onWorker }: Props) {
  const [all, setAll] = useState(false);
  const now = useNow(1000);
  const sending = useContext(Sending);
  const head = first(lane);
  const count = questions.length + rows.length;
  // One that did not go is there to be seen, however many wait.
  const folded = !all && count > SHOWN;
  const seen = folded ? questions.slice(0, SHOWN) : questions;
  const going = folded ? rows.filter((row, index) => row.state === 'failed' || questions.length + index < SHOWN) : rows;
  const more = count - seen.length - going.length;
  return (
    <div className="asks btw-asks" role="group" aria-label="顺便问的，还在等回答">
      {seen.map((question) => (
        <Asked
          key={question.sendId ?? question.seq}
          question={question}
          worker={workers.find(({ name }) => name === question.to)}
          now={now}
          onWorker={onWorker}
        />
      ))}
      {sending &&
        going.map((row) => (
          <OnItsWay key={row.sendId} row={row} head={row === head} sendKey={sendKey} sending={sending} field={field} />
        ))}
      {more > 0 || all ? (
        <button type="button" className="ask-more" aria-expanded={all} onClick={() => setAll(!all)}>
          {more > 0 ? `还有 ${more} 个` : '收起'}
        </button>
      ) : null}
    </div>
  );
}

function Asked({
  question,
  worker,
  now,
  onWorker,
}: {
  question: BtwQuestion;
  worker: WorkerView | undefined;
  now: number;
  onWorker: (name: string) => void;
}) {
  const { text, going } = waitingWords(question, worker, now);
  return (
    <button type="button" className="ask" onClick={() => onWorker(question.to!)}>
      <span className={`si si-${going ? 'working' : 'waiting_system'}`} aria-hidden="true" />
      <Line text={questionLine(question.content.text, question.attachments)} />
      <span className="ask-tm">{text}</span>
    </button>
  );
}

function Line({ text }: { text: string }) {
  return (
    <span className="ask-t">
      <span className="w">顺便问：</span>
      {text}
    </span>
  );
}

function OnItsWay({ row, ...one }: { row: Outgoing } & Parameters<typeof usePending>[1]) {
  const { words, held, retry, putBack } = usePending(row, one);
  return (
    <div className="ask" data-send={row.sendId} data-failed={words.failed || undefined}>
      <span className={`si si-${words.failed ? 'error' : 'working'}`} aria-hidden="true" />
      <Line text={questionLine(row.text, row.attachments)} />
      <span className="ask-tm" role={words.failed ? 'alert' : 'status'}>
        {held ?? words.text}
        {words.retry ? (
          <button type="button" className="lnk" onClick={() => retry()}>
            重试
          </button>
        ) : null}
        {words.back ? (
          <button type="button" className="lnk" onClick={putBack}>
            放回输入框
          </button>
        ) : null}
      </span>
    </div>
  );
}
