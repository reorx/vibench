import { Check, ChevronRight, Circle, CircleCheck, CircleDot, Plus, Search, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEntryState } from '@/app/entry-memory.ts';
import { useDeckDraft, useDeckIssues } from '@/app/queries.ts';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import type { DeckIssueRow } from '@/lib/api/types.ts';
import { type IssueFilter, settleFilter, typeFilter } from '@/lib/deck-issue-filter.ts';
import { drawerEscape, issueGroups, issueTag, openGroups, rowMeta } from '@/lib/deck-issues.ts';
import { ReadNotice } from './ReadNotice.tsx';
import { IssueWriteNotice, MoreIssues, useIssueAction } from './IssueAction.tsx';
import type { IssueGroupsProps } from './sections.ts';
import './issue-groups.css';

export function IssueGroups(props: IssueGroupsProps) {
  const { scope, createdId } = props;
  const [filter] = useDeckDraft<IssueFilter>('filter', scope);
  const query = useDeckIssues(scope, 'open', { q: filter?.q });
  const { data } = query;
  // Everything below goes by the words of the rows on the screen, not by the ones being read.
  const q = data?.q ?? '';
  const groups = issueGroups(data?.rows ?? []);
  const phone = usePhone();
  const root = useRef<HTMLElement>(null);
  const consumed = useRef<string | null>(null);
  // Each filter starts with every group open. The folds of the whole list wait under their own name.
  const [folded, setFolded] = useEntryState('deck-issues-' + scope + (q && '?' + q), '');

  // There can be several pages of in-progress/planned work before the newest note.
  useEffect(() => {
    if (!createdId || consumed.current === createdId || !data || q) return;
    if (query.error || query.isFetching || query.isPaused) return;
    if (query.hasNextPage && !data.rows.some((row) => row.id === createdId)) void query.fetchNextPage();
  }, [createdId, data, q, query]);

  useLayoutEffect(() => {
    if (!createdId || consumed.current === createdId || q) return;
    const group = openGroups.find((name) => groups[name].some((i) => i.id === createdId));
    if (!group) return;
    if (folded.includes(group)) {
      setFolded(folded.replace(group, ''));
      return;
    }
    const node = root.current?.querySelector<HTMLElement>('[data-issue-row="' + CSS.escape(createdId) + '"]');
    if (!node) return;
    node.scrollIntoView({ block: 'nearest' });
    consumed.current = createdId;
  }, [createdId, q, groups, folded, setFolded]);

  return (
    <section ref={root} className="dk-issues" aria-label="Issue" tabIndex={-1}>
      <header className="dk-issue-top">
        <h2>Issue</h2>
        <FilterInput scope={scope} />
      </header>
      <ReadNotice query={query} name="Issue 列表" />
      {data && (
        <>
          {q && !data.counts.open && !data.counts.closed && (
            <p className="dk-empty" role="status">
              没有匹配「{q}」的 Issue
            </p>
          )}
          {!q && !data.counts.open && !query.error && !query.isPaused && (
            <p className="dk-empty">
              没有没做完的 Issue。在上面写一句话，
              {phone ? (
                '点「记成 Issue」就记下一个。'
              ) : (
                <>
                  按 <b>⌘↵</b> 记成一个。
                </>
              )}
            </p>
          )}
          {openGroups.map((name) => {
            if (!groups[name].length) return null;
            const open = !folded.includes(name);
            return (
              <div key={name} className="dk-issue-group">
                <button
                  className="dk-issue-fold"
                  aria-expanded={open}
                  onClick={() => setFolded(open ? folded + name : folded.replace(name, ''))}
                >
                  {name}
                  <ChevronRight size={12} />
                </button>
                {open && groups[name].map((row) => <IssueRow key={row.id} row={row} {...props} />)}
              </div>
            );
          })}
          <MoreIssues query={query} />
          {q ? (
            data.counts.closed > 0 && <History key="filter" {...props} group="closed" q={q} count={data.counts.closed} />
          ) : (
            <>
              {data.counts.recent > 0 && <History {...props} group="recent" count={data.counts.recent} />}
              {data.counts.closed > 0 && <History {...props} group="closed" count={data.counts.closed} />}
            </>
          )}
        </>
      )}
    </section>
  );
}

