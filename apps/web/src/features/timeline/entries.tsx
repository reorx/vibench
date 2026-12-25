import { useQuery } from '@tanstack/react-query';
import { cn } from 'cn';
import { ChevronDown, TriangleAlert } from 'lucide-react';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { api, sync } from '@/app/runtime.ts';
import { LazyMarkdown } from '@/components/LazyMarkdown.tsx';
import { ApiFault, Lamp, type LampTone } from '@/components/panel.tsx';
import type {
  BackgroundStoppedItem,
  CompactionItem,
  InterruptItem,
  Item,
  KnownItem,
  PendingInput,
  SessionEndedItem,
  SessionStartedItem,
  ToolCallItem,
  TurnEndItem,
  UserMessageItem,
} from '@/lib/api/types.ts';
import { formatTokens } from '@/lib/compaction.ts';
import { AUTH_MISMATCH, authSourceLabel, providerLabel } from '@/lib/claude-provider.ts';
import { formatClock, formatDuration, formatFull } from '@/lib/format.ts';
import { backgroundStoppedLine, endReasonLabel, pausedLine, pendingInputLabel, serverMessageLine } from '@/lib/labels.ts';
import { limitFacts } from '@/lib/usage-limit.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { issueSessions } from '@/lib/session-state.ts';
import { type BlockActivity, callStateLabel, isHandled, toolCallState } from '@/lib/timeline.ts';
import type { RestartRun } from '@/lib/turns.ts';
import { STEP_CLEARED } from '@/lib/worker-steps.ts';
import { EditedTag, IssueContext, Row } from './parts.tsx';
import { PlanCard } from './PlanCard.tsx';
import { QuestionCard } from './QuestionCard.tsx';
import { RequestEntry } from './RequestEntry.tsx';

const KNOWN_KINDS = new Set<string>([
  'user_message',
  'assistant_text',
  'tool_call',
  'request',
  'turn_end',
  'session_started',
  'session_ended',
  'interrupt',
  'session_interrupted',
  'unrenderable_event',
  'background_stopped',
  'context_cleared',
  'compaction',
  'auth_mismatch',
]);

function asKnown(item: Item): KnownItem | undefined {
  return KNOWN_KINDS.has(item.kind) ? (item as KnownItem) : undefined;
}

/** What goes on in the block an entry is in; a call still marked running in a block that is over never got a result. */
export const WorkingContext = createContext<BlockActivity>({ working: false });

/** One ruled line of the register: a node on the track, what happened, and the time when it changed. */
export function Entry({ item, showTime }: { item: Item; showTime: boolean }) {
  const time = showTime ? item.createdAt : undefined;
  const known = asKnown(item);
  if (!known) return <UnknownEntry item={item} time={time} />;
  switch (known.kind) {
    case 'user_message':
      // A message the server put together is not the user's: it prints itself as a register line.
      if (known.origin !== undefined) return <ServerMessageEntry item={known} time={time} />;
      return <UserMessageEntry item={known} time={time} />;
    case 'assistant_text':
      return (
        <Row node={<span className="block size-2 rounded-full bg-track" />} time={time}>
          <div className="md">
            <LazyMarkdown text={known.text} />
          </div>
        </Row>
      );
    case 'tool_call':
      return <ToolCallEntry item={known} time={time} />;
    case 'request':
      // A question is answered on its card; a plan is reviewed on its own page, opened from its card.
      if (known.request.kind === 'question') return <QuestionCard item={known} time={time} />;
      if (known.request.kind === 'plan') return <PlanCard item={known} time={time} />;
      return <RequestEntry item={known} time={time} />;
    case 'turn_end':
      return <TurnEndEntry item={known} time={time} />;
    case 'session_started':
      return <SessionStartedEntry item={known} time={time} />;
    case 'session_ended':
      return <SessionEndedEntry item={known} time={time} />;
    case 'interrupt':
      return <InterruptEntry item={known} time={time} />;
    case 'unrenderable_event':
      return (
        <Row node={<TriangleAlert className="size-3 text-caution-ink" aria-hidden="true" />} time={time}>
          <p className="pt-0.5 text-[0.8125rem] leading-relaxed text-muted-foreground">有一条消息无法显示。</p>
        </Row>
      );
    case 'background_stopped':
      return <BackgroundStoppedEntry item={known} time={time} />;
    case 'compaction':
      return <CompactionLine item={known} time={time} />;
    case 'auth_mismatch':
      return (
        <SystemLine tone="fault" time={time}>
          <strong className="text-danger-ink">{AUTH_MISMATCH}</strong>
          {' · '}
          {providerLabel(known.provider)} · 实际认证来源：{authSourceLabel(known.authSource)}
        </SystemLine>
      );
    case 'context_cleared':
      return (
        <SystemLine tone="idle" time={time}>
          上下文已清空：Agent 从这里重新开始，不记得上面的对话。
        </SystemLine>
      );
    case 'session_interrupted':
      return (
        <SystemLine tone="off" time={time}>
          {known.reason === 'halted'
            ? 'Claude 保护暂停：会话进程已结束，等待保护解除后手动恢复。'
            : known.reason === 'paused'
              ? pausedLine(known)
              : '会话已中断：Dispatcher 退出或重启，这个会话的进程不在了。Dispatcher 回来后会自动恢复；没有恢复时，在下面发一条消息就接着做。'}
        </SystemLine>
      );
  }
}

