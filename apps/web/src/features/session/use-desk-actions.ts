import { refreshRejectedProject } from '@/lib/issue-edit.ts';
import { cacheNotice, offerCompaction } from '@/lib/compaction.ts';
import { isDeliveryUnknown, isStartDeliveryUnknown } from '@/lib/delivery.ts';
import { useClaudeBlocked } from '@/app/claude-guard.ts';
import { useIsMutating, useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useDevices, useProject } from '@/app/queries.ts';
import { api, queryClient, sync } from '@/app/runtime.ts';
import { deliveryUnknownNotice, type Notice, noticeOf, startNotice } from '@/components/desk-notice.tsx';
import type { Issue, Session, StartResult } from '@/lib/api/types.ts';
import { checkMessage, isBlank, type FormCheck } from '@/lib/forms.ts';
import { mutationKeys } from '@/lib/mutation-keys.ts';
import { ApiError } from '@/lib/api/client.ts';
import { availableActions, isAlive, type IssueActions } from '@/lib/session-state.ts';

/** One thing the desk does, as its button and its shortcut call it. */
interface DeskAction {
  /** Does it, unless it is disabled. */
  run: () => void;
  /** On its way: the button says so. */
  pending: boolean;
  disabled: boolean;
}

export interface DeskActions {
  /** What the session allows, see availableActions. */
  available: IssueActions;
  /** A permission decision or plan revision in this session is still being submitted. */
  answerSubmitting: boolean;
  /** The message being written: sent to the process, or, with the process gone, along with a resume. */
  text: string;
  setText: (text: string) => void;
  /** Whether the text can be sent: it must say something, a resume included (no resume without words, 决定 24). */
  message: FormCheck<'text'>;
  /** The outcome of the last action, printed until the next one starts or the user closes it. */
  notice: Notice | undefined;
  dismissNotice: () => void;
  send: DeskAction;
  compact: DeskAction;
  interrupt: DeskAction;
  /** Starting a draft, or retrying an issue in error from the beginning. */
  notGit: boolean;
  start: DeskAction;
  /** Waiting for the usage limit: Claude Code's continue message now. Disabled while one is on its way. */
  continue: DeskAction;
  cancelAutoContinue: DeskAction;
}

/**
 * What the controls at the bottom of the issue page do: send a message, interrupt, and start or
 * retry. Their answers go into the cache through sync; a failure, or a start the answer says did
 * not happen (startError), is printed as the desk's notice. The text is cleared once it was sent,
 * or once a resume that carried it started. Sending to a session whose process is gone (paused or
 * not) resumes it with the message: there is no resume on its own (决定 24).
 *
 * `session` is the one written to: the issue's main session (`issue.session`), or an older one the
 * Workbench's session pane shows, which is sent to and interrupted the same way. Starting,
 * retrying and continuing after the usage limit are the issue's, through its main session alone
 * (availableActions).
 */
