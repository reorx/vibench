import type { UseQueryResult } from '@tanstack/react-query';
import { ArrowDownNarrowWide, ArrowDownWideNarrow, Folder, House, List, Search, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import { paths } from '@/app/paths.ts';
import { useDeckAttention, useDeckCoordinators, useDeckProjects } from '@/app/queries.ts';
import { mac, useShortcut } from '@/app/shortcuts.tsx';
import type { NarrowList } from '@/features/deck/sections.ts';
import { ProjectCounts, RowIcon } from '@/features/deck/DeckList.tsx';
import { MutedLine, MuteMark, MuteWords } from '@/features/coordinator/NoticeMute.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { DeckCounts } from '@/lib/api/types.ts';
import {
  ALL,
  attentionBar,
  type BarList,
  type BarMode,
  type BarRow,
  barRows,
  clearsFilter,
  coordinatorBar,
  keepBarView,
  kindTab,
  nothingFound,
  type Picked,
  pickedRow,
  projectBar,
  readBarView,
  stepTab,
  UNTITLED,
} from '@/lib/cmd-bar.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { shortSpan } from '@/lib/coordinator-work.ts';
import { drawerEscape } from '@/lib/deck-issues.ts';
import { attentionItem, coordinatorLine } from '@/lib/deck-work.ts';
import { composing, stepNames, stepOf } from '@/lib/shortcuts.ts';
import { KeyCap } from './KeyCap.tsx';
import type { BarLink } from './PageShell.tsx';
import { usePlace } from './place.ts';
import '@/features/coordinator/coordinator.css';
import '@/features/deck/deck.css';
import './cmd-bar.css';

// The command bar: every Coordinator (⌘L), what waits for the user (⌘K) and every project (⌘P), in one place that
// opens over any page. What each lists is lib/cmd-bar.ts; the keys and the going are the shell's (PageShell.tsx).

interface Opened {
  close: () => void;
  /** Closes everything over the page and goes there. */
  go: (link: BarLink) => void;
  /** Closes the bar only: the page chosen is the one open. */
  stay: (link: BarLink) => void;
  /** 新建 Coordinator is open under the bar. */
  starting: boolean;
}

export function CmdBar({ mode, ...opened }: Opened & { mode: BarMode }) {
  const Mode = MODES[mode];
  return <Mode {...opened} />;
}

const MODES = { coordinators: Coordinators, attention: Attention, projects: Projects };

function Coordinators(opened: Opened) {
  const query = useDeckCoordinators(null);
  const now = new Date(useNow());
  const { coordinatorId, projectId, link } = usePlace();
  const rows = query.data?.rows ?? [];
  const project = projectId ?? rows.find(({ id }) => id === coordinatorId)?.projectId ?? null;
  return (
    <Bar
      {...opened}
      mode="coordinators"
      name="Coordinator"
      shortcut="l"
      hint="找 Coordinator：名字或 #编号"
      keys="Enter 打开 · Tab 换 Project"
      leftOn={() => readBarView(window).project}
      onTab={(project) => keepBarView(window, { project })}
      query={query}
      list={(asked) => coordinatorBar(rows, { ...asked, place: { coordinatorId, projectId: project } })}
      link={(row) => ({ ...link(row.key), writeTo: row.key })}
      coordinatorOf={(row) => row.key}
    >
      {(row, tab) => {
        if (row.kind !== 'coordinator') return null;
        const { title, tags, icon, line, wait, ago } = coordinatorLine(row.of, now);
        const mute = row.of.state === 'ended' ? null : row.of.noticeMute;
        return (
          <>
            <RowIcon icon={icon} />
            <span className="m">
              <span className="a">
                <span className="nm">{title}</span>
                {tags && <span className="sub">{tags}</span>}
                <MuteMark mute={mute} />
                {row.current && <Here />}
              </span>
              <span className="b">
                {line}
                {wait && <span className={'sep-dot ' + wait.tone}>{wait.text}</span>}
                <MuteWords mute={mute} />
              </span>
            </span>
            <span className="r">
              {/* When an ended one ended is on its second line. */}
              {row.of.state === 'ended' ? ' ' : ago}
              {tab === ALL && <span>{row.of.projectName}</span>}
            </span>
          </>
        );
      }}
    </Bar>
  );
}

function Attention(opened: Opened) {
  const query = useDeckAttention(null);
  const now = new Date(useNow());
  const { link } = usePlace();
  const [view, setView] = useState(() => readBarView(window));
  const { sort, grouped } = view;
  const change = (next: Partial<typeof view>) => {
    setView({ ...view, ...next });
    keepBarView(window, next);
    return true;
  };
  const turn = () => change({ sort: sort === 'newest' ? 'oldest' : 'newest' });
  const group = () => change({ grouped: !grouped });
  useShortcut('.', turn);
  useShortcut('g', group);
  // As the home page's: the longest line stands for the longest wait.
  const Sort = sort === 'newest' ? ArrowDownNarrowWide : ArrowDownWideNarrow;
  return (
    <Bar
      {...opened}
      mode="attention"
      name="等你处理"
      shortcut="k"
      hint="找等你处理的事"
      keys="Enter 去处理 · Tab 换类型"
      leftOn={() => view.kind}
      onTab={(tab) => change({ kind: kindTab(tab) })}
      query={query}
      list={(asked) => attentionBar(query.data?.rows ?? [], { ...asked, sort, grouped })}
      order={`${sort} ${grouped}`}
      options={
        <div className="cb-opts">
          <button type="button" className="cb-opt" tabIndex={-1} onClick={turn}>
            <Sort size={14} aria-hidden />
            {sort === 'newest' ? '从新到旧' : '从旧到新'}
            <KeyCap k="." />
          </button>
          <button type="button" className="cb-opt" tabIndex={-1} aria-pressed={grouped} onClick={group}>
            <List size={14} aria-hidden />按 Coordinator 分组
            <KeyCap k="g" />
          </button>
        </div>
      }
      link={(row) => (row.kind === 'attention' ? link(row.of.coordinatorId, attentionItem(row.of).target) : { to: '' })}
      coordinatorOf={(row) => (row.kind === 'attention' ? row.of.coordinatorId : null)}
    >
      {(row) => {
        if (row.kind !== 'attention') return null;
        const item = attentionItem(row.of);
        const ask = 'ask' in item ? item.ask : null;
        const waits = 'waits' in item ? item.waits : null;
        // Grouped, the Coordinator and its project are in the heading.
        const second = grouped ? (
          [waits, ask].filter(Boolean).join(' · ')
        ) : (
          <MutedLine
            mute={row.of.noticeMute}
            name={[waits, row.of.coordinatorTitle ?? UNTITLED].filter(Boolean).join(' · ')}
            rest={ask ? ` · ${ask}` : ''}
          />
        );
        return (
          <>
            <RowIcon icon={item.icon} />
            <span className="m">
              <span className="a">
                <span className="nm">{[item.label, item.title].filter(Boolean).join(' ')}</span>
              </span>
              {second && <span className="b">{second}</span>}
            </span>
            <span className="r wait">
              {shortSpan(row.of.since, now)}
              {!grouped && <span>{row.of.projectName}</span>}
            </span>
          </>
        );
      }}
    </Bar>
  );
}

function Projects(opened: Opened) {
  const query = useDeckProjects();
  const { deck } = usePlace();
  return (
    <Bar
      {...opened}
      mode="projects"
      name="Project"
      shortcut="p"
      hint="找 Project：名字或目录"
      keys="Enter 打开"
      query={query}
      list={({ text }) => projectBar(query.data?.rows ?? [], { text, deck })}
      link={(row) => ({ to: paths.deck(row.key === ALL ? null : row.key) })}
    >
      {(row) => {
        if (row.kind !== 'project') return null;
        const { of } = row;
        const counts: DeckCounts | undefined = of ?? query.data?.totals;
        return (
          <>
            <span className="ico" aria-hidden>
              {of ? <Folder size={16} /> : <House size={16} />}
            </span>
            <span className="m">
              <span className="a">
                <span className="nm">{of ? of.name : '全部'}</span>
                {row.current && <Here />}
              </span>
              <span className="b">{of ? `${of.deviceName} · ${of.path}` : '回到首页，看所有 Project'}</span>
            </span>
            <span className="r">
              <span className="cnt">{counts && <ProjectCounts counts={counts} />}</span>
            </span>
          </>
        );
      }}
    </Bar>
  );
}

const Here = () => <span className="here">当前</span>;

interface BarProps extends Opened {
  mode: BarMode;
  name: string;
  /** The key that opened it. */
  shortcut: 'l' | 'k' | 'p';
  hint: string;
  /** What Enter and Tab do here, for the line at the bottom. */
  keys: string;
  /** The tab it was left on the last time, and what keeps the one changed to. */
  leftOn?: () => string;
  onTab?: (tab: string) => void;
  query: Pick<UseQueryResult, 'data' | 'error' | 'isPaused' | 'isFetching' | 'refetch'>;
  list: (asked: { text: string; tab: string }) => BarList;
  /** How the rows are ordered: another order begins at the top again. */
  order?: string;
  options?: ReactNode;
  link: (row: BarRow) => BarLink & Pick<ReturnType<NarrowList['link']>, 'onAuxClick'>;
  /** The Coordinator a row opens, read ahead while the row is chosen. */
  coordinatorOf?: (row: BarRow) => string | null;
  /** What a row shows, in the tab shown. */
  children: (row: BarRow, tab: string) => ReactNode;
}

/** Closes the bar and is done, or passes the key on to what lies under it. */
function useUnder({ close, starting }: Opened) {
  const closed = (answered: boolean) => () => {
    close();
    return answered;
  };
  // On a work page the search opens in its place; elsewhere the key is the browser's.
  useShortcut('f', closed(false));
  // 新建 Coordinator is there already.
  useShortcut('o', closed(starting));
}

function Bar({
  mode,
  name,
  shortcut,
  hint,
  keys,
  leftOn = () => ALL,
  onTab,
  query,
  list,
  order = '',
  options,
  link,
  children,
  ...rest
}: BarProps) {
  const { close, go, stay, coordinatorOf } = rest;
  useUnder(rest);
  const { text, words, input } = useWords();
  const [askedTab, setAskedTab] = useState(leftOn);
  const shown = list({ text: words, tab: askedTab });
  const { tab, tabs, groups } = shown;
  const rows = barRows(shown);
  const filter = tab === ALL ? null : tabs.find(({ key }) => key === tab)!.name;
  const setTab = (key: string) => {
    // Until the rows are read the projects have no tabs: the one kept would be lost to 「全部」.
    if (query.data === undefined) return;
    setAskedTab(key);
    onTab?.(key);
  };

  // Other words, another tab or another order: from the top again.
  const asked = JSON.stringify([words, tab, order]);
  const [picked, setPicked] = useState<(Picked & { asked: string }) | null>(null);
  const at = pickedRow(rows, picked?.asked === asked ? picked : null);
  const pick = (next: number) => setPicked({ asked, key: rows[next]!.key, at: next });

  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const tabLine = useRef<HTMLDivElement>(null);
  const chosen = () => body.current?.querySelector<HTMLElement>('[aria-selected="true"]');
  const stepped = useRef(false);
  useLayoutEffect(() => {
    if (!stepped.current) return;
    stepped.current = false;
    chosen()?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  useLayoutEffect(() => {
    // Not there yet as the bar opens: the dialog puts its content on the page a step later.
    body.current?.scrollTo({ top: 0 });
  }, [asked]);
  useLayoutEffect(() => {
    tabLine.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tab]);

  const prefetch = useCoordinatorPrefetch();
  const next = rows[at] && !rows[at].current ? coordinatorOf?.(rows[at]) : null;
  useEffect(() => {
    if (!next) return;
    const { onFocus, onBlur } = prefetch(next);
    onFocus();
    return onBlur;
  }, [prefetch, next]);

  const press = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    const by = stepOf(event.nativeEvent, mac);
    if (by) {
      const to = Math.max(0, Math.min(rows.length - 1, at + by));
      stepped.current = rows.length > 0 && to !== at;
      if (stepped.current) pick(to);
    } else if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      setTab(stepTab(tabs, tab, event.shiftKey ? -1 : 1));
    } else if (filter && field.current && clearsFilter(event, field.current)) {
      setTab(ALL);
    } else if (event.key === 'Enter') {
      // Without a row the one button there is: 「看「全部」里的 2 个」, 「再试一次」.
      if (!event.repeat) (chosen() ?? body.current?.querySelector<HTMLElement>('.cb-none button'))?.click();
    } else return;
    event.preventDefault();
  };

  let index = 0;
  const drawn = (row: BarRow) => {
    const i = index++;
    const { onAuxClick, ...leads } = link(row);
    const ended = row.kind === 'coordinator' && row.of.state === 'ended';
    return (
      <Link
        key={row.key}
        id={`${id}-${i}`}
        role="option"
        aria-selected={i === at}
        tabIndex={-1}
        draggable={false}
        className={'cb-row' + (ended ? ' ended' : '')}
        to={leads.to}
        state={leads.state}
        onAuxClick={onAuxClick}
        // Not when the list moves under a pointer at rest.
        onMouseMove={() => i !== at && pick(i)}
        onClick={(event: MouseEvent) => {
          // A new tab or window is the browser's.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          (row.current ? stay : go)(leads);
        }}
      >
        {children(row, tab)}
      </Link>
    );
  };

  return (
    <BarDialog name={name} field={field} close={close}>
      {/* By id: else it would be the label of the button in it, and a click on it would press that. */}
      <label className="cb-box" htmlFor={`${id}-words`}>
        <Search size={17} aria-hidden />
        {filter && (
          <span className="cb-chip">
            <span>{filter}</span>
            <button type="button" tabIndex={-1} aria-label={`去掉 ${filter}，看全部`} onClick={() => setTab(ALL)}>
              <X size={14} aria-hidden />
            </button>
          </span>
        )}
        <input
          ref={field}
          id={`${id}-words`}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={id}
          aria-activedescendant={at < 0 ? undefined : `${id}-${at}`}
          aria-label={filter ? `在 ${filter} 里${hint}` : hint}
          // With a filter it would shift by the width of its name at each Tab.
          placeholder={filter ? undefined : hint}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={text}
          onKeyDown={press}
          {...input}
        />
        <KeyCap k={shortcut} />
      </label>
      <div className="cb-tabs" data-none={tabs.length === 0 || undefined}>
        <div ref={tabLine} className="cb-tablist" role="tablist" aria-label="范围">
          {tabs.map(({ key, name, found, total }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={key === tab}
              tabIndex={-1}
              className="cb-tab"
              onClick={() => setTab(key)}
            >
              <span className="w" data-w={name}>
                {name}
              </span>
              {query.data !== undefined && (
                <span className="n" style={{ minWidth: `${String(total).length}ch` }}>
                  {found}
                </span>
              )}
            </button>
          ))}
        </div>
        {options}
      </div>
      <div ref={body} className="cb-list">
        <ReadState query={query} />
        <div id={id} role="listbox" aria-label={name}>
          {groups.map(({ key, head, mute, note, rows }) => (
            <div key={key} role="group" aria-label={head ?? undefined}>
              {head && (
                <div className={'cb-h' + (mode === 'coordinators' ? ' quiet' : '')} aria-hidden>
                  {head}
                  <MuteMark mute={mute} />
                  {note && <small>{note}</small>}
                </div>
              )}
              {rows.map(drawn)}
            </div>
          ))}
        </div>
        {query.data !== undefined && rows.length === 0 && (
          <Nothing {...nothingFound(mode, shown, words)} onAll={() => setTab(ALL)} />
        )}
      </div>
      <p className="cb-foot">
        {stepNames(mac)} 选择 · {keys} · Esc 关闭{filter && !text && ' · 退格 回到「全部」'}
      </p>
    </BarDialog>
  );
}

/** What is typed, and the words that filter: an input method's letters are not words yet. */
function useWords() {
  const [text, setText] = useState('');
  const [words, setWords] = useState('');
  const composes = useRef(false);
  return {
    text,
    words,
    input: {
      onChange: (event: { target: HTMLInputElement }) => {
        setText(event.target.value);
        if (!composes.current) setWords(event.target.value);
      },
      onCompositionStart: () => {
        composes.current = true;
      },
      onCompositionEnd: (event: { currentTarget: HTMLInputElement }) => {
        composes.current = false;
        setWords(event.currentTarget.value);
      },
    },
  };
}

function BarDialog({
  name,
  field,
  close,
  children,
}: {
  name: string;
  field: { readonly current: HTMLInputElement | null };
  close: () => void;
  children: ReactNode;
}) {
  // Closed by a click that began and ended on the shade: closed as the button goes down, what lies under it would
  // get the rest of the click; and text selected past the edge is no click on it.
  const onShade = useRef(false);
  return (
    <Dialog.Root open onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay
          className="cb-shade"
          onMouseDown={(event) => {
            onShade.current = event.target === event.currentTarget;
          }}
          onClick={(event) => {
            if (onShade.current && event.target === event.currentTarget) close();
          }}
        >
          <Dialog.Content
            className="crd dk cmdbar"
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              field.current?.focus({ preventScroll: true });
            }}
            // The shell has given it back by now.
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              if (!drawerEscape(event)) event.preventDefault();
            }}
            onPointerDownOutside={(event) => event.preventDefault()}
            // The keys stay with the input.
            onMouseDown={(event) => {
              if (event.target !== field.current) event.preventDefault();
            }}
          >
            <Dialog.Title className="sr-only">{name}</Dialog.Title>
            {children}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Nothing while the rows are there and fresh. */
