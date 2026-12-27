import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useDevices } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { EffortGauge } from '@/features/agents/EffortGauge.tsx';
import { ProviderLogo } from '@/features/agents/ProviderLogo.tsx';
import { modelLabel } from '@/lib/agent-picker.ts';
import type { AgentEntry, AgentId } from '@/lib/api/types.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { agentLabel } from '@/lib/labels.ts';
import { shortModel } from '@/lib/session-card.ts';
import type { CoordinatorSession } from '@/lib/session-facts.ts';
import {
  type Cell,
  cellsLegend,
  expectedKinds,
  kindWords,
  laterTools,
  longList,
  type Makeup,
  makeupCells,
  makeupNote,
  MakeupReader,
  makeupSlices,
  type NamedTokens,
  nothingWords,
  onlyTotalWords,
  projectParts,
  type Reading,
  type ReturnedRow,
  returnedRows,
  type SessionRole,
  shareWords,
  type Slice,
  type SliceKind,
  tokenWords,
  toolGroups,
  unreadWords,
  usedWords,
} from '@/lib/session-makeup.ts';
import { DetailDialog } from './DetailDialog.tsx';
import type { MobileWork } from './use-mobile-work.ts';
import './session-detail.css';

// 「会话详情」 (kb/plans/2026-12-26-session-inspect/index.md): what the context of the session in use holds. It is
// opened from the title menu and the Worker's card, stands over them, and reads only while it is open.

export interface SessionDetailControl {
  open: boolean;
  show: () => void;
  close: () => void;
}

/** On the phone it is a layer of its own, which the back key closes first. */
export function useSessionDetail(mobile: MobileWork | undefined, over: 'menu' | 'worker'): SessionDetailControl {
  const [open, setOpen] = useState(false);
  if (!mobile) return { open, show: () => setOpen(true), close: () => setOpen(false) };
  return {
    open: mobile.layer === 'makeup' && mobile.surface === over,
    show: () => mobile.open('makeup'),
    close: mobile.close,
  };
}

interface Props {
  coordinatorId: string;
  sessionId: string;
  role: SessionRole;
  /** The Coordinator's or the Worker's. */
  name: string;
  /** Nothing goes on in it any more. */
  last: boolean;
  /** What the card says of it, until the server does. */
  runs: { agent: AgentId; model: string | null; effort: string | null };
  entries?: AgentEntry[];
  usage: CoordinatorSession['contextUsage'];
  /** Where the session is changed for a new one; null: not by its use. */
  limit: number | null;
  close: () => void;
  opener: HTMLElement | null;
}

/** What was read last, of this session only; read again as its use changes and when its device is back. */
function useMakeup({ coordinatorId, sessionId, usage }: Pick<Props, 'coordinatorId' | 'sessionId' | 'usage'>) {
  const [state, setState] = useState<{ of: string; reading?: Reading }>({ of: sessionId });
  const reader = useRef<MakeupReader>(null);
  useEffect(() => {
    const held = new MakeupReader(
      (signal) => sync.coordinators.inspect(coordinatorId, signal, (api) => api.makeup(sessionId)),
      (reading) => setState({ of: sessionId, reading }),
    );
    reader.current = held;
    return () => held.stop();
  }, [coordinatorId, sessionId]);
  const reading = state.of === sessionId ? state.reading : undefined;
  const answer = reading && 'answer' in reading ? reading.answer : undefined;

  // The first of these is what the read at the start counts already.
  const change = `${sessionId} ${usage?.at} ${usage?.usedTokens}`;
  const counted = useRef(change);
  useEffect(() => {
    if (counted.current === change) return;
    counted.current = change;
    reader.current?.changed();
  }, [change]);

  const devices = useDevices();
  const back = answer?.state === 'offline' && devices.data?.find(({ id }) => id === answer.device.id)?.online;
  useEffect(() => {
    if (back) reader.current?.changed();
  }, [back, answer]);
  return { reading, again: () => reader.current?.again() };
}

