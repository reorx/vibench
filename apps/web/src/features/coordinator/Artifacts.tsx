import { Check } from 'lucide-react';
import { Fragment, type Ref, useContext, useRef, useState, useSyncExternalStore } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu.tsx';
import type { CoordinatorArtifact } from '../../lib/api/types.ts';
import {
  allCleared,
  type ArtifactFile,
  type ArtifactFilter,
  type ArtifactKind,
  artifactFiles,
  artifactGroups,
  artifactId,
  artifactType,
  filterChoices,
  filterFiles,
  FORMATS,
  KIND_WORDS,
  listedKind,
  newerThan,
  nothingWords,
  storedArtifact,
  storedId,
  TYPES,
} from '../../lib/coordinator-artifacts.ts';
import { pageNotes } from '../../lib/acceptance-page.ts';
import { backWords, commentCount, unsentOf } from '../../lib/coordinator-annotations.ts';
import { type GroupTitle, notOpened, reviewMark, reviewOf, reviewRank } from '../../lib/coordinator-reviews.ts';
import { isCancelled, type ThreadEntry } from '../../lib/coordinator-thread.ts';
import { shortSpan } from '../../lib/coordinator-work.ts';
import type { ReportKind } from '../../lib/report-kinds.ts';
import { HoverTip } from './HoverTip.tsx';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { type ArtifactAccess, Artifacts, Ic, Section, WorkerName } from './parts.tsx';
import { KindMark } from './KindMark.tsx';
import { ReviewIcon } from './ReviewIcon.tsx';

// The Artifacts where the page lists them (kb/docs/coordinator/ui/02-work.md): the left column
// and the tags under a Worker's reply and on the answer panel. Each opens the
// viewer, which whoever renders the page gives (the `Artifacts` context); without one they only show.

const ICON: Record<Exclude<ArtifactKind, ReportKind>, string> = {
  page: 'page',
  doc: 'doc',
  image: 'image',
  diff: 'diff',
  text: 'doc',
  other: 'file',
};

/** What a file is: a plan or a result, else its format. `waits`: for the user to review it, in the colour of what waits. */
export function KindIcon({
  of,
  waits,
}: {
  of: Pick<CoordinatorArtifact, 'mime' | 'kind'> | undefined;
  waits?: boolean;
}) {
  const kind = of ? listedKind(of) : 'other';
  if (kind === 'plan' || kind === 'result') return <KindMark kind={kind} waits={waits} />;
  return <span className={`ic ic-${ICON[kind]}${waits ? ' amber' : ''}`} role="img" aria-label={KIND_WORDS[kind]} />;
}

const never = () => () => undefined;

/** What was done with these versions (the latest first) and is not sent, as their tag says it; null for nothing. */
export function useUnsent(versions: readonly CoordinatorArtifact[]): string | null {
  const { list, unsent } = useContext(Artifacts);
  const old = versions[0] !== undefined && newerThan(versions[0], list) !== null;
  return useSyncExternalStore(unsent?.subscribe ?? never, () =>
    unsent ? (unsentOf(versions, unsent.draft, old)?.words ?? null) : null,
  );
}

/** 「LGTM 和 2 条意见」: what these messages said was cancelled with them and waits among what is not sent. */
export function useTakenBack(entries: readonly ThreadEntry[]): string | null {
  const { unsent } = useContext(Artifacts);
  return useSyncExternalStore(unsent?.subscribe ?? never, () =>
    unsent ? backWords(entries.filter(isCancelled).map(unsent.back)) : null,
  );
}

/** What it opens with: its comments beside it when some are not sent. */
export const unsentFocus = (unsent: ArtifactAccess['unsent'], artifact: CoordinatorArtifact) =>
  unsent && commentCount(unsent.draft(artifactId(artifact))) > 0 ? {} : undefined;

/** How many rows by time are listed before 「显示其余 N 个」. */
const LISTED = 6;

/**
 * Every file once, by time or submitting Worker; what waits for the user first, then what they shelved. The type and
 * the format narrow it. Opening one shows its latest version, and moves nothing.
 */
