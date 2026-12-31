import { CancelledError } from '@tanstack/react-query';
import { ApiError } from './api/client.ts';
import type { CoordinatorArtifact } from './api/types.ts';
import { artifactId, namedArtifact, newerThan } from './coordinator-artifacts.ts';
import { deviceErrorWords, SIGNAL_BOX_AGENTS } from './device-error.ts';

/** The refusals of talking with Workers and interrupting them (web.md P5), said by their code. */
const TAKEOVER_CHANGED = '接管状态刚变了，请确认后再发';
const REFUSALS: Record<string, string> = {
  coordinator_worker_settling: '它上一轮的记录还没到齐，过几秒再发。',
  coordinator_worker_archived: '它已经归档了。到它的会话里说话可以重新启用它。',
  coordinator_worker_not_working: '它现在没有可以打断的回合。',
  coordinator_router_not_processing: 'Coordinator 现在没有在处理。',
  coordinator_nothing_to_hand_back: '你现在没有接管这个 Worker。',
  coordinator_worker_taken_over: '这个 Worker 已被接管，请确认最新状态。',
  coordinator_takeover_changed: TAKEOVER_CHANGED,
  coordinator_message_not_sent: '这条消息没有送出，不用取消。',
  review_not_open: 'Coordinator 已经撤回，不用看了。',
};

/**
 * What the server said, as it said it: its message and, when there is one, the raw detail. The refusals
 * of talking with Workers are said in the page's own words.
 */
export function errorWords(error: unknown): string {
  if (error instanceof ApiError) {
    const refusal = REFUSALS[error.code];
    if (refusal) return refusal;
    const message = error.detail ? `${error.message}：${error.detail}` : error.message;
    if (error.code === 'claude_api_key_missing' || error.code === 'claude_api_transport_unprotected') {
      const hint = deviceErrorWords(error, { retry: '试', agentsPage: SIGNAL_BOX_AGENTS })?.hint;
      if (hint) return `${message.replace(/。$/, '')}。${hint}`;
    }
    return message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** Under the user's words, once the earlier message they reply to could not be read. */
export function loadFailure(error: unknown): string {
  const why = error instanceof ApiError && error.code === 'network_error' ? '连不上主机' : errorWords(error);
  return `没加载出来：${why.replace(/。$/, '')}。点这里再试`;
}

/** In the viewer, once what was done with its files did not go: it stays as it was. */
export function annotationFailure(error: unknown): string {
  if (error instanceof CancelledError) return '没发出去：连接换过了。你处理的都还在，可以再发';
  const why = errorWords(error).replace(/。$/, '');
  return answerLost(error)
    ? `不确定送到没有：${why}。你处理的都还在，Thread 里没出现再发`
    : `没发出去：${why}。你处理的都还在，可以再发`;
}

/** One of the files sent was withdrawn meanwhile, or dealt with somewhere else: none went. */
export const reviewNotOpen = (error: unknown) => error instanceof ApiError && error.code === 'review_not_open';

export type ReadRefusal = { key: string; error: unknown };

/** Resolve against the current list even if the refusal arrived before the new version. */
export function readFailure({ key, error }: ReadRefusal, list: readonly CoordinatorArtifact[]): string {
  if (!reviewNotOpen(error)) return annotationFailure(error);
  const file = namedArtifact(key, list);
  const newer = file && newerThan(file, list);
  return newer ? `${artifactId(newer)} 刚交上来，看看新的这一版` : '这份文件已经不在等你审阅';
}

/** Why a file was not shelved; it waits as before. */
export function shelveFailure(error: unknown): string {
  if (error instanceof CancelledError) return '没有搁置：连接换过了，可以再点一次';
  const why = errorWords(error).replace(/。$/, '');
  return answerLost(error) ? `不确定搁置了没有：${why}。Thread 里没出现再点一次` : `没有搁置：${why}`;
}

/** Why the notices of a Coordinator were not muted, or (`off`) not turned on again; they stand as before. */
export function muteFailure(error: unknown, off: boolean): string {
  const name = off ? '取消静音' : '静音';
  if (error instanceof CancelledError) return `没有${name}：连接换过了，可以再点一次`;
  const why = errorWords(error).replace(/。$/, '');
  if (!answerLost(error)) return `没有${name}：${why}`;
  return `不确定${name}了没有：${why}。${off ? '静音标记还在' : '名字后面没出现静音标记'}再点一次`;
}

/** Why autopilot is not on another level; it stands as before. */
export function autopilotFailure(error: unknown): string {
  if (error instanceof CancelledError) return '没有改：连接换过了，可以再试一次';
  if (error instanceof ApiError && error.code === 'deputy_unavailable') return '没有打开：没有能运行 deputy 的模型';
  const why = errorWords(error).replace(/。$/, '');
  return answerLost(error) ? `不确定改了没有：${why}。看看现在是哪一档，不对再试一次` : `没有改：${why}`;
}

/** Why the working hours or what the user wrote for the deputy were not saved. */
export function autopilotSaveFailure(error: unknown): string {
  if (error instanceof CancelledError) return '没有保存：连接换过了，可以再试一次';
  if (error instanceof ApiError && error.code === 'autopilot_day_changed')
    return '没有保存：工作时段刚在别处改过，上面已经换成最新的，请再改一次';
  const why = errorWords(error).replace(/。$/, '');
  return answerLost(error) ? `不确定保存了没有：${why}` : `没有保存：${why}`;
}

/** Why the report on a Flag did not go; its note stays where it was written. */
export function reportFailure(error: unknown): string {
  if (error instanceof CancelledError) return '没发出去：连接换过了，可以再点一次';
  const why = errorWords(error).replace(/。$/, '');
  return answerLost(error) ? `不确定送到没有：${why}。Thread 里没出现再点一次` : `没发出去：${why}`;
}

export type CoordinatorCommand =
  | 'send'
  | 'create'
  | 'answer'
  | 'rename'
  | 'reload'
  | 'switch'
  | 'end'
  | 'reopen'
  | 'retry'
  | 'takeover'
  | 'handback'
  | 'display'
  | 'interrupt'
  | 'archive'
  | 'quotaAlerts'
  | 'guidelines'
  | 'feedback'
  | 'cancel';

/** As each reads before 「没成功」: an English name with its space. */
const NAMES = {
  answer: '回答',
  rename: '改名',
  reload: '重新读取配置',
  switch: '换会话',
  end: 'End ',
  reopen: 'Reopen ',
  retry: '重试',
  takeover: '接管',
  handback: '交回',
  display: '修改 Worker 显示设置',
  interrupt: '打断',
  archive: '归档',
  quotaAlerts: '改额度提醒',
  guidelines: '改 Guidelines ',
  feedback: '标注',
  cancel: '取消发送',
} as const;

/**
 * The answer was lost on the way: the server may have done it. These commands are the server's own
 * writes, so only the request's trip leaves that open (R5; lib/delivery.ts is for sends to a device).
 * The API client throws an ApiError for every refusal and for a request that got no response; anything
 * else came after the server answered 2xx, such as a direct connection dropping while the body is read.
 */
export const answerLost = (error: unknown) =>
  !(error instanceof ApiError || error instanceof PictureNotSent) ||
  (error instanceof ApiError && ['outcome_unknown', 'network_error'].includes(error.code));

/** One of the pictures of the user's comments did not get to the host, so nothing was said (lib/comment-sending.ts). */
export class PictureNotSent extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = 'PictureNotSent';
  }
}