export function SessionDetail(props: Props) {
  const { role, name, last, entries, usage, limit, close, opener } = props;
  const { reading, again } = useMakeup(props);
  const answer = reading && 'answer' in reading ? reading.answer : undefined;
  const { agent, model, effort } = answer ?? props.runs;
  const used = answer?.usedTokens ?? usage?.usedTokens ?? null;
  const window = answer?.windowTokens ?? usage?.windowTokens ?? null;
  const makeup = answer?.state === 'available' ? answer : undefined;
  const nothing = !reading
    ? undefined
    : 'error' in reading
      ? unreadWords(errorWords(reading.error))
      : reading.answer.state === 'available'
        ? undefined
        : nothingWords({ ...reading.answer, state: reading.answer.state }, { total: used !== null, last });
  const label =
    role === 'router'
      ? modelLabel({ agent, model: model ?? '默认模型', effort }, entries)
      : model
        ? shortModel(model)
        : agentLabel(agent);
  // What is pointed at, in the list or the squares; a finger points at nothing.
  const [pointed, setPointed] = useState<SliceKind>();
  const slices = makeup && makeupSlices(makeup);
  const open = useOpenRows();
  return (
    <DetailDialog
      title={name}
      close={close}
      opener={opener}
      className={`mu-dialog${nothing || used === null ? ' short' : ''}`}
      status={<span className="mu-which">{last ? '最后一条会话' : '当前会话'}</span>}
    >
      <div className="crd mu">
        <dl className="mu-facts">
          <div>
            <dt>Agent</dt>
            <dd>
              <ProviderLogo agent={agent} />
              {agentLabel(agent)}
            </dd>
          </div>
          <div>
            <dt>模型</dt>
            <dd className="mono">{label}</dd>
          </div>
          <div>
            <dt>Effort</dt>
            <dd>
              <EffortGauge compact effort={effort} />
              {effort ? <span className="mono">{effort}</span> : 'Effort 未知'}
            </dd>
          </div>
          <div>
            <dt>Context</dt>
            <dd>{usedWords(used, window)}</dd>
          </div>
        </dl>
        <section
          className={`mu-makeup${used ? '' : ' alone'}`}
          aria-label="context 花在哪"
          aria-busy={!reading}
          data-on={pointed}
          onPointerOver={(event) => {
            if (event.pointerType !== 'mouse') return;
            const at = (event.target as HTMLElement).closest<HTMLElement>('[data-kind]')?.dataset.kind;
            setPointed(at as SliceKind | undefined);
          }}
          onPointerLeave={() => setPointed(undefined)}
        >
          {used ? (
            <Squares
              slices={slices ? [...slices.start, ...slices.grown] : []}
              room={{ used, window, limit }}
              last={last}
              pointed={pointed}
            />
          ) : null}
          {nothing ? (
            <div className="mu-none" role="status">
              <h3>{nothing.title}</h3>
              <p>{nothing.text}</p>
              {nothing.again && (
                <button type="button" onClick={again}>
                  再读一次
                </button>
              )}
            </div>
          ) : slices && makeup ? (
            <Kinds makeup={makeup} slices={slices} used={makeup.usedTokens} {...{ role, last, pointed, open }} />
          ) : used ? (
            <Waiting agent={agent} role={role} />
          ) : null}
        </section>
        {makeup && <Returned makeup={makeup} open={open} />}
      </div>
    </DetailDialog>
  );
}

// ---- squares ----

function Squares({
  slices,
  room,
  last,
  pointed,
}: {
  slices: readonly Slice[];
  room: Parameters<typeof makeupCells>[1];
  last: boolean;
  pointed: SliceKind | undefined;
}) {
  const cells = makeupCells(slices, room);
  return (
    <div className="mu-map">
      <div className="mu-grid" aria-hidden="true">
        {cells.map((cell, i) => (
          <i key={i} {...squareOf(cell, pointed)} />
        ))}
      </div>
      <ul className="mu-key">
        {cellsLegend(cells, room, last).map(({ cell, words }) => (
          <li key={words}>
            {cell && <i className={cell} />}
            {words}
          </li>
        ))}
      </ul>
    </div>
  );
}

