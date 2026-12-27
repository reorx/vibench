// The recordings of Pi that the sessions package is tested with (packages/sessions/test/fixtures/README.md): the real Pi
// against the stubs, through the driver and the SessionManager, so the events are those the package is given.
// Run by pi-surface.ts --record=<dir>. Ids, times and paths are put in place of the real ones, the same every time: what
// differs between two recordings is what Pi does differently.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionEvent } from '@vibench/sessions';
import { PiDriver } from '../src/agents/pi/driver.ts';
import { DriverRegistry } from '../src/agents/registry.ts';
import { EventLog } from '../src/event-log.ts';
import { createLogger } from '../src/log.ts';
import { SessionManager } from '../src/session-manager.ts';
import { stubModel, stubPlace, stubTools } from '../test/support/pi-stubs.ts';

type Step = Record<string, unknown>;
const SESSION = 'as_recorded';
const START = Date.parse('2026-12-25T10:00:00.000Z');

/** A session at work: what is done to it and what it says become the steps. */
class Recording {
  readonly steps: Step[] = [];
  private inputs = 0;

  constructor(private readonly manager: SessionManager) {}

  readonly add = (event: SessionEvent) => void this.steps.push({ event: { name: event.name, payload: event.payload } });

  /** Its label is the letter that comes next. The result of the command is a step of its own, where it comes. */
  async send(text: string): Promise<void> {
    const label = String.fromCharCode(97 + this.inputs++);
    const inputId = `10000000-0000-4000-8000-${String(this.inputs).padStart(12, '0')}`;
    this.steps.push({ send: label, text, inputId });
    await this.manager.send({ sessionId: SESSION, text, inputId });
    this.steps.push({ receipt: label });
  }
  async interrupt(): Promise<void> {
    this.steps.push({ interrupt: true });
    await this.manager.interrupt({ sessionId: SESSION });
    this.steps.push({ interruptReceipt: true });
  }
  async compact(): Promise<void> {
    this.steps.push({ compact: true });
    await this.manager.compact({ sessionId: SESSION });
    this.steps.push({ compactReceipt: true });
  }

  /** Until so many messages of the type have come. */
  async seen(type: string, times: number): Promise<void> {
    const count = () => this.steps.filter((step) => messageOf(step)?.type === type).length;
    for (const deadline = Date.now() + 20_000; count() < times; await Bun.sleep(5))
      if (Date.now() > deadline) throw new Error(`no ${type} number ${times} in 20 s`);
  }
  ended = (times: number) => this.seen('vibench/turnEnded', times);
}

const messageOf = (step: Step) =>
  (step.event as { payload: { message?: Record<string, unknown> } } | undefined)?.payload.message;

const SCENES: { name: string; note: string; play: (r: Recording) => Promise<void> }[] = [
  {
    name: 'pi-tools',
    note: 'One turn: a file read, edited and written, a command that exits 3, then the reply.',
    async play(r) {
      const parts = [
        '@call read {"path":"a.txt"}',
        '@call edit {"path":"a.txt","edits":[{"oldText":"two","newText":"TWO\\nand a half"}]}',
        '@call write {"path":"b.txt","content":"hello\\n"}',
        '@call bash {"command":"cat b.txt; exit 3"}',
      ];
      await r.send(parts.join(' @then '));
      await r.ended(1);
    },
  },
  {
    name: 'pi-mid-turn',
    note: 'A turn, then one that takes a second input while its command runs.',
    async play(r) {
      await r.send('Hello');
      await r.ended(1);
      await r.send('@call bash {"command":"sleep 0.4; echo done"} @then Both are answered');
      await r.seen('message_end', 2);
      await r.send('And this one');
      await r.ended(2);
    },
  },
  {
    name: 'pi-interrupt',
    note: 'A command is interrupted with an input waiting: the turn ends, and the input is a turn of its own.',
    async play(r) {
      await r.send('@call bash {"command":"sleep 47; echo never"}');
      await r.seen('message_end', 1);
      await r.send('Go on');
      await r.interrupt();
      await r.ended(2);
    },
  },
  {
    name: 'pi-compact',
    note: 'Two turns, a compaction that is asked for, a turn that ends in one of its own, and one after it.',
    async play(r) {
      await r.send('Hello');
      await r.ended(1);
      await r.send('Hello again');
      await r.ended(2);
      await r.compact();
      await r.ended(3);
      await r.send('@tokens 190000');
      await r.ended(4);
      await r.send('What is left?');
      await r.ended(5);
    },
  },
  {
    name: 'pi-mcp',
    note: 'One turn that calls an MCP tool.',
    async play(r) {
      await r.send('@call mcp__vibench__slow_echo {"text":"hey"}');
      await r.ended(1);
    },
  },
  {
    name: 'pi-retry',
    note: 'The connection breaks and Pi asks again; the model is busy and Pi asks again; it refuses for good.',
    async play(r) {
      await r.send('@cut');
      await r.ended(1);
      await r.send('@fail 429');
      await r.ended(2);
      await r.send('@fail 401');
      await r.ended(3);
    },
  },
];

