import { useState } from 'react';
import { Link } from 'react-router';
import { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import { useEntryState } from '@/app/entry-memory.ts';
import { useDeckAttention } from '@/app/queries.ts';
import { KeyCap } from '@/features/cmd-bar/KeyCap.tsx';
import { MutedName, MuteMark } from '@/features/coordinator/NoticeMute.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import type { DeckAttentionRow } from '@/lib/api/types.ts';
import { shortSpan } from '@/lib/coordinator-work.ts';
import { orderWaits, waitGroups } from '@/lib/deck-waits.ts';
import { attentionItem, attentionKey } from '@/lib/deck-work.ts';
import { deckCoordinatorLink } from './coordinator-link.ts';
import { RowContent } from './DeckList.tsx';
import { ListGroup, ListOrder } from './ListGroup.tsx';
import { ReadNotice } from './ReadNotice.tsx';
import type { ExecutionListProps } from './sections.ts';
import { useWaitView } from './use-list-view.ts';

export function AttentionGroups({ scope, narrow }: ExecutionListProps) {
  const attention = useDeckAttention(scope);
  const [view, setView] = useWaitView();
  const [folded, fold] = useFolded(scope, !!narrow);
  const rows = attention.data?.rows ?? [];
  const shared = { now: new Date(useNow()), scope, narrow, prefetch: useCoordinatorPrefetch() };
  const empty = attention.data?.rows.length === 0 && !attention.error && !attention.isPaused;

  return (
    <section className="dk-list dk-waits" aria-label="等你处理">
      <div className="dk-h">
        <h2>等你处理</h2>
        {!narrow && <KeyCap k="k" />}
        {rows.length > 0 && (
          <ListOrder
            view={view}
            change={setView}
            by="按 Coordinator 分组"
            turn={{ old: '换成从旧到新', new: '换成从新到旧' }}
          />
        )}
      </div>
      {empty && <p className="dk-empty">没有在等你的事</p>}
      <ReadNotice query={attention} name="等你处理的事" />
      {view.group ? (
        waitGroups(rows, view.order).map((group) => (
          <ListGroup
            key={group.id}
            name={group.title}
            mute={group.noticeMute}
            count={group.rows.length}
            note={scope === null ? group.projectName : undefined}
            open={!folded.has(group.id)}
            toggle={() => fold(group.id)}
          >
            {group.rows.map((row) => (
              <WaitRow key={attentionKey(row)} row={row} grouped {...shared} />
            ))}
          </ListGroup>
        ))
      ) : (
        <div className="rows">
          {orderWaits(rows, view.order).map((row) => (
            <WaitRow key={attentionKey(row)} row={row} {...shared} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * The Coordinators whose groups are folded. Beside the work page the list outlives the history entry, as
 * CoordinatorRows' ended ones do. The home page keeps them for its entry, but not past a reload, unlike what
 * else an entry holds: something new must not go unseen in a group folded long ago. Hence the page's own start
 * in the name.
 */
function useFolded(scope: string | null, narrow: boolean) {
  const remembered = useEntryState(`deck:waits:${performance.timeOrigin}:${scope}`, '');
  const own = useState('');
  const [held, setHeld] = narrow ? own : remembered;
  const folded = new Set(held.split(',').filter(Boolean));
  const toggle = (id: string) => {
    if (!folded.delete(id)) folded.add(id);
    setHeld([...folded].join(','));
  };
  return [folded, toggle] as const;
}

interface RowsProps extends ExecutionListProps {
  now: Date;
  prefetch: ReturnType<typeof useCoordinatorPrefetch>;
}

/** `grouped`: the group says already whose it is, and in which project. */
function WaitRow({
  row,
  grouped,
  now,
  scope,
  narrow,
  prefetch,
}: RowsProps & { row: DeckAttentionRow; grouped?: boolean }) {
  const item = attentionItem(row);
  const { target, label, title, icon } = item;
  const ask = 'ask' in item ? item.ask : null;
  const waits = 'waits' in item ? item.waits : null;
  // What the files are stands first, whoever they are for.
  const kind = waits && <span className="kw">{waits}</span>;
  const coordinator = row.coordinatorTitle ?? '新的 Coordinator';
  const whose = grouped ? null : coordinator;
  const words = (
    <>
      {label && <span className="id">{label}</span>}
      {title}
    </>
  );
  return (
    <Link
      className="row"
      title={
        narrow &&
        `${[label, title].filter(Boolean).join(' ')}\n${[waits, ask].flatMap((each) => (each ? [each, '\n'] : [])).join('')}${coordinator} · ${row.projectName}`
      }
      {...(narrow ? narrow.link(row.coordinatorId, target) : deckCoordinatorLink(row.coordinatorId, scope, target))}
      {...prefetch(row.coordinatorId)}
    >
      <RowContent
        icon={icon}
        title={grouped ? <span>{words}</span> : words}
        detail={
          !whose ? (
            !narrow &&
            (kind || ask) && (
              <>
                {kind}
                {kind && ask && ' · '}
                {ask}
              </>
            )
          ) : narrow ? (
            <>
              <span className="pj">{whose}</span>
              <MuteMark mute={row.noticeMute} />
            </>
          ) : (
            <>
              {kind}
              {kind && ' · '}
              <MutedName mute={row.noticeMute}>{whose}</MutedName>
              {ask && ` · ${ask}`}
            </>
          )
        }
        time={shortSpan(row.since, now)}
        project={scope === null && !narrow && !grouped ? row.projectName : null}
      />
    </Link>
  );
}
