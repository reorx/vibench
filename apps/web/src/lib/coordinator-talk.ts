import type { CoordinatorQuestion, Item } from './api/types.ts';
import { openQuestions } from './coordinator-question.ts';
import { type BlockRef, isCancelled, type ThreadEntry } from './coordinator-thread.ts';
import { isBtw, isDeputy, type WorkerView, workerSessionId } from './coordinator-view.ts';
import { sessionTurns } from './coordinator-work.ts';

/** Session items tell us when a summary is still being written. */
export type TalkLine = 'talking' | 'handing';

export const HAND_BACK_LINE: Record<TalkLine, string> = {
  talking: '你已接管，Coordinator 看不到这段对话',
  handing: '已交回，正在给 Coordinator 写总结',
};

/**
 * `talking` while the user talks with it (`takeover`); after a hand-back, `handing` until the turn its
 * request went into ends, as the session's items show it (the same source as the bubbles); otherwise null.
 * A hand-back into a dead session goes after the brief of a new one and is not recognised: on purpose.
 */
export function talkLine(worker: Pick<WorkerView, 'takeover'>, items: readonly Item[] | null): TalkLine | null {
  if (worker.takeover) return 'talking';
  const last = sessionTurns(items ?? []).at(-1);
  if (!last || last.ended) return null;
  const handedBack = last.parts.some((part) => part.kind === 'input' && part.item.origin === 'coordinator_handback');
  return handedBack ? 'handing' : null;
}

/** A request is only a reference for the Router. Its summary must point back to this exact entry. */
export function handBackProgress(
  name: string,
  entries: readonly ThreadEntry[],
  blocks: readonly BlockRef[],
  items: readonly Item[] | null,
  // The phone's action bar only follows this request. The Worker panel retains the full result.
  dockRequest?: number,
): string | null {
  const request = entries.findLast(
    (entry) => entry.kind === 'system.event' && entry.content.event === 'handed_back' && entry.content.worker === name,
  );
  if (
    !request ||
    (request.kind === 'system.event' && request.content.event === 'handed_back' && request.content.summary === false) ||
    (dockRequest !== undefined && request.seq !== dockRequest) ||
    entries.some(
      (entry) =>
        entry.seq > request.seq &&
        entry.kind === 'user.message' &&
        entry.to === name &&
        entry.content.via === 'session' &&
        !isCancelled(entry),
    )
  )
    return null;
  const failure = (seq: number, text: string) =>
    dockRequest === undefined || entries.at(-1)?.seq === seq ? text : null;
  if (request.placement.held === 'dropped') return failure(request.seq, '交回请求没送到 Worker');
  if (request.placement.held === 'worker') return '已发起交回，等待送到 Worker';
  const summary = entries.findLast(
    (entry) =>
      entry.kind === 'worker.turn_end' &&
      entry.seq > request.seq &&
      entry.from === name &&
      entry.expects !== null &&
      entry.links.includes('E:' + request.seq),
  );
  if (summary?.kind === 'worker.turn_end') {
    if (summary.content.outcome !== 'completed' || !summary.content.reply.trim())
      return failure(summary.seq, '总结没有完成，尚未确认送达');
    const batch = summary.placement.inBatch;
    if (blocks.some((block) => block.n === batch && block.state === 'done'))
      return dockRequest === undefined ? 'Coordinator 已收到总结' : null;
    return '总结已写好，等待 Coordinator 接收';
  }
  // Session items can advance past the hand-back before the Thread refresh brings its result.
  for (const turn of sessionTurns(items ?? []).reverse()) {
    const input = turn.parts.findLast((part) => part.kind === 'input' && part.item.origin === 'coordinator_handback');
    if (input?.kind !== 'input') continue;
    if (input.item.createdAt < request.at) break;
    if (input.item.delivery === 'failed') return '交回请求没送到 Worker';
    if (turn.broke) return '写总结的回合中断了，尚未确认送达';
    if (input.item.delivery === 'delivered')
      return turn.ended ? '写总结的回合已结束，等待确认结果' : '正在给 Coordinator 写总结';
    break;
  }
  return '已发起交回';
}

/**
 * Reading an earlier session of the Worker than the one words go to (the current one, or the last once there is
 * none, as an archived one's): the number of that one, where talking, the hand-back and the interrupt are;
 * null when the session read is that one. Those act on the Worker as it is now, never on the session read.
 */
export function pastSessionTarget(
  worker: Pick<WorkerView, 'currentSession' | 'sessions'>,
  shownId: string | undefined,
): number | null {
  const target = workerSessionId(worker);
  if (shownId === undefined || target === null || shownId === target) return null;
  return worker.sessions.find((held) => held.id === target)?.n ?? worker.currentSession?.n ?? null;
}

/** At the foot of an earlier session, instead of the input. */
export const PAST_SESSION_NOTE = '这是以前的会话。说话、交回和打断都在当前会话里';

/** Undefined until this page has offered or dismissed. A stale receipt cannot reopen it. */
export function updateOffer(previous: boolean | undefined, event: 'first' | 'sent' | 'dismiss') {
  return previous === undefined && event === 'first';
}

const DEPUTY_TALK = '你在这里说的话只在这条会话里算数。要它一直照做的，写进 Guidelines';

const BTW_TALK = '在这里接着问。问的和回答也会留在消息里，Coordinator 之后看得到';

