import { ArrowUpRight } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useCoordinatorId } from './coordinator-id.ts';
import { useCoordinatorQuestionGroup } from '@/app/coordinator-queries.ts';
import type { CoordinatorQuestion } from '@/lib/api/types.ts';
import {
  answerRange,
  cancelWords,
  closedWords,
  changeable,
  deputyNote,
  groupLines,
  groupState,
  questionState,
  questionSteps,
  type QuestionStep,
  STATE_WORDS,
} from '@/lib/coordinator-question.ts';
import { questionTitle } from '@/lib/coordinator-reviews.ts';
import { clockOn, fullTime } from '@/lib/format.ts';
import { ArtifactChips } from './Artifacts.tsx';
import type { CoordinatorWork } from './CoordinatorWorkPage.tsx';
import { DetailDialog, Field, type Reading, useLeaving, useReading, Words } from './DetailDialog.tsx';
import { GoQuestion, Ic, Inline, type Preview, RecordLinks } from './parts.tsx';
import { feedbackOf, feedbackWords } from '@/lib/question-feedback.ts';
import { OptionWords, Unsure } from './QuestionCard.tsx';
import { FeedbackIndex, FeedbackStrip, useRecorded, type What } from './QuestionFeedback.tsx';

// What was asked, whole (kb/plans/2026-12-22-question-history/index.md「点开左侧栏的一组」): one Question or
// every one asked with it, with all its options, what the user answered and how it went. The same dialog as a
// Task's, a Flag's and a Decision's (RecordDetail.tsx). Nothing is answered here; once it is closed, something can
// still be said of it.

interface Props {
  work: CoordinatorWork;
  now: Date;
  asked: CoordinatorQuestion;
  whole: boolean;
  close: () => void;
  opener: HTMLElement | null;
  back?: ReactNode;
  /** It takes the place of another detail (DetailDialog.tsx). */
  still?: boolean;
  reading: Reading;
  /** Closes it, and on the phone what is open under it. */
  leave: () => void;
  lead: {
    entry: (seq: number) => void;
    card: (n: number) => void;
    answer?: (n: number) => void;
    /** Answers one the deputy took otherwise. */
    change?: (n: number) => void;
  };
  /** Shows another record in its place. */
  select: (id: string, whole: boolean) => void;
  links: { phone: boolean; previews: ReadonlyMap<string, Preview> };
  visit: (name: string) => void;
}

