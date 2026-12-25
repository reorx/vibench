import { createContext, Fragment, useContext, useState } from 'react';
import {
  type OverviewFile,
  type OverviewLine,
  type OverviewNow,
  type OverviewPiece,
  type OverviewSaid,
  type OverviewStatus,
  type OverviewTaskRow,
  overviewFailed,
  overviewInterrupted,
  overviewHeadline,
  overviewView,
  writtenOverview,
} from '../../lib/coordinator-overview-card.ts';
import { type RecapState, recapRefs } from '../../lib/coordinator-recap.ts';
import { clockOn } from '../../lib/format.ts';
import type { BlockRecap, ThreadEntry } from '../../lib/coordinator-thread.ts';
import { Ic, Inline, WorkerName } from './parts.tsx';
import {
  CardBar,
  CardUnwritten,
  CardWriting,
  FoldedCard,
  Recaps,
  Source,
  UNWRITTEN_ICONS,
  useCardOpen,
  useEntries,
} from './RecapCard.tsx';
import './overview-card.css';

// The card of an Overview in the Thread (kb/plans/2026-12-17-overview-command/index.md「界面」): the work in
// lines, each Task as the records had it when written. The newest card marks what changed since (the rules are
// lib/coordinator-overview-card.ts's); an older one folds to a line and reads as written. It shares its frame,
// its sources and its folding with the Recap's (RecapCard.tsx).

export interface OverviewAccess {
  cards: ReadonlyMap<number, RecapState>;
  /** The block whose card is open by itself and marks what changed: the newest. */
  latest: number | null;
  /** The Tasks, Questions, Flags and files to review as they stand now. */
  now: OverviewNow;
  /** Sends `/overview` past the draft; without it (ended) the newest card has no 「重新整理」. */
  onAsk?: () => void;
  /** One is waiting or being written: not another. */
  busy: boolean;
  /** Sends a failed one's words again; without it they cannot be. */
  onAgain?: (text: string) => Promise<unknown>;
}

export const Overviews = createContext<OverviewAccess>({
  cards: new Map(),
  latest: null,
  now: { tasks: [], questions: [], flags: [], reviews: [], artifacts: [] },
  busy: false,
});

/** Finds an entry a source names; with the card's sources read. */
const Found = createContext<(seq: number) => ThreadEntry | undefined>(() => undefined);

export function OverviewCard({ n, card }: { n: number; card: BlockRecap }) {
  const { cards, latest, onAgain } = useContext(Overviews);
  const state = cards.get(n);
  const newest = n === latest;
  const { open, toggle } = useCardOpen(state, newest, card.written?.seq);
  if (!state) return null;
  const anchor = card.written ? { 'data-anchor': card.written.seq } : {};
  const unwritten = state === 'failed' ? overviewFailed : state === 'interrupted' ? overviewInterrupted : null;
  const written = writtenOverview(card.written);
  if (!open)
    return (
      <FoldedCard
        name="Overview"
        icon={unwritten ? UNWRITTEN_ICONS[state]! : 'overview'}
        title={unwritten?.title ?? 'Overview'}
        headline={overviewHeadline(written)}
        at={(card.written ?? card.request)?.at}
        anchor={anchor}
        onOpen={toggle}
      />
    );
  return (
    <section className="recap ov" aria-label="Overview" aria-busy={state === 'writing'} {...anchor}>
      {state === 'written' && written && card.written ? (
        <Written card={written} at={card.written.at} newest={newest} onClose={newest ? undefined : toggle} />
      ) : unwritten ? (
        <CardUnwritten
          card={card}
          icon={UNWRITTEN_ICONS[state]!}
          words={unwritten}
          onClose={newest ? undefined : toggle}
          onAgain={onAgain}
        />
      ) : (
        <CardWriting icon="overview" title="Overview" words="正在整理所有工作的进展" />
      )}
    </section>
  );
}