/**
 * A run of restarts of the dispatcher (`restartRun`) folded to one line: how often the session came
 * back, and from when to when. Pressed, it opens: the caller draws the run's entries after it.
 */
export function RestartFold({ run, open, onToggle }: { run: RestartRun; open: boolean; onToggle: () => void }) {
  const first = run.folded[0]!.createdAt;
  const last = run.folded.at(-1)!.createdAt;
  return (
    <Row node={<Lamp tone="idle" />} time={last}>
      <button
        type="button"
        aria-expanded={open}
        data-fold="restarts"
        onClick={onToggle}
        className="-mx-1.5 -my-1 flex w-[calc(100%+0.75rem)] min-w-0 flex-wrap items-baseline gap-x-2 rounded-sm px-1.5 py-1 text-left text-[0.8125rem] leading-relaxed text-muted-foreground transition-colors outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span>会话随 Dispatcher 重启中断又恢复了 {run.resumed} 次</span>
        <span className="font-mono text-xs tabular">
          <time dateTime={first} title={formatFull(first)}>
            {formatClock(first)}
          </time>
          –
          <time dateTime={last} title={formatFull(last)}>
            {formatClock(last)}
          </time>
        </span>
        <span className="ml-auto flex items-center gap-1 text-xs">
          {open ? '收起' : '展开'}
          <ChevronDown aria-hidden className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        </span>
      </button>
    </Row>
  );
}

/** What the system reports prints itself as a register line. */
function SystemLine({
  tone,
  small,
  time,
  children,
}: {
  tone: LampTone;
  small?: boolean;
  time?: string;
  children: ReactNode;
}) {
  return (
    <Row node={<Lamp tone={tone} size={small ? 'sm' : 'md'} />} time={time}>
      <div className="pt-0.5 text-[0.8125rem] leading-relaxed text-muted-foreground">{children}</div>
    </Row>
  );
}

function CompactionLine({ item, time }: { item: CompactionItem; time?: string }) {
  const [open, setOpen] = useState(false);
  const detail = useQuery({
    queryKey: queryKeys.item(item.sessionId, item.id, item.updatedAt),
    queryFn: () => api.getItem(item.sessionId, item.id),
    enabled: open,
    staleTime: Infinity,
  });
  if (item.state === 'running')
    return (
      <SystemLine tone="work" time={time}>
        正在压缩上下文…
      </SystemLine>
    );
  if (item.state === 'failed')
    return (
      <SystemLine tone="fault" time={time}>
        压缩上下文失败：{item.error}
      </SystemLine>
    );
  return (
    <SystemLine tone="idle" time={time}>
      上下文已压缩{item.trigger === 'auto' && '（自动）'}
      {item.preTokens !== null &&
        item.postTokens !== null &&
        `：${formatTokens(item.preTokens)} → ${formatTokens(item.postTokens)} tokens`}
      {item.durationMs !== null && ` · ${formatDuration(item.durationMs)}`}
      {item.hasSummary && (
        <button className="ml-2 underline underline-offset-2" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? '收起摘要' : '查看摘要'}
        </button>
      )}
      {open &&
        (detail.error ? (
          <ApiFault error={detail.error} title="读不到压缩摘要" />
        ) : (
          <div className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap">
            {detail.data?.detail?.summary ?? '读取中…'}
          </div>
        ))}
    </SystemLine>
  );
}

