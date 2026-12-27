import type { SessionRetry } from './api/types.ts';

// What a session says while its agent tries the model again by itself, in the places that otherwise say it is at
// work (kb/plans/2026-12-22-codex-reconnect/index.md). It goes by the kind of cause: the agent's own words change.

export interface RetryWords {
  /** Why and what it does, where there is room; the time goes behind it. */
  long: string;
  /** What it does, for a chip and a lamp. */
  short: string;
}

/**
 * agent: the one of the session, which says whose service it is. Codex has ChatGPT; Pi has many providers, and which
 * one it is is not told. A cause this page does not know yet reads as an error, not as a network to look into.
 */
export function retryWords({ cause }: Pick<SessionRetry, 'cause'>, agent: string | undefined): RetryWords {
  const codex = agent === 'codex';
  if (cause === 'unreachable') return { long: `连不上${codex ? ' ChatGPT' : '模型服务'}，正在重连`, short: '正在重连' };
  if (cause === 'overloaded') return { long: '模型满载，正在重试', short: '正在重试' };
  return { long: `${codex ? 'ChatGPT ' : '模型服务'}出错，正在重试`, short: '正在重试' };
}