function Written({
  card,
  at,
  newest,
  onClose,
}: {
  card: NonNullable<ReturnType<typeof writtenOverview>>;
  at: string;
  newest: boolean;
  onClose?: () => void;
}) {
  const { now: clock } = useContext(Recaps);
  const { now, onAsk, busy } = useContext(Overviews);
  const view = overviewView(card, now, { latest: newest });
  const all = [
    view.highlight,
    ...view.waiting.map((item) => item.said),
    ...view.lines.flatMap((line) => [line.now, ...line.rows.map((row) => row.note)]),
  ];
  const find = useEntries([...new Set(all.flatMap((said) => said?.sources ?? []))]);
  const unplaced = card.unplaced.length;
  return (
    <Found.Provider value={find}>
      <CardBar icon="overview" title="Overview" onClose={onClose}>
        <span className="when">{clockOn(at, clock)} 写的</span>
        {newest && view.changes ? <span className="chg">{view.changes}</span> : null}
        {newest && onAsk ? (
          <button type="button" className="redo" disabled={busy} onClick={onAsk}>
            重新整理
          </button>
        ) : null}
      </CardBar>
      {view.highlight ? (
        <p className="rc-head">
          <Said said={view.highlight} />
        </p>
      ) : null}
      {view.waiting.length + view.files.length > 0 ? (
        <div className={`rc-sec need${view.settled ? ' settled' : ''}`} role="group" aria-label="等你的事">
          <p className="name" aria-hidden="true">
            等你的事
          </p>
          <ul>
            {view.waiting.map((item, index) => (
              <li key={index} className={item.off ? 'off' : undefined}>
                <Said said={item.said} />
                {item.holds.length > 0 ? (
                  <span className="holds">
                    卡着{' '}
                    {item.holds.map((hold, at) => (
                      <Fragment key={hold.n}>
                        {at > 0 ? '、' : null}
                        <Id id={`T${hold.n}`} />
                        {hold.was ? `（${hold.was} → ${hold.is}）` : null}
                      </Fragment>
                    ))}
                  </span>
                ) : null}
              </li>
            ))}
            {view.files.map((file) => (
              <FileLine key={file.id} file={file} asks />
            ))}
          </ul>
        </div>
      ) : null}
      {view.shelved.length > 0 ? (
        <div className="rc-sec need settled" role="group" aria-label="你搁置的">
          <p className="name" aria-hidden="true">
            你搁置的
          </p>
          <ul>
            {view.shelved.map((file) => (
              <FileLine key={file.id} file={file} />
            ))}
          </ul>
        </div>
      ) : null}
      {view.raw !== null ? <p className="raw">{view.raw}</p> : null}
      {view.lines.map((line, index) =>
        line.finished ? <Finished key={index} line={line} /> : <Line key={index} line={line} />,
      )}
      {view.unplaced ? (
        <section className="box" aria-label={view.raw !== null ? '全部 Task' : '还没归线'}>
          <p className="ln-h">
            {view.raw !== null ? (
              <>
                <b>全部 Task</b>上面是 Coordinator 的原文，没认出哪条线有哪些 Task
              </>
            ) : (
              <>
                <b>还没归线</b>Coordinator 没写这 {unplaced} 个属于哪条线
              </>
            )}
          </p>
          <Rows line={view.unplaced} />
        </section>
      ) : null}
      {view.added.length > 0 ? (
        <section className="box" aria-label="写好后新增">
          <p className="ln-h">
            <b>写好后新增</b>
          </p>
          <ul className="rows">
            {view.added.map((row) => (
              <TaskLine key={row.n} row={row} />
            ))}
          </ul>
        </section>
      ) : null}
    </Found.Provider>
  );
}

/** An ID as it reads everywhere: a record, a Question, an Artifact, opened by pressing it. */
function Id({ id }: { id: string }) {
  const { workers, onWorker } = useContext(Recaps);
  return <Inline text={id} workers={workers} onWorker={onWorker} />;
}

/** A file to review and the Task it holds up; one dealt with since in grey, with what became of it. */
function FileLine({ file, asks = false }: { file: OverviewFile; asks?: boolean }) {
  return (
    <li className={file.off ? 'off' : undefined}>
      <span className={file.off ? 'stale' : undefined}>
        {asks && !file.off ? '审阅 ' : null}
        <Id id={file.id} /> {file.title}
        {file.note ? (
          <span className={file.off ? 'hit' : undefined}>
            <i className="is">（{file.note}）</i>
          </span>
        ) : null}
      </span>
      {file.task !== null ? (
        <span className="holds">
          卡着 <Id id={`T${file.task}`} />
        </span>
      ) : null}
    </li>
  );
}

/** The Router's words, the sentences that may no longer hold in grey; its sources at its end. */
function Said({ said }: { said: OverviewSaid }) {
  const { workers, onWorker, now } = useContext(Recaps);
  const find = useContext(Found);
  const piece = (each: OverviewPiece, index: number, pieces: OverviewPiece[]) => {
    if (each.kind === 'text') return <Inline key={index} text={each.text} workers={workers} onWorker={onWorker} />;
    if (!each.is && !each.was) return <Id key={index} id={each.id} />;
    const word = each.is ?? each.was;
    // Already in brackets, 「（Q1）」: 「（Q1，已答）」 rather than 「（Q1（已答））」.
    const next = pieces[index + 1];
    const closed = next?.kind === 'text' && /^[）)]/.test(next.text);
    return (
      <span key={index} className={each.is ? 'hit' : 'was'}>
        <Id id={each.id} />
        <i className="is">{closed ? `，${word}` : `（${word}）`}</i>
      </span>
    );
  };
  return (
    <>
      {said.sentences.map((sentence, index) =>
        sentence.stale ? (
          <span key={index} className="stale">
            {sentence.pieces.map(piece)}
          </span>
        ) : (
          <Fragment key={index}>{sentence.pieces.map(piece)}</Fragment>
        ),
      )}
      {said.why ? (
        <span className="hit">
          <i className="is">{said.why}</i>
        </span>
      ) : null}
      {recapRefs(
        said.sources.map((seq) => `E:${seq}`),
        find,
        now,
      ).map((source, index) => (
        <Source key={index} source={source} />
      ))}
    </>
  );
}

