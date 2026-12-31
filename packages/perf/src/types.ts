import type { StallLine } from './stalls.ts';

export const SOURCES = ['server', 'device', 'page'] as const;
export type Source = (typeof SOURCES)[number];
export type Via = 'w' | 't';
export const OPERATIONS = ['request', 'work', 'command', 'startup', 'page'] as const;
export type OperationKind = (typeof OPERATIONS)[number];
export const SPANS = [
  'receive',
  'handle',
  'save',
  'device',
  'gzip',
  'send',
  'road',
  'draw',
  'queue',
  'agent',
  'config',
  'open',
  'read',
  'check',
  'backup',
  'migrate',
  'processes',
  'sessions',
  'connect',
  'handshake',
  'align',
  'hello',
] as const;
export type SpanName = (typeof SPANS)[number];
export type Span = [name: SpanName, offsetMs: number, ms: number, parent: number, detail?: string];
export type Blocked = [offsetMs: number, ms: number, name: string];
export type Frame = [fn: string, file: string, line: number, percent: number];
export type Timing = [count: number, totalMs: number, maxMs: number];
export const BUCKETS_MS = [10, 25, 50, 100, 250, 500, 1000, 2500] as const;
export type Requests = [...Timing, buckets: number[]];
export type Query = [...Timing, rows: number];
export type SlowQuery = [hash: string, count: number, totalMs: number, rows: number];
export interface ErrorCount {
  /** Registered route or operation when different from the error name. */
  operation?: string;
  message: string;
  name: string;
  code: string;
  count: number;
  /** Total attempts in this minute, including successes. */
  total: number;
}
interface Base {
  source: Source;
  /** Unix milliseconds. Minute start, operation start, or stall detection time. */
  at: number;
  v: string;
}
export interface Metrics {
  up: number;
  cpuMs: number | null;
  waitMs: number | null;
  readMb: number | null;
  wroteMb: number | null;
  memMb: number | null;
  heapMb: number | null;
  objects?: Record<string, number>;
  size?: { dbMb: number; walMb: number; entries: number };
}
export interface MinuteRecord extends Base, Metrics {
  kind: 'minute';
  /** Older Server files sampled sub-second stalls. */
  allStalls400?: true;
  /** Key is via + space + route. Other maps use registered names. */
  req: Record<string, Requests>;
  work: Record<string, Timing>;
  cmd: Record<string, Timing>;
  stall: Timing;
  err: ErrorCount[];
  sql: Record<string, Query>;
}
export interface SqlRecord extends Base {
  kind: 'sql';
  text: Record<string, string>;
}
interface Timed extends Base {
  /** Compare blocked intervals only on the same recorder's monotonic clock. */
  clock?: string;
  mono?: number;
}
export interface SlowRecord extends Timed {
  kind: OperationKind;
  name: string;
  via?: Via;
  ms: number;
  spans: Span[];
  blocked: Blocked[];
  sql: SlowQuery[];
  bytes?: number;
  cut?: boolean;
}
export interface StallRecord extends Timed, StallLine {
  kind: 'stall';
  sql: SlowQuery[];
  /** null when sampling is unavailable. */
  stack: Frame[] | null;
}
export interface StallHit extends Base {
  source: 'server';
  kind: 'stallHit';
  ms: number;
}
export type PerfRecord = StallHit | MinuteRecord | SqlRecord | SlowRecord | StallRecord;
