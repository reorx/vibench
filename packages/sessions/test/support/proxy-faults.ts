import { and, eq, notInArray } from 'drizzle-orm';
import { expect } from '@vibench/test-kit';
import { asCommands, asReplicaOutbox } from '../../src/remote/schema.ts';
import { asItems, asOutbox } from '../../src/schema.ts';
import { claude, type NativeEvent } from '../../src/testing.ts';
import { DEVICE, deviceEvents, ProxyWorld, rowsOf } from './proxy.ts';
import { copyOf, type TestDb } from './db.ts';
import { reply } from './requests.ts';

// The proxy under faults (sessions-on-device.md step 8, the property test; the two groups are
// test/proxy-faults-*.test.ts). A script of the user's (open, send,
// stop, time) and the agent's (start, answer the inputs it got, end when stopped) is drawn from a fixed seed;
// faults come between its steps. Group 1: the link drops, a command's answer is lost, the server restarts on
// its database, the device restarts on its store. Group 2 adds a server database and a device store gone back to
// an earlier commit (the device does its startup writes before it connects), and a command answered whose
// replica frames are lost before the store goes back. Seeds are fixed: a failure names the seed and the step.
// Phase 6 (issue-on-sessions.md step A6) adds the six new commands to the user's moves (a Reporter's plan added and
// answered with words, configure, compact, release, forget) and the three new events to what is told once.
// Last, a week goes by with every session over: both sides clear the input and output of the steps (step-details.ts),
// the faults of the group among it, and end with the same rows again.

/** The script's own input ids: the same in every run of a seed. */
const inputIdOf = (n: number) => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;

const PLAN = { kind: 'plan' as const, native: false, via: 'reporter' as const, plan: { plan: '1. change' } };
const message = (body: Record<string, unknown>): NativeEvent => ({ name: 'session.message', payload: { message: body } });
/** claude's manual compaction, start to end. */
const COMPACTION: NativeEvent[] = [
  message({ type: 'system', subtype: 'status', status: 'compacting' }),
  message({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 9000, post_tokens: 900 } }),
  claude.result(),
];

/**
 * The fixed seeds of a group: `count` from `first`. VIBENCH_PROXY_SEEDS=<n> runs n of them instead (a deeper run by
 * hand; the default keeps each file within the 5 seconds of kb/docs/reliability-checklist.md R3).
 */
export function seedsOf(first: number, count: number): number[] {
  const wanted = Number(process.env.VIBENCH_PROXY_SEEDS ?? count);
  return Array.from({ length: Number.isInteger(wanted) && wanted > 0 ? wanted : count }, (_, at) => first + at);
}
const STEPS = 40;
const DAY = 24 * 60 * 60_000;

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Fault =
  | 'none'
  | 'disconnect'
  | 'loseAnswer'
  | 'loseAcks'
  | 'restartServer'
  | 'restartDevice'
  | 'serverBack'
  | 'deviceBack'
  | 'answeredNoReplica';
// Group 1's device restarts are the script's (both runs, at a quiet moment); these come anywhere.
const GROUP1: Fault[] = ['disconnect', 'loseAnswer', 'loseAcks', 'restartServer'];
const GROUP2: Fault[] = [...GROUP1, 'restartDevice', 'serverBack', 'deviceBack', 'answeredNoReplica'];

/** The agent on the device: answers what its processes got, the way claude would. */
class Agent {
  private runner: unknown;
  private starts = new Map<string, number>();
  private stops = new Map<string, number>();
  private compactions = new Map<string, number>();
  private answered = new Set<string>();

