import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useCoordinatorId } from './coordinator-id.ts';
import { ArrowRightLeft, Grid3x3, Info, Palette, Pin, PinOff, X } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { pastSessionTarget } from '../../lib/coordinator-talk.ts';
import type { WorkerDisplayInput } from '../../lib/api/types.ts';
import { providerLabel } from '../../lib/claude-provider.ts';
import { commandFailure } from '../../lib/coordinator-error.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { canSwitchWorker, workerContextCard, workerModelName, workerSessionOption } from '../../lib/coordinator-work.ts';
import { agentLabel } from '../../lib/labels.ts';
import { ClaudeAuthObservation } from '../session/ClaudeAuthObservation.tsx';
import { workerTimes } from '../../lib/session-facts.ts';
import { workerWorktreeWords } from '../../lib/worktree.ts';
import { useNow } from '../workbench/use-now.ts';
import { SessionDetail, type SessionDetailControl } from './SessionDetail.tsx';
import { SessionFacts, TimingNote } from './SessionFacts.tsx';
import { ModelFace } from './Models.tsx';
import { Ic } from './parts.tsx';
import { HoverPanel, HoverTip } from './HoverTip.tsx';

export type WorkerDisplayAction = (name: string, input: WorkerDisplayInput) => Promise<void>;

const COLORS = [
  [null, '默认'],
  ['blue', '蓝'],
  ['teal', '青'],
  ['green', '绿'],
  ['violet', '紫'],
  ['magenta', '品红'],
] as const;

function useDisplay(worker: WorkerView, onDisplay?: WorkerDisplayAction) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const change = async (input: WorkerDisplayInput) => {
    if (!onDisplay || pending) return;
    setPending(true);
    setError('');
    try {
      await onDisplay(worker.name, input);
      return true;
    } catch (error) {
      setError(commandFailure('display', error));
    } finally {
      setPending(false);
    }
  };
  return { disabled: !onDisplay || pending, error, change };
}

