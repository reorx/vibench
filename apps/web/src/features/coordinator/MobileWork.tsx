import {
  startTransition,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { Check, ChevronDown, ChevronRight, ChevronUp, FileText, Flag, Inbox, MessageCircle, X } from 'lucide-react';
import {
  chipWords,
  shortSpan,
  stallNote,
  waitsForBackground,
  workerKey,
  workerRetry,
  workerStalled,
} from '@/lib/coordinator-work.ts';
import { handBackProgress } from '@/lib/coordinator-talk.ts';
import { flagWorker, type MobileItem, nextKindWord, nextLabel, workActions } from '@/lib/coordinator-mobile.ts';
import { dismissedWords, dismissNext, NEXT_UNDO_MS, nextDismissed, undoDismiss } from '@/lib/next-dismissal.ts';
import { flagWaits } from '@/lib/coordinator-flags.ts';
import { formatSpan } from '@/lib/format.ts';
import type { WorkerView } from '@/lib/coordinator-view.ts';
import type { CoordinatorActions, CoordinatorWork } from './CoordinatorWorkPage.tsx';
import type { MobileWork } from './use-mobile-work.ts';
import { Prose } from '@/components/Prose.tsx';
import { FlagCardFoot } from './FlagReport.tsx';
import { KindMark } from './KindMark.tsx';
import { onControl, RecordLinks, Rich, WorkerIcon } from './parts.tsx';
import { type DeputySeen, MobileDecided } from './DeputyDecided.tsx';
import { MobileReviews } from './ReviewAsks.tsx';

/** The state on a chip: the words longer than the others get a wider chip; a retry is amber as in the list. */
function chipStateClass(worker: WorkerView): string {
  if (waitsForBackground(worker)) return 'chip-state wait';
  return workerRetry(worker) ? 'chip-state wait amber' : 'chip-state';
}

function priority(worker: WorkerView) {
  if (worker.failing || workerKey(worker) === 'error') return 0;
  if (workerStalled(worker)) return 1;
  return workerKey(worker) === 'waiting_user' ? 2 : workerKey(worker) === 'working' ? 3 : 4;
}

/**
 * A column beside the Thread. On the phone it lies out of sight under the Thread and can hold most of the page
 * (every archived Worker), so it is drawn a step later: once the Thread is there (`after`) and the browser has
 * painted it, in an update that gives way to the user; or at once when it is `open`. Drawn once it stays, with what
 * is unfolded, scrolled to and chosen in it. The state is held here so that drawing it leaves the Thread alone.
 */
export function SideColumn({
  phone,
  open,
  after,
  children,
}: {
  phone: boolean;
  open: boolean;
  after: boolean;
  children: ReactNode;
}) {
  const [drawn, setDrawn] = useState(false);
  if (!drawn && (!phone || open)) setDrawn(true);
  useEffect(() => {
    if (drawn || !after) return;
    // The second frame: the first one is the Thread's own.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => startTransition(() => setDrawn(true)));
    });
    return () => cancelAnimationFrame(frame);
  }, [drawn, after]);
  return drawn ? children : null;
}

function nextFlag(flags: CoordinatorWork['flags']) {
  const waiting = flags.filter(flagWaits);
  return waiting.find((f) => f.blocking) ?? waiting[0];
}