  play(w: ProxyWorld, sessionIds: string[]): void {
    const runner = w.device.runner;
    if (runner !== this.runner) {
      // A new device: new processes.
      this.runner = runner;
      this.starts.clear();
      this.stops.clear();
      this.compactions.clear();
    }
    const device = runner.device(DEVICE);
    for (const id of sessionIds) {
      const starts = runner.of('start', id).length;
      if (starts > (this.starts.get(id) ?? 0) && device.sessions.get(id)?.alive) {
        this.starts.set(id, starts);
        w.emit(id, [claude.started()]);
      }
      const stops = runner.of('stop', id).length;
      if (stops > (this.stops.get(id) ?? 0)) {
        this.stops.set(id, stops);
        if (device.sessions.get(id)?.alive) w.emit(id, [claude.ended('stopped')]);
      }
      if (!device.sessions.get(id)?.alive) continue;
      const compactions = runner.of('compact', id).length;
      if (compactions > (this.compactions.get(id) ?? 0)) {
        this.compactions.set(id, compactions);
        w.emit(id, COMPACTION);
      }
      const inputs = runner
        .of('send', id)
        .map((command) => (command.payload as { inputId: string }).inputId)
        .filter((input) => !this.answered.has(input));
      if (!inputs.length) continue;
      for (const input of inputs) this.answered.add(input);
      w.emit(id, [
        claude.toolCall(`tool-${inputs[0]}`, 'Bash', { command: `pnpm test ${inputs[0]}` }),
        claude.toolResult(`tool-${inputs[0]}`, 'pass'),
      ]);
      w.emit(id, claude.turn({ inputs, reply: `got ${inputs.length}` }));
    }
  }
}

interface Run {
  w: ProxyWorld;
  sessions: string[];
  inputs: [string, string][];
  /** The Reporter's plans added, by session: answered ones are true. */
  plans: [string, string, boolean][];
  /** Sessions the user deleted (forget). */
  forgotten: string[];
  /** Per session, the device's last outbox id when a store or database went back: later ones must arrive. */
  marks: Map<string, number>;
  faults: Fault[];
  /** Every session stopped and a week on: both sides clear the old steps, faults among it; then nothing goes wrong. */
  clearSteps(): Promise<void>;
  /** Every session used once more, stopped, and a week on again. */
  useAll(): Promise<void>;
}

/** The device's last outbox id of a session (its store as it is now). */
const lastOutbox = (w: ProxyWorld, sessionId: string) =>
  deviceEvents(w, sessionId).reduce((max, event) => Math.max(max, event.id), 0);

/** Reads the replica page by page after the last id: numbers go up, none twice, the same as one read. */
function checkPaging(w: ProxyWorld, sessionId: string, where: string): void {
  const all = w.proxy.items(sessionId, { limit: 10_000 }).items.map((item) => item.id as number);
  const paged: number[] = [];
  let after = 0;
  for (;;) {
    const page = w.proxy.items(sessionId, { after, limit: 7 }).items.map((item) => item.id as number);
    if (!page.length) break;
    paged.push(...page);
    after = page.at(-1)!;
  }
  for (let at = 1; at < paged.length; at++) expect([where, paged[at]! > paged[at - 1]!]).toEqual([where, true]);
  expect([where, paged]).toEqual([where, all]);
}

type Mode = 'calm' | 'group1' | 'group2';

