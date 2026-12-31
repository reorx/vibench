import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { useCoordinatorId } from './coordinator-id.ts';
import { openCoordinatorWindow } from './window.ts';
import { paths } from '../../app/paths.ts';
import { useUnsavedEdit } from '../../app/use-unsaved-edit.ts';
import type { AgentEntry } from '../../lib/api/types.ts';
import { copyText } from '../../lib/copy-text.ts';
import { commandFailure } from '../../lib/coordinator-error.ts';
import { quotaAlertsAct, quotaAlertsState } from '../../lib/coordinator-quota.ts';
import {
  checkTitle,
  endConfirm,
  type HeldSwitch,
  heldSwitch,
  heldSwitchWords,
  type RouterSwitchAnswer,
  switchedWords,
} from '../../lib/coordinator-lifecycle.ts';
import {
  type CoordinatorSession,
  contextMeter,
  thresholdWords,
  sessionEffort,
  sessionTimes,
} from '../../lib/session-facts.ts';
import { homePath, sameModel } from '../../lib/start-preference.ts';
import { useDeviceDirectory } from '../session/AgentSelector.tsx';
import { useNow } from '../workbench/use-now.ts';
import type { CoordinatorActions, CoordinatorWork } from './CoordinatorWorkPage.tsx';
import { CoordinatorModelPicker, ModelFace } from './Models.tsx';
import type { HoldsWords } from './OwnGuidelines.tsx';
import { useDebug } from './DebugCalls.tsx';
import { HoverTip } from './HoverTip.tsx';
import { useTitleMute } from './NoticeMute.tsx';
import { SessionDetail, useSessionDetail } from './SessionDetail.tsx';
import { SessionFacts, TimingNote } from './SessionFacts.tsx';
import { SwitchThreshold } from './SwitchThreshold.tsx';
import type { MobileWork } from './use-mobile-work.ts';
import { Line, useNote } from './preference.tsx';
import { PreferenceSection } from './PreferenceSection.tsx';
import './title-menu.css';

// The configuration remains visible after End. Reopen enables changes again.
interface Props
  extends Pick<
    CoordinatorActions,
    | 'onRename'
    | 'onEnd'
    | 'onReopen'
    | 'onReloadPreference'
    | 'onQuotaAlerts'
    | 'onNoticeMute'
    | 'onGuidelines'
    | 'onSwitchRouterModel'
    | 'onSwitchRouter'
    | 'routerPending'
    | 'threshold'
  > {
  work: CoordinatorWork;
  mobile?: MobileWork;
  /** The Router is on a turn or has words queued: End stops them too. */
  routerBusy: boolean;
  onFeedback: () => void;
  onClose: () => void;
  /** Opens 「搜索消息」 in place of the menu (the phone's way to it). */
  onSearch?: () => void;
}