function squareOf(cell: Cell, pointed: SliceKind | undefined) {
  if (cell === 'free' || cell === 'far' || cell === 'wait') return { className: cell };
  return { 'data-kind': cell, className: cell === pointed ? 'on' : undefined };
}

// ---- the kinds ----

/** The rows the user opened: they stay open while the numbers change under them. */
function useOpenRows() {
  const [rows, setRows] = useState<ReadonlySet<string>>(new Set());
  return {
    has: (id: string) => rows.has(id),
    toggle: (id: string) => {
      const next = new Set(rows);
      if (!next.delete(id)) next.add(id);
      setRows(next);
    },
  };
}
type OpenRows = ReturnType<typeof useOpenRows>;

const Chevron = () => <ChevronRight size={14} className="chev" aria-hidden />;

function Kinds({
  makeup,
  slices: { start, grown },
  used,
  role,
  last,
  pointed,
  open,
}: {
  makeup: Makeup;
  slices: { start: Slice[]; grown: Slice[] };
  used: number;
  role: SessionRole;
  last: boolean;
  pointed: SliceKind | undefined;
  open: OpenRows;
}) {
  const total = (slices: Slice[]) => slices.reduce((n, { tokens }) => n + tokens, 0);
  const row = ({ kind, tokens }: Slice) => (
    <KindRow key={kind} {...{ kind, tokens, used, role, makeup, open }} on={kind === pointed} />
  );
  const [only] = start;
  return (
    <div className="mu-list">
      {only?.kind === 'start' ? (
        <>
          <h3 className={`mu-row marked${pointed === 'start' ? ' on' : ''}`} data-kind="start">
            <b />
            <span>{kindWords('start', role).name}</span>
            <Numbers tokens={only.tokens} used={used} />
          </h3>
          <p className="mu-why">{onlyTotalWords(makeup.agent, last)}</p>
        </>
      ) : (
        start.length > 0 && (
          <>
            <Heading name="开工前就占着的" tokens={total(start)} used={used} />
            {start.map(row)}
          </>
        )
      )}
      {grown.length > 0 && <Heading name="干活时积累的" tokens={total(grown)} used={used} />}
      {grown.map(row)}
      <p className="mu-note">{makeupNote(makeup)}</p>
    </div>
  );
}

function Numbers({ tokens, used }: { tokens: number; used: number }) {
  return (
    <>
      <span className="num">{tokenWords(tokens)}</span>
      <span className="num share">{shareWords(tokens, used)}</span>
    </>
  );
}

function Heading({ name, tokens, used }: { name: string; tokens: number; used: number }) {
  return (
    <h3 className="mu-row">
      <span>{name}</span>
      <Numbers tokens={tokens} used={used} />
    </h3>
  );
}