export function useDeskActions(issue: Issue, session: Session | null): DeskActions {
  const project = useProject(issue.projectId).data;
  const claudeBlocked = useClaudeBlocked(issue.projectId, session?.agent ?? issue.run.agent);
  const blocked = claudeBlocked || Boolean(project?.deletedAt);
  const available = availableActions(issue, session);
  // The process is gone (暂停连接 or not): a message is sent by resuming the session with it.
  const resumes = session !== null && !isAlive(session);
  const submissions = useIsMutating({ mutationKey: mutationKeys.sessionAnswer(session?.id), exact: true });
  const answerSubmitting = Boolean(session) && submissions > 0;
  const [text, setText] = useState('');
  const [notice, setNotice] = useState<Notice | 'compact_offer' | undefined>();
  const message = checkMessage(text);

  const devices = useDevices().data;
  const target = project?.deviceId;
  const deviceName = (deviceId: string | undefined) => devices?.find((device) => device.id === deviceId)?.name;

  const failed = (title: string) => (error: unknown) => setNotice(noticeOf(title, error));
  // A resume or a continue goes to the session's device, a start or a retry where the server starts it.
  const started = (what: string, deviceId = session?.deviceId ?? target) => (result: StartResult) => {
    sync.storeIssue(result.issue);
    refreshRejectedProject(queryClient, issue.projectId, result.startError);
    setNotice(startNotice(result, what, deviceName(deviceId)));
  };

  const send = useMutation({
    mutationFn: (submitted: string) => api.sendMessage(session!.id, submitted),
    onMutate: () => setNotice(undefined),
    onSuccess: (result, submitted) => {
      if (result.item) sync.storeItem(result.item);
      else sync.storeSession(result.session);
      setText(current => current === submitted ? '' : current);
    },
    onError: (error) => setNotice(isDeliveryUnknown(error) ? deliveryUnknownNotice(error) : noticeOf('消息没有发出去', error)),
  });

  const compact = useMutation({
    mutationFn: () => api.compact(session!.id),
    onMutate: () => setNotice(undefined),
    onSuccess: (result) => {
      sync.storeSession(result.session);
      setNotice(startNotice(result, '压缩上下文', deviceName(result.session.deviceId)));
    },
    onError: failed('压缩上下文失败'),
  });

  const interrupt = useMutation({
    mutationFn: () => api.interrupt(session!.id),
    onMutate: () => setNotice(undefined),
    onSuccess: (updated) => sync.storeSession(updated),
    onError: failed('打断失败'),
  });

  const resume = useMutation({
    mutationFn: (submitted: string) => api.resumeSession(session!.id, submitted || undefined),
    onMutate: () => setNotice(undefined),
    onSuccess: (result, submitted) => {
      if (!result.startError) setText(current => current === submitted ? '' : current);
      // The start went out and its outcome did not come back: the message may have reached the agent (KI-132).
      if (isStartDeliveryUnknown(result.startError)) {
        sync.storeIssue(result.issue);
        setNotice(deliveryUnknownNotice(result.startError!));
      } else started('恢复')(result);
    },
    onError: (error) => setNotice(isDeliveryUnknown(error) ? deliveryUnknownNotice(error) : noticeOf('消息没有发出去', error)),
  });

  const proceed = useMutation({
    mutationFn: () => api.continueSession(session!.id),
    onMutate: () => setNotice(undefined),
    onSuccess: started('继续'),
    onError: (error) => setNotice(continueNotice(error)),
  });

  const cancelAuto = useMutation({
    mutationFn: () => api.cancelAutoContinue(session!.id),
    onMutate: () => setNotice(undefined),
    onSuccess: (updated) => sync.storeIssue(updated),
    onError: failed('没有取消自动继续'),
  });

  const mayStart = available.retry || (available.start && !isBlank(issue.description));
  const what = available.retry ? '重试' : '启动';
  const start = useMutation({
    mutationFn: () => {
      const current = sync.freshIssue(issue);
      const actions = availableActions(current, session);
      if (available.retry ? !actions.retry : !actions.start || isBlank(current.description))
        throw new Error('执行状态或描述已变化，请核对后再试。');
      return api.startIssue(issue.id);
    },
    onMutate: () => setNotice(undefined),
    onSuccess: started(what, target),
    onError: (error) => {
      refreshRejectedProject(queryClient, issue.projectId, error);
      failed(`${what}失败`)(error);
    },
  });

  // A message, a resume, a start and a continue each bring claude something to do: one at a time.
  const busy = compact.isPending || send.isPending || resume.isPending || start.isPending || proceed.isPending;
  // The server's continue has gone out, or the session is being started: a second one would be refused.
  const continuing = session?.usageLimit?.phase === 'continuing' || session?.status === 'starting';
  const sendInput = resumes ? resume : send;
  // Compacting by hand, the server takes no message (409 session_compacting): the draft waits in the box.
  const compacting = Boolean(session?.compaction);
  const direct = action({ isPending: sendInput.isPending, mutate: () => sendInput.mutate(text) }, !message.ok || busy || answerSubmitting || blocked || compacting);
  const offer = session && available.compact && offerCompaction(session, Date.now());
  return {
    available,
    answerSubmitting,
    text,
    setText,
    message,
    notice:
        notice === 'compact_offer' ? (offer && message.ok ? {
            tone: 'caution', title: cacheNotice(session!, Date.now()),
            confirm: { label: '先压缩上下文', run: () => compact.mutate() },
            actions: [{ label: '直接发送', run: direct.run, secondary: true }],
          } : undefined) : notice,
    dismissNotice: () => setNotice(undefined),
    compact: action(compact, busy || blocked || answerSubmitting),
    send: { ...direct, run: () => {
      if (direct.disabled) return;
      if (available.compact && session && offerCompaction(session, Date.now())) setNotice('compact_offer');
      else direct.run();
    } },
    interrupt: action(interrupt, interrupt.isPending),
    notGit: project?.git === false,
    start: action(start, project?.git === false || busy || blocked || !mayStart),
    continue: action(proceed, busy || answerSubmitting || blocked || continuing),
    cancelAutoContinue: action(cancelAuto, cancelAuto.isPending || proceed.isPending),
  };
}

/**
 * A continue the server turned down before it touched the wait is not a fault: nothing happened,
 * and the issue still waits (server-api「额度用完之后」). A failure after that is, with its raw text.
 */
function continueNotice(error: unknown): Notice {
  if (error instanceof ApiError && error.code === 'dispatcher_offline')
    return { tone: 'caution', title: 'Dispatcher 不在线', detail: '什么都没发生，额度的等待照常保留，可以稍后再继续。' };
  if (error instanceof ApiError && error.code === 'continue_in_progress')
    return { tone: 'caution', title: '已经在继续了', detail: error.message };
  return noticeOf('没有继续', error);
}

function action(mutation: { mutate: () => void; isPending: boolean }, disabled: boolean): DeskAction {
  return {
    run: () => {
      if (!disabled) mutation.mutate();
    },
    pending: mutation.isPending,
    disabled,
  };
}
