import { useCoordinatorTask } from '@/app/coordinator-queries.ts';
import { useCoordinatorId } from './coordinator-id.ts';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import { Prose } from '@/components/Prose.tsx';
import { DetailDialog, Field, type Reading, useLeaving, useReading, Words } from './DetailDialog.tsx';
import { type ReactNode, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CoordinatorCheckMute,
  CoordinatorDecision,
  CoordinatorFlag,
  CoordinatorQuestion,
  CoordinatorTaskVNext,
} from '@/lib/api/types.ts';
import { pageNotes } from '@/lib/acceptance-page.ts';
import {
  artifactId,
  KIND_WORDS,
  listedKind,
  parseArtifactId,
  storedArtifact,
  storedId,
} from '@/lib/coordinator-artifacts.ts';
import {
  answerWords,
  changeable,
  closedWords,
  cancelWords,
  questionPreview,
  questionState,
  STATE_WORDS,
} from '@/lib/coordinator-question.ts';
import { flagStatus } from '@/lib/coordinator-flags.ts';
import { dueClock } from '@/lib/coordinator-reminders.ts';
import { reviewMark, reviewOf } from '@/lib/coordinator-reviews.ts';
import { latestNote, stateWords } from '@/lib/coordinator-work.ts';
import { formatFull } from '@/lib/format.ts';
import type { CoordinatorWork } from './CoordinatorWorkPage.tsx';
import { approvalWords, Artifacts, type Preview, taskWords } from './parts.tsx';
import { ArtifactChips, KindIcon } from './Artifacts.tsx';
import { FlagFoot, Reporting } from './FlagReport.tsx';
import { QuestionDialog } from './QuestionDetail.tsx';
import { useKept } from './stable.ts';
import { BackToStatus, StatusDialog, type StatusPlace, type StatusTab } from './StatusDialog.tsx';
import type { MobileWork } from './use-mobile-work.ts';

type Row = CoordinatorDecision | CoordinatorFlag | CoordinatorTaskVNext;
type Entry = { kind: 'Decision' | 'Flag' | 'Task'; row: Row; title: string; summary: string; status: string };

const questionPreviews = (questions: readonly CoordinatorQuestion[], now: Date, ended: boolean) =>
  questions.map((question): [string, Preview] => [`Q${question.n}`, questionPreview(question, now, ended)]);

function recordIndex({ tasks, flags, decisions }: Pick<CoordinatorWork, 'tasks' | 'flags' | 'decisions'>) {
  const index = new Map<string, Entry>();
  for (const row of tasks)
    index.set(`T${row.n}`, {
      kind: 'Task',
      row,
      title: row.title,
      summary: row.summary || latestNote(row) || taskWords(row.status),
      status: taskWords(row.status),
    });
  for (const row of flags)
    index.set(`F${row.n}`, {
      kind: 'Flag',
      row,
      title: row.title,
      summary: row.impact || row.state || '',
      status: flagStatus(row),
    });
  for (const row of decisions)
    index.set(`D${row.n}`, {
      kind: 'Decision',
      row,
      title: row.chose,
      summary: row.why,
      status: row.by === 'user' ? '你决定的' : row.by === 'router' ? 'Coordinator 决定的' : row.by,
    });
  return index;
}

/** Where the details lead on the page. */
interface Leads {
  worker: (name: string) => void;
  entry: (seq: number) => void;
  /** The card a Question was asked with. */
  card: (n: number) => void;
  /** The answer panel at a Question that waits; absent while nothing can be answered. */
  answer?: (n: number) => void;
  /** The same at one the deputy took, to answer it otherwise. */
  change?: (n: number) => void;
  /** The details were closed, on the desktop. */
  closed: () => void;
}

/** The `id` of the Coordinator's Status among the records. */
const STATUS = 'Status';

interface Selected {
  id: string;
  /** Every Question asked with this one. By its number, so the group may be sent while it is open. */
  whole?: boolean;
  /** It was come to from the Status, and leads back there. */
  fromStatus?: boolean;
  /** It took the place of another one. */
  still?: boolean;
}

