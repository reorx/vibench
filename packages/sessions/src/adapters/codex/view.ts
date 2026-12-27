import type { RetryCause } from '@vibench/http';
import type { SessionEvent } from '../../runner.ts';
import {
  MAX_SUMMARY_CHARS,
  MAX_TOOL_RESULT_CHARS,
  type ContextUsagePatch,
  type DerivedView,
  type ViewContext,
} from '../../items.ts';
import { type DeclinedText, readRequest } from './requests.ts';
import type { FileTraces } from '../interface.ts';
import { exhaustedWindow } from './quota.ts';

// The fields of native notifications that the view reads. Codex sends more; the stored event keeps all of them.
type Params = Record<string, unknown>;
interface NativeTurn extends Params {
  id: string;
}
interface NativeItem extends Params {
  id: string;
  type: string;
}

/** The files a fileChange item changed, the command a commandExecution item ran, and the picture an imageView showed. */
export function fileTraces(name: string, input: Record<string, unknown>): FileTraces {
  const changes = name === 'fileChange' && Array.isArray(input.changes) ? input.changes : [];
  return {
    paths: changes.flatMap((change) => (isRecord(change) && typeof change.path === 'string' ? [change.path] : [])),
    commands: name === 'commandExecution' && typeof input.command === 'string' ? [input.command] : [],
    opened: name === 'imageView' && typeof input.path === 'string' ? [input.path] : [],
  };
}

/**
 * deriveView of Codex. declined: the words a request Vibench cannot answer is declined with, which
 * the host gives (the server's are @vibench/prompts'): the timeline shows them and Codex gets them.
 */
export function codexDeriveView(declined: DeclinedText): (event: SessionEvent, context: ViewContext) => DerivedView {
  return (event, context) => deriveView(event, context, declined);
}

function deriveView(event: SessionEvent, context: ViewContext, declined: DeclinedText): DerivedView {
  const view: DerivedView = { items: [], toolResults: [], cancelledRequests: [], detachedRequests: [] };
  switch (event.name) {
    case 'session.started':
      view.observedModel = event.payload.model;
      view.items.push({
        data: {
          kind: 'session_started',
          resumed: context.resumed,
          ...(event.payload.model ? { model: event.payload.model } : {}),
        },
      });
      break;
    case 'session.ended': {
      const { reason, exitCode, error } = event.payload;
      view.items.push({
        data: ['lost', 'shutdown'].includes(reason)
          ? { kind: 'session_interrupted' }
          : {
              kind: 'session_ended',
              reason,
              exitCode,
              errorText: error?.detail ?? error?.message,
              ...(error ? { errorMessage: error.message } : {}),
              ...(error?.detail !== undefined ? { errorDetail: error.detail } : {}),
            },
      });
      break;
    }
    case 'session.request_cancelled':
      (event.payload.reason === 'shutdown' ? view.detachedRequests : view.cancelledRequests).push(
        event.payload.requestId,
      );
      break;
    case 'session.request': {
      view.retry = null;
      const p = event.payload;
      const request = readRequest(p.name, p.input, declined);
      view.items.push({
        requestId: p.requestId,
        toolUseId: p.toolUseId,
        data: { kind: 'request', requestId: p.requestId, toolName: p.name, input: p.input, request, state: 'pending' },
      });
      if (request.kind === 'other' && request.unsupportedReason)
        view.items.push({ data: { kind: 'assistant_text', text: `[请求未获支持] ${request.unsupportedReason}` } });
      break;
    }
    case 'session.message':
      if (event.payload.message.method === 'account/rateLimits/updated') {
        const hit = exhaustedWindow(event);
        view.rateLimit = {
          status: hit ? 'rejected' : 'allowed',
          window: hit?.window ?? null,
          resetsAt: hit?.resetsAt ?? null,
          utilization: hit?.usedPercent == null ? null : hit.usedPercent / 100,
          at: event.ts,
        };
      }
      messageView(view, event.payload.message, context);
      break;
  }
  return view;
}