/** Measure the chips in their own font, including the space needed to reach the rest. */
function WorkerStrip({ work, mobile }: { work: CoordinatorWork; mobile: MobileWork }) {
  const row = useRef<HTMLDivElement>(null);
  const workers = work.workers
    .filter((worker) => worker.status !== 'archived')
    .sort((a, b) => priority(a) - priority(b));
  const block = nextFlag(work.flags);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const root = row.current!;
    const measure = () => {
      const widths = [...root.querySelectorAll<HTMLElement>('.mob-measure > *')].map((el) => el.offsetWidth);
      const more = widths.pop() ?? 0;
      let space = root.clientWidth - (block ? (widths.shift() ?? 0) + 6 : 0);
      let n = 0;
      for (const width of widths) {
        space -= width + 6;
        if (space < more) break;
        n++;
      }
      setCount(n);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(root.querySelector('.mob-measure')!);
    return () => observer.disconnect();
  }, [block, workers.length]);
  const flag = block && (
    <button type="button" className="mob-chip amber" onClick={() => mobile.target({ kind: 'flag', n: block.n })}>
      <Flag size={13} />{' '}
      <span>
        F{block.n} · {block.title}
      </span>
    </button>
  );
  const chips = workers.map((worker) => (
    <button type="button" key={worker.name} className="mob-chip" onClick={() => mobile.workerPanel(worker.name)}>
      <WorkerIcon worker={worker} />
      <span className="chip-name" data-wc={worker.color}>
        {worker.name}
      </span>{' '}
      <span className={chipStateClass(worker)}>{chipWords(worker)}</span>
    </button>
  ));
  return (
    <div className="mob-strip" ref={row}>
      <div className="mob-measure" aria-hidden="true" inert>
        {flag}
        {chips}
        <span className="mob-more">
          另有 {workers.length} 个<ChevronRight size={14} />
        </span>
      </div>
      {flag}
      {chips.slice(0, count)}
      {!workers.length && !block && <span className="c3">没有在工作的 Worker</span>}
      <button type="button" className="mob-more" onClick={() => mobile.open('workers')}>
        {workers.length > count ? '另有 ' + (workers.length - count) + ' 个' : '全部 Worker'}
        <ChevronRight size={14} />
      </button>
    </div>
  );
}

