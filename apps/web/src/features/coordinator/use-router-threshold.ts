import { useEffect, useState } from 'react';
import { sync } from '../../app/runtime.ts';
import { ApiError } from '../../lib/api/client.ts';
import type { CoordinatorRouterThresholdInput } from '../../lib/api/types.ts';
import { answerLost, errorWords } from '../../lib/coordinator-error.ts';
import { type CoordinatorSession, thresholdWords } from '../../lib/session-facts.ts';

type Write = {
  input: CoordinatorRouterThresholdInput;
  phase: 'saving' | 'confirming' | 'saved' | 'read' | 'failed';
  error?: string;
};

/** Owned by the work page so closing the menu cannot lose an in-flight save. */
export function useRouterThreshold(id: string, session: CoordinatorSession | null, connected: boolean) {
  const [write, setWrite] = useState<Write>();
  const [readFailed, setReadFailed] = useState(false);
  const current = write && write.input.sessionId === session?.id ? write : undefined;
  const confirming = current?.phase === 'confirming';

  useEffect(() => {
    if (!current || !confirming || !connected) return;
    let active = true;
    sync.coordinators.confirmOverview(id).then(
      () => {
        if (active) setWrite({ ...current, phase: 'read' });
      },
      () => {
        if (active) setReadFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [id, connected, current, confirming]);

  const pending = current?.phase === 'saving' || confirming;
  function save(input: CoordinatorRouterThresholdInput) {
    if (pending || input.sessionId !== session?.id) return;
    setWrite({ input, phase: 'saving' });
    setReadFailed(false);
    function finish(phase: Write['phase'], error?: string) {
      setWrite((held) => (held?.input === input ? { input, phase, error } : held));
    }
    sync.coordinators.setRouterThreshold(id, input).then(
      () => finish('saved'),
      (error: unknown) => {
        if (error instanceof ApiError && error.code === 'router_threshold_changed')
          finish('confirming', '会话、窗口或阈值已变化，本次修改未保存');
        else if (answerLost(error)) finish('confirming');
        else finish('failed', errorWords(error));
      },
    );
  }
  const retryRead =
    confirming && readFailed && connected
      ? () => {
          setReadFailed(false);
          setWrite({ ...current });
        }
      : undefined;
  const target = pending ? current.input.tokens : undefined;
  const notice = current && session ? receipt(current, session) : null;
  const failed = !!current?.error && !pending;
  return { save, pending, target, notice, failed, retryRead };
}

export type RouterThreshold = ReturnType<typeof useRouterThreshold>;

function receipt({ phase, input, error }: Write, { contextSwitch }: CoordinatorSession) {
  const value = thresholdWords(contextSwitch.tokens);
  switch (phase) {
    case 'saving':
      return input.tokens === null ? '正在恢复默认…' : `正在保存 ${thresholdWords(input.tokens)}…`;
    case 'confirming':
      return error ? '设置已变化，正在读取最新值…' : '正在确认是否保存…';
    case 'failed':
      return `保存失败，${error}。当前生效的是 ${value}。`;
    case 'read':
      return `${error ?? '未收到保存回执，已重新读取'}。当前生效的是 ${value}。`;
    case 'saved':
      if (contextSwitch.overrideTokens !== input.tokens) return `阈值已更新，当前生效的是 ${value}。`;
      return input.tokens === null ? `已恢复默认 ${value}` : `已保存 ${value}，仅本条会话生效`;
  }
}