async function script(seed: number, mode: Mode): Promise<Run> {
  const random = mulberry32(seed);
  const pick = <T>(list: T[]): T => list[Math.floor(random() * list.length)]!;
  // The faults draw from their own numbers: the script is the same with and without them.
  const faultRandom = mulberry32(seed * 7_919 + 1);
  const pickFault = <T>(list: T[]): T => list[Math.floor(faultRandom() * list.length)]!;
  const w = await ProxyWorld.create();
  w.connect();
  await w.settle();
  const agent = new Agent();
  const run: Run = {
    w,
    sessions: [],
    inputs: [],
    plans: [],
    forgotten: [],
    marks: new Map(),
    faults: [],
    async clearSteps() {
      w.stepDetailDays = 7;
      w.restartServer();
      await allOver();
      await w.tick(8 * DAY);
      for (let n = 0; n < 8; n++) {
        w.clock.advance(1_000);
        // Each at its own pace: a side may be done before the other starts.
        if (faultRandom() < 0.5) w.device.tick();
        else w.proxy.tick();
        await fault(pickFault(mode === 'group1' ? GROUP1 : GROUP2));
        await settled();
      }
      await weekOn();
    },
    async useAll() {
      for (const id of run.sessions) if (!w.proxy.get(id)?.dead) w.send(id, 'a week on');
      await weekOn();
    },
  };
  const asking = new Set<string>();
  const openOne = () => {
    // Every other session asks about its requests (an Issue's); the others refuse them (a Coordinator's).
    const ask = (run.sessions.length + run.forgotten.length) % 2 === 0;
    const id = w.open({ ask });
    if (ask) asking.add(id);
    run.sessions.push(id);
  };
  const tx = (work: (tx: Parameters<Parameters<typeof w.server.db.transaction>[0]>[0]) => void): void =>
    w.server.db.transaction(work);
  const servers: TestDb[] = [];
  const stores: TestDb[] = [];
  let loseNext = false;
  // loseAcks: the acknowledgements to the device are lost for a few steps, then the connection breaks (they were
  // on their way): the device sends its rows and events again (review rl-p5-s8-rev S3: the users get each once).
  let acksLostFor = 0;
  const acksBack = () => {
    if (!w.dropDown) return;
    w.dropDown = undefined;
    acksLostFor = 0;
    w.disconnect();
    w.connect();
  };
  w.dropAnswer = () => {
    const lose = loseNext;
    loseNext = false;
    return lose;
  };
  const mark = () => {
    for (const id of run.sessions) run.marks.set(id, lastOutbox(w, id));
  };
  // The link up, a minute on, the agent has answered all it got: the same moment with faults and without.
  const quiet = async () => {
    loseNext = false;
    acksBack();
    if (!w.connected) w.connect();
    for (let round = 0; round < 2; round++) {
      await w.settle();
      agent.play(w, run.sessions);
      await w.tick(31_000);
    }
    await w.settle();
    agent.play(w, run.sessions);
    await w.settle();
  };

  const fault = async (kind: Fault) => {
    run.faults.push(kind);
    switch (kind) {
      case 'disconnect':
        w.disconnect();
        await w.settle();
        if (faultRandom() < 0.7) w.connect();
        return;
      case 'loseAnswer':
        loseNext = true;
        return;
      case 'loseAcks':
        if (w.dropDown) return;
        w.dropDown = (message) => message.kind === 'sessions.replica.ack' || message.kind === 'sessions.event.ack';
        acksLostFor = 1 + Math.floor(faultRandom() * 4);
        return;
      case 'restartServer':
        w.restartServer();
        return;
      case 'restartDevice':
        w.restartDevice();
        return;
      case 'serverBack': {
        const to = servers.length ? pickFault(servers) : undefined;
        if (!to) return;
                w.restartServer(copyOf(to));
        // The user's record went back with it: sessions it opened since are not the user's any more, those it
        // deleted since are again.
        run.sessions = run.sessions.filter((id) => w.proxy.get(id) !== undefined);
        run.sessions.push(...run.forgotten.filter((id) => w.proxy.get(id) !== undefined));
        run.forgotten = run.forgotten.filter((id) => w.proxy.get(id) === undefined);
        mark();
        return;
      }
      case 'deviceBack': {
        const to = stores.length ? pickFault(stores) : undefined;
        if (!to) return;
        // Back to an earlier commit; the Dispatcher's startup writes come before it connects.
        w.restartDevice(copyOf(to), { connect: false });
        await w.tick(1_000);
        w.connect();
        mark();
        return;
      }
      case 'answeredNoReplica': {
        const id = run.sessions.length ? pickFault(run.sessions) : undefined;
        if (!id || !w.connected) return;
        const before = copyOf(w.store);
        const what = faultRandom();
        // What the command did never reaches the replica: the frames of the session it is about are lost (a new
        // session's, for an open: review rl-p5-s8-rev B5).
        let lost = id;
        w.dropUp = (frame) => 'sessionId' in frame && frame.sessionId === lost;
                if (what < 0.4 && !w.proxy.get(id)?.dead)
          run.inputs.push([id, w.send(id, `lost ${run.inputs.length}`, inputIdOf(run.inputs.length))]);
        else if (what < 0.7) w.stop(id);
        else {
          openOne();
          lost = run.sessions.at(-1)!;
        }
        await w.settle();
        w.dropUp = undefined;
        w.restartDevice(before);
        mark();
        return;
      }
      case 'none':
        return;
    }
  };

  /** What is on the link gets there; lost acknowledgements come to their end. */
  const settled = async () => {
    await w.settle();
    if (acksLostFor > 0 && --acksLostFor === 0) {
      acksBack();
      await w.settle();
    }
  };

  /** No more faults: the link up, time goes by, the agent answers everything it got. */
  const calm = async (rounds: number) => {
    loseNext = false;
    acksBack();
    if (!w.connected) w.connect();
    for (let round = 0; round < rounds; round++) {
      await w.settle();
      agent.play(w, run.sessions);
      await w.tick(31_000);
    }
  };

  const allOver = async () => {
    await calm(2);
    for (const id of run.sessions) w.stop(id);
    await calm(2);
  };

  const weekOn = async () => {
    await allOver();
    for (let n = 0; n < 2; n++) await w.tick(8 * DAY);
    await w.tick(1_000);
  };

  /** The commands of phase 6, the user's: drawn from the script's numbers. */
  const phase6 = async () => {
    const what = random();
    const id = pick(run.sessions);
    const usable = !w.proxy.get(id)?.dead && !w.proxy.legacy(id);
    if (what < 0.3) {
      if (!asking.has(id) || !usable) return;
      const requestId = `plan-${run.plans.length}`;
      tx((t) => w.proxy.addRequest(t, id, { requestId, request: PLAN as never }));
      run.plans.push([id, requestId, false]);
    } else if (what < 0.55) {
      const plan = run.plans.find(([sessionId, , answered]) => !answered && run.sessions.includes(sessionId));
      if (!plan || w.proxy.get(plan[0])?.dead) return;
      plan[2] = true;
      const inputId = inputIdOf(run.inputs.length);
      const words = reply(null, {
        inputId,
        message: { text: `plan ${run.inputs.length}`, origin: 'plan_feedback', interrupt: false },
      });
      tx((t) => w.proxy.answer(t, plan[0], plan[1], words));
      run.inputs.push([plan[0], inputId]);
    } else if (what < 0.7) {
      tx((t) => w.proxy.configure(t, id, { afterHalt: random() < 0.5 ? 'wait' : 'resume' }));
    } else if (what < 0.82) {
      // Compared runs compact at the same quiet moment (refused while at work, by the package's rules).
      if (mode !== 'group2') await quiet();
      if (!usable) return;
      try {
        tx((t) => w.proxy.compact(t, id));
      } catch {
        // A session lost meanwhile (group 2): session_dead, as the user would be told.
      }
    } else if (what < 0.92) {
      if (mode !== 'group2') await quiet();
      tx((t) => w.proxy.release(t, id));
    } else {
      if (run.sessions.length < 2) return;
      if (mode !== 'group2') await quiet();
      tx((t) => w.proxy.forget(t, id));
      run.sessions = run.sessions.filter((other) => other !== id);
      run.forgotten.push(id);
    }
  };

  for (let n = 0; n < 2; n++) openOne();
  await w.settle();
  for (let step = 0; step < STEPS; step++) {
    const roll = random();
        if (roll < 0.27) {
      const id = pick(run.sessions);
      // A session the device lost is dead: the user does not send to it (send would throw session_dead).
      if (!w.proxy.get(id)?.dead)
        run.inputs.push([id, w.send(id, `input ${run.inputs.length}`, inputIdOf(run.inputs.length))]);
    } else if (roll < 0.45) agent.play(w, run.sessions);
    else if (roll < 0.6) await w.tick(pick([200, 1_000, 5_000, 31_000]));
    else if (roll < 0.63) {
      // A stop drops the commands never sent (by design): compared runs stop at the same quiet moment.
      if (mode !== 'group2') await quiet();
      w.stop(pick(run.sessions));
    } else if (roll < 0.65 && run.sessions.length < 4) openOne();
    else if (roll < 0.72) await phase6();
    else if (roll < 0.76) {
      // The device restarts and its processes die: compared runs do it at the same quiet moment (a process
      // killed at work changes what becomes of its inputs, by the package's rules).
      if (mode !== 'group2') await quiet();
      w.restartDevice();
      if (mode !== 'calm') run.faults.push('restartDevice');
    } else if (mode !== 'calm') await fault(pickFault(mode === 'group1' ? GROUP1 : GROUP2));
    await settled();
    // Commits to go back to (group 2 only; the number is drawn in every mode, so the script is the same).
    if (random() < 0.3 && mode === 'group2') {
      servers.push(copyOf(w.server));
      stores.push(copyOf(w.store));
    }
    if (run.sessions.length) checkPaging(w, pick(run.sessions), `seed ${seed} step ${step}`);
  }
  await calm(12);
  return run;
}