export function ArtifactSection({
  artifacts,
  now,
  workers,
  phone,
}: {
  workers: readonly WorkerView[];
  artifacts: readonly CoordinatorArtifact[];
  now: Date;
  phone?: boolean;
}) {
  const { open, reviews } = useContext(Artifacts);
  const [by, setBy] = useState<Grouping>('time');
  const [filter, setFilter] = useState<ArtifactFilter>(ANY);
  const [all, setAll] = useState(false);
  const every = useRef<HTMLButtonElement>(null);
  const files = artifactFiles(artifacts);
  const rows = filterFiles(files, filter);
  const { groups, rest } = artifactGroups(rows, {
    by,
    now,
    limit: all ? null : LISTED,
    rank: (latest) => reviewRank(reviewOf(latest, reviews)),
  });
  const gone = allCleared(artifacts);
  return (
    <Section
      title="Artifacts"
      count={rows.length < files.length ? `${rows.length} / ${files.length}` : files.length}
      // With one file there is nothing to group or narrow.
      aside={files.length > 1 ? <Regroup by={by} onChange={setBy} /> : null}
    >
      {files.length > 1 ? (
        <Filters files={files} filter={filter} phone={phone} every={every} onChange={setFilter} />
      ) : null}
      {files.length === 0 ? (
        <p className="sec-empty">Worker 交的文件会出现在这里</p>
      ) : (
        <>
          {gone ? <p className="sec-gone">内容都已清理，只留下编号和记录</p> : null}
          {rows.length === 0 ? (
            <p className="sec-none">
              {nothingWords(filter)}
              <button
                type="button"
                onClick={() => {
                  setFilter(ANY);
                  // The button goes with the words.
                  every.current?.focus();
                }}
              >
                显示全部
              </button>
            </p>
          ) : null}
          {groups.map((group) => (
            <Fragment key={group.label ?? ''}>
              {group.label ? (
                <p className="sec-sub">
                  {by === 'worker' ? <WorkerName name={group.label} workers={workers} /> : group.label}
                </p>
              ) : null}
              <div className="rows">
                {group.rows.map(({ versions }) => (
                  <Row
                    workers={workers}
                    key={versions[0]!.path}
                    versions={versions}
                    gone={gone}
                    now={now}
                    onOpen={open}
                  />
                ))}
              </div>
            </Fragment>
          ))}
          {rest > 0 ? (
            <button type="button" className="foldrow" onClick={() => setAll(true)}>
              <Ic name="chev" />
              显示其余 {rest} 个
            </button>
          ) : null}
        </>
      )}
    </Section>
  );
}

type Grouping = 'time' | 'worker';

const ANY: ArtifactFilter = { type: null, format: null };

const GROUPINGS: Record<Grouping, { words: string; is: string; icon: string; other: Grouping }> = {
  time: { words: '按时间', is: '按时间分组', icon: 'clock', other: 'worker' },
  worker: { words: '按 Worker', is: '按 Worker 分组', icon: 'bot', other: 'time' },
};

/** How the rows are grouped, as one icon; a press takes the other way. */
function Regroup({ by, onChange }: { by: Grouping; onChange: (by: Grouping) => void }) {
  const { is, icon, other } = GROUPINGS[by];
  const press = `点一下改成${GROUPINGS[other].words}`;
  return (
    <HoverTip
      side="top"
      align="end"
      named
      tip={
        <>
          {is}
          <span className="tip-sub">{press}</span>
        </>
      }
    >
      <button type="button" className="sec-swap" aria-label={`${is}，${press}`} onClick={() => onChange(other)}>
        <Ic name={icon} />
      </button>
    </HoverTip>
  );
}

