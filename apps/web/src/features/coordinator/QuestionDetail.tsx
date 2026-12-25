import { ArrowUpRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { useParams } from 'react-router';
import { useCoordinatorQuestionGroup } from '@/app/coordinator-queries.ts';
import type { CoordinatorQuestion } from '@/lib/api/types.ts';
import {
  answerRange,
  cancelWords,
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
import { DetailDialog, Field, useLeaving, Words } from './DetailDialog.tsx';
import { GoQuestion, Ic, Inline, type Preview, RecordLinks } from './parts.tsx';
import { OptionWords } from './QuestionCard.tsx';

// What was asked, whole (kb/plans/2026-12-22-question-history/index.md「点开左侧栏的一组」): one Question or
// every one asked with it, with all its options, what the user answered and how it went. The same dialog as a
// Task's, a Flag's and a Decision's (RecordDetail.tsx). Nothing is answered here.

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
  leave,
  lead,
  select,
  links,
  visit,
}: Props) {
  const { coordinatorId = '' } = useParams();
  const { leaveFor, restoreFocus } = useLeaving(leave, opener);
  const ended = work.life.state === 'ended';
  const group = work.questions.filter(({ askedEntry }) => askedEntry === asked.askedEntry).sort((a, b) => a.n - b.n);
  const shown = whole ? group : [asked];
  const single = shown.length === 1;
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
      status={
        <span className="text-[13px] text-neutral-500 dark:text-neutral-400">{groupState(shown, ended).words}</span>
      }
    >
      <GoQuestion value={goQuestion}>
        <RecordLinks value={records}>
          <div key={ids} className="crd qd">
            <From question={shown[0]!} work={work} onTask={(id) => select(id, false)} />
            {shown.map((question) => (
              <QuestionWords
                key={question.n}
                {...{ question, single, ended }}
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
  single,
  ended,
  onChange,
  children,
}: {
  question: CoordinatorQuestion;
  single: boolean;
  ended: boolean;
  onChange?: () => void;
  children: ReactNode;
}) {
  const { option, text } = question.answer ?? {};
  const state = questionState(question, ended);
  const took = changeable(question);
  const deputy = deputyNote(question);
  const why = state === 'cancelled' ? cancelWords(question) : state === 'skipped' ? '你提交时这题空着' : null;
  return (
    <section className="qd-q" aria-label={`Q${question.n}`}>
      <h3>
        {single ? null : <span className="id">Q{question.n}</span>}
        <Words text={question.question} />
      </h3>
      {['answered', 'decided', 'judging'].includes(state) || (single && !why) ? null : (
        <p className="gone">
          <b className={state === 'open' ? 'amber' : undefined}>{STATE_WORDS[state]}</b>
          {why ? `　${why}` : null}
        </p>
      )}
      {deputy ? (
        <div className="qd-deputy">
          <p>
            <b>{deputy.words}</b>
            {deputy.why ? `　${deputy.why}` : null}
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