// Only keep the ID. New notes, answers and changed states come from the latest overview.
export function useRecordDetails(work: CoordinatorWork, mobile: MobileWork | undefined, now: Date, lead: Leads) {
  const { tasks, flags, decisions } = work;
  const records = useMemo(() => recordIndex({ tasks, flags, decisions }), [tasks, flags, decisions]);
  const questions = useKept(work.questions);
  const ended = work.life.state === 'ended';
  // Their times read by the day: 「14:32」 today, 「昨天 14:32」 tomorrow.
  const day = now.toDateString();
  const previews = useMemo<ReadonlyMap<string, Preview>>(
    () => new Map<string, Preview>([...records, ...questionPreviews(questions, now, ended)]),
    [records, questions, ended, day],
  );
  const [selection, setSelection] = useState<
    (Selected & { phone: boolean; opener: HTMLElement | null; reading: Reading }) | null
  >(null);
  // Where the Status was being read, also over an Issue or a file opened from it.
  const place = useRef<StatusPlace>({ tab: 'summary', top: { summary: 0, next: 0 } });
  const back = useRef<(() => void) | null>(null);
  const layer = mobile?.layer;
  useEffect(() => {
    if (!mobile) return;
    // The close function from before open() has no layer to pop on a bare Thread.
    if (layer === 'record') back.current = mobile.close;
    else if (back.current && !mobile.layers.includes('record')) {
      back.current = null;
      setSelection(null);
    }
  }, [layer]);
  const show = (selected: Selected, opener: Element | null) => {
    setSelection({
      ...selected,
      phone: !!mobile,
      opener: opener instanceof HTMLElement ? opener : null,
      reading: { top: 0 },
    });
    mobile?.open('record');
  };
  const open = (id: string, whole = false, opener = document.activeElement) => show({ id, whole }, opener);
  const openStatus = (tab: StatusTab, opener: HTMLElement) => {
    place.current = { tab, top: { summary: 0, next: 0 } };
    show({ id: STATUS }, opener);
  };
  const close = () => {
    // Keep the dialog until the navigation completes. Otherwise the missing-record
    // fallback briefly covers the previous surface and intercepts its next tap.
    if (mobile && layer === 'record') return mobile.close();
    back.current?.();
    back.current = null;
    setSelection(null);
    if (!mobile) lead.closed();
  };
  const visit = (name: string) => {
    if (mobile && layer === 'record') {
      mobile.workerPanel(name, undefined, true);
    } else {
      close();
      lead.worker(name);
    }
  };
  // Opening also waits for its history entry. Escape must never close the surface below it.
  const underViewer = layer === 'viewer' && mobile?.layers.at(-2) === 'record';
  const shown = mobile && selection?.phone && layer !== 'record' && !underViewer ? null : selection;
  const item = shown && records.get(shown.id);
  const asked = shown && questions.find(({ n }) => shown.id === `Q${n}`);
  const waits = (question: CoordinatorQuestion) => question.status === 'open';
  const leave = mobile?.closeToWork ?? close;
  const links = { phone: !!mobile, previews };
  /** Shows another one in the place of this one. */
  const turnTo = (selected: Selected) => shown && setSelection({ ...shown, whole: false, still: true, reading: { top: 0 }, ...selected });
  /** What a record names: a Question that waits is answered, not read. */
  const follow = (id: string, leaveFor: (go: () => void) => void, fromStatus = shown?.fromStatus) => {
    const question = questions.find(({ n }) => id === `Q${n}`);
    if (question && waits(question) && lead.answer) leaveFor(() => lead.answer!(question.n));
    else if (previews.has(id)) turnTo({ id, fromStatus });
  };
  const toStatus = shown?.fromStatus && (
    <BackToStatus onBack={() => turnTo({ id: STATUS, fromStatus: false })} />
  );
  const dialog =
    shown?.id === STATUS ? (
      <StatusDialog
        work={work}
        place={place.current}
        close={close}
        opener={shown.opener}
        leave={leave}
        still={shown.still}
        select={(id, leaveFor) => follow(id, leaveFor, true)}
        links={links}
        visit={visit}
      />
    ) : shown && item ? (
      <RecordDialog
        id={shown.id}
        item={item}
        close={close}
        opener={shown.opener}
        back={toStatus}
        still={shown.still || shown.reading.back}
        reading={shown.reading}
        phone={!!mobile}
        today={now}
        onEntry={lead.entry}
        leave={leave}
      >
        {(leaveFor) => (
          <RecordBody
            work={work}
            row={item.row}
            index={records}
            select={(id) => follow(id, leaveFor)}
            visit={visit}
          />
        )}
      </RecordDialog>
    ) : shown && asked ? (
      <QuestionDialog
        work={work}
        now={now}
        asked={asked}
        whole={!!shown.whole}
        close={close}
        opener={shown.opener}
        back={toStatus}
        still={shown.still || shown.reading.back}
        reading={shown.reading}
        leave={leave}
        lead={lead}
        select={(id, whole) => turnTo({ id, whole })}
        links={links}
        visit={visit}
      />
    ) : layer === 'record' ? (
      <button type="button" className="mob-sheet" onClick={mobile?.close}>
        详情已关闭，返回上一页
      </button>
    ) : null;
  return { links: { ...links, open }, openStatus, dialog, close };
}

