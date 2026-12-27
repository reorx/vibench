import { useEffect, useRef, useState } from 'react';
import { useStreamState } from '@/app/queries.ts';
import { api, sync } from '@/app/runtime.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import type { CoordinatorToolConfirmation, CoordinatorToolDecisionInput } from '@/lib/api/types.ts';
import { broadcastChanges, broadcastTiming, broadcastTitle, confirmationClock } from '@/lib/coordinator-broadcast.ts';
import { answerLost, errorWords } from '@/lib/coordinator-error.ts';

export function BroadcastConfirmations({ id, requests }: { id: string; requests: CoordinatorToolConfirmation[] }) {
  const connected = useStreamState() === 'open';
  const [fresh, setFresh] = useState(false);
  const [picked, pick] = useState('');
  const sorted = [...requests].sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline));
  const active = sorted.find((r) => r.key === picked) ?? sorted[0];
  // An overview from before the page was reopened or the stream dropped cannot enable a decision.
  useEffect(() => {
    let current = true;
    setFresh(false);
    if (connected)
      void sync.coordinators.refresh(id).then(
        () => {
          if (current) setFresh(true);
        },
        () => {},
      );
    return () => {
      current = false;
    };
  }, [id, connected]);
  return (
    <section className="bm-review" aria-label="广播模型">
      {sorted.length > 1 && (
        <div className="bm-requests">
          {sorted.map((r) => (
            <button key={r.key} type="button" aria-pressed={r === active} onClick={() => pick(r.key)}>
              {r.instruction}
            </button>
          ))}
        </div>
      )}
      {sorted.map((r) => (
        <Request key={r.key} id={id} request={r} active={active === r} online={connected && fresh} />
      ))}
    </section>
  );
}

function Request({
  id,
  request,
  active,
  online,
}: {
  id: string;
  request: CoordinatorToolConfirmation;
  active: boolean;
  online: boolean;
}) {
  const { key, preview, phase } = request;
  const now = useNow(500);
  const [clock, setClock] = useState(() => confirmationClock(request, Date.now()));
  if (clock.serverTime !== request.serverTime) setClock(confirmationClock(request, Date.now(), clock.until));
  const seconds = Math.max(0, Math.ceil((clock.until - now) / 1000));
  const [sent, setSent] = useState(false);
  const [failure, setFailure] = useState('');
  const locked = useRef(false);
  const checking = phase === 'checking' || sent;
  const enabled = online && !checking && seconds > 0;
  const expired = seconds === 0;
  useEffect(() => {
    if (expired && online) void sync.coordinators.refresh(id).catch(() => {});
  }, [expired, online, id]);
  const decide = async (decision: CoordinatorToolDecisionInput['decision']) => {
    if (!enabled || locked.current || Date.now() >= clock.until) return;
    locked.current = true;
    setSent(true);
    setFailure('');
    try {
      await api.decideCoordinatorTool(id, key, { decision });
    } catch (error) {
      setFailure(answerLost(error) ? '还不确定是否已送达，请先查看对话' : errorWords(error));
    } finally {
      // Even an acknowledged approval may still be refused on recheck. Only the Thread carries the outcome.
      await sync.coordinators.refresh(id).catch(() => {});
    }
  };
  if (!active) return null;
  const state = !online
    ? '正在重新连接，广播结果待核实'
    : failure || (checking ? '正在核对…' : expired ? '正在核实广播结果…' : '等你确认');
  return (
    <>
      <div className="bm-status">
        <strong role="status">{state}</strong>
        {enabled && <span>剩余 {seconds} 秒</span>}
      </div>
      <div className="bm-body">
        <strong>{broadcastTitle(preview)}</strong>
        <p className="bm-text">{request.text}</p>
        <p>包括这里，全部换会话。整份全局配置的副本会替换各处设置。已有 Worker 和配置文件不变。</p>
        <ul>
          {preview.summary.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
        <details>
          <summary>查看 {preview.targets.length} 处差异</summary>
          {preview.targets.map((target) => (
            <div className="bm-target" key={target.id}>
              <b>
                {target.title}
                {target.id === id && '（发起处）'}
              </b>
              {broadcastChanges(target).map((line, i) => (
                <p key={i}>{line}</p>
              ))}
              <p>{broadcastTiming[target.switched]}</p>
            </div>
          ))}
        </details>
      </div>
      {enabled && (
        <div className="bm-actions">
          <button type="button" onClick={() => void decide('reject')}>
            取消
          </button>
          <button
            type="button"
            className="bm-primary"
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
            onClick={() => void decide('approve')}
          >
            {preview.mode === 'restore' ? '确认恢复' : '确认广播'}
          </button>
        </div>
      )}
    </>
  );
}