function CopyId({ id }: { id: string }) {
  const [result, setResult] = useState<'copied' | 'manual' | null>(null);
  useEffect(() => {
    if (result !== 'copied') return;
    const timer = setTimeout(() => setResult(null), 1800);
    return () => clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await copyText(id);
      setResult('copied');
    } catch {
      setResult('manual');
    }
  }
  return (
    <>
      <HoverTip tip={id}>
        <button className="copy-id" type="button" aria-label="复制 Coordinator ID" onClick={copy}>
          {result === 'copied' ? <Check size={13} /> : <Copy size={13} />}
          <span aria-live="polite">{result === 'copied' ? '已复制' : '复制 ID'}</span>
        </button>
      </HoverTip>
      {result === 'manual' && (
        <label className="manual-id">
          请手动复制 ID
          <input readOnly autoFocus value={id} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
    </>
  );
}

function OpenWindow({ id }: { id: string }) {
  const navigate = useNavigate();
  const [blocked, setBlocked] = useState(false);
  function open() {
    if (openCoordinatorWindow(paths.coordinator(id))) void navigate(paths.coordinators(), { replace: true });
    else setBlocked(true);
  }
  return (
    <>
      <button type="button" className="pf-link" onClick={open}>
        在新窗口打开
      </button>
      {blocked && <span role="alert">请允许此网站弹出窗口后重试</span>}
    </>
  );
}

export function TitleMenu({
  work,
  mobile,
  routerBusy,
  onFeedback,
  onClose,
  onSearch,
  onRename,
  onEnd,
  onReopen,
  onReloadPreference,
  onQuotaAlerts,
  onNoticeMute,
  onGuidelines,
  onSwitchRouterModel,
  onSwitchRouter,
  routerPending,
  threshold,
}: Props) {
  const [mode, setMode] = useState<'menu' | 'rename' | 'end'>('menu');
  const { meta, where, life, router } = work;
  const ended = life.state === 'ended';
  const directory = useDeviceDirectory(meta?.deviceId);
  const entries = directory.data;
  // Only on the Coordinator's own page: the demo stories draw the menu without a route.
  const coordinatorId = useCoordinatorId();
  const debug = useDebug();
  // The menu stays after it: the words of the switch and the settings below say how it stands.
  const alerts = meta && onQuotaAlerts ? quotaAlertsState(meta) : null;
  const switching = useMutation({
    mutationFn: async (on: boolean) => onQuotaAlerts?.(on),
    networkMode: 'always',
    retry: false,
  });
  const mute = useTitleMute(work.noticeMute, onNoticeMute);
  // A click beside the menu does not lose a guideline that is being written.
  const holds = useRef<HoldsWords>(null);
  const leave = () => {
    if (!holds.current?.()) onClose();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.defaultPrevented) leave();
  };
  const act = (run?: () => void) => () => {
    onClose();
    run?.();
  };
  return (
    <>
      <button type="button" className="menu-back" aria-label="关掉菜单" onClick={leave} />
      {mode === 'rename' && onRename ? (
        <Rename title={work.title} onSave={(text) => act(() => onRename(text))()} onCancel={onClose} />
      ) : mode === 'end' && onEnd ? (
        <div className="menu at-title confirm" role="dialog" aria-label="End 这个 Coordinator" onKeyDown={onKeyDown}>
          <div className="ct">End 这个 Coordinator？</div>
          {endConfirm(work.workers, routerBusy).lines.map((line) => (
            <p key={line} className="cb">
              {line}
            </p>
          ))}
          <div className="cf">
            <button type="button" className="no" onClick={onClose}>
              取消
            </button>
            <button type="button" className="yes" autoFocus onClick={act(onEnd)}>
              End
            </button>
          </div>
        </div>
      ) : (
        <div
          className="menu at-title about"
          role="dialog"
          tabIndex={-1}
          aria-label="Coordinator 的菜单"
          onKeyDown={onKeyDown}
        >
          <div className="pf">
            <Line
              acts={
                <>
                  {coordinatorId && <OpenWindow id={coordinatorId} />}
                  {coordinatorId && (
                    <Link className="pf-link" to={paths.coordinatorReport(coordinatorId)} onClick={onClose}>
                      工作报告
                    </Link>
                  )}
                  {debug && coordinatorId && (
                    <Link
                      className="pf-link"
                      to={paths.coordinatorContext(coordinatorId)}
                      target="_blank"
                      rel="noopener"
                      onClick={onClose}
                    >
                      Inspect context ↗
                    </Link>
                  )}
                  {debug && coordinatorId && (
                    <button type="button" className="pf-link" onClick={act(onFeedback)}>
                      反馈问题
                    </button>
                  )}
                  {onSearch && (
                    <button type="button" className="pf-link" onClick={onSearch}>
                      搜索消息
                    </button>
                  )}
                  {!ended && onRename && (
                    <button type="button" className="pf-link" autoFocus onClick={() => setMode('rename')}>
                      改名
                    </button>
                  )}
                  {alerts && (
                    <button
                      type="button"
                      className="pf-link"
                      aria-disabled={switching.isPending}
                      onClick={() => switching.isPending || switching.mutate(alerts === 'off')}
                    >
                      {quotaAlertsAct(alerts === 'on')}
                    </button>
                  )}
                  {mute.link}
                  {!ended && onEnd && (
                    <button type="button" className="pf-link end" onClick={() => setMode('end')}>
                      End
                    </button>
                  )}
                  {ended && onReopen && (
                    <button type="button" className="pf-link" autoFocus onClick={act(onReopen)}>
                      Reopen
                    </button>
                  )}
                </>
              }
            >
              {where.project && `${where.project} · `}
              {where.device} · <code>{homePath(where.cwd, meta?.preference?.files ?? [])}</code>
              {coordinatorId && <CopyId key={coordinatorId} id={coordinatorId} />}
            </Line>
            {mute.line}
            {switching.error && (
              <p className="pf-say red" role="alert">
                {commandFailure('quotaAlerts', switching.error, { name: quotaAlertsAct(!switching.variables) })}
              </p>
            )}
            <Session
              coordinatorId={coordinatorId}
              title={work.title}
              mobile={mobile}
              router={router}
              endedAt={ended ? (life.endedAt ?? router.since) : null}
              api={meta?.defaults.router.provider === 'api'}
              entries={entries}
              busy={routerPending}
              threshold={threshold}
              directory={directory}
              meta={meta}
              onModel={ended ? undefined : onSwitchRouterModel}
              onSwitch={ended ? undefined : onSwitchRouter}
            />
            {meta && (
              <>
                <hr />
                <PreferenceSection
                  meta={meta}
                  switchRequested={router.switchRequested}
                  session={ended ? null : router.session}
                  entries={entries}
                  reload={ended ? undefined : onReloadPreference}
                  saveGuidelines={ended ? undefined : onGuidelines}
                  holds={holds}
                />
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** The session the Coordinator is on as it is now, and 换一条会话: what the server did is written under it, no dialog. */
function Session({
  coordinatorId,
  title,
  mobile,
  router,
  endedAt,
  api,
  entries,
  busy,
  directory,
  meta,
  onModel,
  onSwitch,
  threshold,
}: {
  coordinatorId: string | undefined;
  title: string | null;
  mobile?: MobileWork;
  threshold?: CoordinatorActions['threshold'];
  directory: ReturnType<typeof useDeviceDirectory>;
  meta: CoordinatorWork['meta'];
  onModel?: CoordinatorActions['onSwitchRouterModel'];
  router: CoordinatorWork['router'];
  /** When the Coordinator ended; null while it has not. */
  endedAt: string | null;
  /** It runs on the Claude API, which is paid for by use. */
  api: boolean;
  entries: AgentEntry[] | undefined;
  busy?: boolean;
  onSwitch?: () => Promise<RouterSwitchAnswer>;
}) {
  const { session, switchRequested } = router;
  const configured = meta?.defaults.router;
  const current = configured?.model
    ? { agent: configured.agent, model: configured.model, effort: configured.effort }
    : undefined;
  const about = useNote(
    '当前会话',
    <>
      <p>这是此 Coordinator 的第 {session?.n} 条会话。</p>
      <TimingNote />
      <p>
        实测上下文用量超过 {session && thresholdWords(session.contextSwitch.tokens)} 时，Coordinator
        空闲时收到下一批消息会自动换会话。估算的用量不触发切换。
      </p>
      <p>
        拖动滑块或点数字调整阈值，只对本条会话生效。下一条恢复默认的{' '}
        {session && thresholdWords(session.contextSwitch.defaultTokens)}。可在 coordinator.yaml 的 coordinator 段用 context_limit 设置默认值。1K 是 1,000 token。
        接近窗口上限时，模型可能先压缩上下文。
      </p>
      <p>换一条会话，就是开一条新会话接着做，它会收到一份到目前为止的简报。Coordinator 开始忘事、答非所问时用。</p>
      <p>换个模型：选一个新模型，下一批话送进用它的新会话，同样带着简报。重新读取配置文件也不会把它改回去。</p>
    </>,
  );
  // held: a switch that did not happen, said only while that request stands (heldSwitchWords, KI-159).
  const [state, setState] = useState<{
    pending: boolean;
    said: string | null;
    failed: boolean;
    held: HeldSwitch | null;
  }>({ pending: false, said: null, failed: false, held: null });
  const ask = (input?: Parameters<NonNullable<typeof onModel>>[0]) => {
    setState({ pending: true, said: null, failed: false, held: null });
    (input ? onModel!(input) : onSwitch!()).then(
      (answer) => {
        const held = heldSwitch(answer);
        setState({ pending: false, said: held ? null : switchedWords(answer, !!input).text, failed: false, held });
      },
      (error: unknown) => setState({ pending: false, said: commandFailure('switch', error), failed: true, held: null }),
    );
  };
  // The request answered (a later retry opened a session), its words go for good; an error of the request stays.
  const heldWords = heldSwitchWords(state.held, router);
  const said = heldWords ?? state.said;
  const failed = heldWords !== null || state.failed;
  const asked = switchRequested && heldWords === null;
  const ended = endedAt !== null;
  const detail = useSessionDetail(mobile, 'menu');
  const detailButton = useRef<HTMLButtonElement>(null);
  return (
    <section aria-label="当前会话">
      <Line
        acts={
          <>
            {coordinatorId && session && (
              <button ref={detailButton} type="button" className="pf-link" aria-haspopup="dialog" onClick={detail.show}>
                会话详情
              </button>
            )}
            {onModel && (
              <CoordinatorModelPicker
                switching
                directory={directory}
                disabled={!!(state.pending || busy)}
                value={current}
                changed={!!meta?.preference?.overrides.some((o) => o.path === 'router.models')}
                onChoose={(model) => {
                  if (
                    model &&
                    current &&
                    sameModel(model, current) &&
                    (switchRequested ||
                      !session ||
                      (session.choice.model && sameModel(model, { ...session.choice, model: session.choice.model })))
                  )
                    return;
                  ask(model ? { model } : { followFile: true });
                }}
              />
            )}
            {session && onSwitch && !asked && (
              <button type="button" className="pf-link" disabled={state.pending || busy} onClick={() => ask()}>
                换一条会话
              </button>
            )}
          </>
        }
      >
        {!session
          ? ended
            ? '没有开过会话'
            : '还没有会话，说第一句话就会开一条'
          : ended
            ? '最后一条会话'
            : asked
              ? '当前会话，下一批话会送进新的一条'
              : '当前会话'}{' '}
        {session && !ended && about.button}
      </Line>
      {session && !ended && about.note}
      {session && (
        <CoordinatorFacts
          session={session}
          endedAt={endedAt}
          api={api}
          entries={entries}
          threshold={threshold}
          requested={switchRequested || state.pending || !!busy}
        />
      )}
      {said && (
        <p className={failed ? 'pf-say red' : 'pf-say'} role={failed ? 'alert' : 'status'}>
          {said}
        </p>
      )}
      {coordinatorId && session && detail.open && (
        <SessionDetail
          coordinatorId={coordinatorId}
          sessionId={session.id}
          role="router"
          name={title ?? 'Coordinator'}
          last={ended}
          runs={{ ...session.choice, effort: sessionEffort(session) }}
          entries={entries}
          usage={session.contextUsage}
          limit={ended ? null : session.contextSwitch.tokens}
          close={detail.close}
          opener={detailButton.current}
        />
      )}
    </section>
  );
}

function CoordinatorFacts({
  session,
  threshold,
  requested,
  endedAt,
  api,
  entries,
}: {
  session: CoordinatorSession;
  threshold?: CoordinatorActions['threshold'];
  requested: boolean;
  endedAt: string | null;
  api: boolean;
  entries: AgentEntry[] | undefined;
}) {
  const { agent, model } = session.choice;
  const now = useNow(1000);
  const meter = contextMeter(
    session.contextUsage,
    endedAt ? null : session.contextSwitch.tokens,
    new Date(now),
    session.contextSwitch.measured,
  );
  return (
    <SessionFacts
      model={
        <>
          <ModelFace
            choice={{ agent, model: model ?? '默认模型', effort: sessionEffort(session) }}
            entries={entries}
            noEffort="effort 未知"
          />
          {api && <small>用 Claude API</small>}
        </>
      }
      usage={session.contextUsage}
      times={sessionTimes(session, now, endedAt)}
      meter={meter}
      blocked={endedAt !== null}
    >
      {threshold && !endedAt && (
        <SwitchThreshold session={session} meter={meter} command={threshold} requested={requested} />
      )}
    </SessionFacts>
  );
}

/** The name as typed goes out as it is; the rule only decides whether it can be saved. */
function Rename({
  title,
  onSave,
  onCancel,
}: {
  title: string | null;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(title ?? '');
  const [touched, setTouched] = useState(false);
  const problem = checkTitle(text);
  useUnsavedEdit('edit', text !== (title ?? ''));
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (problem === null) onSave(text);
  };
  return (
    <form
      className="menu at-title confirm"
      aria-label="改名"
      onSubmit={onSubmit}
      onKeyDown={(event) => event.key === 'Escape' && onCancel()}
    >
      <div className="ct">改名</div>
      <input
        className="rn-in"
        aria-label="名字"
        autoFocus
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setTouched(true);
        }}
      />
      <p className={`cb${touched && problem ? ' red' : ''}`}>
        {touched && problem ? problem : '你起的名字优先，Coordinator 不会再改它'}
      </p>
      <div className="cf">
        <button type="button" className="no" onClick={onCancel}>
          取消
        </button>
        <button type="submit" className="yes" disabled={problem !== null}>
          保存
        </button>
      </div>
    </form>
  );
}
