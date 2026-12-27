import { Search, X } from 'lucide-react';
import { Dialog, Popover } from 'radix-ui';
import {
  type CSSProperties,
  Fragment,
  type KeyboardEvent,
  memo,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { mac } from '../../app/shortcuts.tsx';
import { useKeyboardInset } from '../../components/use-keyboard-inset.ts';
import type { CoordinatorSearchHit, CoordinatorSearchScope } from '../../lib/api/types.ts';
import { operations } from '../../lib/page-operations.ts';
import {
  hitLine,
  hitNote,
  manyPlaces,
  type MessageSearch,
  plainHit,
  QUERY_MAX,
  scopeName,
  SEARCH_SCOPES,
  searchTerms,
  wordless,
} from '../../lib/coordinator-search.ts';
import { dayLine, formatClock } from '../../lib/format.ts';
import { isBlank } from '../../lib/forms.ts';
import { composing, stepNames, stepOf } from '../../lib/shortcuts.ts';
import { useWithKey } from '../cmd-bar/KeyCap.tsx';
import { HoverTip } from './HoverTip.tsx';
import { ThreadToday } from './thread-time.tsx';

// 「搜索消息」 (kb/docs/coordinator/ui/02-work.md「搜索消息」): finds a message anywhere in the Thread's history,
// read by the page or not, and goes to it. Opened from the line under the input on the desktop, from the title
// menu on the phone. What is asked and what came back is held by the MessageSearch of the Thread's column, so
// that the results are still there after going to one; where going to one lands is FoundAt.tsx.

export interface Searching {
  search: MessageSearch;
  onPick: (hit: CoordinatorSearchHit) => void;
  /** The entry of the result the user is on, for the rail to mark it too; null once the list closes. */
  onMark?: (seq: number | null) => void;
}

const useSearch = (search: MessageSearch) => useSyncExternalStore(search.subscribe, () => search.view);

/** The words looked for while the user is off reading a result; else null. */
const heldWords = ({ held, text }: MessageSearch['view']) => (held && !isBlank(text) ? text.trim() : null);

/** The words with the hits marked. */
export function marked(text: string, hits: readonly [number, number][]): ReactNode {
  if (hits.length === 0) return text;
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of hits) {
    parts.push(text.slice(from, start), <mark key={start}>{text.slice(start, end)}</mark>);
    from = end;
  }
  parts.push(text.slice(from));
  return parts;
}

/** How close to the end of the list the next page is read, in pixels. */
const NEAR_END = 80;

/** The box, the three scopes, and the results by day, the latest at the top. */
function SearchBody({ search, onPick, onMark, phone }: Searching & { phone: boolean }) {
  const view = useSearch(search);
  const { scope, text, shown, picked } = view;
  useEffect(() => {
    if (shown && shown.query === text && !view.waiting) operations.drawn('search');
  }, [shown, text, view.waiting]);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    search.open();
    return () => search.close();
  }, [search]);
  const on = shown?.hits.find((hit) => hit.key === picked)?.seq ?? null;
  useEffect(() => onMark?.(on), [on, onMark]);
  useEffect(() => () => onMark?.(null), [onMark]);
  const readOn = () => {
    const node = list.current;
    if (node && node.scrollHeight - node.scrollTop - node.clientHeight < NEAR_END) search.more();
  };
  // Other words or another scope: from the top. Opened again after going to a result: at that one.
  const asked = shown && `${shown.scope} ${shown.query}`;
  useLayoutEffect(() => {
    const node = list.current!;
    node.scrollTop = 0;
    if (search.view.held) node.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [asked, search]);
  // A page that does not fill the list leaves nothing to scroll for the next one.
  useLayoutEffect(readOn, [shown]);
  const stepped = useRef(false);
  useLayoutEffect(() => {
    if (!stepped.current) return;
    stepped.current = false;
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [picked]);
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (composing(event.nativeEvent)) return;
    const by = stepOf(event.nativeEvent, mac);
    if (by) {
      stepped.current = true;
      search.step(by);
    } else if (event.key === 'Enter') {
      const hit = search.enter();
      // The phone marks no row to go to: its key puts the keyboard away.
      if (phone) event.currentTarget.blur();
      else if (hit) onPick(hit);
    } else return;
    event.preventDefault();
  };
  return (
    <>
      <label className="find-box">
        <Search size={16} aria-hidden />
        <input
          ref={input}
          type="search"
          value={text}
          maxLength={QUERY_MAX}
          enterKeyHint="search"
          autoComplete="off"
          placeholder={phone ? '搜索' : SEARCH_SCOPES.find(({ key }) => key === scope)!.hint}
          aria-label="搜索消息"
          aria-controls={listId}
          aria-activedescendant={picked === null || phone ? undefined : `${listId}-${picked}`}
          onChange={(event) => search.type(event.target.value)}
          onCompositionStart={() => search.compose(true)}
          onCompositionEnd={() => search.compose(false)}
          onKeyDown={keys}
        />
        {view.slow ? (
          <span className="find-busy" role="status">
            正在搜…
          </span>
        ) : null}
        {text === '' ? null : (
          <button
            type="button"
            className="find-clear"
            aria-label="清掉搜索词"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              search.clear();
              if (!phone) input.current?.focus({ preventScroll: true });
            }}
          >
            <X size={15} aria-hidden />
          </button>
        )}
      </label>
      <div className="find-scopes" role="radiogroup" aria-label="搜索范围">
        {SEARCH_SCOPES.map(({ key, name }) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={key === scope}
            // The keys stay with the box.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => search.setScope(key)}
          >
            <span className="w" data-w={name}>
              {name}
            </span>
            {shown ? <span className="n">{shown.totals[key]}</span> : null}
          </button>
        ))}
      </div>
      <div
        ref={list}
        className={`find-list${searchTerms(shown?.query ?? '').length > 0 ? ' found' : ''}${view.slow ? ' stale' : ''}`}
        onScroll={() => !view.moreFailed && readOn()}
        onTouchMove={() => input.current?.blur()}
      >
        <Results id={listId} view={view} phone={phone} search={search} onPick={onPick} />
      </div>
      {phone ? null : <p className="find-foot">{stepNames(mac)} 选择 · Enter 跳过去 · Esc 关闭</p>}
    </>
  );
}