export function QuestionDialog({
  work,
  now,
  asked,
  whole,
  close,
  opener,
  back,
  still,
  reading,
  leave,
  lead,
  select,
  links,
  visit,
}: Props) {
  const coordinatorId = useCoordinatorId() ?? '';
  const { leaveFor, restoreFocus } = useLeaving(leave, opener);
  const box = useReading(reading);
  const ended = work.life.state === 'ended';
  const group = work.questions.filter(({ askedEntry }) => askedEntry === asked.askedEntry).sort((a, b) => a.n - b.n);
  const shown = whole ? group : [asked];
  const single = shown.length === 1;
  const [marking, setMarking] = useState<{ n: number; what: What } | null>(null);
  const open = marking?.n === asked.n ? marking.what : null;
  const closed = shown.filter(({ status }) => status === 'answered' || status === 'skipped');
  const read = useCoordinatorQuestionGroup(coordinatorId, group);
  const note = read.data?.answer?.note;
  const files = [...new Set(shown.flatMap(({ materials }) => materials))];
  /** One that waits is answered, not read. */
  const pick = (questions: readonly CoordinatorQuestion[], all: boolean) => {
    const waiting = questions.find(({ status }) => status === 'open');
    if (waiting && lead.answer) leaveFor(() => lead.answer!(waiting.n));
    else select(`Q${questions[0]!.n}`, all);
  };
  const go = (step: NonNullable<QuestionStep['go']>) =>
    leaveFor(() => (step.to === 'card' ? lead.card(shown[0]!.n) : lead.entry(step.seq)));
  const { ids } = groupLines(shown, work.tasks);
  // What is named in its words opens in its place, not over it.
  const records = { ...links, open: (id: string) => select(id, false) };
  const goQuestion = (n: number) => {
    const question = work.questions.find((each) => each.n === n);
    if (question) pick([question], false);
  };
  return (
    <DetailDialog
      title={single ? `Question ${ids}` : `Questions ${ids}`}
      close={close}
      opener={opener}
      back={back}
      still={still}
      wide={!single}
      restoreFocus={restoreFocus}
      onEscape={(event) => {
        if (!open || !single) return;
        event.preventDefault();
        setMarking(null);
      }}
      foot={
        closed.length === 0 ? null : (
          <div className="crd qd lb-detail">
            {single ? (
              <Marks
                key={asked.n}
                question={asked}
                open={open}
                onOpen={(what) => setMarking(what && { n: asked.n, what })}
                phone={links.phone}
              />
            ) : (
              <FeedbackIndex
                each={closed.map((each) => ({
                  n: each.n,
                  said: feedbackWords(each, each.answer, feedbackOf(each)).length > 0,
                }))}
                onGo={(n) => select(`Q${n}`, false)}
              />
            )}
          </div>
        )
      }
      status={
        <span className="text-[13px] text-neutral-500 dark:text-neutral-400">{groupState(shown, ended).words}</span>
      }
    >
      <GoQuestion value={goQuestion}>
        <RecordLinks value={records}>
          <div key={ids} ref={box} className="crd qd">
            <From question={shown[0]!} work={work} onTask={(id) => select(id, false)} />
            {shown.map((question) => (
              <QuestionWords
                key={question.n}
                {...{ question, single, ended }}
                asked={work.questions}
                workers={work.workers}
                onChange={lead.change && (() => leaveFor(() => lead.change!(question.n)))}
              >
                <Inline text={question.impact ?? ''} workers={work.workers} onWorker={visit} />
              </QuestionWords>
            ))}
            <div className="qd-rest">
              {note ? (
                <Field label="你给整组写的补充">
                  <p className="qd-said">{note}</p>
                </Field>
              ) : null}
              {files.length > 0 ? (
                <Field label="参考文件">
                  <ArtifactChips
                    label="参考文件"
                    items={files.map((id) => ({ id }))}
                    question={questionTitle(shown)}
                  />
                </Field>
              ) : null}
              <Field label="过程">
                <ol className="qd-steps">
                  {questionSteps(shown, read.data).map((step) => (
                    <Step key={step.words} step={step} now={now} go={go} />
                  ))}
                </ol>
                {read.isPending ? (
                  <p role="status" className="qd-read">
                    正在读取发给你的时间和整组补充
                  </p>
                ) : null}
                {read.error ? (
                  <p role="alert" className="qd-read">
                    没读到发给你的时间和整组补充，{read.error.message}
                    <button type="button" disabled={read.isFetching} onClick={() => void read.refetch()}>
                      重试
                    </button>
                  </p>
                ) : null}
              </Field>
              {single && group.length > 1 ? (
                <button type="button" className="qd-all" onClick={() => pick(group, true)}>
                  查看整组 {group.length} 个问题（{answerRange(group.map(({ n }) => `Q${n}`))}）
                </button>
              ) : null}
            </div>
          </div>
        </RecordLinks>
      </GoQuestion>
    </DetailDialog>
  );
}

/** 标注这道题, for one answered before: each thing said is recorded at once. */
function Marks({
  question,
  ...strip
}: {
  question: CoordinatorQuestion;
  open: What | null;
  onOpen: (what: What | null) => void;
  phone: boolean;
}) {
  return <FeedbackStrip remarks={useRecorded(question)} {...strip} />;
}