export function takeoverConflict(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const code = error.code.replace(/^coordinator_/, '');
  return ['worker_taken_over', 'takeover_changed', 'nothing_to_hand_back'].includes(code) ? code : null;
}

/** Why the host did not take the user's words, as it stands after 「没发出去：」 under them. */
export function sendRefusal(error: unknown): string {
  return takeoverConflict(error) ? TAKEOVER_CHANGED : errorWords(error).replace(/。$/, '');
}

export interface FailureWords {
  /** What the place it failed in calls the command, instead of the name here. */
  name?: string;
  /** It failed before the command was sent (a read it depends on): certainly not done, however that request ended. */
  unsent?: boolean;
}

/** What a failed command says. One whose answer was lost is never called undone, nor asked for again. */
export function commandFailure(command: CoordinatorCommand, error: unknown, words: FailureWords = {}): string {
  // The words were waiting when the connection changed under them (coordinator-sync.ts).
  if (error instanceof CancelledError) return '没发出去，原稿还在：连接换过了';
  if (command === 'send' && takeoverConflict(error)) return TAKEOVER_CHANGED;
  const why = errorWords(error);
  const lost = !words.unsent && answerLost(error);
  if (command === 'send')
    return lost ? `不确定送到没有，原稿还在。Thread 里没出现再发：${why}` : `没发出去，原稿还在：${why}`;
  if (command === 'create') return lost ? `不确定建成没有，列表里没出现再建：${why}` : `没有建成：${why}`;
  // Someone else's answer or the Router's cancel got there first; the page reads the group again.
  if (command === 'answer' && error instanceof ApiError && error.code === 'question_not_open')
    return '这一组问题已经答过或取消了，你的回答没有送出。页面上是现在的状态';
  const name = words.name ?? NAMES[command];
  return lost ? `不确定这次${name}成没成，以页面读回的状态为准：${why}` : `${name}没成功：${why}`;
}

/** Why words said to `to` (a Worker's name; the Router otherwise) were not cancelled: too late names who has them. */
export function cancelFailure(to: string | null, error: unknown): string {
  if (error instanceof ApiError && error.code === 'coordinator_message_already_sent')
    return `${to === null || to === 'router' ? 'Coordinator' : to} 已经收到，取消不了`;
  return commandFailure('cancel', error);
}