function Status({ status }: { status: OverviewStatus }) {
  return status.was ? (
    <span className="ov-st">
      <s>{status.was} →</s> <strong>{status.is}</strong>
    </span>
  ) : (
    <span className="ov-st">{status.is}</span>
  );
}

function Line({ line }: { line: OverviewLine }) {
  return (
    <section className="ln" aria-label={line.name || undefined}>
      <p className="ln-h">
        <b>{line.name}</b>
        {line.now ? <Said said={line.now} /> : null}
      </p>
      <Rows line={line} />
    </section>
  );
}

function Rows({ line }: { line: OverviewLine }) {
  return (
    <ul className="rows">
      {line.rows.map((row, index) =>
        row.kind === 'task' ? (
          <TaskLine key={`t${row.n}`} row={row} />
        ) : (
          <li key={index} className="tk">
            <span className="si si-none" aria-hidden="true" />
            <p className="nt">
              <Said said={row.note} />
            </p>
            <div className="fx">还没建 Task</div>
          </li>
        ),
      )}
      {line.done.length > 0 ? <More icon="done" label={`做完了 ${line.done.length} 个`} tasks={line.done} /> : null}
      {line.dropped.length > 0 ? (
        <More icon="dropped" label={`不做了 ${line.dropped.length} 个`} tasks={line.dropped} />
      ) : null}
    </ul>
  );
}

function TaskLine({ row }: { row: OverviewTaskRow }) {
  const { workers, onWorker } = useContext(Recaps);
  const rest = row.note !== null || row.shelved || row.deps.length > 0;
  return (
    <li className="tk">
      <span className={`si si-${row.icon}`} aria-hidden="true" />
      <p className="tt">
        <Id id={`T${row.n}`} />
        {row.title}
      </p>
      <div className={`fx${rest ? '' : ' one'}`}>
        {row.you ? <span className="you">等你</span> : null}
        <Status status={row.status} />
        {row.worker ? <WorkerName className="w" name={row.worker} workers={workers} onWorker={onWorker} /> : null}
      </div>
      {rest ? (
        <div className="rest">
          {row.note ? (
            <p className="nt">
              <Said said={row.note} />
            </p>
          ) : null}
          {row.shelved ? <p className="nt">你搁置了要看的文件，先停着</p> : null}
          {row.deps.length > 0 ? (
            <p className="dep">
              前置 Task：
              {row.deps.map((dep, index) => (
                <Fragment key={dep.n}>
                  {index > 0 ? '，' : null}
                  <Id id={`T${dep.n}`} /> <Status status={dep} />
                </Fragment>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** 「做完了 N 个」: opened in place, one 「编号 标题」 a line. */
function More({ icon, label, tasks }: { icon: string; label: string; tasks: OverviewLine['done'] }) {
  const { onToggled } = useContext(Recaps);
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button
        type="button"
        className="more"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          onToggled?.();
        }}
      >
        <span className={`si si-${icon}`} aria-hidden="true" />
        {label}
        <Ic name="chev" />
      </button>
      {open ? <Few tasks={tasks} /> : null}
    </li>
  );
}

function Few({ tasks }: { tasks: OverviewLine['done'] }) {
  return (
    <ul className="few">
      {tasks.map((task) => (
        <li key={task.n}>
          <Id id={`T${task.n}`} />
          <span>{task.title}</span>
        </li>
      ))}
    </ul>
  );
}

/** A line all done when written: one row where it stood (Q78), opened in place. */
function Finished({ line }: { line: OverviewLine }) {
  const { onToggled } = useContext(Recaps);
  const [open, setOpen] = useState(false);
  return (
    <section className="all" aria-label={line.name || undefined}>
      <button
        type="button"
        className="all-h"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          onToggled?.();
        }}
      >
        <Ic name="chev" />
        <b>{line.name}</b>
        <span>做完了 {line.done.length} 个</span>
      </button>
      {open ? (
        <div className="all-b">
          {line.now ? (
            <p>
              <Said said={line.now} />
            </p>
          ) : null}
          <Few tasks={line.done} />
          {line.dropped.length > 0 ? (
            <ul className="rows">
              <More icon="dropped" label={`不做了 ${line.dropped.length} 个`} tasks={line.dropped} />
            </ul>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