/**
 * `writing`: how the summary of the hand-back goes while the Worker writes it, null otherwise. It is the row's own
 * words then, so the progress is not drawn a second time.
 */
export function takeoverRow(
  worker: Pick<WorkerView, 'name' | 'status' | 'takeover'> & Partial<Pick<WorkerView, 'role'>>,
  writable: boolean,
  offer: boolean,
  writing: string | null,
  entries: readonly ThreadEntry[] = [],
) {
  if (!writable || worker.status !== 'active') return null;
  // The Coordinator gives it no work to take over, and reads nothing of what is said there.
  if (isDeputy(worker)) return { action: null, title: DEPUTY_TALK } as const;
  if (isBtw(worker)) return { action: null, title: BTW_TALK } as const;
  if (worker.takeover) {
    // A private receipt can arrive before the observation's talked flag.
    const marker = entries.findLast(
      (entry) =>
        entry.kind === 'system.event' && entry.content.event === 'taken_over' && entry.content.worker === worker.name,
    );
    const choose =
      worker.takeover.talked ||
      (marker?.at === worker.takeover.since &&
        entries.some(
          (entry) =>
            entry.seq > marker.seq &&
            entry.kind === 'user.message' &&
            entry.to === worker.name &&
            entry.content.via === 'session' &&
            entry.expects === null &&
            !isCancelled(entry),
        ));
    return { action: '交回', title: HAND_BACK_LINE.talking, choose } as const;
  }
  if (offer)
    return {
      action: '接管',
      title: `要由你接管 ${worker.name} 吗？`,
      detail:
        'Coordinator 看得到你刚才的话，每次回复后都会继续工作。想自己接着谈就接管，直到交回前，Coordinator 看不到后续对话，也不能给它发话。',
    } as const;
  return { action: '接管', title: writing ?? 'Coordinator 看得到你在这里说的话' } as const;
}

export function handBackOptions(name: string, working: boolean) {
  return {
    title: `把 ${name} 交回 Coordinator`,
    summary: 'Worker 总结你们谈定的事，Coordinator 接着往下走。',
    direct: '不写总结，Coordinator 看不到接管期间的对话。',
    warning: working ? '它正在做的这一轮，结果会给 Coordinator。' : null,
    cancel: '继续由你管理。',
  };
}

export const INTERRUPT_TITLE = '让它停下正在进行的这一轮。Coordinator 下一批会知道，不会因此被叫醒。';

/** Its answer to a side question, broken off, is not given to the Coordinator. */
export const interruptTitle = (worker: Partial<Pick<WorkerView, 'role'>>): string =>
  isBtw(worker) ? '让它停下，这个问题就不再回答。Coordinator 不受影响。' : INTERRUPT_TITLE;

/** The accessible name of the input in a Worker's session. */
export function talkLabel(name: string): string {
  return `对 ${name} 说`;
}

/** Words to it go without asking first, archived or not: it answers side questions, and holds no Task to come back to. */
export const asksFirst = (worker: Pick<WorkerView, 'status'> & Partial<Pick<WorkerView, 'role'>>): boolean =>
  worker.status === 'archived' && !isBtw(worker);

export function talkPlaceholder(worker: Pick<WorkerView, 'name' | 'status'> & Partial<Pick<WorkerView, 'role'>>): string {
  if (isBtw(worker)) return `接着问 ${worker.name}，它记得前面的问答`;
  return worker.status === 'archived' ? `${worker.name} 已归档。在这里说话会重新启用它` : talkLabel(worker.name);
}

/** Asked above the input before words to an archived Worker go: they reactivate it. */
export function reactivateQuestion(name: string): string {
  return `重新启用 ${name} 并发送这句话？Coordinator 看得到这句话。原来交给它的 Task 不会自动回来。`;
}

/** Only after takeover, sending cancels open Questions asked for this Worker. */
export function talkCancelsNote(name: string, questions: readonly CoordinatorQuestion[]): string | null {
  const asked = openQuestions(questions)
    .filter((question) => question.forWorker === name)
    .map((question) => question.n)
    .sort((a, b) => a - b);
  if (asked.length === 0) return null;
  const ids = asked.map((n) => `Q${n}`).join('、');
  return `在这里说话会取消替它问的 ${asked.length} 个问题（${ids}）。要回答就点上面的问题。`;
}

/**
 * The user's words to the Worker (said in its session or with `@name`) that are not in its session: their files
 * still being put on the device, or waiting for words before them (`placement.held`, API 101), in order. Words that
 * never went (`dropped`, cancelled ones too) only after the last words that went in: once later words did, they
 * are not its latest.
 * Shown at the foot of its session, where the words would have appeared.
 */
export function unsentTalk(entries: readonly ThreadEntry[], name: string): ThreadEntry[] {
  const said = entries
    .filter((entry) => entry.kind === 'user.message' && entry.to === name)
    .sort((a, b) => a.seq - b.seq);
  const lastIn = Math.max(0, ...said.filter((entry) => entry.placement.held === null).map((entry) => entry.seq));
  return said.filter(({ seq, placement: { held } }) =>
    held === 'dropped' ? seq > lastIn : held === 'attachments' || held === 'worker',
  );
}

/** Under the Router's input once words from it went straight to a Worker. */
export function sentDirectNote(name: string): string {
  return `直接发给了 ${name}。Coordinator 下一批会看到这句话`;
}