/** What the user ends with: each session's state, each input's outcome and its items on the device. */
function outcome(run: Run) {
  const { w } = run;
  return {
    sessions: run.sessions.map((id) => {
      const state = w.proxy.get(id)!;
      return { id, status: state.status, stopRequested: state.stopRequested, dead: state.dead, working: state.working };
    }),
    inputs: run.inputs.map(([sessionId, input]) => ({
      input,
      delivery: w.proxy.input(sessionId, input)?.delivery,
      onDevice: w.store.db
        .select()
        .from(asItems)
        .where(and(eq(asItems.sessionId, sessionId), eq(asItems.inputUuid, input)))
        .all().length,
    })),
  };
}

/**
 * A session neither side lists at the reconnection, by design (spec question 3: the hello lists what is not over
 * on the device, the welcome what is not over on the server; line 255: such a session is caught by `base` the
 * next time it changes). After a database went back it can stay behind until then:
 * - the device's store went back from before it, and the server has it ended with nothing in line: the server
 *   learns it is gone when it is used again (session_not_found), the replica keeps it as it ended;
 * - the server's database went back, and the device has it ended with every change acknowledged (by the server
 *   as it was before): the replica stays at the server's older copy of it.
 * Only these are left out of comparing the rows; the proxy reads them as ended.
 */