export function Progress({
  work,
  mobile,
  scroll,
}: {
  work: CoordinatorWork;
  mobile: MobileWork;
  scroll: RefObject<HTMLElement | null>;
}) {
  const [folded, setFolded] = useState(false);
  const [full, setFull] = useState(false);
  const line = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const next = work.status.next || work.status.summary;
  useLayoutEffect(() => {
    const node = line.current;
    if (!node || full) return;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [full, next, folded]);
  useLayoutEffect(() => {
    if (!folded) return;
    // Folding makes the viewport taller. Start measuring after that change, so the
    // browser clamping scrollTop to zero cannot immediately undo a manual fold.
    const root = scroll.current!;
    let previous = root.scrollTop;
    const restore = () => {
      if (previous > 0 && root.scrollTop <= 0 && root.scrollHeight > root.clientHeight) setFolded(false);
      previous = root.scrollTop;
    };
    root.addEventListener('scroll', restore);
    return () => root.removeEventListener('scroll', restore);
  }, [scroll, folded]);
  const touch = useRef(0);
  if (!next && !work.workers.length && !work.flags.length) return null;
  return (
    <section
      className="mob-progress"
      aria-label="进展"
      data-folded={folded || undefined}
      onTouchStart={(e) => {
        touch.current = e.touches[0]!.clientY;
      }}
      onTouchEnd={(e) => {
        const delta = e.changedTouches[0]!.clientY - touch.current;
        if (delta > 54 && e.currentTarget.scrollTop === 0) mobile.open('global');
        if (delta < -54 && e.currentTarget.scrollTop + e.currentTarget.clientHeight >= e.currentTarget.scrollHeight - 1)
          setFolded(true);
      }}
    >
      <div className="mob-line">
        <div
          className="mob-next"
          onClick={(event) => {
            if (onControl(event.target)) return;
            if (folded) setFolded(false);
            else setFull(!full);
          }}
        >
          <small>{work.status.next ? '下一步' : '进展'}</small>
          {long && !folded && (
            <button type="button" className="mob-full" aria-expanded={full} onClick={() => setFull(!full)}>
              {full ? '显示摘要' : '展开全文'}
            </button>
          )}
          <div ref={line} className={`st-md${full && !folded ? '' : ' mob-clamp'}`}>
            {next ? (
              <Rich text={next} workers={work.workers} onWorker={(name) => mobile.workerPanel(name)} />
            ) : (
              '查看 Worker 和阻塞事项'
            )}
          </div>
        </div>
        <button
          type="button"
          className="mob-icon"
          aria-label={folded ? '展开进展' : '收起进展'}
          onClick={() => setFolded(!folded)}
        >
          {folded ? <ChevronDown size={18} /> : <ChevronUp size={18} />}
        </button>
      </div>
      {!folded && <WorkerStrip work={work} mobile={mobile} />}
    </section>
  );
}

export function MobileActions({
  work,
  mobile,
  now,
  onQuickReview,
  onEntry,
  deputySeen,
}: {
  work: CoordinatorWork;
  mobile: MobileWork;
  now: Date;
  onQuickReview: CoordinatorActions['onQuickReview'];
  onEntry?: (seq: number) => void;
  deputySeen?: DeputySeen;
}) {
  const records = useContext(RecordLinks);
  const { round, following, local, summary, connected } = mobile;
  const { pending, lead, leadShown, other } = workActions(local, {
    current: round?.current,
    flag: mobile.flag,
    reply: mobile.reply,
  });
  const request = mobile.handBack;
  const handback =
    request?.seq !== undefined && handBackProgress(request.name, work.entries, work.blocks, null, request.seq);
  const flag = work.flags.find((f) => f.n === mobile.flag && f.status === 'open');
  // An update can arrive before the receipt. Let the details close their own history entry first.
  useLayoutEffect(() => {
    if (!flag?.shelved || mobile.layer) return;
    const next = nextFlag(work.flags);
    if (next) mobile.target({ kind: 'flag', n: next.n });
    else mobile.collapseFlag();
  }, [flag?.shelved, mobile.layer, work.flags]);
  // Closed or reported elsewhere, there is nothing left to write a note on.
  const noSheet = mobile.layer === 'report' && (!flag || summary.state !== 'open');
  const { close } = mobile;
  useEffect(() => {
    if (noSheet) close();
  }, [noSheet, close]);
  const stalled = work.workers.find(workerStalled);
  const pointed = flag && flagWorker(flag, work.workers);
  const named = pointed ? work.workers.find((worker) => worker.name === pointed) : undefined;
  const question = lead?.target.kind === 'question' ? lead.target.n : null;
  const read = mobile.reply > 0 && (summary.readSeq ?? 0) >= mobile.reply;
  return (
    <div className="mob-actions">
      {(mobile.unavailable || mobile.readFailure) && (
        <p role="status">
          {mobile.unavailable || mobile.readFailure}
          {mobile.readFailure && (
            <button type="button" className="lnk" onClick={mobile.retryRead}>
              再读一次
            </button>
          )}
          <button type="button" className="lnk" onClick={mobile.reset}>
            回到当前进展
          </button>
        </p>
      )}
      {request && handback && (
        <p role="status">
          {request.name} · {handback}
        </p>
      )}
      {mobile.recovering && !work.router.needsUser && (
        <p role="status">{work.router.state === 'processing' ? '正在重试原来这一批' : '等待原来这一批处理完成'}</p>
      )}
      {mobile.recovered && !work.router.needsUser && (
        <p className="mob-read" role="status">
          ✓ Coordinator 已恢复
        </p>
      )}
      {flag && (
        <div className="mob-flag">
          <div className="mob-flag-head">
            <strong>
              <button type="button" aria-label={`查看 F${flag.n}`} onClick={() => records?.open('F' + flag.n)}>
                F{flag.n}
              </button>
              {flag.title}
            </strong>
            <button
              type="button"
              className="mob-flag-collapse"
              aria-label={`收起 F${flag.n} 详情`}
              onClick={mobile.collapseFlag}
            >
              收起
            </button>
          </div>
          {flag.impact && <Prose text={flag.impact} />}
          {flag.state && <Prose text={flag.state} />}
          {!flag.reported && flag.blocking && (
            <small>已阻塞 {formatSpan(+now - Date.parse(flag.blockingSince ?? flag.statusSince))} · 尚未解除</small>
          )}
          {stalled ? (
            <button type="button" className="mob-link" onClick={() => mobile.workerPanel(stalled.name)}>
              {stalled.name}　{stallNote(stalled, now)}　<b>看现场</b>
            </button>
          ) : named ? (
            <button type="button" className="lnk" onClick={() => mobile.workerPanel(named.name)}>
              查看 {named.name}
              {named.status === 'archived' ? '（已归档）' : ''}
            </button>
          ) : work.workers.length ? (
            <button type="button" className="lnk" onClick={() => mobile.open('workers')}>
              全部 Worker
            </button>
          ) : null}
          <FlagCardFoot
            flag={flag}
            today={now}
            open={mobile.layer === 'report'}
            onOpen={() => mobile.open('report')}
            onClose={mobile.close}
            onSent={(action) => {
              if (action === 'report') mobile.flagReported(flag.n);
            }}
            onMessage={(entry) => {
              mobile.collapseFlag();
              onEntry?.(entry);
            }}
          />
        </div>
      )}
      {read && !mobile.readFailure && !mobile.unavailable && <p className="mob-read">✓ 已读</p>}
      {summary.state === 'open' && <MobileReviews mobile={mobile} now={now} onQuickReview={onQuickReview} />}
      {question && !work.router.needsUser && summary.state === 'open' && (
        <button
          type="button"
          className="mob-need"
          onClick={() => mobile.open('answer', (next) => next.set('question', String(question)))}
        >
          <span className="mob-copy">
            <strong>{lead!.title}</strong>
            <small>已等 {formatSpan(+now - Date.parse(lead!.since))}</small>
          </span>
          <b>回答</b>
        </button>
      )}
      {deputySeen && summary.state === 'open' && (
        <MobileDecided questions={work.questions} seen={deputySeen} mobile={mobile} />
      )}
      {lead && !leadShown && (lead.kind === 'flag' || lead.kind === 'reply') && (
        <button type="button" className="mob-need" onClick={() => mobile.target(lead.target)}>
          <span className="mob-copy">
            <strong>{lead.title}</strong>
            <small>{lead.sub}</small>
          </span>
          <b>查看</b>
        </button>
      )}
      {other.length > 0 && (
        <button type="button" className="mob-link" onClick={() => mobile.open('items')}>
          其他待办 · {other.length} 件　{other[0]!.title}
        </button>
      )}
      {mobile.onWay &&
        !pending &&
        !mobile.blocked &&
        (!connected || !mobile.listReady ? (
          <p>
            待办尚未同步{' '}
            <button type="button" className="lnk" onClick={mobile.retryList}>
              重新读取
            </button>{' '}
            <button type="button" className="lnk" onClick={mobile.home}>
              回到列表
            </button>
          </p>
        ) : (
          <NextLine key={summary.id} mobile={mobile} following={following} now={now} />
        ))}
    </div>
  );
}

/**
 * Where the round goes from here, in small words: another Coordinator's next item, or the list. It can be closed
 * for an hour on this Coordinator, with a few seconds to take that back.
 */
function NextLine({
  mobile,
  following,
  now,
}: {
  mobile: MobileWork;
  following: MobileItem | null | undefined;
  now: Date;
}) {
  const { skipped } = mobile;
  const id = mobile.summary.id;
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!closed) return;
    const timer = setTimeout(() => setClosed(false), NEXT_UNDO_MS);
    return () => clearTimeout(timer);
  }, [closed]);
  if (closed)
    return (
      <div className="mob-next-closed" role="status">
        <span>{dismissedWords()}</span>
        <button
          type="button"
          className="lnk"
          onClick={() => {
            undoDismiss(window, id);
            setClosed(false);
          }}
        >
          撤销
        </button>
      </div>
    );
  if (nextDismissed(window, id, now)) return null;
  return (
    <div className="mob-next-line">
      {following ? (
        <button type="button" className="mob-next-go" aria-label={nextLabel(following)} onClick={mobile.proceed}>
          <Check size={14} className="ok" />
          <span>本页已处理完 · 下一件在</span>
          <b>{following.name}</b>
          <span>· {nextKindWord(following)}</span>
          <ChevronRight size={14} className="chev" />
        </button>
      ) : (
        <button type="button" className="mob-next-go" onClick={mobile.proceed}>
          {skipped ? <Inbox size={14} className="muted" /> : <Check size={14} className="ok" />}
          <span>{skipped ? '还有 ' + skipped + ' 件未解除 · ' : '本轮已看完 · '}</span>
          <b>回到列表</b>
          <ChevronRight size={14} className="chev" />
        </button>
      )}
      <button
        type="button"
        className="mob-next-x"
        aria-label="关闭这条提示"
        onClick={() => {
          dismissNext(window, id, new Date());
          setClosed(true);
        }}
      >
        <X size={16} />
      </button>
    </div>
  );
}

