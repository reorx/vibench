import type { VersionState } from './connection/version-gate.ts';
import type { ConnectionState } from './tunnel/connection.ts';
import {
  type ConnectionNotice,
  connectionView,
  isUp,
  LONG_OFFLINE_MS,
  type MenuLine,
  menuLine,
  PUSH_AWAY,
  RECONNECTED,
  RECONNECTING,
  unknownNotice,
} from './tunnel/connection-notice.ts';

// What the page shows of its connection, from the tunnel, the push channel, the versions and the
// browser (kb/plans/2026-12-04-hosted-direct-connect/connection-notices.md). A pure step: what it
// remembers from the last look goes in and comes out, time is passed in, and `wakeAt` says when to
// look again with nothing new. The words are in tunnel/connection-notice.ts; app/ConnectionSignals.tsx
// draws it.
//
// - A problem is not said for its first two seconds, counted from when the outage began (through its
//   retries and changes of reason) or, later, from coming back to the page after a while away.
// - Once said, a change is said at once; once both are well again, 已重新连接 for two seconds.
// - One notice: the tunnel's before the push channel's. The push channel counts its two seconds from
//   when the tunnel became ready, and meanwhile the tunnel's notice stays.

export interface SignalInput {
  /** The hosted page's connection; undefined on the Mac's own page. */
  tunnel: ConnectionState | undefined;
  /** Since when the push channel has been away; undefined while open, or while the page does not ask for it. */
  push: { downSince: number | undefined };
  versions: VersionState['status'];
  /** Vibench is being restarted for an update: the line across the top says so (lib/update-watch.ts). */
  updating: boolean;
  /** Since when the browser has said the network is gone. */
  offlineSince: number | undefined;
  /** When the page last came back from a long while away: what was down then gets its grace again. */
  quietFrom: number;
  now: number;
}

type Source = 'tunnel' | 'push';

export interface SignalMemory {
  /** The problem being said (or put away with ×): which of the two, and which state of it. */
  shown?: { source: Source; key: string };
  /** The key whose notice × put away. */
  dismissed?: string;
  restoredUntil?: number;
  quietFrom: number;
}

type ConnectionToast = ConnectionNotice & {
  /** The state it is of: a notice put away stays away while this does not change. */
  key: string;
  /** Has an ×: the host away, the relay out of reach or busy, the direct address out of reach. */
  heavy: boolean;
  restored?: boolean;
};

export interface ConnectionSignal {
  /** The colour of the top bar's edge (or the line) and of the menu button's dot. */
  level: 'none' | 'caution' | 'danger';
  /** The connection's notice, one at most. */
  toast: ConnectionToast | undefined;
  /** Writes whose outcome is unknown: its own notice, until 知道了. */
  unknown: ConnectionNotice | undefined;
  menu: MenuLine;
}

export interface SignalResult {
  signal: ConnectionSignal;
  memory: SignalMemory;
  /** When the output would change with no new input. */
  wakeAt: number | undefined;
}

const GRACE_MS = 2000;
const RESTORED_MS = 2000;

export const initialSignalMemory: SignalMemory = { quietFrom: 0 };

interface Problem {
  source: Source;
  key: string;
  since: number;
  heavy: boolean;
  notice: ConnectionNotice;
  /** When its words change by themselves (the countdown, two minutes offline). */
  changesAt?: number | undefined;
}