// ---- entries ----

/**
 * An input the server took that is not on the timeline yet (`Session.pendingInputs`), after the
 * timeline's end: waiting for the device to come back, or failed on the way. Once it gets there it
 * leaves this list for the timeline. The server's own messages say which one they are.
 */
export function PendingInputEntry({ input }: { input: PendingInput }) {
  const failed = input.state === 'failed';
  const { who, state } = pendingInputLabel(input);
  return (
    <Row
      node={<span className="block size-3 rounded-[2px] bg-plate" />}
      time={input.createdAt}
      tint={failed ? 'failed' : input.origin === null ? 'user' : undefined}
    >
      <div data-pending-input={input.inputId} className="mb-1 flex flex-wrap items-center gap-x-2 text-xs">
        <span className={cn(input.origin === null ? 'font-bold tracking-[0.08em]' : 'text-muted-foreground')}>{who}</span>
        <span className={cn('flex items-center gap-1', failed ? 'font-bold text-danger-ink' : 'text-muted-foreground')}>
          <Lamp tone={failed ? 'fault' : 'work'} size="sm" breathe={!failed} />
          {state}
        </span>
      </div>
      <MessageText text={input.text} />
      {failed && input.error && (
        <pre className="mt-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
          {input.error}
        </pre>
      )}
      {failed && input.origin === null && (
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-danger-ink">这条消息没有送到 Agent，需要的话再发一次。</p>
      )}
    </Row>
  );
}

function UserMessageEntry({ item, time }: { item: UserMessageItem; time?: string }) {
  const failed = item.delivery === 'failed';
  const pending = item.delivery === 'pending';
  const unknown = item.delivery === 'unknown';
  return (
    <Row node={<span className="block size-3 rounded-[2px] bg-plate" />} time={time} tint={failed ? 'failed' : 'user'}>
      <div className="mb-1 flex items-center gap-2 text-xs">
        <span className="font-bold tracking-[0.08em]">你</span>
        {pending && (
          <span className="flex items-center gap-1 text-muted-foreground">
            <Lamp tone="work" size="sm" breathe />
            发送中
          </span>
        )}
        {failed && (
          <span className="flex items-center gap-1 font-bold text-danger-ink">
            <Lamp tone="fault" size="sm" />
            未送达
          </span>
        )}
        {unknown && (
          <span className="flex items-center gap-1 font-bold text-caution-ink">
            <Lamp tone="ask" size="sm" />
            送达情况未知
          </span>
        )}
        {!pending && !failed && !unknown && item.delivery !== 'delivered' && (
          <span className="text-muted-foreground">{item.delivery}</span>
        )}
      </div>
      <MessageText text={item.text} />
      {failed && item.error && (
        <pre className="mt-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
          {item.error}
        </pre>
      )}
      {unknown && (
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-caution-ink">
          {item.error ?? '不确定这条消息有没有送到 Agent'}。看 Agent 之后的回应；没有回应就再发一次。
        </p>
      )}
    </Row>
  );
}

/**
 * A message the server sent to claude on the user's behalf: to carry on after the dispatcher
 * restarted or after the usage limit, to pass on an answer or annotations claude no longer waited for,
 * or to begin a session with a prompt of the user's (a merge, a Code Review, a verification, a design
 * session without its skills, the execution of a plan). Not the user's words as they stand, so not
 * the user's bubble: a line saying what was sent (`serverMessageLine`), with the text claude received on request.
 * A merge or rebase prompt the user changed for that time says so (`EditedTag`).
 */