/**
 * An error Codex tries again after. Its words are not read: they count, start over, or say it waits for the network, and
 * change between versions. A failure to connect names the HTTP status it would have had, null: nobody answered.
 */
function retryCause(error: unknown): RetryCause {
  const info = isRecord(error) ? error.codexErrorInfo : undefined;
  if (info === 'serverOverloaded') return 'overloaded';
  const unanswered = isRecord(info) && Object.values(info).some((it) => isRecord(it) && it.httpStatusCode === null);
  return unanswered ? 'unreachable' : 'error';
}

/** Codex could not learn where to send its requests: its own words name neither the cause nor what to do. */
function turnErrorText(message: string): string {
  if (!message.startsWith('workspace routing discovery ')) return message;
  return `Codex 连不上 ChatGPT，这一轮没有完成。网络恢复后再发一条消息，它会接着处理。（${message}）`;
}

function messageView(view: DerivedView, message: Record<string, unknown>, context: ViewContext) {
  const params = message.params;
  if (!isRecord(params)) return;
  // Child threads (subagents) report their own turns; only the session's thread counts.
  if (params.threadId && params.threadId !== context.agentSessionId) return;
  // Codex never says that a retry went through: the next thing the model does says it. A command that ends does not.
  switch (message.method) {
    case 'error':
      if (params.willRetry === true) view.retry = { cause: retryCause(params.error) };
      return;
    case 'item/commandExecution/terminalInteraction':
      view.terminalInteraction = true;
      view.retry = null;
      return;
    case 'turn/started':
      view.turnActive = true;
      view.retry = null;
      return;
    case 'turn/completed': {
      if (!isTurn(params.turn)) return;
      const { id, status, error } = params.turn;
      const errorText = isRecord(error) && typeof error.message === 'string' ? turnErrorText(error.message) : undefined;
      view.turnActive = false;
      view.completedTurn = { id, successful: status === 'completed' };
      // status and the error text are shown as Codex sent them (but see turnErrorText); the Dispatcher checks both before forwarding.
      view.items.push({
        data: {
          kind: 'turn_end',
          subtype: status as string,
          outcome:
            status === 'completed'
              ? 'completed'
              : status === 'interrupted'
                ? 'interrupted'
                : isRecord(error) && error.codexErrorInfo === 'usageLimitExceeded'
                  ? 'usage_limit'
                  : 'error',
          ...(errorText ? { errorText } : {}),
        },
      });
      return;
    }
    case 'model/rerouted':
      if (typeof params.toModel === 'string') {
        view.observedModel = params.toModel;
        view.items.push({
          data: {
            kind: 'assistant_text',
            text: `[模型已改道] ${params.fromModel} → ${params.toModel}（${params.reason}）`,
          },
        });
      }
      return;
    case 'item/started':
    case 'item/completed':
      if (!isItem(params.item)) return;
      // The user's own words come as an item too.
      if (message.method === 'item/started' && params.item.type !== 'userMessage') view.retry = null;
      itemView(view, params.item, params.turnId, message.method === 'item/completed');
      return;
    // Never the turn's state: a resumed thread replays its last usage with an older turn's id.
    case 'thread/tokenUsage/updated': {
      const usage = tokenUsage(params.tokenUsage);
      if (usage) view.contextUsage = usage;
      view.retry = null;
      return;
    }
  }
}

/**
 * The thread's latest request (last.totalTokens, cached input included) and the window Codex
 * reports, already its effective one. Only these two are read: after a compaction Codex reports its
 * estimate with every other count 0. Anything that does not read as two positive numbers is skipped.
 */
export function tokenUsage(value: unknown): ContextUsagePatch | undefined {
  if (!isRecord(value) || !isRecord(value.last)) return undefined;
  const usedTokens = value.last.totalTokens;
  const windowTokens = value.modelContextWindow;
  const estimated = value.last.inputTokens === 0 && value.last.outputTokens === 0;
  return isPositive(usedTokens) && isPositive(windowTokens)
    ? { usedTokens, windowTokens, cacheTtlMinutes: 60, estimated }
    : undefined;
}