export function connectionSignal(input: SignalInput, memory: SignalMemory): SignalResult {
  const { tunnel, now } = input;
  const unknown = tunnel && unknownNotice(tunnel);
  const next: SignalMemory = { ...memory, quietFrom: input.quietFrom };
  // Back after a while away: what was said is not owed any more. What was put away stays so.
  if (input.quietFrom !== memory.quietFrom) {
    delete next.shown;
    delete next.restoredUntil;
  }
  const result = (
    level: ConnectionSignal['level'],
    toast: ConnectionToast | undefined,
    away: Source | undefined,
    wakeAt?: number,
  ): SignalResult => ({
    signal: { level, toast, unknown, menu: menuLine(tunnel, away) },
    memory: next,
    wakeAt,
  });

  const problem = problemOf(input);
  if (problem === 'elsewhere') {
    // A whole page, the version notice or the update says it: nothing is carried over to when it ends.
    delete next.shown;
    delete next.dismissed;
    delete next.restoredUntil;
    return result('none', undefined, undefined);
  }
  if (!problem) {
    if (next.shown) next.restoredUntil = now + RESTORED_MS;
    delete next.shown;
    delete next.dismissed;
    if (next.restoredUntil !== undefined && now >= next.restoredUntil) delete next.restoredUntil;
    const restored = next.restoredUntil !== undefined;
    return result(
      'none',
      restored ? { ...RECONNECTED, key: 'restored', heavy: false, restored: true } : undefined,
      undefined,
      next.restoredUntil,
    );
  }

  delete next.restoredUntil;
  const due = Math.max(problem.since, input.quietFrom) + GRACE_MS;
  // Said already: a change of reason, and the tunnel failing after the push channel, are said at once.
  const saidAlready = next.shown && (next.shown.source === problem.source || problem.source === 'tunnel');
  if (!saidAlready && now < due) {
    // The tunnel is back and the push channel not yet: its notice stays until the channel had its two seconds.
    if (next.shown?.source !== 'tunnel') return result('none', undefined, undefined, due);
    const held = { ...RECONNECTING, key: 'reconnecting', heavy: false };
    return result('caution', held, 'tunnel', due);
  }

  next.shown = { source: problem.source, key: problem.key };
  if (next.dismissed !== problem.key) delete next.dismissed;
  const toast = next.dismissed ? undefined : { ...problem.notice, key: problem.key, heavy: problem.heavy };
  return result(problem.notice.tone, toast, problem.source, problem.changesAt);
}

/** × on a heavy notice: only the colour stays, until the state is another one. */
export function dismissSignal(memory: SignalMemory): SignalMemory {
  const key = memory.shown?.key;
  return key !== undefined && HEAVY.has(key) ? { ...memory, dismissed: key } : memory;
}

const HEAVY = new Set([
  'host_offline',
  'host_offline_long',
  'relay_unreachable',
  'relay_refused',
  'busy',
  'direct_unreachable',
]);

/** What is wrong now, if anything; `elsewhere`: something else says it, and no notice is due. */
function problemOf(input: SignalInput): Problem | 'elsewhere' | undefined {
  const { tunnel, push, versions, updating, offlineSince, now } = input;
  if (updating) return 'elsewhere';
  if (tunnel) {
    if (tunnel.status === 'version_blocked') return 'elsewhere';
    const view = connectionView(tunnel, now);
    if (view.place !== 'app') return 'elsewhere';
    const since = earliest(offlineSince, view.banner ? (tunnel.downSince ?? tunnel.since) : undefined);
    if (view.banner) return tunnelProblem(tunnel, view.banner, since!, now);
    // The browser knows the network is gone before the tunnel can.
    if (since !== undefined && isUp(tunnel.status))
      return { source: 'tunnel', key: 'reconnecting', since, heavy: false, notice: RECONNECTING };
  }
  if (push.downSince === undefined || versions === 'mismatch' || versions === 'unreadable') return undefined;
  const since = Math.max(push.downSince, tunnel?.connectedAt ?? 0);
  return { source: 'push', key: 'push', since, heavy: false, notice: PUSH_AWAY };
}

function tunnelProblem(tunnel: ConnectionState, notice: ConnectionNotice, since: number, now: number): Problem {
  const long = tunnel.status === 'host_offline' && now - tunnel.since >= LONG_OFFLINE_MS;
  const key = tunnel.stopped ? 'relay_refused' : long ? 'host_offline_long' : tunnel.status;
  const changes: number[] = [];
  if (tunnel.status === 'host_offline' && !long) changes.push(tunnel.since + LONG_OFFLINE_MS);
  if (tunnel.retryAt !== undefined) {
    // The countdown says whole seconds left, rounded up, one at least.
    const seconds = Math.ceil((tunnel.retryAt - now) / 1000);
    if (seconds > 1) changes.push(tunnel.retryAt - (seconds - 1) * 1000);
  }
  return {
    source: 'tunnel',
    key,
    since,
    heavy: HEAVY.has(key),
    notice,
    changesAt: changes.length ? Math.min(...changes) : undefined,
  };
}

function earliest(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined) return b;
  return b === undefined ? a : Math.min(a, b);
}