function RecordDialog({
  id,
  item,
  close,
  opener,
  back,
  still,
  reading,
  phone,
  today,
  onEntry,
  leave,
  children,
}: {
  id: string;
  item: Entry;
  close: () => void;
  opener: HTMLElement | null;
  back?: ReactNode;
  still?: boolean;
  reading: Reading;
  phone: boolean;
  today: Date;
  onEntry: (seq: number) => void;
  leave: () => void;
  children: (leaveFor: (go: () => void) => void) => ReactNode;
}) {
  const { leaveFor, restoreFocus } = useLeaving(leave, opener);
  const box = useReading(reading);
  const jump = (seq: number) => leaveFor(() => onEntry(seq));
  const reporting = useContext(Reporting);
  const flag = 'impact' in item.row && item.row.status === 'open' ? item.row : null;
  return (
    <DetailDialog
      title={item.kind + ' ' + id}
      close={close}
      opener={opener}
      back={back}
      still={still}
      restoreFocus={restoreFocus}
      status={<span className="text-[13px] text-neutral-500 dark:text-neutral-400">{item.status}</span>}
      foot={
        flag && reporting ? (
          <FlagFoot
            key={id}
            flag={flag}
            reporting={reporting}
            phone={phone}
            today={today}
            onSent={close}
            onMessage={jump}
          />
        ) : undefined
      }
    >
      <div
        key={id}
        ref={box}
        className="min-h-0 space-y-4 overflow-y-auto overscroll-contain p-5 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
      >
        <h3 className="text-[17px] leading-snug font-semibold">
          <Words text={item.title} />
        </h3>
        {'approval' in item.row && (
          <>
            {item.row.page && <TaskPage id={item.row.page} />}
            {item.row.approval && <TaskApproval task={item.row} jump={jump} />}
          </>
        )}
        {children(leaveFor)}
        <p className="border-t border-neutral-200 pt-3 text-xs text-neutral-500 dark:border-neutral-700 dark:text-neutral-400">
          记录于 {formatFull(item.row.createdAt)}
        </p>
      </div>
    </DetailDialog>
  );
}