function isPositive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/** Codex sends a patch for updates and the file contents for additions and deletions. */
function changeSummary(changes: unknown): string {
  const names: string[] = [];
  let added = 0;
  let removed = 0;
  let complete = true;
  for (const change of Array.isArray(changes) ? changes : []) {
    if (!isRecord(change) || typeof change.path !== 'string' || !change.path) continue;
    names.push(
      change.path
        .split('/')
        .at(-1)!
        .replace(/[\r\n]/g, ' '),
    );
    if (typeof change.diff !== 'string') {
      complete = false;
      continue;
    }
    const kind = isRecord(change.kind) ? change.kind.type : change.kind;
    const lines = change.diff.split('\n');
    if (lines.at(-1) === '') lines.pop();
    if (kind === 'add') added += lines.length;
    else if (kind === 'delete') removed += lines.length;
    else {
      const headers = lines[0]?.startsWith('--- ') && lines[1]?.startsWith('+++ ');
      for (let i = headers ? 2 : 0; i < lines.length; i++) {
        if (lines[i]!.startsWith('+')) added++;
        if (lines[i]!.startsWith('-')) removed++;
      }
    }
  }
  if (!names.length) return 'fileChange';
  const suffix = complete ? ` +${added} −${removed}` : '';
  const room = MAX_SUMMARY_CHARS - suffix.length;
  const files = names.join(', ');
  const short = files.length <= room ? files : files.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
  return short + suffix;
}

function itemView(view: DerivedView, item: NativeItem, turnId: unknown, completed: boolean) {
  if (isCompaction(item)) {
    view.compaction = { state: completed ? 'done' : 'running', key: item.id };
    return;
  }
  if (item.type === 'userMessage' || item.type === 'reasoning') return;
  if (item.type === 'agentMessage' || item.type === 'plan') {
    if (completed && typeof item.text === 'string') {
      view.items.push({ data: { kind: 'assistant_text', text: item.text } });
      if (item.type === 'plan' && typeof turnId === 'string')
        view.planCandidate = { id: item.id, turnId, text: item.text };
    }
    return;
  }
  if (!completed) {
    const summary = toolSummary(item);
    view.items.push({
      toolUseId: item.id,
      data: { kind: 'tool_call', toolUseId: item.id, name: item.type, summary, state: 'running' },
      detail: { input: item },
    });
    return;
  }
  const text = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : JSON.stringify(item);
  const failed =
    item.status === 'failed' ||
    item.status === 'declined' ||
    (typeof item.exitCode === 'number' && item.exitCode !== 0);
  view.toolResults.push({
    toolUseId: item.id,
    state: failed ? 'error' : 'done',
    result: { text: text.slice(0, MAX_TOOL_RESULT_CHARS), truncated: text.length > MAX_TOOL_RESULT_CHARS },
  });
}

export function isCompaction(item: Params) {
  return item.type === 'contextCompaction';
}

export function toolSummary(item: NativeItem): string {
  if (item.type === 'fileChange') return changeSummary(item.changes);
  if (item.type === 'imageView' && typeof item.path === 'string') {
    const name = item.path
      .split('/')
      .at(-1)
      ?.replace(/[\r\n]/g, ' ');
    if (name) return name.slice(0, MAX_SUMMARY_CHARS).replace(/[\uD800-\uDBFF]$/, '');
  }
  return String(item.command ?? item.tool ?? item.type).slice(0, MAX_SUMMARY_CHARS);
}

function isTurn(value: unknown): value is NativeTurn {
  return isRecord(value) && typeof value.id === 'string';
}

export function isItem(value: unknown): value is NativeItem {
  return isRecord(value) && typeof value.id === 'string' && typeof value.type === 'string';
}

function isRecord(value: unknown): value is Params {
  return typeof value === 'object' && value !== null;
}