function ReadState({ query }: Pick<BarProps, 'query'>) {
  const { data, error, isPaused, isFetching, refetch } = query;
  const again = (
    <button type="button" tabIndex={-1} disabled={isFetching} onClick={() => void refetch()}>
      再试一次
    </button>
  );
  const why = error && errorWords(error).replace(/。$/, '');
  if (data === undefined) {
    if (isPaused)
      return (
        <div className="cb-none" role="status">
          没有连接，恢复后会接着读
        </div>
      );
    if (!why || isFetching)
      return (
        <div className="cb-none" role="status">
          正在读…
        </div>
      );
    return (
      <div className="cb-none" role="alert">
        没有读到：{why}
        <br />
        {again}
      </div>
    );
  }
  if (isPaused)
    return (
      <p className="cb-stale" role="status">
        没有连接，这是上次读到的
      </p>
    );
  if (!why) return null;
  return (
    <p className="cb-stale" role="alert">
      没有读到最新的：{why} {again}
    </p>
  );
}

function Nothing({ lead, query, more, all, onAll }: ReturnType<typeof nothingFound> & { onAll: () => void }) {
  return (
    <div className="cb-none" role="status">
      {lead}
      {query && (
        <>
          {' '}
          <b>{query}</b>
        </>
      )}
      {more && (
        <>
          <br />
          {more}
        </>
      )}
      {all > 0 && (
        <>
          <br />
          <button type="button" tabIndex={-1} onClick={onAll}>
            看「全部」里的 {all} 个
          </button>
        </>
      )}
    </div>
  );
}