/** What came of the Task, on one page: the latest version of its acceptance page, or of its plan page. */
function TaskPage({ id }: { id: string }) {
  const { list, open, reviews } = useContext(Artifacts);
  const artifact = storedArtifact(id, list);
  if (!artifact?.page) return null;
  const mark = reviewMark(reviewOf(artifact, reviews), artifact, list);
  const notes = pageNotes(mark ? { ...artifact.page, needs_user: 0 } : artifact.page);
  return (
    <button
      type="button"
      className="flex w-full items-center gap-2.5 rounded-lg border border-neutral-200 px-3 py-2.5 text-left whitespace-normal enabled:hover:bg-neutral-50 dark:border-neutral-700 dark:enabled:hover:bg-neutral-700/50"
      disabled={!open}
      onClick={() => open?.(artifact)}
    >
      <span className="crd task-evidence">
        <KindIcon of={artifact} waits={mark?.state === 'waiting'} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{artifact.title}</span>
        <span className="block text-[13px] text-neutral-500 dark:text-neutral-400">
          {[KIND_WORDS[listedKind(artifact)], artifactId(artifact), ...(mark ? [mark.words] : []), ...notes].join(' · ')}
        </span>
      </span>
      <ChevronRight aria-hidden className="shrink-0 text-neutral-400" size={16} />
    </button>
  );
}

function TaskApproval({ task, jump }: { task: CoordinatorTaskVNext; jump: (seq: number) => void }) {
  const { approval, approvalEntry } = task;
  if (!approval) return null;
  // Its page stands over this.
  const page = task.page && parseArtifactId(task.page);
  const evidence = task.evidence.filter((id) => !page || parseArtifactId(id)?.n !== page.n);
  const { staleSince } = approval;
  return (
    <Field label="怎么验的">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {approvalEntry === null ? (
          approvalWords(approval)
        ) : (
          <button
            type="button"
            className="py-1 text-left text-blue-600 hover:underline dark:text-blue-300"
            onClick={() => jump(approvalEntry)}
          >
            {approvalWords(approval)} <ArrowUpRight className="inline" size={15} />
          </button>
        )}
        {evidence.length > 0 && (
          <div className="crd task-evidence">
            <ArtifactChips label="验证时交的文件" items={evidence.map((id) => ({ id }))} />
          </div>
        )}
      </div>
      {staleSince !== null && (
        <button
          type="button"
          className="py-1 text-amber-700 hover:underline dark:text-amber-400"
          onClick={() => jump(staleSince)}
        >
          认可之后又有改动 <ArrowUpRight className="inline" size={15} />
        </button>
      )}
    </Field>
  );
}

/** The Coordinator had the system leave the Task or Flag unchecked. Nothing once that is over, on a page left open too. */
function CheckMute({ mute }: { mute: CoordinatorCheckMute | null }) {
  const now = new Date();
  if (!mute || Date.parse(mute.until) <= now.getTime()) return null;
  return (
    <p>
      检查已静音到 {dueClock(mute.until, now)}：{mute.reason}
    </p>
  );
}

function RecordBody({
  work,
  row,
  index,
  select,
  visit,
}: {
  work: CoordinatorWork;
  row: Row;
  index: ReadonlyMap<string, Entry>;
  select: (id: string) => void;
  visit: (name: string) => void;
}) {
  const links = (label: string, ids: string[]) =>
    ids.length > 0 && (
      <Field label={label}>
        {ids.map((id) => {
          const target = index.get(id);
          return target ? (
            <button
              key={id}
              type="button"
              className="block py-1 text-left text-blue-600 hover:underline dark:text-blue-300"
              onClick={() => select(id)}
            >
              {id} · {target.title}
            </button>
          ) : (
            <span className="mr-3" key={id}>
              {storedId(id)}
            </span>
          );
        })}
      </Field>
    );
  if ('dependsOn' in row) {
    return <TaskBody row={row} work={work} links={links} visit={visit} />;
  }
  const questions = work.questions.filter((q) => row.links.includes(`Q${q.n}`));
  return (
    <>
      {'chose' in row ? (
        <Field label="原因">
          <Prose text={row.why} />
        </Field>
      ) : (
        <>
          {row.impact && (
            <Field label="影响">
              <Prose text={row.impact} />
            </Field>
          )}
          {row.state && (
            <Field label="当前情况">
              <Prose text={row.state} />
            </Field>
          )}
          {row.blocking && row.status === 'open' && row.blockingSince && (
            <Field label="开始阻塞">{formatFull(row.blockingSince)}</Field>
          )}
          <CheckMute mute={row.checkMute} />
        </>
      )}
      {questions.length > 0 && (
        <Field label="关联问题">
          <div className="space-y-2">
            {questions.map((q) => (
              <div key={q.n} className="rounded-lg bg-neutral-100 px-3 py-2 dark:bg-neutral-700">
                <button
                  type="button"
                  className="text-left font-medium text-blue-600 hover:underline dark:text-blue-300"
                  onClick={() => select(`Q${q.n}`)}
                >
                  Q{q.n} · <Words text={q.question} />
                </button>
                {q.impact && <Prose text={q.impact} />}
                <p className="mt-1 text-neutral-600 dark:text-neutral-300">
                  {q.answer
                    ? changeable(q)
                      ? closedWords(q, false)
                      : `你的回答 · ${answerWords(q, q.answer)}`
                    : STATE_WORDS[questionState(q, work.life.state === 'ended')]}
                  {cancelWords(q) && ` · ${cancelWords(q)}`}
                </p>
              </div>
            ))}
          </div>
        </Field>
      )}
      {links(
        '关联',
        row.links.filter((id) => !questions.some((q) => id === `Q${q.n}`)),
      )}
    </>
  );
}