export function RowPin({ worker, onDisplay }: { worker: WorkerView; onDisplay: WorkerDisplayAction }) {
  const { disabled, error, change } = useDisplay(worker, onDisplay);
  const label = worker.pinnedAt ? '取消置顶' : '置顶';
  return (
    <>
      <HoverTip tip={label}>
        <button
          type="button"
          className="pin-btn"
          disabled={disabled}
          aria-label={label}
          onClick={() => change({ pinned: !worker.pinnedAt })}
        >
          {worker.pinnedAt ? <PinOff /> : <Pin />}
        </button>
      </HoverTip>
      {error && (
        <p className="wd-err" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

function PanelHeader({ title, detail }: { title: string; detail?: string }) {
  return (
    <div className="wc-subhead">
      {title}
      {detail && <span>{detail}</span>}
      <PopoverPrimitive.Close className="wc-close" aria-label="收起">
        <X size={14} />
      </PopoverPrimitive.Close>
    </div>
  );
}

function ColorPicker({
  worker,
  display,
  open,
  onOpenChange,
  confirming,
}: {
  worker: WorkerView;
  display: ReturnType<typeof useDisplay>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  confirming: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const checked = useRef<HTMLButtonElement>(null);
  const selected = COLORS.find(([key]) => key === worker.color) ?? COLORS[0];
  const { disabled, change, error } = display;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="wc-icon"
          ref={trigger}
          disabled={confirming || (disabled && !open)}
          aria-label={`更改名字颜色，当前${selected[1]}`}
        >
          <Palette size={16} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        container={trigger.current?.closest<HTMLElement>('.crd')}
        align="end"
        collisionPadding={8}
        className="tip wc-pop wc-palette"
        aria-label="名字的颜色"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          checked.current?.focus({ preventScroll: true });
        }}
      >
        <PanelHeader title="名字的颜色" detail={selected[1]} />
        <div className="wc-sw" role="radiogroup" aria-label="名字的颜色">
          {COLORS.map(([key, label], index) => (
            <button
              key={label}
              type="button"
              role="radio"
              ref={key === selected[0] ? checked : undefined}
              aria-checked={key === selected[0]}
              tabIndex={key === selected[0] ? 0 : -1}
              aria-label={label}
              data-wc={key}
              aria-disabled={disabled}
              onKeyDown={(event) => {
                const delta =
                  event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                    ? -1
                    : event.key === 'ArrowRight' || event.key === 'ArrowDown'
                      ? 1
                      : 0;
                if (!delta) return;
                event.preventDefault();
                const buttons = event.currentTarget.parentElement!.querySelectorAll('button');
                buttons[(index + delta + buttons.length) % buttons.length]?.focus();
              }}
              onClick={async () => {
                if (disabled) return;
                if (key === selected[0] || (await change({ color: key }))) onOpenChange(false);
              }}
            />
          ))}
        </div>
        <p>Workers、Thread 和 Artifacts 中的名字会同步变色，所有人都看得到。</p>
        {error && (
          <p className="wd-err" role="alert">
            {error}
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}

type ContextCard = ReturnType<typeof workerContextCard>;

function ContextRules({ card }: { card: ContextCard }) {
  return (
    <>
      <PanelHeader title="什么时候换会话" />
      <TimingNote />
      <p>
        {card.limit && <b>按用量　</b>}
        {card.rule}
      </p>
      {card.cache && (
        <p>
          <b>缓存过期　</b>
          {card.cache}
        </p>
      )}
      {card.limit && <p>新会话会收到此前的工作简报。</p>}
    </>
  );
}

/** What its session runs on and how full it is: on the card of its name, and beside its icon (WorkRails.tsx). */
export function WorkerContext({
  worker,
  ended,
  endedAt,
  viewing,
  hints = true,
  onSwitch,
  children,
}: Pick<Props, 'worker' | 'ended' | 'endedAt' | 'viewing' | 'onSwitch'> & { hints?: boolean; children?: ReactNode }) {
  const now = useNow(1000);
  const card = workerContextCard(worker, new Date(now), ended);
  const last = ended || worker.status === 'archived';
  const past = pastSessionTarget(worker, viewing) !== null;
  return (
    <section className="wc-context" aria-label={last ? '最后一条会话' : '当前会话'}>
      <div className="wc-usage">
        <div className="wc-key">
          {last
            ? '最后一条会话'
            : past && worker.currentSession
              ? `当前会话 · 第 ${worker.currentSession.n} 条`
              : '当前会话'}
          <HoverPanel
            label="什么时候换会话"
            className="wc-pop"
            hoverable={hints}
            panel={<ContextRules card={card} />}
          >
            <button className="wc-icon wc-info" type="button" aria-label="查看换会话规则">
              <Info size={15} />
            </button>
          </HoverPanel>
        </div>
        {children}
        {!card.blocked && onSwitch && (canSwitchWorker(worker) || (worker.fullContext && !!card.request)) && (
          <SwitchSession name={worker.name} onSwitch={onSwitch} request={card.request} />
        )}
      </div>
      <SessionFacts
        model={
          <ModelFace
            choice={{ agent: worker.agent, model: workerModelName(worker), effort: worker.observedEffort }}
            entries={undefined}
            noEffort="Effort 未知"
          />
        }
        usage={worker.contextUsage}
        times={workerTimes(worker, now, endedAt)}
        meter={card}
        blocked={card.blocked}
      />
      {card.notice && (
        <p className="wc-notice" role="status">
          {card.notice}
        </p>
      )}
    </section>
  );
}

/** Rows of a `wc-dl`: the Agent it runs, and where. */
export function WorkerSetup({ worker }: { worker: WorkerView }) {
  return (
    <>
      <dt>Agent</dt>
      <dd>
        {agentLabel(worker.agent)}
        {worker.agent === 'claude' && (
          <>
            {' '}
            · <span>{providerLabel(worker.provider)}</span>
            <ClaudeAuthObservation authSource={worker.authSource} authMismatch={worker.authMismatch} />
          </>
        )}
        {worker.model && <code className="wc-model">{worker.model}</code>}
      </dd>
      <dt>目录</dt>
      <dd>
        <code>{worker.cwd}</code>
        {worker.worktree && (
          <>
            <span className="wc-tag">worktree</span>
            <span className="wc-worktree">
              {workerWorktreeWords(worker.worktree, worker.status === 'archived')}
            </span>
          </>
        )}
      </dd>
    </>
  );
}

interface Props {
  worker: WorkerView;
  ended: boolean;
  endedAt: string | null;
  viewing?: string;
  onSession?: (n: number) => void;
  onSwitch?: (name: string) => Promise<void>;
  onArchive?: (name: string) => Promise<void>;
  onDisplay?: WorkerDisplayAction;
  /** 「会话详情」 over the card. */
  detail: SessionDetailControl;
  close: () => void;
}

export function WorkerCard({
  worker,
  ended,
  endedAt,
  viewing,
  onSession,
  onSwitch,
  onDisplay,
  onArchive,
  detail,
  close,
}: Props) {
  const coordinatorId = useCoordinatorId();
  const detailButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const archiveButton = useRef<HTMLButtonElement>(null);
  const [colorsOpen, setColorsOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState('');
  const confirming = confirm && worker.status === 'active' && !!onArchive;
  const cancel = () => {
    setConfirm(false);
    setFailure('');
    requestAnimationFrame(() => archiveButton.current?.focus());
  };
  const archive = async () => {
    if (!onArchive || !confirming || pending) return;
    setPending(true);
    setFailure('');
    try {
      await onArchive(worker.name);
      close();
    } catch (error) {
      setFailure(commandFailure('archive', error));
    } finally {
      setPending(false);
    }
  };
  useEffect(() => {
    const trigger = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    // During a save the pressed control may be disabled, leaving focus on the document.
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // Let the nested Radix popover consume the first Escape, before the mobile sheet.
      if (panel.current?.querySelector('[aria-haspopup="dialog"][aria-expanded="true"]')) return;
      event.preventDefault();
      event.stopPropagation();
      if (pending) return;
      if (confirming) cancel();
      else close();
    };
    window.addEventListener('keydown', dismiss, true);
    return () => window.removeEventListener('keydown', dismiss, true);
  }, [close, confirming, pending]);
  const display = useDisplay(worker, onDisplay);
  const { disabled, error, change } = display;
  const { blocked } = workerContextCard(worker, new Date(), ended);
  const archived = worker.status === 'archived';
  const last = ended || archived;
  const current = worker.currentSession?.id ?? null;
  const inUse = current ?? worker.sessions.at(-1)?.id;
  const held = worker.sessions.find((s) => s.id === (viewing ?? current)) ?? worker.sessions.at(-1);
  const pinLabel = worker.pinnedAt ? '取消置顶' : '置顶';
  return (
    <>
      <button type="button" className="menu-back" aria-label="关闭 Worker 信息" disabled={pending} onClick={close} />
      <div ref={panel} tabIndex={-1} className="menu wk-card" role="dialog" aria-label="Worker 信息">
        <div className="wc-top">
          <div className="wc-id">
            <span className="wc-name" data-wc={worker.color}>
              {worker.name}
            </span>
            <span className="wc-role">{worker.role}</span>
          </div>
          {!ended && !archived && onArchive && (
            <HoverTip tip="归档 Worker" named>
              <button
                ref={archiveButton}
                type="button"
                className="wc-icon wc-archive"
                disabled={confirming}
                aria-label="归档 Worker"
                onClick={() => setConfirm(true)}
              >
                <Ic name="archive" />
              </button>
            </HoverTip>
          )}
          <ColorPicker
            worker={worker}
            display={display}
            open={colorsOpen}
            onOpenChange={setColorsOpen}
            confirming={confirming}
          />
          {worker.status === 'archived' ? (
            <span className="wc-arch">已归档</span>
          ) : (
            <HoverTip tip={pinLabel} named>
              <button
                type="button"
                className="wc-icon wc-pin"
                disabled={disabled || confirming}
                aria-label={pinLabel}
                aria-pressed={!!worker.pinnedAt}
                onClick={() => change({ pinned: !worker.pinnedAt })}
              >
                <Pin size={16} />
              </button>
            </HoverTip>
          )}
        </div>
        {confirming && (
          <section className="wc-sec confirm" aria-label="归档确认">
            <h3 className="ct">归档这个 Worker？</h3>
            <p className="cb">当前会话会停止，未送达的消息会取消。会话记录保留，之后可以重新启用。</p>
            <p className="cb">归档后会立即通知 Coordinator 处理。</p>
            {failure && (
              <p className="wd-err" role="alert">
                {failure}
              </p>
            )}
            <div className="cf">
              <button type="button" autoFocus className="no" disabled={pending} onClick={cancel}>
                取消
              </button>
              <button type="button" className="yes" disabled={pending} onClick={archive}>
                {pending ? '归档中…' : '确认归档'}
              </button>
            </div>
          </section>
        )}
        {error && !colorsOpen && !confirming && (
          <p className="wd-err" role="alert">
            {error}
          </p>
        )}
        {!confirming && (
          <WorkerContext {...{ worker, ended, endedAt, viewing, onSwitch }} hints={!colorsOpen}>
            {coordinatorId && inUse && (
              <button
                ref={detailButton}
                type="button"
                className="wc-switch wc-detail"
                aria-haspopup="dialog"
                aria-expanded={detail.open}
                onClick={detail.show}
              >
                <Grid3x3 size={14} />
                会话详情
              </button>
            )}
          </WorkerContext>
        )}
        <section aria-label="Worker 配置" hidden={confirming}>
          <dl className="wc-dl">
            <dt>查看会话</dt>
            <dd className="wc-session">
              {onSession && worker.sessions.length > 1 ? (
                <select
                  aria-label="Worker 会话"
                  value={held?.n}
                  onChange={(event) => {
                    onSession(Number(event.target.value));
                    close();
                  }}
                >
                  {worker.sessions.map((s) => (
                    <option key={s.id} value={s.n}>
                      {workerSessionOption(s, current)}
                    </option>
                  ))}
                </select>
              ) : held ? (
                <span>
                  {held.n}
                  {held.id === current && <span className="wc-current">（当前）</span>}
                </span>
              ) : (
                '—'
              )}
            </dd>
            <WorkerSetup worker={worker} />
          </dl>
        </section>
      </div>
      {coordinatorId && inUse && detail.open && (
        <SessionDetail
          coordinatorId={coordinatorId}
          sessionId={inUse}
          role="worker"
          name={worker.name}
          last={last}
          runs={{ agent: worker.agent, model: worker.model, effort: worker.observedEffort }}
          usage={worker.contextUsage}
          limit={blocked ? null : (worker.contextSwitch?.tokens ?? null)}
          close={detail.close}
          opener={detailButton.current}
        />
      )}
    </>
  );
}

function SwitchSession({
  name,
  onSwitch,
  request,
}: {
  name: string;
  onSwitch: (name: string) => Promise<void>;
  request: string;
}) {
  const [state, setState] = useState<{ pending: boolean; failure: string | null }>({ pending: false, failure: null });
  return (
    <>
      <HoverTip tip={request ? null : '下一条消息会带着简报进入新会话。如果它正在工作，会先等这一轮结束。'}>
        <button
          type="button"
          className="wc-switch"
          disabled={state.pending || !!request}
          onClick={() => {
            setState({ pending: true, failure: null });
            onSwitch(name).then(
              () => setState({ pending: false, failure: null }),
              (error: unknown) => setState({ pending: false, failure: commandFailure('switch', error) }),
            );
          }}
        >
          <ArrowRightLeft size={14} />
          换一条会话
        </button>
      </HoverTip>
      {request ? (
        <p className="wc-request" role="status">
          {request}
        </p>
      ) : state.failure ? (
        <span className="wd-err" role="alert">
          {state.failure}
        </span>
      ) : null}
    </>
  );
}