function Results({
  id,
  view: { shown, picked, gone, failed, moreFailed },
  phone,
  search,
  onPick,
}: {
  id: string;
  view: MessageSearch['view'];
  phone: boolean;
  search: MessageSearch;
  onPick: (hit: CoordinatorSearchHit) => void;
}) {
  const today = useContext(ThreadToday);
  const hover = useMemo(() => (key: string) => search.pick(key), [search]);
  if (failed !== null)
    return (
      <div className="find-none" role="alert">
        没有搜成：{failed}
        <br />
        <button type="button" onClick={() => search.retry()}>
          再试一次
        </button>
      </div>
    );
  if (!shown) return null;
  if (shown.hits.length === 0) return <NoneFound shown={shown} onAll={() => search.setScope('all')} />;
  let day = '';
  return (
    <>
      <div id={id} role="listbox" aria-label="搜到的消息">
        {shown.hits.map((hit) => {
          const line = dayLine(hit.at, today);
          const heading = line === day ? null : line;
          day = line;
          return (
            <Fragment key={hit.key}>
              {heading ? (
                <div className="find-day" role="presentation">
                  {heading}
                </div>
              ) : null}
              <Row
                id={`${id}-${hit.key}`}
                hit={hit}
                scope={shown.scope}
                picked={hit.key === picked}
                seen={phone && hit.key === gone}
                onHover={hover}
                onPick={onPick}
              />
            </Fragment>
          );
        })}
      </div>
      {moreFailed !== null ? (
        <p className="find-end" role="alert">
          没有读到更早的：{moreFailed}{' '}
          <button type="button" className="lnk" onClick={() => search.more()}>
            再试一次
          </button>
        </p>
      ) : (
        <p className="find-end">{shown.before ? '正在读更早的…' : '没有更早的了'}</p>
      )}
    </>
  );
}

function NoneFound({ shown, onAll }: { shown: NonNullable<MessageSearch['view']['shown']>; onAll: () => void }) {
  const words = searchTerms(shown.query);
  if (words.length === 0) return <div className="find-none">还没有消息</div>;
  const query = <b>{shown.query.trim()}</b>;
  const { all } = shown.totals;
  if (all > 0)
    return (
      <div className="find-none">
        「{scopeName(shown.scope)}」里没有 {query}
        <br />
        <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={onAll}>
          看「{scopeName('all')}」里的 {all} 条
        </button>
      </div>
    );
  return (
    <div className="find-none">
      整个历史里都没有 {query}
      {words.length > 1 ? (
        <>
          <br />
          几个词要在同一条消息里都出现才算找到，可以少写一个词
        </>
      ) : null}
    </div>
  );
}