function TaskBody({
  row,
  work,
  links,
  visit,
}: {
  row: CoordinatorTaskVNext;
  work: CoordinatorWork;
  links: (label: string, ids: string[]) => ReactNode;
  visit: (name: string) => void;
}) {
  const coordinatorId = useCoordinatorId() ?? '';
  const { data, error, refetch, isFetching } = useCoordinatorTask(coordinatorId, row);
  const notes = data?.notes ?? (row.latestNote ? [row.latestNote] : []);
  const blockers = work.flags.filter(
    (flag) => flag.blocking && flag.status === 'open' && flag.links.includes(`T${row.n}`),
  );
  return (
    <>
      {data?.content && <Prose text={data.content} />}
      {!data && !error && <p role="status">正在读取正文</p>}
      {error && (
        <div role="alert">
          读取 Task 正文失败，{error.message}
          <button
            className="ml-2 text-blue-600 hover:underline dark:text-blue-300"
            type="button"
            disabled={isFetching}
            onClick={() => void refetch()}
          >
            重试
          </button>
        </div>
      )}
      {row.droppedReason && (
        <Field label="不做的原因">
          <Prose text={row.droppedReason} />
        </Field>
      )}
      <CheckMute mute={row.checkMute} />
      {row.workers.length > 0 && (
        <Field label="Worker">
          {row.workers.map((name) => {
            const worker = work.workers.find((each) => each.name === name);
            return worker ? (
              <button
                key={name}
                type="button"
                className="flex min-h-10 w-full items-center gap-2 rounded-lg bg-neutral-100 px-3 py-2 text-left dark:bg-neutral-700"
                onClick={() => visit(name)}
              >
                <span className="flex-1 font-medium text-blue-600 dark:text-blue-300">{name}</span>
                <span className="text-xs">{stateWords(worker)}</span>
                <ArrowUpRight size={15} />
              </button>
            ) : (
              <span key={name}>{name}</span>
            );
          })}
        </Field>
      )}
      {row.parent !== null && links('上级 Task', [`T${row.parent}`])}
      {links(
        '依赖',
        row.dependsOn.map((n) => `T${n}`),
      )}
      {links(
        '挡着工作的 Flag',
        blockers.map(({ n }) => `F${n}`),
      )}
      {notes.length > 0 && (
        <Field label="进展">
          <ol className="space-y-2">
            {notes.toReversed().map(({ by, at, text }, i) => (
              <li key={i}>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {by ?? 'Coordinator'} · {formatFull(at)}
                </p>
                <Prose text={text} />
              </li>
            ))}
          </ol>
        </Field>
      )}
    </>
  );
}
