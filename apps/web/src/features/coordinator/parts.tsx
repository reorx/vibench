import {
  type ComponentProps,
  createContext,
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactElement,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from 'react';
import { AtSign } from 'lucide-react';
import type { ExtraProps, Options } from 'react-markdown';
import Markdown from '../../components/Markdown.tsx';
import { Image } from '../../components/Prose.tsx';
import { ExternalLink } from '../timeline/parts.tsx';
import { useIssueRefs } from '@/app/queries.ts';
import { IssueProject, OpenIssueDialog, type OpenIssue } from './open-issue.ts';
import { HoverAction, HoverTip } from './HoverTip.tsx';
import type { CoordinatorArtifact, CoordinatorReview, CoordinatorTaskVNext } from '../../lib/api/types.ts';
import type { AnnotationDraft, TakenBack } from '../../lib/coordinator-annotations.ts';
import { namedArtifact, parseArtifactId } from '../../lib/coordinator-artifacts.ts';
import type { FileGroup } from '../../lib/coordinator-reviews.ts';
import { LAST_LINES, rehypeLeads, rehypeRefs } from '../../lib/coordinator-markdown.ts';
import { inlineTokens, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { redrawn } from '../../lib/redraws.ts';
import { isBtw, type WorkerView } from '../../lib/coordinator-view.ts';
import { stateWords, workerFacts, workerKey } from '../../lib/coordinator-work.ts';

// Small pieces the three columns share. Display only: what to show is decided in lib/coordinator-*.ts.

/** A line icon of the canvas (coordinator.css `.ic-*`). */
export function Ic({ name }: { name: string }) {
  return <span className={`ic ic-${name}`} aria-hidden="true" />;
}

export function WorkerIcon({ worker }: { worker: Pick<WorkerView, 'status' | 'state'> }) {
  return <span className={`si si-${workerKey(worker)}`} role="img" aria-label={stateWords(worker)} />;
}

const TASK_WORDS: Record<string, string> = {
  todo: '待做',
  doing: '在做',
  submitted: '已交',
  done: '做完了',
  dropped: '不做了',
};

export function TaskIcon({ task }: { task: CoordinatorTaskVNext }) {
  const ready = task.status === 'todo' && task.ready ? ' ready' : '';
  return (
    <span className={`si si-${task.status}${ready}`} role="img" aria-label={TASK_WORDS[task.status] ?? task.status} />
  );
}

export function approvalWords({ kind, by }: NonNullable<CoordinatorTaskVNext['approval']>) {
  const label = {
    independent: '独立验证',
    self: '实现者自己验的',
    user: '你认可的',
    coordinator: 'Coordinator 标的',
  }[kind];
  return by ? label + ' · ' + by : label;
}

export function taskWords(status: string): string {
  return TASK_WORDS[status] ?? status;
}

interface RichProps {
  text: string;
  workers: readonly WorkerView[];
  onWorker?: (name: string) => void;
}

/** Opens one Question, wherever `Q2` is written: the answer panel while it can be answered, else all there is of it. */
export const GoQuestion = createContext<((n: number) => void) | null>(null);

/** Takes the user to where a Question was asked: the answer panel while its group can be answered, else its card. */
export const GoAsked = createContext<((n: number) => void) | null>(null);

/** Opens the panel on one Question the deputy took, to answer it otherwise; null where nothing can be answered. */
export const ChangeQuestion = createContext<((n: number) => void) | null>(null);

/** What was done with a version (`A3-2`) and is not sent, in this browser. */
export interface UnsentAnnotations {
  draft: (artifact: string) => AnnotationDraft;
  /** What of that is back from a message that was cancelled. */
  back: (entry: ThreadEntry) => TakenBack;
  subscribe: (listener: () => void) => () => void;
}

/** The Coordinator's Artifacts, and what opens one in the viewer. */
export interface ArtifactAccess {
  list: readonly CoordinatorArtifact[];
  /**
   * Opens this version; `among`: the files listed where it is pressed, which it opens with. `focus`: with its comments
   * beside it, at those of a message when it names one: by itself then. What else it opens with is `viewerRow`'s.
   * Absent without a viewer.
   */
  open?: (
    artifact: CoordinatorArtifact,
    among?: FileGroup,
    focus?: { entry?: number },
  ) => void;
  unsent?: UnsentAnnotations;
  /** Where each file the user was asked to review stands. */
  reviews: readonly CoordinatorReview[];
}

/** For the tags and the `A3-1`s deep in the columns: wherever an Artifact is named, it can be opened. */
export const Artifacts = createContext<ArtifactAccess>({ list: [], reviews: [] });

/** A section by itself, on the card of its icon: always whole, its heading folds nothing. */
export const Unfolded = createContext(false);

/**
 * A section of the left column under its small heading, which folds it. `aside` stands at the
 * heading's right end, outside its button.
 */
export function Section({
  title,
  count,
  meta,
  aside,
  reveal = null,
  children,
}: {
  title: string;
  /** How many, in words where a number alone would not say of what. */
  count?: number | string;
  meta?: string | null;
  aside?: ReactNode;
  /** The row in it the user is taken to: a folded section opens for it. */
  reveal?: number | null;
  children: ReactNode;
}) {
  const [folded, setFolded] = useState(false);
  const [revealed, setRevealed] = useState(reveal);
  const unfolded = useContext(Unfolded);
  if (reveal !== revealed) {
    setRevealed(reveal);
    if (reveal !== null) setFolded(false);
  }
  const head = unfolded ? (
    <h3 className="sec-h">
      {title}
      {count ? <span className="n">· {count}</span> : null}
      {meta ? <span className="sec-meta">{meta}</span> : null}
    </h3>
  ) : (
    <button type="button" className="sec-h" aria-expanded={!folded} onClick={() => setFolded(!folded)}>
      {title}
      {count ? <span className="n">· {count}</span> : null}
      <Ic name="down" />
      {meta ? <span className="sec-meta">{meta}</span> : null}
    </button>
  );
  return (
    <section className={`sec${folded ? ' folded' : ''}`} aria-label={title}>
      {aside ? (
        <div className="sec-top">
          {head}
          {folded ? null : aside}
        </div>
      ) : (
        head
      )}
      {folded ? null : children}
    </section>
  );
}

/**
 * Whether this key submits: Enter does; Shift+Enter is a new line; Enter while picking characters in an
 * IME does not count. Enter held down submits once: the keyboard's repeats are taken from the input too,
 * so they neither submit nor write new lines.
 */
export function submits(event: KeyboardEvent<HTMLTextAreaElement>): boolean {
  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229) return false;
  event.preventDefault();
  return !event.repeat;
}

/**
 * The Workers as they are now, for the names drawn inside the Thread's blocks. The blocks are handed a list
 * that changes only with the names (useNamedWorkers): a Worker's state changing redraws its names, which read
 * this, and not the blocks and Markdown around them.
 */
export const LiveWorkers = createContext<readonly WorkerView[] | null>(null);
export const MentionWorker = createContext<((name: string) => void) | null>(null);

/** `workers`, the same list from one render to the next until a name is added, taken away or changed. */
export function useNamedWorkers(workers: readonly WorkerView[]): readonly WorkerView[] {
  const names = workers.map((worker) => worker.name).join('\u0000');
  // By the names on purpose: the states are read live, from LiveWorkers.
  return useMemo(() => workers, [names]);
}

/** A Worker's name where it is written: with its state, and leading to its session. */
export function WorkerRef({ name, workers, onWorker }: { name: string } & Omit<RichProps, 'text'>) {
  const worker = (useContext(LiveWorkers) ?? workers).find((each) => each.name === name);
  return (
    <WorkerHint worker={worker}>
      <button type="button" className="wref" tabIndex={useTabStop()} onClick={() => onWorker?.(name)}>
        {worker ? <WorkerIcon worker={worker} /> : null}
        <span data-wc={worker?.color}>{name}</span>
      </button>
    </WorkerHint>
  );
}

function WorkerHint({
  worker,
  children,
  inButton,
}: {
  worker?: WorkerView;
  children: ReactElement;
  inButton?: boolean;
}) {
  const mention = useContext(MentionWorker);
  // Asked further in its session, not from the Router's input.
  if (!worker || !mention || isBtw(worker)) {
    return (
      <HoverTip tip={worker && <WorkerFacts worker={worker} />} inButton={inButton}>
        {children}
      </HoverTip>
    );
  }
  const archived = worker.status === 'archived';
  const label = archived ? '已归档，不能直接发' : `在输入框中 @${worker.name}`;
  return (
    <HoverAction
      label={`${worker.name} 的 Worker 信息`}
      panel={(close) => (
        <WorkerFacts worker={worker}>
          <HoverTip tip={label} named>
            <button
              type="button"
              className="mention-worker"
              aria-label={label}
              aria-disabled={archived}
              onClick={() => {
                if (archived) return;
                close();
                mention(worker.name);
              }}
            >
              <AtSign size={16} aria-hidden="true" />
            </button>
          </HoverTip>
        </WorkerFacts>
      )}
    >
      {children}
    </HoverAction>
  );
}

/** What a Worker's name says on hover: its role, what it runs on, how full its context is when known. */
function WorkerFacts({ worker, children }: { worker: WorkerView; children?: ReactNode }) {
  const { setup, context } = workerFacts(worker);
  return (
    <>
      {children}
      <strong data-wc={worker.color}>{worker.name}</strong>
      {worker.role ? <span className="role"> {worker.role}</span> : null}
      <span className="tip-sub">{setup}</span>
      {context ? <span className="tip-sub">Context {context}</span> : null}
    </>
  );
}

/** Calls may already be buttons with their own action. Only the name reads live display changes. */
export function WorkerLabel({ name }: { name: string }) {
  const worker = useContext(LiveWorkers)?.find((each) => each.name === name);
  return (
    <span className="who" data-worker-name="" data-wc={worker?.color}>
      {name}
    </span>
  );
}

/** A Worker's name in a row: in its words a button of its own (`onWorker`), else a part of the row's button. */
export function WorkerName({
  name,
  workers,
  onWorker,
  className = 'wn',
}: { name: string; className?: string } & Omit<RichProps, 'text'>) {
  const worker = (useContext(LiveWorkers) ?? workers).find((each) => each.name === name);
  return (
    <WorkerHint worker={worker} inButton={!onWorker}>
      {onWorker ? (
        <button
          type="button"
          data-wc={worker?.color}
          data-worker-name=""
          className={className}
          onClick={() => onWorker(name)}
        >
          {name}
        </button>
      ) : (
        <span data-wc={worker?.color} data-worker-name="" className={className}>
          {name}
        </span>
      )}
    </WorkerHint>
  );
}

/** The system's words, the Worker names in them leading to their sessions; nothing else is read into them. */
export function NamedWords({ text, workers, onWorker }: RichProps) {
  return inlineTokens(
    text,
    workers.map((worker) => worker.name),
  ).map((token, index) =>
    token.kind === 'worker' ? (
      <WorkerName key={index} name={token.text} workers={workers} onWorker={onWorker} />
    ) : (
      <Fragment key={index}>{token.raw}</Fragment>
    ),
  );
}

/** What a short ID says on hover. `when`: a line of its own under it; `waits`: it waits for the user. */
export interface Preview {
  title: string;
  summary: string;
  when?: string;
  waits?: boolean;
}

/** Tasks, Flags, Decisions and Questions by their short ID; `open` is for the first three. */
export const RecordLinks = createContext<{
  phone: boolean;
  open: (id: string) => void;
  previews: ReadonlyMap<string, Preview>;
} | null>(null);

/**
 * Words drawn cut short: a reference in them may be out of sight, so the keyboard does not stop at any. They are
 * reached where the words are whole.
 */
export const CutShort = createContext(false);
const useTabStop = () => (useContext(CutShort) ? -1 : undefined);

/** Both inline text and Markdown go through here. Leave unknown IDs as ordinary text. */
export function ShortRef({ id }: { id: string }) {
  const goQuestion = useContext(GoQuestion);
  const { list, open } = useContext(Artifacts);
  const records = useContext(RecordLinks);
  const project = useContext(IssueProject);
  const showIssue = useContext(OpenIssueDialog);
  const tabIndex = useTabStop();
  if (id.startsWith('#'))
    return project && showIssue ? (
      <IssueRef id={id} project={project} phone={!!records?.phone} open={showIssue} />
    ) : (
      <>{id}</>
    );
  if (id.startsWith('Q') && goQuestion) {
    const go = () => goQuestion(Number(id.slice(1)));
    const asked = records?.previews.get(id);
    if (records && asked) return <PreviewRef id={id} preview={asked} phone={records.phone} onOpen={go} />;
    return (
      <button type="button" className="ref" tabIndex={tabIndex} onClick={go}>
        {id}
      </button>
    );
  }
  const isArtifact = parseArtifactId(id) !== null;
  if (isArtifact) {
    // `A4` is also a paper size: only what names an Artifact there is reads as a reference.
    const artifact = namedArtifact(id, list);
    if (!artifact) return <>{id}</>;
    if (open)
      return (
        <button
          type="button"
          className="ref"
          tabIndex={tabIndex}
          aria-label={`查看 ${id}`}
          onClick={() => open(artifact)}
        >
          {id}
        </button>
      );
  }
  if (!records || isArtifact || id.startsWith('Q')) return <span className="ref">{id}</span>;
  const preview = records.previews.get(id);
  if (!preview) return <>{id}</>;
  return <PreviewRef id={id} preview={preview} phone={records.phone} onOpen={() => records.open(id)} />;
}

function IssueRef({ id, project, phone, open }: { id: string; project: string; phone: boolean; open: OpenIssue }) {
  const n = Number(id.slice(1));
  const issue = useIssueRefs(project).data?.find((row) => row.number === n);
  if (!issue) return <>{id}</>;
  return (
    <PreviewRef
      id={id}
      phone={phone}
      preview={{ title: issue.title, summary: issue.summary }}
      onOpen={(opener) => open(n, opener)}
    />
  );
}

function PreviewRef({
  id,
  preview,
  phone,
  onOpen,
}: {
  id: string;
  preview: Preview;
  phone: boolean;
  onOpen: (opener: HTMLElement) => void;
}) {
  const trigger = (
    <button
      type="button"
      className="ref record-ref"
      tabIndex={useTabStop()}
      aria-label={`查看 ${id}`}
      aria-haspopup="dialog"
      onClick={(event) => {
        event.stopPropagation();
        onOpen(event.currentTarget);
      }}
    >
      {id}
    </button>
  );
  if (phone) return trigger;
  return (
    <HoverTip
      tip={
        <span className="block [overflow-wrap:anywhere]">
          <strong className="line-clamp-2">
            {id} · {preview.title}
          </strong>
          {preview.summary && (
            <span className={`mt-1 line-clamp-3 ${preview.waits ? 'tip-waits' : 'opacity-80'}`}>{preview.summary}</span>
          )}
          {preview.when && <span className="tip-when">{preview.when}</span>}
        </span>
      }
    >
      {trigger}
    </HoverTip>
  );
}

/**
 * A line with bold, code, Worker names (blue, with their state) and short IDs. `literal`: its marks of bold and code
 * stand as written.
 */
export function Inline({
  text,
  workers,
  onWorker,
  issuesOnly,
  literal,
}: RichProps & { issuesOnly?: boolean; literal?: boolean }) {
  return (
    <>
      {inlineTokens(text, issuesOnly ? [] : workers.map((worker) => worker.name)).map((token, index) => {
        // The Deck start message otherwise displays the user's original characters verbatim.
        if (issuesOnly && !(token.kind === 'ref' && token.text.startsWith('#'))) return token.raw;
        if (literal && (token.kind === 'bold' || token.kind === 'code')) return token.raw;
        if (token.kind === 'bold') return <strong key={index}>{token.text}</strong>;
        if (token.kind === 'code')
          return workers.some(({ name }) => name === token.text) ? (
            <WorkerRef key={index} name={token.text} workers={workers} onWorker={onWorker} />
          ) : (
            <code key={index}>{token.text}</code>
          );
        if (token.kind === 'ref') return <ShortRef key={index} id={token.text} />;
        if (token.kind === 'worker')
          return <WorkerRef key={index} name={token.text} workers={workers} onWorker={onWorker} />;
        return <Fragment key={index}>{token.text}</Fragment>;
      })}
    </>
  );
}

const Referred = createContext<Omit<RichProps, 'text'>>({ workers: [] });

function Span({
  node: _,
  ...props
}: ComponentProps<'span'> & ExtraProps & { 'data-worker'?: string; 'data-ref'?: string }) {
  const { workers, onWorker } = useContext(Referred);
  if (props['data-worker']) return <WorkerRef name={props['data-worker']} workers={workers} onWorker={onWorker} />;
  if (props['data-ref']) return <ShortRef id={props['data-ref']} />;
  return <span {...props} />;
}

/** Wider than the column, it scrolls by itself. */
function Table({ node: _, ...props }: ComponentProps<'table'> & ExtraProps) {
  return (
    <div className="tbl">
      <table {...props} />
    </div>
  );
}

function Link({ node: _, ...props }: ComponentProps<'a'> & ExtraProps) {
  return <ExternalLink {...props} tabIndex={useTabStop()} />;
}

const DRAWN = { a: Link, span: Span, table: Table, img: Image };

/** Whether a click on the words is for something in them, a reference or a link, and not for the words themselves. */
export function onControl(target: EventTarget): boolean {
  return (target as Element).closest('button, a') !== null;
}

/**
 * The Router's reply or a Worker's: markdown as written, its Worker names and short IDs references. Skipped
 * while its props are the same: give it a `workers` that changes with the names only and a stable `onWorker`.
 */
export const Rich = memo(function Rich({ text, workers, onWorker }: RichProps) {
  redrawn('Rich', text);
  // The same list from one render to the next until a name changes, or the text is mounted again.
  const names = JSON.stringify(workers.map((worker) => worker.name));
  const plugins = useMemo<Options['rehypePlugins']>(() => [rehypeLeads, [rehypeRefs, JSON.parse(names)], ...LAST_LINES], [names]);
  const referred = useMemo(() => ({ workers, onWorker }), [workers, onWorker]);
  return (
    <Referred.Provider value={referred}>
      <Markdown text={text} rehypePlugins={plugins} components={DRAWN} />
    </Referred.Provider>
  );
});