function unlisted(run: Run, sessionId: string): boolean {
  const { w } = run;
  const replica = rowsOf(w, sessionId).replica.session;
  const serverOver =
    replica?.status === 'ended' &&
    replica.recovering === null &&
    replica.usage === null &&
    w.syncRow(sessionId)?.partialSeq === null &&
    w.commandRows(sessionId).every((row) => row.state !== 'pending' && row.state !== 'sent');
  if (!serverOver) return false;
  const onDevice = w.device.sessions.get(sessionId);
  if (onDevice === undefined) return true;
  const sync = w.store.client.prepare('SELECT change_seq, acked_seq FROM as_sync WHERE session_id = ?').get(sessionId) as
    | { change_seq: number; acked_seq: number }
    | undefined;
  // As the device's hello leaves it out (sync.ts hello): ended, not coming back, no quota wait, every change and
  // event acknowledged.
  const usage = w.store.client.prepare('SELECT usage FROM as_sessions WHERE id = ?').get(sessionId) as {
    usage: string | null;
  };
  const events = w.store.client
    .prepare("SELECT count(*) AS n FROM as_outbox WHERE session_id = ? AND state IN ('waiting', 'ready')")
    .get(sessionId) as { n: number };
  const deviceOver =
    onDevice.status === 'ended' &&
    !onDevice.recovering &&
    usage.usage === null &&
    events.n === 0 &&
    sync !== undefined &&
    sync.change_seq === sync.acked_seq;
  if (!deviceOver) return false;
  expect([sessionId, w.proxy.get(sessionId)?.status]).toEqual([sessionId, 'ended']);
  return true;
}