const Row = memo(function Row({
  id,
  hit,
  scope,
  picked,
  seen,
  onHover,
  onPick,
}: {
  id: string;
  hit: CoordinatorSearchHit;
  scope: CoordinatorSearchScope;
  picked: boolean;
  /** The one the user went to. */
  seen: boolean;
  onHover: (key: string) => void;
  onPick: (hit: CoordinatorSearchHit) => void;
}) {
  const { text, hits } = plainHit(hit.text, hit.hits);
  const { who, what } = hitLine(hit);
  const note = hitNote(hit, scope);
  const many = manyPlaces(hit);
  return (
    <div
      id={id}
      role="option"
      aria-selected={picked}
      className={`find-row${seen ? ' seen' : ''}`}
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={() => picked || onHover(hit.key)}
      onClick={() => onPick(hit)}
    >
      <time dateTime={hit.at}>{formatClock(hit.at)}</time>
      {/* All of 「我的消息」 is the user's. */}
      {scope === 'mine' ? null : (
        <span className="by">
          <b>{who}</b>
          <span className="what">{what}</span>
          {many ? <span className="many">{many}</span> : null}
        </span>
      )}
      <span className="tx">
        {wordless(hit) ?? (
          <>
            {hit.cutStart ? '…' : null}
            {marked(text, hits)}
            {hit.cutEnd ? '…' : null}
          </>
        )}
      </span>
      {note ? <span className="nt">{note}</span> : null}
    </div>
  );
});

/**
 * The desktop's: a button on the line under the input, left of 「添加附件」, which says the words looked for while
 * the user is off reading a result. Where the line has no room for the commands' buttons it keeps only its icon.
 * On hover it says its key.
 */
export function SearchButton({
  open,
  onOpenChange,
  anchor,
  from,
  ...props
}: Searching & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** What it rises above (the input, as Recap's does); else the button. */
  anchor?: RefObject<HTMLElement | null>;
  /** Where the keyboard was as its key was pressed: it goes back there on Esc and on the key again. */
  from?: RefObject<HTMLElement | null>;
}) {
  const withKey = useWithKey();
  const forget = () => {
    if (from) from.current = null;
  };
  const words = heldWords(useSearch(props.search));
  const name = words === null ? '搜索消息' : `「${words}」的结果`;
  const button = useRef<HTMLButtonElement>(null);
  const narrow = useNarrowLine(button);
  const pick = (hit: CoordinatorSearchHit) => {
    props.onPick(hit);
    forget();
    onOpenChange(false);
  };
  const trigger = (
    <Popover.Trigger asChild>
      <button
        ref={button}
        type="button"
        className={`find-btn${words === null ? '' : ' held'}${narrow ? ' icon' : ''}`}
        aria-label={narrow ? name : undefined}
      >
        <Search size={14} aria-hidden />
        <span className="t">{name}</span>
      </button>
    </Popover.Trigger>
  );
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      {anchor ? <Popover.Anchor virtualRef={anchor as RefObject<HTMLElement>} /> : null}
      <HoverTip tip={withKey(name, 'f')} named>
        {trigger}
      </HoverTip>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="end"
          sideOffset={10}
          collisionPadding={12}
          aria-label="搜索消息"
          className="crd rc-pop find-pop"
          // The user is somewhere else by now.
          onInteractOutside={forget}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            from?.current?.focus({ preventScroll: true });
            forget();
          }}
        >
          <SearchBody {...props} onPick={pick} phone={false} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Whether the line under the input is as narrow as where the commands go into the 「命令」 menu (overview-card.css). */
function useNarrowLine(button: RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const line = button.current?.parentElement;
    if (!line) return;
    const measure = () => setNarrow(line.clientWidth <= 370);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    return () => observer.disconnect();
  }, [button]);
  return narrow;
}

/**
 * The phone's: from the title menu, rising from the bottom to under the status bar, above the keyboard when that
 * is up. The keyboard stays down until the box is tapped.
 */
export function SearchSheet({ onClose, ...props }: Searching & { onClose: () => void }) {
  const inset = useKeyboardInset();
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
        <Dialog.Content
          aria-describedby={undefined}
          className="crd rc-pop sheet find-pop"
          style={{ '--keyboard': `${inset}px` } as CSSProperties}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
        >
          <div className="find-head">
            <Dialog.Title asChild>
              <b>搜索消息</b>
            </Dialog.Title>
            <Dialog.Close>关闭</Dialog.Close>
          </div>
          <SearchBody {...props} phone />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The phone's way back to the results after going to one, by 「回到最新」; its × ends the search. */
export function SearchBack({
  search,
  onBack,
  onOver,
}: {
  search: MessageSearch;
  onBack: () => void;
  onOver: () => void;
}) {
  const words = heldWords(useSearch(search));
  if (words === null) return null;
  return (
    <div className="find-back">
      <button type="button" className="go" aria-label={`回到「${words}」的搜索结果`} onClick={onBack}>
        <Search size={15} aria-hidden />
        <span>{words}</span>
      </button>
      <button type="button" className="off" aria-label="结束这次搜索" onClick={onOver}>
        <X size={15} aria-hidden />
      </button>
    </div>
  );
}