export async function record(pi: string, out: string): Promise<void> {
  mkdirSync(out, { recursive: true });
  const version = Bun.spawnSync([pi, '--version']).stdout.toString().trim();
  await Promise.all(
    SCENES.map(async ({ name, note, play }) => {
      const steps = await recorded(pi, play);
      const source = `Pi ${version}, a stub model, apps/dispatcher/scripts/pi-surface.ts --record`;
      writeFileSync(join(out, `${name}.json`), `${JSON.stringify({ agent: 'pi', source, note, steps }, null, 1)}\n`);
      console.log(`${name}.json: ${steps.length} steps`);
    }),
  );
}

async function recorded(pi: string, play: (r: Recording) => Promise<void>): Promise<Step[]> {
  const token = 'stub-token';
  const model = stubModel();
  const tools = stubTools(token, { slow_echo: 'echo:hey' });
  const at = stubPlace(model.url, { compaction: { keepRecentTokens: 10 }, retry: { baseDelayMs: 50 } });
  at.write(join(at.cwd, 'a.txt'), 'one\ntwo\nthree\n');
  const log = createLogger('error');
  const events = new EventLog();
  const manager = new SessionManager(
    new DriverRegistry([new PiDriver(() => pi, log, { stateDir: at.state })]),
    events,
    log,
  );
  const recording = new Recording(manager);
  events.online(recording.add);
  try {
    await manager.start({
      sessionId: SESSION,
      agent: 'pi',
      cwd: at.cwd,
      permissions: 'full',
      planMode: false,
      model: 'stub/big/one:free',
      effort: 'high',
      mcpServers: [{ name: 'vibench', url: tools.url, bearerTokenEnv: 'VIBENCH_STUB_TOKEN' }],
      env: { ...at.env, VIBENCH_STUB_TOKEN: token },
    });
    await play(recording);
    return withoutTraces(recording.steps, at.root);
  } finally {
    await manager.shutdownAll();
    model.stop();
    tools.stop();
    at.remove();
  }
}

/** The end of the process is not in it: stopping it is no part of a scene. */
function withoutTraces(steps: Step[], root: string): Step[] {
  const { agentSessionId } = (steps[0]!.event as { payload: { agentSessionId: string } }).payload;
  const turns = [...new Set(steps.flatMap((step) => (messageOf(step)?.turnId as string | undefined) ?? []))];
  const swaps: [string, string][] = [
    [agentSessionId, '00000000-0000-4000-8000-00000000000a'],
    ...turns.map((id, at): [string, string] => [id, `00000000-0000-4000-8000-${String(at + 1).padStart(12, '0')}`]),
    [root, '/tmp/vibench-fixture'],
  ];
  let text = JSON.stringify(steps)
    .replace(/"transcriptPath":"[^"]*"/, '"transcriptPath":"/tmp/vibench-fixture/agent/sessions/session.jsonl"')
    .replace(/"durationMs":[\d.]+/g, '"durationMs":5');
  for (const [real, ours] of swaps) text = text.replaceAll(real, ours);
  return (JSON.parse(text) as Step[]).map((step, at) =>
    step.event ? { event: { ts: new Date(START + at * 100).toISOString(), ...(step.event as object) } } : step,
  );
}