function checkCommon(run: Run, seed: number): void {
  const { w } = run;
  const where = `seed ${seed} (${run.faults.join(', ')})`;
  expect([where, w.rejected]).toEqual([where, []]);
  // Each input at most one item on the device.
  for (const input of outcome(run).inputs)
    expect([where, input.input, input.onDevice <= 1]).toEqual([where, input.input, true]);
  // No event twice to the users; the replica never older than an event handed over.
  const taken = w.taken();
  expect([where, new Set(taken.map((event) => event.id)).size]).toEqual([where, taken.length]);
  expect([where, w.violations]).toEqual([where, []]);
  // The proxy reads what the device's own package reads.
  for (const id of run.sessions) {
    if (w.syncRow(id)?.lost) continue;
    if (unlisted(run, id)) continue;
    expect([where, id, w.proxy.get(id)]).toEqual([where, id, w.device.sessions.get(id)]);
        for (const [sessionId, input] of run.inputs) {
      if (sessionId !== id) continue;
            const onDevice = w.device.sessions.input(id, input);
      // An input the device never got (its send cancelled by a stop, or lost with the store) reads failed; one
      // the server's database went back from before it was sent the user does not know of either.
      if (onDevice === undefined)
        expect([where, input, [undefined, 'failed'].includes(w.proxy.input(id, input)?.delivery)]).toEqual([
          where,
          input,
          true,
        ]);
      else expect([where, input, w.proxy.input(id, input)]).toEqual([where, input, onDevice]);
    }
  }
  // A session the user deleted: nothing of it on the server, its forget answered (deleted with its answer).
  for (const id of run.forgotten) {
    if (run.sessions.includes(id)) continue;
    expect([where, id, w.proxy.get(id), w.commandRows(id)]).toEqual([where, id, undefined, []]);
  }
  // Every command at an end.
  const open = w.server.db
    .select()
    .from(asCommands)
    .all()
    .filter((row) => row.state === 'pending' || row.state === 'sent');
  expect([where, open]).toEqual([where, []]);
}


/** What the users were told twice, each thing by what it is about (a run, a turn, an input, a wait). */
function toldTwice(run: Run): string[] {
  const seen = new Set<string>();
  const twice: string[] = [];
  const once = (key: string) => {
    if (seen.has(key)) twice.push(key);
    seen.add(key);
  };
  for (const event of run.w.taken()) {
    const at = `${event.sessionId} ${event.kind}`;
    switch (event.kind) {
      case 'started':
      case 'ended':
      case 'start_failed':
        once(`${at} run ${event.runSeq}`);
        break;
      case 'turn_ended':
        once(`${at} turn ${event.turn}`);
        for (const input of event.inputs) once(`handled ${input}`);
        break;
      case 'settled':
        once(`${at} ${event.busySeq}`);
        break;
      case 'input_failed':
      case 'input_unknown':
        once(`${at} ${event.input}`);
        break;
      case 'waiting':
      case 'resumed':
        once(`${at} ${event.waitSeq}`);
        break;
      case 'recovery_failed':
        once(`${at} run ${event.endRunSeq}`);
        break;
      case 'request':
        once(`${at} ${event.request}`);
        break;
      case 'request_closed':
        once(`${at} ${event.request}`);
        break;
      case 'input_delivered':
        once(`${at} ${event.input}`);
        break;
    }
  }
  return twice;
}

