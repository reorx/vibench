import { ChevronDown, ChevronUp } from 'lucide-react';
import { type PointerEvent, useContext, useEffect, useRef, useState } from 'react';
import { questionFiles } from '../../lib/coordinator-artifacts.ts';
import { questionTitle } from '../../lib/coordinator-reviews.ts';
import type { ThreadEntry } from '../../lib/coordinator-thread.ts';
import { HoverTip } from './HoverTip.tsx';
import type { AnswerPanelProps } from './AnswerPanel.tsx';
import { ArtifactChips } from './Artifacts.tsx';
import { Artifacts, Ic, Rich } from './parts.tsx';
import { AskedFor, type ReadEntry } from './QuestionCard.tsx';

type Source = { entry: ThreadEntry } | { error: string };

/** Fetch only on maximize. Keep completed reads when the Router's reply arrives after the questions. */
function useSources(ids: string, readEntry?: ReadEntry) {
  const read = useRef(readEntry);
  read.current = readEntry;
  const [results, setResults] = useState<Record<number, Source>>({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    const save = (seq: number, value: Source) => {
      if (active) setResults((held) => ({ ...held, [seq]: value }));
    };
    for (const id of ids.split(' ')) {
      if (!id || !read.current) continue;
      const seq = Number(id.slice(2));
      const held = results[seq];
      if (held && 'entry' in held) continue;
      read.current(seq).then(
        (entry) => save(seq, { entry }),
        (error: unknown) => save(seq, { error: error instanceof Error ? error.message : String(error) }),
      );
    }
    return () => { active = false; };
  }, [ids, retry]);
  return { results, reload: () => setRetry((n) => n + 1) };
}

/** The compact card reads just the requested entry, and only when the reader follows it. */
export function QuestionOrigin({
  group, workers, onWorker, onSource, answering, selected, source,
}: AnswerPanelProps & { selected?: number; source?: Source }) {
  const first = group.questions.find((q) => q.sources.length)?.sources[0];
  const seq = selected ?? (first ? Number(first.slice(2)) : undefined);
  const loaded = source && 'entry' in source ? source.entry : undefined;
  const worker = loaded?.kind === 'worker.turn_end' ? loaded.from : group.forWorker;
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const open = async () => {
    if (!seq || !answering.readEntry || reading) return;
    if (loaded) return onSource(loaded);
    const pressed = button.current;
    setReading(true);
    setError('');
    try {
      const entry = await answering.readEntry(seq);
      if (pressed === button.current) onSource(entry);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setReading(false);
    }
  };
  return (
    <div className="qp-origin">
      <div className="qp-from">
        {worker ? <>来自 <AskedFor name={worker} workers={workers} onWorker={onWorker} /></> : 'Coordinator 的问题'}
        {seq && answering.readEntry && (
          <HoverTip key={seq} tip={loaded?.kind === 'router.turn_end' && '在 Thread 中查看 Coordinator 的说明'}>
            <button type="button" ref={button} className="achip qp-whole" disabled={reading} onClick={open}>
              <Ic name="in" />查看完整消息
            </button>
          </HoverTip>
        )}
        {group.questions.length > 1 && <span className="qp-count">· {group.questions.length} 个问题</span>}
      </div>
      {error && <p role="alert" className="cmd-err">读不到回复：{error}</p>}
    </div>
  );
}

export function QuestionSources(props: AnswerPanelProps) {
  const { group, answering, maximized, workers, onWorker } = props;
  const ids = answering.readEntry ? [...new Set(group.questions.flatMap((q) => q.sources))] : [];
  const { results, reload } = useSources(maximized ? ids.join(' ') : '', answering.readEntry);
  const [picked, setPicked] = useState(0);
  const { list } = useContext(Artifacts);
  const { main, rest, label } = questionFiles(group.questions, list);
  const [all, setAll] = useState(false);
  const chips = (ids: string[], label: string) => (
    <ArtifactChips items={ids.map((id) => ({ id }))} label={label} question={questionTitle(group.questions)} />
  );
  const files = main.length ? (
    <div className="qp-filebox">
      <div className="qp-files">
        <div className="qp-main">{chips(main, '这组问题的参考文件')}</div>
        {rest.length > 0 && (
          <button type="button" className="qp-rest" aria-expanded={all} onClick={() => setAll(!all)}>
            {label}{all ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        )}
      </div>
      {all && rest.length > 0 && <div className="qp-others scroll">{chips(rest, '其余参考文件')}</div>}
    </div>
  ) : null;
  if (!maximized) return files && <div className="qp-shared scroll">{files}</div>;

  const seqs = ids.map((id) => Number(id.slice(2)));
  const selected = seqs[picked] ?? seqs[0];
  const result = selected !== undefined ? results[selected] : undefined;
  const name = (seq: number) => {
    const source = results[seq];
    if (!source || 'error' in source) return '消息 ' + seq;
    if (source.entry.kind === 'router.turn_end') return 'Coordinator 的说明';
    return (group.forWorker && seqs.length === 2 ? 'Worker' : source.entry.from) + ' 的原话';
  };
  return (
    <SourcePane>
      <QuestionOrigin key={`origin-${selected}`} {...props} selected={selected} source={result} />
      {seqs.length > 1 ? (
        <div className="qp-to" role="radiogroup" aria-label="看哪一条消息">
          {seqs.map((seq, index) => (
            <button key={seq} type="button" role="radio" aria-checked={seq === selected}
              onClick={() => setPicked(index)}>{name(seq)}</button>
          ))}
        </div>
      ) : !selected && <span className="qp-src-who">没有带出问题的消息</span>}
      {files}
      {selected && (
        <div className="qp-msg" tabIndex={0} role="region" aria-label="完整消息" key={selected}>
          {!result ? <p role="status">正在读回复</p> : 'error' in result ? (
            <p role="alert">读不到回复：{result.error} <button type="button" className="lnk" onClick={reload}>再读一次</button></p>
          ) : result.entry.kind === 'worker.turn_end' || result.entry.kind === 'router.turn_end' ? (
            <div className="reply"><Rich text={result.entry.content.reply} workers={workers} onWorker={onWorker} /></div>
          ) : <p role="alert">这一条不是回复</p>}
        </div>
      )}
    </SourcePane>
  );
}

/** A manual split lasts only until the reader leaves maximized mode. */
function SourcePane({ children }: { children: React.ReactNode }) {
  const pane = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState<number | null>(null);
  const drag = (event: PointerEvent<HTMLElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = pane.current!.getBoundingClientRect();
    const height = pane.current!.parentElement!.clientHeight;
    const percent = ((event.clientY - box.top) / height) * 100;
    setShare(Math.min(72, Math.max(22, percent)));
  };
  return (
    <>
      <div ref={pane} className="qp-src scroll" data-sized={share !== null || undefined}
        style={share === null ? undefined : { flex: `0 0 ${share}%` }}>
        {children}
      </div>
      <HoverTip tip="拖动调整高度，双击复原">
        <div
          className="qp-grip"
          role="separator"
          aria-orientation="horizontal"
          aria-label="调整消息和问题的高度"
          onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={drag}
          onDoubleClick={() => setShare(null)}
        />
      </HoverTip>
    </>
  );
}