function FilterInput({ scope }: { scope: string | null }) {
  const [filter, slot] = useDeckDraft<IssueFilter>('filter', scope);
  const [composing, setComposing] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // Half-typed pinyin is not a word to look for.
  useEffect(() => (composing ? undefined : settleFilter(slot)), [composing, filter, slot]);
  return (
    <div className="dk-issue-filter">
      <Search size={14} aria-hidden />
      <input
        ref={input}
        type="text"
        aria-label="搜索 Issue"
        placeholder="搜索 Issue"
        autoComplete="off"
        spellCheck={false}
        value={filter?.text ?? ''}
        onChange={(e) => typeFilter(slot, e.target.value)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={(e) => {
          // With nothing to clear, Esc is not for it.
          if (!filter || !drawerEscape(e.nativeEvent)) return;
          e.preventDefault();
          slot.set(undefined);
        }}
      />
      {filter && (
        <button
          type="button"
          aria-label="清除搜索"
          title="清除搜索"
          onClick={() => {
            slot.set(undefined);
            input.current?.focus();
          }}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

function History(props: IssueGroupsProps & { group: 'recent' | 'closed'; q?: string; count: number }) {
  const { group, scope, q = '', count } = props;
  const [open, setOpen] = useEntryState('deck-' + group + '-' + scope + (q && '?' + q), q !== '');
  const query = useDeckIssues(scope, group, { enabled: open, q });
  const label = q ? '已关掉的' : group === 'recent' ? '最近关掉的' : '全部已关掉的';
  return (
    <div className="dk-issue-history">
      <button className="dk-issue-fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label} · {count}
        <ChevronRight size={14} />
      </button>
      {open && (
        <>
          <ReadNotice query={query} name={label + ' Issue'} />
          {query.data?.rows.map((row) => (
            <IssueRow key={row.id} {...props} row={row} recent={group === 'recent'} />
          ))}
          <MoreIssues query={query} />
        </>
      )}
    </div>
  );
}

/** Being worked on now, being worked on, marked 准备做, or none of it. */
function IssueIcon({ row }: { row: DeckIssueRow }) {
  if (row.state !== 'open') return <CircleCheck size={14} />;
  if (row.openCoordinators.length === 0) return row.planned ? <CircleDot size={14} /> : <Circle size={14} />;
  const working = row.openCoordinators.some((each) => each.workingWorkerCount > 0);
  return <span className={working ? 'si si-working' : 'si si-idle'} />;
}

function IssueRow({
  row,
  recent,
  scope,
  selectedId,
  tagged,
  onOpen,
  onTag,
}: IssueGroupsProps & { row: DeckIssueRow; recent?: boolean }) {
  const action = useIssueAction(row);
  const tag = issueTag(row);
  const suffix = ' #' + row.number;
  const on = tagged.includes(row.id);
  const put = on ? '从输入框拿出来' : '放进输入框';
  return (
    <>
      <div className="dk-issue-row" data-tagged={on || undefined}>
        <button
          className="dk-issue-hit"
          aria-label={'打开' + suffix + ' ' + row.title}
          title={row.title}
          data-issue-row={row.id}
          aria-current={row.id === selectedId}
          onClick={(e) => {
            e.currentTarget.focus({ preventScroll: true });
            onOpen(row.id);
          }}
        >
          <span className="mk" aria-hidden>
            <IssueIcon row={row} />
          </span>
          <span className="id">#{row.number}</span>
          <span className="t">{row.title}</span>
          <small>{rowMeta(row, scope)}</small>
        </button>
        {tag ? (
          <HoverTip tip={put} named>
            <button className="dk-issue-put" aria-label={put + suffix} aria-pressed={on} onClick={() => onTag(tag)}>
              {on ? <Check aria-hidden size={15} /> : <Plus aria-hidden size={15} />}
            </button>
          </HoverTip>
        ) : (
          recent && (
            <button
              className="dk-issue-reopen"
              aria-label={'重新打开' + suffix}
              disabled={action.busy}
              onClick={() => action.change('open')}
            >
              重新打开
            </button>
          )
        )}
      </div>
      <IssueWriteNotice action={action} />
    </>
  );
}
