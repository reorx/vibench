import {
  createContext,
  useContext,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { useCoordinatorId, onScreen } from './coordinator-id.ts';
import { createPortal } from 'react-dom';
import { paths } from '@/app/paths.ts';
import { sync } from '@/app/runtime.ts';
import type { ThreadEntry } from '@/lib/coordinator-thread.ts';
import { ContextReader, useReading } from './ContextReader.tsx';
import { usePanelHover } from './HoverTip.tsx';
import { useMediaQuery } from '@/components/use-media-query.ts';

type Target = { seq: number; anchor: HTMLButtonElement; hover?: ReturnType<typeof usePanelHover>['content'] };
type Tools = {
  target?: Target;
  side: boolean;
  kept: boolean;
  show: (t: Target, side: boolean, kept: boolean) => void;
  close: () => void;
};
const Debug = createContext<Tools | null>(null);
export const useDebug = () => useContext(Debug);
export function DebugCalls({
  children,
  enabled,
  closeRef,
}: {
  children: ReactNode;
  enabled: boolean;
  closeRef: { current: () => void };
}) {
  const id = useCoordinatorId();
  const [item, put] = useState<{ target: Target; side: boolean; kept: boolean; id: string }>();
  const allowed = !!id && enabled;
  const close = () => put(undefined);
  const current = allowed && item?.id === id ? item : undefined;
  useLayoutEffect(() => {
    closeRef.current = close;
    if (!allowed || item?.id !== id) close();
  }, [allowed, id]);
  useEffect(
    () =>
      sync.coordinators.onContextUpdate((x) => {
        if (x === null) close();
      }),
    [],
  );
  const tools: Tools = {
    target: current?.target,
    side: current?.side ?? false,
    kept: current?.kept ?? false,
    show: (target, side, kept) => put({ target, side, kept, id: id! }),
    close,
  };
  return (
    <Debug.Provider value={allowed ? tools : null}>
      {children}
      {current && createPortal(<Panel id={current.id} {...tools} target={current.target} />, document.body)}
    </Debug.Provider>
  );
}
export function ToolName({ entry, label }: { entry: ThreadEntry; label?: string }) {
  const tools = useDebug();
  if (!tools || !(entry.kind === 'router.call' || entry.kind === 'worker.call')) return label ?? null;
  return <Trigger tools={tools} seq={entry.seq} name={entry.content.tool} label={label} />;
}
function Trigger({ seq, tools, name, label }: { seq: number; tools: Tools; name: string; label?: string }) {
  const button = useRef<HTMLButtonElement>(null);
  const hover = usePanelHover();
  const active = tools.target?.seq === seq;
  const allow = !tools.kept && !tools.side;
  useEffect(() => {
    if (!active && hover.open) hover.onOpenChange(false);
  }, [active]);
  useEffect(() => {
    if (hover.open && allow && button.current)
      tools.show({ seq, anchor: button.current, hover: hover.content }, false, false);
    if (!hover.open && active && allow) tools.close();
  }, [hover.open]);
  return (
    <>
      <button
        ref={button}
        className="cx-trigger"
        type="button"
        data-active={active}
        data-inspect-call={seq}
        onPointerEnter={allow ? hover.trigger.onPointerEnter : undefined}
        onPointerLeave={hover.trigger.onPointerLeave}
        onClick={(e) => {
          e.stopPropagation();
          if (active && tools.kept && !tools.side) tools.close();
          else tools.show({ seq, anchor: e.currentTarget, hover: hover.content }, tools.side, true);
        }}
      >
        {name}
      </button>
      {label?.startsWith(name) ? label.slice(name.length) : label}
    </>
  );
}
function Panel({ id, target, show, close, side, kept }: Tools & { id: string; target: Target }) {
  const { seq, anchor } = target;
  const narrow = !useMediaQuery('(min-width:960px)');
  const root = useRef<HTMLDivElement>(null);
  const positions = useRef(new Map<string, number>());
  const [style, place] = useState<CSSProperties>({});
  const { value, pending } = useReading(id, String(seq), (api) => api.call(seq));

  const [candidate, pick] = useState<string>();
  const [neighbors, around] = useState<(HTMLButtonElement | undefined)[]>([]);
  const host = anchor.closest<HTMLElement>('.crd') ?? onScreen('.crd');
  function dismiss() {
    close();
    if (kept) {
      if (anchor.isConnected) anchor.focus({ preventScroll: true });
      else
        host
          ?.querySelector<HTMLElement>('[data-anchor="' + seq + '"] button,[data-holds~="' + seq + '"] button')
          ?.focus({ preventScroll: true });
    }
  }
  useEffect(() => {
    pick(undefined);
  }, [seq]);
  useLayoutEffect(() => {
    const workers = host?.querySelector<HTMLElement>('.col.right');
    const resize = () => {
      const a = anchor.getBoundingClientRect(),
        w = window.innerWidth,
        h = window.innerHeight;
      if (narrow) place({ bottom: 0, left: 0, width: '100%', height: 'min(70dvh,640px)' });
      else if (side && workers) {
        const b = workers.getBoundingClientRect();
        place({ left: b.left, top: b.top, width: b.width, height: b.height });
      } else {
        const below = h - a.bottom,
          above = a.top,
          up = below < Math.min(h * 0.7, 640) && above > below;
        const height = Math.min(640, h * 0.7, Math.max(above, below) - 18),
          width = Math.min(720, w - 24);
        place({
          height,
          width,
          top: up ? a.top - height - 6 : a.bottom + 6,
          left: Math.min(w - width - 12, Math.max(12, a.left)),
        });
      }
    };
    const list = () => {
      const triggers = [...(host?.querySelectorAll<HTMLButtonElement>('[data-inspect-call]') ?? [])].filter(
        (b) => b.getClientRects().length,
      );
      const n = triggers.findIndex((b) => Number(b.dataset.inspectCall) === seq);
      around(n < 0 ? [] : [triggers[n - 1], triggers[n + 1]]);
    };
    list();
    resize();
    const obscure = workers && side && !narrow && !workers.inert;
    if (obscure) workers.inert = true;
    const observer = new ResizeObserver(resize);
    if (workers) observer.observe(workers);
    const changes = new MutationObserver(list);
    if (host) changes.observe(host, { childList: true, subtree: true });
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        dismiss();
      }
    };
    const outside = (e: PointerEvent) => {
      if (!side && !root.current?.contains(e.target as Node) && !(e.target as Element).closest('[data-inspect-call]'))
        close();
    };
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', resize, true);
    return () => {
      if (obscure) workers.inert = false;
      observer.disconnect();
      changes.disconnect();
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', resize, true);
    };
  }, [seq, side, narrow, kept]);
  const move = (b?: HTMLButtonElement) => {
    if (b) {
      b.scrollIntoView({ block: 'nearest' });
      show({ anchor: b, seq: Number(b.dataset.inspectCall) }, side, true);
    }
  };
  return (
    <div
      ref={root}
      className="cx-panel"
      data-side={side && !narrow}
      style={style}
      role="dialog"
      aria-label="工具详情"
      onPointerEnter={target.hover?.onPointerEnter}
      onPointerLeave={kept ? undefined : target.hover?.onPointerLeave}
    >
      <div className="cx-bar">
        <a href={paths.coordinatorContext(id, seq)} rel="noopener" target="_blank">
          在 Inspect context 中定位 ↗
        </a>
        {!side && !narrow && (
          <>
            <button onClick={() => show(target, true, true)}>在右侧查看</button>
            <button data-active={kept} onClick={() => show(target, false, !kept)}>
              {kept ? '取消固定' : '固定'}
            </button>
          </>
        )}
        <button aria-label="关闭工具详情" onClick={dismiss}>
          ×
        </button>
      </div>
      {value ? (
        <ContextReader
          key={seq + ':' + candidate}
          id={id}
          row={candidate ? { ...value, key: candidate } : value}
          onCandidate={pick}
          positions={positions.current}
          footer={
            <>
              {['上个调用', '下个调用'].map((t, i) => (
                <button key={t} disabled={!neighbors[i]} onClick={() => move(neighbors[i])}>
                  {t}
                </button>
              ))}
            </>
          }
        />
      ) : (
        pending
      )}
    </div>
  );
}