/** Who asked, and what work it was about. What is not known is not written. */
function From({
  question,
  work,
  onTask,
}: {
  question: CoordinatorQuestion;
  work: CoordinatorWork;
  onTask: (id: string) => void;
}) {
  const { forWorker, about } = question;
  const task = work.tasks.find(({ n }) => `T${n}` === about.task);
  return (
    <div className="qd-from">
      {forWorker ? (
        <p>
          来自 <b>{forWorker}</b>
        </p>
      ) : about.worker ? (
        <p>
          <b>Coordinator</b> 看了 <b>{about.worker}</b> 的回复后问的
        </p>
      ) : (
        <p>
          <b>Coordinator</b> 自己问的
        </p>
      )}
      {task ? (
        <button type="button" className="task" onClick={() => onTask(`T${task.n}`)}>
          T{task.n} {task.title}
        </button>
      ) : null}
    </div>
  );
}

/** One Question as it was asked, what the user chose and wrote. `children`: its impact, drawn. */
function QuestionWords({
  question,
  asked,
  workers,
  single,
  ended,
  onChange,
  children,
}: {
  question: CoordinatorQuestion;
  /** Every Question there is. */
  asked: readonly CoordinatorQuestion[];
  workers: CoordinatorWork['workers'];
  single: boolean;
  ended: boolean;
  onChange?: () => void;
  children: ReactNode;
}) {
  const { option, text } = question.answer ?? {};
  const state = questionState(question, ended);
  const took = changeable(question);
  const deputy = deputyNote(question, asked);
  const why = state === 'cancelled' ? cancelWords(question) : state === 'skipped' ? '你提交时这题空着' : null;
  const { again } = question.deputy ?? {};
  return (
    <section className="qd-q" aria-label={`Q${question.n}`}>
      <h3>
        {single ? null : <span className="id">Q{question.n}</span>}
        <Words text={question.question} />
      </h3>
      {['answered', 'decided', 'judging', 'returned'].includes(state) || (single && !why) ? null : (
        <p className="gone">
          <b className={state === 'open' ? 'amber' : undefined}>
            {state === 'cancelled' ? closedWords(question, false) : STATE_WORDS[state]}
          </b>
          {why ? `　${why}` : null}
        </p>
      )}
      {deputy ? (
        <div className="qd-deputy">
          <p>
            <b>{deputy.words}</b>
            <Unsure question={question} />
            {deputy.why ? (
              <>
                　<Inline text={deputy.why} workers={workers} />
              </>
            ) : null}
            {again === undefined ? null : (
              <span className="qd-again">
                <Inline text={`退回 Q${again} 以后，补上缺的重新问的`} workers={workers} />
              </span>
            )}
          </p>
          {took && onChange ? (
            <button type="button" className="g-change" aria-label={`改 Q${question.n}`} onClick={onChange}>
              改
            </button>
          ) : null}
        </div>
      ) : null}
      {question.impact ? <p className="impact">{children}</p> : null}
      <ul className="qd-opts" aria-label="选项">
        {question.options.map(({ name }, index) => (
          <li key={name} className={`opt${name === option ? ' chosen' : ''}`}>
            <OptionWords question={question} index={index} />
            {name === option ? (
              <span className="qd-mine">
                <Ic name="check" />
                {took ? 'deputy 选的' : '你选的'}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {text === undefined ? null : (
        <Field label={option === undefined ? '你写的回答' : '你另外写的'}>
          <p className="qd-said">{text}</p>
        </Field>
      )}
    </section>
  );
}

function Step({
  step: { words, at, why, go: to },
  now,
  go,
}: {
  step: QuestionStep;
  now: Date;
  go: (to: NonNullable<QuestionStep['go']>) => void;
}) {
  return (
    <li className="qd-step">
      <span>
        {to ? (
          <button type="button" className="go" onClick={() => go(to)}>
            {words} <ArrowUpRight className="inline" size={14} />
          </button>
        ) : (
          words
        )}
        {why ? <span className="why">{why}</span> : null}
      </span>
      {at ? <time dateTime={at} data-full={fullTime(at)}>{clockOn(at, now)}</time> : null}
    </li>
  );
}