function ServerMessageEntry({ item, time }: { item: UserMessageItem; time?: string }) {
  const [open, setOpen] = useState(false);
  const failed = item.delivery === 'failed';
  const pending = item.delivery === 'pending';
  const text = serverMessageLine(item.origin ?? '', item.delivery);
  return (
    <Row
      node={<Lamp tone={failed ? 'fault' : pending ? 'work' : 'idle'} size="sm" breathe={pending} />}
      time={time}
      tint={failed ? 'failed' : undefined}
    >
      <div className="flex items-start gap-2">
        <p
          className={cn(
            'min-w-0 flex-1 pt-0.5 text-[0.8125rem] leading-relaxed',
            failed ? 'font-bold text-danger-ink' : 'text-muted-foreground',
          )}
        >
          {text}
          {item.delivery === 'unknown' && `（送达情况未知：${item.error ?? '没有确认 Agent 收到'}）`}
          {item.edited && <EditedTag />}
        </p>
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="-my-1 -mr-1.5 flex h-9 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[0.8125rem] text-muted-foreground transition-colors hover:bg-accent"
        >
          原文
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {failed && item.error && (
        <pre className="mt-1 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
          {item.error}
        </pre>
      )}
      {open && (
        <div className="mt-1">
          <div className="mb-1 text-xs font-bold text-muted-foreground">
            {item.edited ? '发给 Agent 的原文（你改过）' : '发给 Agent 的原文（Server 拼的）'}
          </div>
          <pre className="max-h-72 overflow-auto rounded-sm bg-secondary p-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
            {item.text}
          </pre>
        </div>
      )}
    </Row>
  );
}

/** A message longer than this shows its start, and the whole on request. */
const FOLD_LINES = 12;
const FOLD_CHARS = 1200;

/**
 * The user's text exactly as sent. A long one (the first message of a session that executes a
 * plan is the whole plan) is folded to its first lines, like a tool call to its one line.
 */
function MessageText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const lines = text.split('\n').length;
  const long = lines > FOLD_LINES || text.length > FOLD_CHARS;
  return (
    <>
      <p
        className={cn(
          'text-[0.9375rem] leading-relaxed break-words whitespace-pre-wrap',
          long && !open && 'line-clamp-8',
        )}
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="-mx-1.5 mt-1 flex h-9 items-center gap-1 rounded-sm px-1.5 text-[0.8125rem] font-semibold text-muted-foreground transition-colors hover:bg-accent"
        >
          {open ? '收起' : `展开全文（${lines} 行）`}
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
        </button>
      )}
    </>
  );
}

export function ToolNode({ state }: { state: string }) {
  return (
    <span
      aria-label={callStateLabel(state)}
      data-tool-node={state}
      className={cn(
        'bg-card font-mono text-lg leading-none font-bold',
        state === 'error'
          ? 'text-danger-ink'
          : state === 'running'
            ? 'sig-work text-s-ink motion-safe:animate-pulse'
            : 'text-muted-foreground',
      )}
    >
      &gt;
    </span>
  );
}

function ToolCallEntry({ item, time }: { item: ToolCallItem; time?: string }) {
  const [open, setOpen] = useState(false);
  const state = toolCallState(item, useContext(WorkingContext));
  const unfinished = state === 'unfinished';
  return (
    <Row time={time} node={<ToolNode state={state} />}>
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-mx-1.5 -my-1 flex h-7 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-sm px-1.5 text-left font-mono text-[0.8125rem] transition-colors hover:bg-secondary"
      >
        <span className="shrink-0 font-bold">{item.name}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{item.summary}</span>
        {item.state === 'error' && <span className="shrink-0 font-sans text-xs font-bold text-danger-ink">出错</span>}
        {state === 'running' && <span className="sig-work text-xs text-s-ink">正在跑</span>}
        {unfinished && <span className="shrink-0 font-sans text-xs text-muted-foreground">未完成</span>}
        {state === 'waiting' && <span className="shrink-0 font-sans text-xs text-muted-foreground">等你回答</span>}
        {isHandled(state) && (
          <span className="shrink-0 font-sans text-xs text-muted-foreground">{callStateLabel(state)}</span>
        )}
        <ChevronDown
          className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')}
        />
      </button>
      {open && <ToolCallDetail item={item} state={state} />}
    </Row>
  );
}

