import { useContext, useEffect, useRef, useState } from 'react';
import {
  asideWorker,
  type BtwQuestion,
  isQuestion,
  questionLine,
  questionWords,
  unanswered,
} from '../../lib/coordinator-btw.ts';
import { replyTo } from '../../lib/coordinator-refs.ts';
import { askedOf, type ThreadAside } from '../../lib/coordinator-thread.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { workerFacts } from '../../lib/coordinator-work.ts';
import { clockOn } from '../../lib/format.ts';
import { ArtifactChips } from './Artifacts.tsx';
import { MessageFiles } from './MessageFiles.tsx';
import { Ic, Inline, Rich } from './parts.tsx';
import { ReplyBox } from './Reply.tsx';
import { MessageWords } from './SentMessage.tsx';
import { ThreadToday } from './thread-time.tsx';
import './recap.css';
import './btw.css';

// The card of a question asked on the side (kb/plans/2026-12-30-btw/index.md「答完了」): the question with its answer,
// or why there is none, where the answer came. Open by itself, folded by hand until the page is read again.

/** What the cards can do. The same object from one render to the next (apps/web/AGENTS.md). */
export interface AsideActions {
  /** Reads an entry that is not on the page. */
  read?: (seq: number) => Promise<{ seq: number } & ThreadAside['asked'][number]>;
  /** Opens the Worker that answered, ready to be asked further; without it nothing can be said there. */
  onFollowUp?: (name: string) => void;
  /** Opens the window with the question in it. */
  onAskAgain?: (text: string) => void;
  /** Folded or opened by hand. */
  onToggled: () => void;
}

/** The questions the card is of. One asked long before its answer can be in a stretch not read. */
function useQuestions({ entry, asked }: ThreadAside, read: AsideActions['read']): BtwQuestion[] {
  const [fetched, setFetched] = useState<readonly ThreadAside['asked'][number][]>([]);
  const wanted = useRef(new Set<number>());
  const all = [...asked, ...fetched];
  const missing = askedOf(entry)
    .filter((seq) => !all.some((each) => each.seq === seq))
    .join(' ');
  useEffect(() => {
    if (!read || !missing) return;
    for (const seq of missing.split(' ').map(Number)) {
      if (wanted.current.has(seq)) continue;
      wanted.current.add(seq);
      read(seq).then(
        (question) => setFetched((held) => [...held, question]),
        // The answer stands without it.
        (error: unknown) => console.warn('could not read a question asked on the side', error),
      );
    }
  }, [missing, read]);
  return askedOf(entry)
    .flatMap((seq) => all.find((each) => each.seq === seq) ?? [])
    .filter(isQuestion);
}

export function BtwCard({
  item,
  workers,
  onWorker,
  onFull,
  actions,
}: {
  item: ThreadAside;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  onFull?: (seq: number) => void;
  actions: AsideActions;
}) {
  const { entry } = item;
  const { read, onFollowUp, onAskAgain, onToggled } = actions;
  const today = useContext(ThreadToday);
  const questions = useQuestions(item, read);
  const [open, setOpen] = useState(true);
  const toggle = () => {
    setOpen(!open);
    onToggled();
  };
  const first = questions[0];
  const why = unanswered(entry);
  const name = asideWorker(entry);
  const worker = workers.find((each) => each.name === name);
  const place = { 'data-anchor': entry.seq, 'data-holds': askedOf(entry).join(' ') };
  if (!open)
    return (
      <section className="recap old btw" aria-label="顺便问" {...place}>
        <button type="button" className="old-row" aria-expanded={false} onClick={toggle}>
          <Ic name="btw" />
          <b>顺便问：</b>
          <span className="t">{first && questionLine(first.content.text, first.attachments)}</span>
          <span className="tm">{why === null ? clockOn(entry.at, today) : '没有答成'}</span>
          <Ic name="chev" />
        </button>
      </section>
    );
  const answered = entry.kind === 'worker.turn_end' && why === null ? entry : null;
  const files = answered?.content.artifacts ?? [];
  return (
    <section className="btw" aria-label="顺便问" {...place}>
      <button type="button" className="btw-bar" aria-expanded onClick={toggle}>
        <Ic name="btw" />
        <b>顺便问</b>
        <span className="btw-when">
          {first ? `${clockOn(first.at, today)} 问，` : ''}
          {clockOn(entry.at, today)} {why === null ? '答完' : '停下'}
        </span>
        <Ic name="down" />
      </button>
      <div className="btw-body">
        {questions.map((question) => (
          <Question key={question.seq} question={question} workers={workers} onWorker={onWorker} onFull={onFull} />
        ))}
        {answered ? (
          <div className="reply">
            <Rich text={answered.content.reply} workers={workers} onWorker={onWorker} />
          </div>
        ) : (
          <p className="btw-why">没有答成：{why}</p>
        )}
        {answered?.truncated ? (
          <button type="button" className="lnk" onClick={() => onFull?.(entry.seq)}>
            回答太长，只读了开头。显示全文
          </button>
        ) : null}
        {files.length > 0 ? <ArtifactChips items={files} max={2} reminds label={`${name} 这一回合交的文件`} /> : null}
        <div className="btw-end">
          <span>{worker && workerFacts(worker).setup}</span>
          {answered
            ? onFollowUp && (
                <button type="button" className="halt-b" onClick={() => onFollowUp(name)}>
                  接着问
                </button>
              )
            : onAskAgain &&
              first && (
                <button type="button" className="halt-b" onClick={() => onAskAgain(questionWords(first.content.text))}>
                  再问一次
                </button>
              )}
        </div>
      </div>
    </section>
  );
}

function Question({
  question,
  workers,
  onWorker,
  onFull,
}: {
  question: BtwQuestion;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  onFull?: (seq: number) => void;
}) {
  const { content, attachments: files = [], truncated, seq } = question;
  const replied = replyTo(question);
  const text = questionWords(content.text);
  return (
    <div className="btw-ask">
      {replied === null ? null : <ReplyBox seq={replied} />}
      {text.trim() ? (
        <p className="btw-q">
          <MessageWords
            text={text}
            files={files}
            renderText={(part) => <Inline text={part} workers={workers} onWorker={onWorker} />}
          />
        </p>
      ) : null}
      {truncated ? (
        <button type="button" className="lnk" onClick={() => onFull?.(seq)}>
          问题太长，只读了开头。显示全文
        </button>
      ) : null}
      {files.length > 0 ? <MessageFiles files={files} /> : null}
    </div>
  );
}