/** The old steps cleared, whatever went wrong meanwhile: none left whole, the same rows on both sides. */
function checkCleared(run: Run, seed: number): void {
  checkCommon(run, seed);
  const where = `seed ${seed} cleared (${run.faults.join(', ')})`;
  for (const id of run.sessions) {
    if (run.w.syncRow(id)?.lost) continue;
    const { device, replica } = rowsOf(run.w, id);
    expect([where, id, replica]).toEqual([where, id, device]);
    const whole = replica.items.filter((item) => item.kind === 'tool_call' && !(item.detail as { cleared?: true }).cleared);
    expect([where, id, whole]).toEqual([where, id, []]);
  }
}

/** The seed's run without faults: what group 1 compares with. */
export const calmOutcome = async (seed: number) => outcome(await script(seed, 'calm'));

/** Group 1: the link, lost answers, a server restart anywhere; the same as without them. */
export async function group1(seed: number, calm: Awaited<ReturnType<typeof calmOutcome>>): Promise<void> {
  const run = await script(seed, 'group1');
  checkCommon(run, seed);
  const where = `seed ${seed} (${run.faults.join(', ')})`;
  // Each input once on the device, delivered, as without faults.
  expect([where, outcome(run)]).toEqual([where, calm]);
  // The users get each thing once: not twice under another key (the outbox's own key is unique by its index;
  // review rl-p5-s8-rev S3). How the inputs fall into turns may differ from the calm run's.
  expect([where, toldTwice(run)]).toEqual([where, []]);
  for (const id of run.sessions) {
    const rows = rowsOf(run.w, id);
    expect([where, id, rows.replica]).toEqual([where, id, rows.device]);
  }
  await run.clearSteps();
  checkCleared(run, seed);
}

/** Group 2's run with only the checks common to both groups (test/proxy-diverged.test.ts reads KI-152's case). */
export async function group2Run(seed: number): Promise<Run> {
  const run = await script(seed, 'group2');
  checkCommon(run, seed);
  return run;
}

/** Group 2: and databases going back. */
export async function group2(seed: number): Promise<void> {
  const run = await script(seed, 'group2');
  checkCommon(run, seed);
  const { w } = run;
  const where = `seed ${seed} (${run.faults.join(', ')})`;
  for (const id of run.sessions) {
    const sync = w.syncRow(id)!;
    if (sync.lost || unlisted(run, id)) continue;
    // The replica is the device's rows.
    const rows = rowsOf(w, id);
    expect([where, id, rows.replica]).toEqual([where, id, rows.device]);
    // Every event the device made after the last going back reached the users once.
    const after = run.marks.get(id) ?? 0;
    const replica = new Map(
      w.server.db
        .select()
        .from(asReplicaOutbox)
        .where(eq(asReplicaOutbox.sessionId, id))
        .all()
        .map((row) => [row.dedupeKey, row.id]),
    );
    const taken = w.taken().map((event) => event.id);
    for (const event of deviceEvents(w, id).filter((event) => event.id > after)) {
      const stored = replica.get(`dev:${event.uid}`);
      expect([where, id, event.kind, stored !== undefined]).toEqual([where, id, event.kind, true]);
      expect([where, id, event.kind, taken.filter((taken) => taken === stored).length]).toEqual([
        where,
        id,
        event.kind,
        1,
      ]);
    }
    // And nothing waits on the device to go up.
    const unsent = w.store.db
      .select()
      .from(asOutbox)
      .where(and(eq(asOutbox.sessionId, id), notInArray(asOutbox.state, ['consumed', 'void'])))
      .all();
    expect([where, id, unsent]).toEqual([where, id, []]);
  }
  await run.clearSteps();
  // A session behind since a database went back is caught by its next change (unlisted).
  await run.useAll();
  checkCleared(run, seed);
}