/** Everything that waits on this Coordinator, a row each. */
function ItemRows({ mobile, now }: { mobile: MobileWork; now: Date }) {
  return mobile.local.map((item) => (
    <button type="button" key={item.key} className="mob-item" onClick={() => mobile.target(item.target)}>
      <span aria-hidden="true">
        {item.kind === 'flag' ? (
          <Flag className="amber" size={17} />
        ) : item.kind === 'review' ? (
          item.report ? <KindMark kind={item.report} waits named /> : <FileText className="amber" size={17} />
        ) : item.kind === 'reply' ? (
          <MessageCircle size={17} />
        ) : (
          <i className={'si si-' + (item.kind === 'router' ? 'error' : 'waiting_user')} />
        )}
      </span>
      <span className="mob-copy">
        <strong>{item.title}</strong>
        <span>{item.sub}</span>
      </span>
      <span className="mob-ago">
        {shortSpan(item.since, now)}
        <ChevronRight size={14} />
      </span>
    </button>
  ));
}

export function MobileSurfaces({
  mobile,
  now,
  answer,
  hasViewer,
}: {
  mobile: MobileWork;
  now: Date;
  answer: ReactNode;
  hasViewer: boolean;
}) {
  const { layer, close } = mobile;
  useEffect(() => {
    if (
      !layer ||
      layer === 'viewer' ||
      layer === 'reviews' ||
      layer === 'report' ||
      layer === 'message' ||
      layer === 'menu' ||
      layer === 'settings' ||
      layer === 'record' ||
      layer === 'recap' ||
      layer === 'overview' ||
      layer === 'btw' ||
      layer === 'broadcast_model' ||
      layer === 'history' ||
      layer === 'commands' ||
      layer === 'decided' ||
      layer === 'makeup' ||
      layer === 'issue'
    )
      return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) close();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [layer, close]);
  const surface = mobile.surface;
  if (layer === 'viewer' && !hasViewer)
    return (
      <button type="button" className="mob-sheet" onClick={close}>
        文件已关闭，回到进展
      </button>
    );
  if (surface === 'answer')
    return (
      <div className="mob-tray" role="dialog" aria-label="答题">
        {answer ?? (
          <button type="button" onClick={close}>
            这组问题已结束，回到进展
          </button>
        )}
      </div>
    );
  if (!surface || surface === 'menu' || surface === 'quota' || surface === 'worker') return null;
  const name = surface === 'global' ? '全局' : surface === 'items' ? '待办' : 'Worker';
  return (
    <>
      {surface === 'items' && (
        <div className="mob-sheet" role="dialog" aria-label="其他待办">
          <h2>本页待办</h2>
          <ItemRows mobile={mobile} now={now} />
        </div>
      )}
      <button type="button" className="mob-icon mob-close" aria-label={'关闭' + name} onClick={close}>
        <X size={20} />
      </button>
    </>
  );
}