const NO_RESULT: Record<string, string> = {
  running: '还在运行，没有结果',
  waiting: '在等你回答，还没有结果',
  unfinished: '没有做完，没有结果',
  // The process that asked went before the result (the plan executed, a detached request answered).
  answered: '这次调用没有结果，请求已回答',
  revised: '这次调用没有结果，批注已发给 Agent',
  executed: '这次调用没有结果，这一版 plan 已执行',
};

/** The full input and the result, read only when opened. */
function ToolCallDetail({ item, state }: { item: ToolCallItem; state: string }) {
  const detail = useQuery({
    queryKey: queryKeys.item(item.sessionId, item.id, item.updatedAt),
    queryFn: () => api.getItem(item.sessionId, item.id),
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (detail.isPending) return <div className="mt-2 h-16 animate-pulse rounded-sm bg-muted" />;
  if (detail.error) return <ApiFault error={detail.error} title="读不到这次调用的详情" />;
  if (detail.data.detail?.cleared) return <p className="mt-2 text-xs text-muted-foreground">{STEP_CLEARED}</p>;
  const { input, result } = detail.data.detail ?? {};
  return (
    <div className="mt-2 space-y-2">
      <DetailBlock label="参数">{input ? JSON.stringify(input, null, 2) : '（没有记录）'}</DetailBlock>
      <DetailBlock label="结果">{result ? result.text || '（空）' : (NO_RESULT[state] ?? '（没有记录）')}</DetailBlock>
      {result?.truncated && <p className="text-xs text-muted-foreground">结果超过 64 KiB，后面的部分没有保存。</p>}
    </div>
  );
}

function DetailBlock({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-xs font-bold text-muted-foreground">{label}</div>
      <pre className="max-h-72 overflow-auto rounded-sm bg-secondary p-2 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap">
        {children}
      </pre>
    </div>
  );
}

function InterruptEntry({ item, time }: { item: InterruptItem; time?: string }) {
  if (!item.error) {
    return (
      <SystemLine tone="off" small time={time}>
        你按了打断
      </SystemLine>
    );
  }
  return (
    <Row node={<Lamp tone="fault" size="sm" label="打断没有成功" />} time={time} tint="failed">
      <p className="pt-0.5 text-[0.8125rem] leading-relaxed font-bold text-danger-ink">
        你按了打断，没有成功，Agent 还在继续
      </p>
      <pre className="mt-1 font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
        {item.error}
      </pre>
    </Row>
  );
}

/** The server stopped background tasks of the session: a stop, not a fault, unlit like an interruption. */
function BackgroundStoppedEntry({ item, time }: { item: BackgroundStoppedItem; time?: string }) {
  return (
    <SystemLine tone="off" time={time}>
      {backgroundStoppedLine(item)}
    </SystemLine>
  );
}

function TurnEndEntry({ item, time }: { item: TurnEndItem; time?: string }) {
  const facts = [
    item.durationMs !== undefined ? `用时 ${formatDuration(item.durationMs)}` : undefined,
    item.numTurns !== undefined ? `${item.numTurns} 轮` : undefined,
  ].filter(Boolean);
  if (item.outcome === 'interrupted') {
    return (
      // The user's stop, not a fault: unlit, in the ordinary ink.
      <Signal tone="off" time={time}>
        <span className="font-bold">已被你打断</span>
        <span className="text-muted-foreground">Agent 停下来了，等你发消息。</span>
      </Signal>
    );
  }
  if (item.outcome === 'usage_limit') {
    // Not a fault: the limit resets, and the server or the user continues then.
    return (
      <Signal tone="off" time={time}>
        <span className="font-bold">额度用完</span>
        <span className="text-muted-foreground">{limitFacts(item.limit, Date.parse(item.createdAt))}</span>
        {item.errorText && (
          <pre className="mt-1 w-full font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-muted-foreground">
            {item.errorText}
          </pre>
        )}
      </Signal>
    );
  }
  if (item.outcome === 'completed') {
    return (
      <Signal tone="done" time={time}>
        <span className="font-bold">回合结束</span>
        {facts.length > 0 && (
          <span className="font-mono text-xs text-muted-foreground tabular">{facts.join(' · ')}</span>
        )}
      </Signal>
    );
  }
  return (
    <Signal tone="fault" time={time}>
      <span className="font-bold text-danger-ink">
        {item.outcome === 'error' ? '回合出错' : `回合结束（${item.outcome}）`}
      </span>
      {item.subtype !== 'success' && <span className="font-mono text-xs text-muted-foreground">{item.subtype}</span>}
      {item.errorText && (
        <pre className="mt-1 w-full font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
          {item.errorText}
        </pre>
      )}
    </Signal>
  );
}

/** A signal on the track: the lamp crosses the line like a signal head. */
function Signal({ tone, time, children }: { tone: LampTone; time?: string; children: ReactNode }) {
  return (
    <Row
      time={time}
      node={
        <span className="flex items-center">
          <span className="h-0.5 w-2 bg-track" />
          <Lamp tone={tone} />
          <span className="h-0.5 w-2 bg-track" />
        </span>
      }
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-0.5 text-[0.8125rem]">{children}</div>
    </Row>
  );
}

function SessionStartedEntry({ item, time }: { item: SessionStartedItem; time?: string }) {
  return (
    <SystemLine tone="idle" time={time}>
      {item.resumed ? '会话已恢复' : 'Agent 已就绪'}
      {item.model && <span className="ml-2 font-mono text-xs">{item.model}</span>}
    </SystemLine>
  );
}

function SessionEndedEntry({ item, time }: { item: SessionEndedItem; time?: string }) {
  const issueId = useContext(IssueContext);
  const issue = useQuery({
    queryKey: queryKeys.issue(issueId ?? ''),
    queryFn: async () => sync.freshIssue(await api.getIssue(issueId!)),
    enabled: issueId !== undefined && item.reason === 'failed',
  });
  const session = (issue.data ? issueSessions(issue.data) : []).find((session) => session.id === item.sessionId);
  // A resumed session overwrites its error fields. Only its current terminal event can use them.
  const current = session?.status === 'failed' && session.lastSeq === item.seq ? session : undefined;
  const message = item.errorMessage ?? current?.errorMessage;
  const detail = item.errorMessage !== undefined ? item.errorDetail : (current?.errorDetail ?? item.errorText);
  const failed = item.reason === 'failed';
  const exit =
    item.exitCode !== undefined && item.exitCode !== null ? (
      <span className="font-mono text-xs text-muted-foreground">exit {item.exitCode}</span>
    ) : null;
  const errorText = (text: string) => (
    <pre className="mt-1 w-full font-mono text-xs leading-relaxed break-words whitespace-pre-wrap text-danger-ink">
      {text}
    </pre>
  );
  return (
    <Row node={<Lamp tone={failed ? 'fault' : 'off'} />} time={time}>
      <div className="flex flex-wrap items-baseline gap-x-2 pt-0.5 text-[0.8125rem]">
        <span className={cn('font-bold', failed && 'text-danger-ink')}>
          {message ? '会话异常结束' : endReasonLabel(item.reason)}
        </span>
        {message ? (
          <>
            {errorText(message)}
            {(exit || (detail && detail !== message)) && (
              <details className="mt-2 w-full">
                <summary className="cursor-pointer py-2 text-muted-foreground">诊断信息</summary>
                {exit}
                {detail && detail !== message && errorText(detail)}
              </details>
            )}
          </>
        ) : (
          <>
            {exit}
            {detail && errorText(detail)}
          </>
        )}
      </div>
    </Row>
  );
}

/** A kind this version of the web does not know: shown plainly, never dropped. */
function UnknownEntry({ item, time }: { item: Item; time?: string }) {
  const [open, setOpen] = useState(false);
  const { id, sessionId, seq, createdAt, updatedAt, kind, ...fields } = item;
  return (
    <Row
      time={time}
      node={<span className="block size-3 rounded-full border border-dashed border-muted-foreground bg-card" />}
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="-my-1 flex h-7 w-full items-center gap-2 text-left text-[0.8125rem] text-muted-foreground"
      >
        <span>
          不认识的记录：<code className="text-xs">{kind}</code>
        </span>
        <ChevronDown className={cn('ml-auto size-3.5 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <pre className="mt-1 max-h-60 overflow-auto rounded-sm bg-secondary p-2 font-mono text-xs break-words whitespace-pre-wrap">
          {JSON.stringify(fields, null, 2)}
        </pre>
      )}
    </Row>
  );
}