function KindRow({
  kind,
  tokens,
  used,
  role,
  makeup,
  on,
  open,
}: Slice & { used: number; role: SessionRole; makeup: Makeup; on: boolean; open: OpenRows }) {
  const files = kind === 'project' ? projectParts(makeup, role) : [];
  const groups = kind === 'tools' ? toolGroups(makeup) : [];
  const later = kind === 'tools' ? laterTools(makeup) : { tools: [], totals: [] };
  const unfolds = files.length > 1 || groups.length > 1 || !!groups[0]?.lines.length || later.tools.length + later.totals.length > 0;
  const { name, hint } = kindWords(kind, role, files.length > 1);
  const inside = (
    <>
      <b />
      <span>
        {name}
        {hint && <em>{hint}</em>}
      </span>
      <Numbers tokens={tokens} used={used} />
    </>
  );
  const className = `mu-row${on ? ' on' : ''}`;
  if (!unfolds)
    return (
      <div className={className} data-kind={kind}>
        {inside}
      </div>
    );
  const opened = open.has(kind);
  return (
    <>
      <button
        type="button"
        className={className}
        data-kind={kind}
        aria-expanded={opened}
        onClick={() => open.toggle(kind)}
      >
        {inside}
        <Chevron />
      </button>
      {opened && (
        <div className="mu-more">
          {kind === 'project' && <Names id="files" items={files} open={open} />}
          {groups.map((group) => (
            <div key={group.title} className="mu-group">
              <h4>
                {group.title}
                <span className="num">{tokenWords(group.tokens)}</span>
              </h4>
              <Names id={`tools:${group.title}`} items={group.lines} open={open} />
            </div>
          ))}
          {later.tools.length + later.totals.length > 0 && (
            <div className="mu-group later">
              <h4>用到才加载的</h4>
              <p>现在不占。第一次用到时，会多占下面这些。</p>
              <Names id="later" items={later.tools} open={open} plus />
              <Names id="later-totals" items={later.totals} open={open} plus />
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** Words are in the text's face, what the machine calls something in its own. */
const face = (text: string) => (/[一-鿿]/.test(text) ? undefined : 'mono');

function Names({ id, items, open, plus }: { id: string; items: readonly NamedTokens[]; open: OpenRows; plus?: boolean }) {
  if (items.length === 0) return null;
  const { shown, more } = open.has(id) ? { shown: items } : longList(items);
  return (
    <>
      <ul>
        {shown.map(({ name, note, tokens }, i) => (
          <li key={i}>
            <span>
              <span className={face(name)}>{name}</span>
              {note && ` ${note}`}
            </span>
            <span className="num">
              {plus && '+'}
              {tokenWords(tokens)}
            </span>
          </li>
        ))}
      </ul>
      {more && (
        <button type="button" className="rest" onClick={() => open.toggle(id)}>
          {more}
        </button>
      )}
    </>
  );
}

function Waiting({ agent, role }: { agent: AgentId; role: SessionRole }) {
  const { start, grown } = expectedKinds(agent);
  const row = (kind: SliceKind) => (
    <div key={kind} className="mu-row">
      <b className="wait" />
      <span>{kindWords(kind, role).name}</span>
      <span className="wait" />
    </div>
  );
  const heading = (name: string) => (
    <h3 className="mu-row">
      <span>{name}</span>
      <span className="wait" />
    </h3>
  );
  return (
    <div className="mu-list" role="status" aria-label="正在读明细">
      {start.length > 1 && heading('开工前就占着的')}
      {start.map(row)}
      {heading('干活时积累的')}
      {grown.map(row)}
    </div>
  );
}

// ---- what the tools returned ----

function Returned({ makeup, open }: { makeup: Makeup; open: OpenRows }) {
  const rows = returnedRows(makeup.tools);
  if (rows.length === 0) return null;
  const most = Math.max(...rows.map(({ tokens }) => tokens));
  return (
    <section className="mu-calls" aria-label="哪些工具返回得多">
      <h3>哪些工具返回得多</h3>
      {rows.map((row) => (
        <ToolRow key={row.id} row={row} most={most} used={makeup.usedTokens} open={open} />
      ))}
    </section>
  );
}

function ToolRow({ row, most, used, open }: { row: ReturnedRow; most: number; used: number; open: OpenRows }) {
  const { id, name, by, calls, tokens, largest, rest } = row;
  const opened = open.has(id);
  return (
    <>
      <button type="button" className="mu-row" aria-expanded={opened} onClick={() => open.toggle(id)}>
        <span>
          <span className={face(name)}>{name}</span>
          {by && <em>{by}</em>}
        </span>
        <span className="times">{calls} 次</span>
        <span className="bar">
          <i style={{ width: `${(100 * tokens) / most}%` }} />
        </span>
        <Numbers tokens={tokens} used={used} />
        <Chevron />
      </button>
      {opened && (
        <div className="mu-more">
          {largest && (
            <>
              <h4>{largest.title}</h4>
              <ul>
                {largest.calls.map(({ text, tokens }, i) => (
                  <li key={i}>
                    <span className={`cmd ${face(text) ?? ''}`}>{text}</span>
                    <span className="num">{tokenWords(tokens)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {rest && (
            <ul>
              {rest.map(({ name, note, calls, tokens }, i) => (
                <li key={i}>
                  <span>
                    <span className="mono">{name}</span>
                    {note && ` ${note}`}
                  </span>
                  <span className="num">{calls} 次</span>
                  <span className="num wide">{tokenWords(tokens)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}