/** What the list is narrowed to: a type, a format, or both. Of what every file is alike in there is no choice. */
function Filters({
  files,
  filter,
  phone,
  every,
  onChange,
}: {
  files: readonly ArtifactFile[];
  filter: ArtifactFilter;
  phone?: boolean;
  /** The choice of every type. */
  every: Ref<HTMLButtonElement>;
  onChange: (filter: ArtifactFilter) => void;
}) {
  const { types, formats } = filterChoices(files, filter.type);
  if (types.length < 2 && formats.length < 2) return null;
  const chosen = (type: ArtifactFilter['type']) => ({
    type: 'button' as const,
    className: filter.type === type ? 'on' : '',
    'aria-pressed': filter.type === type,
    onClick: () => onChange({ ...filter, type }),
  });
  const ofType = filterFiles(files, { ...filter, format: null }).length;
  const format = (value: ArtifactFilter['format'], name: string, means: string, count: number) => (
    <DropdownMenuItem
      key={name}
      role="menuitemradio"
      aria-checked={filter.format === value}
      className="fmt-row"
      disabled={count === 0}
      onSelect={() => onChange({ ...filter, format: value })}
    >
      <span>{filter.format === value ? <Check aria-hidden /> : null}</span>
      <span>{name}</span>
      <small>{means}</small>
      <span className="c">{count}</span>
    </DropdownMenuItem>
  );
  return (
    <div className="sec-filter">
      {types.length > 1 ? (
        <span role="group" aria-label="类型">
          <button ref={every} {...chosen(null)}>
            全部
          </button>
          {types.map((type) => (
            <HoverTip key={type} side="top" tip={TYPES[type].means}>
              <button {...chosen(type)}>
                {type === 'none' ? null : <KindMark kind={type} named />}
                {TYPES[type].name}
              </button>
            </HoverTip>
          ))}
        </span>
      ) : null}
      {formats.length > 1 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            className={`fmt${filter.format ? ' on' : ''}`}
            aria-label={filter.format ? `格式：${FORMATS[filter.format].name}` : undefined}
          >
            {filter.format ? FORMATS[filter.format].name : '格式'}
            <Ic name="down" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            aria-label="格式"
            align="end"
            collisionPadding={8}
            className={`crd tip fmt-menu${phone ? ' mobile' : ''}`}
          >
            {format(null, '全部格式', '', ofType)}
            {formats.map(({ format: each, count }) => format(each, FORMATS[each].name, FORMATS[each].means, count))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </div>
  );
}

/** A file: its number, and what its latest version says. `gone`: every file's content is, said once above them. */
function Row({
  workers,
  versions,
  gone,
  now,
  onOpen,
}: {
  workers: readonly WorkerView[];
  versions: readonly CoordinatorArtifact[];
  gone: boolean;
  now: Date;
  onOpen?: ArtifactAccess['open'];
}) {
  const artifact = versions[0]!;
  const { unsent, reviews } = useContext(Artifacts);
  const waiting = useUnsent(versions);
  const review = reviewOf(artifact, reviews);
  const mark = reviewMark(review, artifact, versions);
  const id = `A${artifact.n}`;
  const cleared = artifact.clearedAt !== null;
  const given = {
    className: `row${cleared ? ' gone' : ''}`,
    // What it is, the whole title and where the file was, for a title cut short.
    title: `${TYPES[artifactType(artifact)].name}，${artifact.title}\n${artifact.path}`,
    'data-artifact': id,
  };
  const body = (
    <>
      <span className="ico">
        <KindIcon of={artifact} waits={mark?.state === 'waiting'} />
      </span>
      <span className="main">
        <span className="t1">
          <span className="id">{id}</span>
          {artifact.title}
        </span>
        <span className="t2">
          {mark ? (
            <>
              <span className={`rvs ${mark.state}`}>
                {mark.state === 'waiting' ? null : <ReviewIcon state={mark.state} named />}
                {mark.words}
              </span>
              {' · '}
              {mark.newer ? (
                <>
                  <span className="whitespace-nowrap">{mark.newer}</span>
                  {' · '}
                </>
              ) : null}
            </>
          ) : null}
          {notOpened(review, artifact) ? (
            <>
              <span className="rvs unopened">没看过</span>
              {' · '}
            </>
          ) : null}
          <WorkerName name={artifact.worker} workers={workers} />
          {versions.length > 1 ? (
            <>
              {' · '}
              <span className="whitespace-nowrap">共 {versions.length} 版</span>
            </>
          ) : null}
          {artifact.page ? (
            <NotDone page={artifact.page} />
          ) : artifact.files.length > 0 ? (
            <>
              {' · '}
              <span className="whitespace-nowrap">另带 {artifact.files.length} 个文件</span>
            </>
          ) : null}
          {cleared && !gone ? (
            <>
              {' · '}
              <span className="whitespace-nowrap">内容已清理</span>
            </>
          ) : null}
          {waiting ? (
            <>
              {' · '}
              <span className="un whitespace-nowrap">{waiting}</span>
            </>
          ) : null}
        </span>
      </span>
      <span className="tm">{shortSpan(artifact.createdAt, now)}</span>
    </>
  );
  return onOpen ? (
    <button
      type="button"
      {...given}
      onClick={() => {
        // To the version it was done with.
        const held = (unsent && unsentOf(versions, unsent.draft)?.artifact) ?? artifact;
        onOpen(held, undefined, unsentFocus(unsent, held));
      }}
    >
      {body}
    </button>
  ) : (
    <div {...given}>{body}</div>
  );
}

/**
 * What its row says of an acceptance page or a plan page: its pictures are part of it, not files beside it, and that
 * something of it is for the user is said by the mark before it.
 */
function NotDone({ page }: { page: NonNullable<CoordinatorArtifact['page']> }) {
  return pageNotes({ ...page, needs_user: 0 }).map((words) => (
    <Fragment key={words}>
      {' · '}
      <span className="whitespace-nowrap">{words}</span>
    </Fragment>
  ));
}

/**
 * Artifacts as tags, by the IDs a record holds (`A3-1`, a bare one from before versions): under the reply of the
 * turn that submitted them, and as what a Question is asked with. A tag is that very version and opens the viewer
 * on these Artifacts; one the file has a newer version of says so. One not in the list yet (the reply read before
 * the overview) or without a viewer only shows. Past `max`, 「还有 N 个」 opens the next one. `reminds`: one with
 * annotations written on it and not sent says so (the Thread's; the answer panel's never do). `question`: the
 * Questions they came with, which the viewer names over them.
 */
export function ArtifactChips({
  items,
  max = Number.POSITIVE_INFINITY,
  label,
  reminds = false,
  question,
}: {
  /** `files`: how many files it brought, as the record says; the list's version says it when it is there. */
  items: readonly { id: string; title?: string; files?: number }[];
  max?: number;
  label: string;
  reminds?: boolean;
  question?: GroupTitle;
}) {
  const { list, open, unsent } = useContext(Artifacts);
  const tags = items.map(({ id, title, files }) => {
    const artifact = storedArtifact(id, list);
    const brought = artifact?.files.length ?? files ?? 0;
    return {
      id: storedId(id),
      artifact,
      words: title ?? artifact?.title ?? '',
      notes: artifact?.page ? pageNotes(artifact.page) : brought > 0 ? [`另带 ${brought} 个文件`] : [],
    };
  });
  const among = { files: tags.flatMap(({ artifact }) => artifact ?? []), name: label, question };
  const shown = tags.slice(0, max);
  const more = tags.length - shown.length;
  const next = tags[shown.length]?.artifact;
  return (
    <span className="achips" role="group" aria-label={label}>
      {shown.map(({ id, artifact, words, notes }) => {
        const body = (
          <>
            <KindIcon of={artifact} />
            <span className="id">{id}</span>
            <span className="at">{words}</span>
            {notes.map((note) => (
              <span key={note} className="nv">
                {note}
              </span>
            ))}
            {artifact && newerThan(artifact, list) ? <span className="nv">有新版</span> : null}
            {artifact && reminds ? <Unsent artifact={artifact} /> : null}
          </>
        );
        return artifact && open ? (
          <HoverTip key={id} tip={words} named>
            <button
              type="button"
              className="achip"
              onClick={() => open(artifact, among, reminds ? unsentFocus(unsent, artifact) : undefined)}
            >
              {body}
            </button>
          </HoverTip>
        ) : (
          <HoverTip key={id} tip={words} named>
            <span className="achip">{body}</span>
          </HoverTip>
        );
      })}
      {more === 0 ? null : next && open ? (
        <button type="button" className="achip more" onClick={() => open(next, among)}>
          还有 {more} 个
        </button>
      ) : (
        <span className="achip more">还有 {more} 个</span>
      )}
    </span>
  );
}

/** At the end of a version's tag: what was done with it and is not sent. */
function Unsent({ artifact }: { artifact: CoordinatorArtifact }) {
  const waiting = useUnsent([artifact]);
  return waiting ? <span className="nv un">{waiting}</span> : null;
}
