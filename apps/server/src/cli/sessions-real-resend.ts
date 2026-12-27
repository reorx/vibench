// The resend scenario of sessions-real.ts (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「测试与验证」
// C4a): an input sent to a running session while the connection to its device is cut, once at each of the three
// moments the server cannot tell apart from the outside, and what must hold after the connection is back.
//
//   before_write  the command is not written yet: the server finds the device gone and keeps it
//   after_write   the command is written and may have run, its answer is lost
//   after_reply   the answer came and was taken, the replica of what it made did not
//
// The cut is made on the server's side, in process: sendCommand of the gateway and the way up for the device's
// frames are wrapped for one send, so that the moment is exact. Pure of the rest of the script, so that the
// fake dispatcher can run it (test/sessions-real-resend.test.ts).
import type { AgentId, SessionsUpMessage } from '@vibench/protocol';
import type { DispatcherGateway } from '../gateway/gateway.ts';

export const CUT_POINTS = ['before_write', 'after_write', 'after_reply'] as const;
export type CutPoint = (typeof CUT_POINTS)[number];

/** Not a code the Dispatcher exits on (protocol CLOSE_CODES): it reconnects. 1012 is "service restart". */
const CLOSE_CODE = 1012;

export interface CutRig {
  gateway: Pick<DispatcherGateway, 'sendCommand' | 'disconnect'>;
  agentSessions: { onFrame(deviceId: string, frame: SessionsUpMessage): void };
  deviceId: string;
}

export interface Cut {
  /** The connection has been cut. */
  fired: Promise<void>;
  /** Puts back what the cut wrapped; also when it never fired. */
  restore(): void;
}

/** Cuts the connection to the device once, at `point` of the next sessions.send. */
export function cutNextSend(rig: CutRig, point: CutPoint): Cut {
  const { gateway, agentSessions } = rig;
  const sendCommand = gateway.sendCommand;
  const onFrame = agentSessions.onFrame;
  let armed = true;
  let swallowing = false;
  let fire!: () => void;
  const fired = new Promise<void>((done) => {
    fire = done;
  });
  const cut = () => {
    gateway.disconnect(rig.deviceId, CLOSE_CODE);
    swallowing = false;
    fire();
  };
  const restore = () => {
    gateway.sendCommand = sendCommand;
    agentSessions.onFrame = onFrame;
  };

  // What the device pushes while the send is in flight does not reach the replica: it is not taken and not
  // acknowledged, so the device pushes it again after the reconnect, as it would after a frame lost on the way.
  agentSessions.onFrame = function (this: unknown, deviceId, frame) {
    if (swallowing && deviceId === rig.deviceId && (frame.kind === 'sessions.replica' || frame.kind === 'sessions.event'))
      return;
    return onFrame.call(agentSessions, deviceId, frame);
  };
  gateway.sendCommand = function (this: unknown, ...args: Parameters<typeof sendCommand>) {
    const send = () => sendCommand.apply(gateway, args);
    if (!armed || args[1] !== 'sessions.send') return send();
    armed = false;
    // Only this send: the retry after the reconnect goes through as it is.
    gateway.sendCommand = sendCommand;
    if (point === 'before_write') {
      cut();
      return send();
    }
    if (point === 'after_write') {
      const outcome = send();
      cut();
      return outcome;
    }
    swallowing = true;
    return send().then((outcome) => {
      // After what the caller does with the answer, which is a microtask on this promise.
      setImmediate(cut);
      return outcome;
    });
  } as typeof sendCommand;
  return { fired, restore };
}

/**
 * How many inputs of a native record carry the token: claude's `user` records (a tool result is one too, but has
 * no text of the input), codex's and pi's user messages, agy's USER_INPUT steps. Each is one input the agent was given.
 */
export function inputsInRecord(agent: AgentId, record: string, token: string): number {
  let found = 0;
  for (const line of record.split('\n').filter(Boolean)) {
    const entry = JSON.parse(line) as {
      type?: string;
      message?: { role?: string };
      payload?: { type?: string; role?: string };
    };
    const user = {
      claude: entry.type === 'user',
      codex: entry.type === 'response_item' && entry.payload?.type === 'message' && entry.payload.role === 'user',
      agy: entry.type === 'USER_INPUT',
      pi: entry.type === 'message' && entry.message?.role === 'user',
    };
    if (user[agent] && JSON.stringify(entry).includes(token)) found++;
  }
  return found;
}

/** What the run saw of one input after the connection was back. */
export interface ResendFacts {
  /** How many times the agent's own record has the input. */
  inRecord: number;
  /** The rows of the device's store with the input's id. */
  itemsOnDevice: number;
  /** The rows of the server's replica with it. */
  itemsOnServer: number;
  /** What the server says of the input (Sessions.input). */
  delivery: string | undefined;
}

/** What does not hold of an input sent across a cut; empty when all does. */
export function resendProblems(point: CutPoint, facts: ResendFacts): string[] {
  const problems: string[] = [];
  if (facts.inRecord !== 1)
    problems.push(`${point}: the agent's record has the input ${facts.inRecord} times, not once`);
  if (facts.itemsOnDevice !== 1)
    problems.push(`${point}: the device's store has ${facts.itemsOnDevice} items for the input id`);
  if (facts.itemsOnServer !== 1)
    problems.push(`${point}: the server's replica has ${facts.itemsOnServer} items for the input id`);
  if (facts.delivery !== 'delivered')
    problems.push(`${point}: the input is ${facts.delivery ?? 'unknown'}, not delivered`);
  return problems;
}
