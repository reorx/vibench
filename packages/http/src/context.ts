import type { AgentId } from './common.ts';

export interface ContextSession {
  id: string;
  name: string;
  router: boolean;
  n: number;
  archived: boolean;
  start: string;
  end: string | null;
  device: string;
  agent: string;
  model: string | null;
  observed: string | null;
}
export interface ContextDirectory {
  title: string;
  at: string;
  sessions: ContextSession[];
}
export type ContextBrief = { state: 'confirmed'; end: number } | { state: 'none' | 'unknown' };
export interface ContextRow {
  key: string;
  sid: string;
  at: string;
  turn: number | null;
  inferred?: boolean;
  kind: 'call' | 'result' | 'text' | 'event' | 'input' | 'compact' | 'clear' | 'system' | 'retry';
  source: 'native' | 'copy' | 'launch' | 'thread' | 'attempt';
  text: string;
  length: number;
  toolId?: string;
  tool?: string;
  failed?: boolean;
  omitted?: boolean;
  state?: string;
  pair?: string;
  preview?: string;
  candidates?: string[];
  evidence?: string;
  hits?: number[];
}
export interface ContextPage {
  rows: ContextRow[];
  first?: ContextRow;
  brief?: ContextBrief;
  before?: string;
  after?: string;
  availability: 'available' | 'offline' | 'timeout' | 'missing' | 'expired' | 'empty' | 'unavailable';
}
export interface ContextRecord {
  row: ContextRow;
  next?: number;
}
export interface ContextSearch {
  sid: string;
  query: string;
  before?: string;
  briefOnly?: boolean;
}

/** One thing that was in the context before the work began. `loaded` false: it takes its room at its first use. */
export interface ContextStartPart {
  kind: 'system' | 'tools' | 'instructions';
  /** As the device names it: a tool, a file's path, or what a total is of (`system_tools`). */
  name: string;
  tokens: number;
  loaded: boolean;
}
export interface ContextToolReturns {
  name: string;
  calls: number;
  tokens: number;
  /** At most three, the largest first; `text` is the call in a line, empty without arguments. */
  largest: { text: string; tokens: number }[];
}
/**
 * API 216: what the context of a session holds, counted on its device at the request. `available` alone has the
 * parts, which add up to `usedTokens`; the other states say why there are none.
 */
export type ContextMakeup = {
  agent: AgentId;
  model: string | null;
  effort: string | null;
  device: { id: string; name: string };
  windowTokens: number | null;
} & (
  | {
      state: 'available';
      usedTokens: number;
      /** Empty `parts`: only the total is known. */
      start: { tokens: number; parts: ContextStartPart[] };
      input: number;
      output: number;
      /** What stands for the time before a compaction. */
      summary: number;
      tools: ContextToolReturns[];
    }
  | {
      state: 'offline' | 'timeout' | 'failed' | 'missing' | 'expired' | 'empty' | 'compacted' | 'unsupported';
      usedTokens: number | null;
    }
);
