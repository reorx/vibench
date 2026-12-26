import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { ChevronRight, FileText, Flag, MessageCircle } from 'lucide-react';
import { useCoordinatorPrefetch } from '@/app/coordinator-prefetch.ts';
import { paths } from '@/app/paths.ts';
import { sync } from '@/app/runtime.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { fullAttention, mobileInbox, startRound, type MobileItem } from '@/lib/coordinator-mobile.ts';
import { KindMark } from './KindMark.tsx';
import { MutedLine } from './NoticeMute.tsx';
import { middleButton } from './window.ts';
import type { CoordinatorList } from '@/lib/coordinator-sync.ts';

type Expanded = Awaited<ReturnType<typeof sync.coordinators.expandAttention>>;

/** Keep an expansion only for the snapshot it describes. A newer push can replace even a middle group. */
export function useMobileInbox(list: CoordinatorList | undefined, names: Map<string, string>, now: Date) {
  const [expanded, setExpanded] = useState<Expanded[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const rows =
    list?.coordinators.map((row) => {
      if (row.attentionCount <= row.attention.length) return row;
      const stamp = list.stamps[row.id];
      const found = expanded.find(
        ({ detail, gen }) => detail.summary.id === row.id && stamp?.gen === gen && stamp.rev === detail.rev,
      );
      return found ? { ...row, attention: fullAttention(found.detail) } : row;
    }) ?? [];
  const inbox = mobileInbox(rows, names, now);
  const expand = () => {
    if (loading) return;
    setLoading(true);
    setError('');
    Promise.all(inbox.missing.map((id) => sync.coordinators.expandAttention(id)))
      .then(
        (found) =>
          setExpanded((held) => [...found, ...held.filter((old) => !inbox.missing.includes(old.detail.summary.id))]),
        (reason) => setError(errorWords(reason)),
      )
      .finally(() => setLoading(false));
  };
  return { ...inbox, loading, error, expand };
}

export type PhoneInbox = ReturnType<typeof useMobileInbox>;

export function MoreItems({ inbox }: { inbox: PhoneInbox }) {
  if (!inbox.missing.length) return null;
  return (
    <>
      {inbox.error && (
        <p className="cmd-err" role="alert">
          {inbox.error}
        </p>
      )}
      <button type="button" className="mob-link" disabled={inbox.loading} onClick={inbox.expand}>
        {inbox.loading ? '正在读取其余待办…' : '展开其余 ' + (inbox.total - inbox.items.length) + ' 件待办'}
      </button>
    </>
  );
}

export function ItemRows({
  items,
  onPick,
  owners = false,
}: {
  items: MobileItem[];
  onPick: (item: MobileItem) => void;
  owners?: boolean;
}) {
  const prefetch = useCoordinatorPrefetch();
  return items.map((item) => (
    <button
      type="button"
      key={item.key}
      className="mob-item"
      onAuxClick={middleButton(item.coordinator, item.target)}
      onClick={() => onPick(item)}
      {...prefetch(item.coordinator)}
    >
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
        {owners && (
          <small>
            <MutedLine mute={item.noticeMute} name={item.name} rest={` · ${item.project}`} />
          </small>
        )}
      </span>
      <span className="mob-ago">
        {item.ago}
        <ChevronRight size={14} />
      </span>
    </button>
  ));
}

export function MobileInbox({ inbox }: { inbox: PhoneInbox }) {
  const navigate = useNavigate();
  const prefetch = useCoordinatorPrefetch();
  const [picked, setPicked] = useState<string>();
  const first = inbox.items[0];
  const pick = (item: MobileItem) => {
    setPicked(item.key);
    if (inbox.missing.length) inbox.expand();
  };
  const selected = inbox.items.find((item) => item.key === picked);
  useEffect(() => {
    if (!selected || inbox.loading || inbox.missing.length) return;
    const round = startRound(inbox.items, selected.key);
    setPicked(undefined);
    void navigate(paths.coordinator(selected.coordinator, { target: selected.target }), { state: { round } });
  }, [inbox, selected, navigate]);
  return (
    <>
      <section aria-label="等你处理">
        <h2>
          等你处理 <span>{inbox.total}</span>
        </h2>
        {!first && <p className="sec-empty">没有在等你的事</p>}
        <ItemRows items={inbox.items} owners onPick={pick} />
        <MoreItems inbox={inbox} />
        {picked && !selected && <p role="status">这件事已在别处处理，请重新选择。</p>}
      </section>
      {first && (
        <button
          type="button"
          className="mob-start"
          disabled={inbox.loading}
          onAuxClick={middleButton(first.coordinator, first.target)}
          onClick={() => pick(first)}
          {...prefetch(first.coordinator)}
        >
          {inbox.total === 1 && first.target.kind === 'flag' ? (
            '查看未解除的 F' + first.target.n
          ) : (
            <>
              从第一件开始 <span>{inbox.total} 件</span>
            </>
          )}
        </button>
      )}
    </>
  );
}
