// A stand-in for Pi that runs as a real process: `--version`, `update` and `--mode rpc` as the note describes them
// (kb/notes/2026-12-25-pi-rpc-behavior.md). What a prompt does is in its text, as JSON (Step[]); any other text is
// answered with itself. Everything it was started with and every line it got goes to a file. The lines it writes are
// all made by `lines` below, which scripts/pi-surface.ts holds against those of the real Pi.
//
// Run by the program piProgram() writes: bun fake-pi.ts <dir> <Pi's own arguments>
import { appendFileSync, chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Report } from '../../src/agents/pi/extension.ts';

/** What a run does, in order; at its end it settles, after what has been queued meanwhile. */
export type Step =
  | { say: string; stopReason?: string; errorMessage?: string }
  | { line: Record<string, unknown> }
  /** Compacts before the run begins, for as long as nothing is queued. */
  | { compactFirst: true }
  /** Goes on once something is queued, or never but for an abort. */
  | { until: 'queued' | 'abort' }
  | { dialog: string }
  | { exit: number };

export interface FakePiScript {
  /** Merged into the report of the extension; null: it does not report. */
  report?: Partial<Report> | null;
  /** Merged into get_state; a null takes the field away. */
  state?: Record<string, unknown>;
  /** Written before the session is up. */
  early?: Record<string, unknown>[];
  /** Ends instead of starting. */
  startExit?: { code: number; stderr: string };
  /** It never gets ready. */
  silent?: boolean;
  models?: Record<string, unknown>[];
  /** Goes on when its stdin is closed. */
  stubborn?: boolean;
  /** How the texts it gets look in its queue. */
  expand?: Record<string, string>;
  /** `update --models` does not come to an end. */
  updateHangs?: boolean;
  /** What a compact command comes to. */
  compact?: 'refused' | 'held';
}

export interface Started {
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  /** The system prompt, when it was given as a file, and the mode of that file. */
  prompt?: { text: string; mode: number };
}

const MODEL = { provider: 'stub', id: 'opus-5-5', name: 'Stub Opus', reasoning: true, contextWindow: 200_000 };
const COMPACTED = { summary: 'What was said', tokensBefore: 1020, estimatedTokensAfter: 40 };
const USAGE = { input: 1000, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 1020, cost: { total: 0 } };

/** Every line it can write, by its fields. */
export const lines = {
  report: (report: Report) => ({
    type: 'extension_ui_request',
    id: 'u0',
    method: 'setStatus',
    statusKey: 'vibench',
    statusText: JSON.stringify(report),
  }),
  dialog: (method: string) => ({
    type: 'extension_ui_request',
    id: 'u1',
    method,
    title: 'Pick one',
    options: ['a', 'b'],
  }),
  answer: (id: string, command: string, data?: Record<string, unknown>) => ({
    id,
    type: 'response',
    command,
    success: true,
    ...(data && { data }),
  }),
  refusal: (id: string, command: string, error: string) => ({ id, type: 'response', command, success: false, error }),
  state: (sessionId: string, sessionFile: string) => ({
    model: MODEL as Record<string, unknown>,
    thinkingLevel: 'high',
    sessionId,
    sessionFile,
  }),
  agentStart: () => ({ type: 'agent_start' }),
  settled: (aborted: boolean) => ({ type: 'agent_settled', aborted }),
  queue: (steering: string[]) => ({ type: 'queue_update', steering, followUp: [] as string[] }),
  assistant: (text: string, stopReason = 'stop', errorMessage?: string) => ({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text }],
      provider: MODEL.provider,
      model: MODEL.id,
      stopReason,
      ...(errorMessage !== undefined && { errorMessage }),
      usage: USAGE,
    },
  }),
  compactionStart: (reason: string) => ({ type: 'compaction_start', reason }),
  compactionEnd: (reason: string, more: { aborted: boolean; errorMessage?: string; result?: object }) => ({
    type: 'compaction_end',
    reason,
    willRetry: false,
    ...more,
  }),
  toolEnd: (toolCallId: string, toolName: string, text: string, more: { isError?: boolean; details?: object } = {}) => ({
    type: 'tool_execution_end',
    toolCallId,
    toolName,
    isError: more.isError ?? false,
    durationMs: 5,
    result: { content: [{ type: 'text', text }], ...(more.details && { details: more.details }) },
  }),
  retryStart: (errorMessage: string) => ({
    type: 'auto_retry_start',
    attempt: 1,
    maxAttempts: 3,
    delayMs: 2000,
    errorMessage,
  }),
};

/** The environment a test reads back, and no other variable. */
const REPORTED_ENV = /^(?:(?:HTTP|HTTPS|ALL|NO)_PROXY|VIBENCH_.*)$/i;

/** Writes the program into dir (the same file each time: a new executable costs a scan) and returns its path. */
export function piProgram(dir: string, script: FakePiScript = {}): string {
  const path = join(dir, 'pi');
  if (!existsSync(path)) {
    writeFileSync(path, `#!/bin/sh\nexec '${process.execPath}' '${import.meta.path}' '${dir}' "$@"\n`);
    chmodSync(path, 0o755);
  }
  writeFileSync(join(dir, 'script.json'), JSON.stringify(script));
  writeFileSync(join(dir, 'started.jsonl'), '');
  writeFileSync(join(dir, 'frames.jsonl'), '');
  return path;
}

const linesOf = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean);
export const startedOf = (dir: string) =>
  linesOf(join(dir, 'started.jsonl')).map((line) => JSON.parse(line) as Started);
export const framesOf = (dir: string) =>
  linesOf(join(dir, 'frames.jsonl')).map((line) => JSON.parse(line) as Record<string, any>);

if (import.meta.main) await main(process.argv[2]!, process.argv.slice(3));

async function main(dir: string, args: string[]): Promise<void> {
  const script = JSON.parse(readFileSync(join(dir, 'script.json'), 'utf8')) as FakePiScript;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => REPORTED_ENV.test(name)));
  const file = args[args.indexOf('--system-prompt') + 1];
  const prompt =
    args.includes('--system-prompt') && file && existsSync(file)
      ? { text: readFileSync(file, 'utf8'), mode: statSync(file).mode & 0o777 }
      : undefined;
  appendFileSync(join(dir, 'started.jsonl'), `${JSON.stringify({ args, cwd: process.cwd(), env, prompt })}\n`);
  if (args[0] === '--version') return void process.stdout.write('1.10.0\n');
  if (args[0] === 'update') {
    if (script.updateHangs) setInterval(() => {}, 1000);
    return;
  }
  if (script.startExit) {
    process.stderr.write(script.startExit.stderr);
    process.exit(script.startExit.code);
  }
  rpc(dir, args, script);
}

function rpc(dir: string, args: string[], script: FakePiScript): void {
  const out = (line: Record<string, unknown>) => void process.stdout.write(`${JSON.stringify(line)}\n`);
  const valueOf = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const sessionId = valueOf('--session') ?? 'ses-1';
  let queue: string[] = [];
  /** A run or a compaction. */
  let busy = false;
  let aborted = false;
  /** Whoever waits for the queue to grow or for an abort. */
  let woken = Promise.withResolvers<void>();
  const wake = () => {
    woken.resolve();
    woken = Promise.withResolvers<void>();
  };
  let idle = Promise.withResolvers<void>();
  const rest = () => {
    busy = false;
    idle.resolve();
    idle = Promise.withResolvers<void>();
  };

  const until = async (ready: () => boolean) => {
    while (!aborted && !ready()) await woken.promise;
  };
  const play = async (text: string) => {
    for (const step of stepsOf(text)) {
      if (aborted) return;
      if ('say' in step) out(lines.assistant(step.say, step.stopReason, step.errorMessage));
      if ('line' in step) out(step.line);
      if ('dialog' in step) out(lines.dialog(step.dialog));
      if ('exit' in step) process.exit(step.exit);
      if ('until' in step) await until(() => step.until === 'queued' && queue.length > 0);
    }
  };
  const run = async (id: string, text: string) => {
    if (stepsOf(text).some((step) => 'compactFirst' in step)) {
      out(lines.compactionStart('threshold'));
      await until(() => queue.length > 0);
      out(lines.compactionEnd('threshold', { aborted, ...(!aborted && { result: COMPACTED }) }));
    }
    out(lines.answer(id, 'prompt', { disposition: 'started' }));
    out(lines.agentStart());
    await play(text);
    while (!aborted && queue.length) {
      const next = queue.shift()!;
      out(lines.queue(queue));
      await play(next);
    }
    out(lines.settled(aborted));
    rest();
  };

  const handle = async ({ id, type, message, ...command }: Record<string, any>) => {
    switch (type) {
      case 'get_state': {
        const state = { ...lines.state(sessionId, `/sessions/${sessionId}.jsonl`), ...script.state };
        const [provider, ...name] = (valueOf('--model') ?? 'stub/opus-5-5').split('/');
        if (!script.state?.model) state.model = { ...MODEL, provider, id: name.join('/') };
        return out(
          lines.answer(id, type, Object.fromEntries(Object.entries(state).filter(([, value]) => value !== null))),
        );
      }
      case 'get_available_models':
        return out(lines.answer(id, type, { models: script.models ?? [MODEL] }));
      case 'prompt': {
        if (message === '/handled') return out(lines.answer(id, type, { disposition: 'handled' }));
        if (busy) {
          queue.push(script.expand?.[message] ?? message);
          out(lines.queue(queue));
          out(lines.answer(id, type, { disposition: 'queued' }));
          return wake();
        }
        busy = true;
        aborted = false;
        return run(id, message);
      }
      case 'clear_queue': {
        const steering = queue;
        queue = [];
        out(lines.queue(queue));
        return out(lines.answer(id, type, { steering, followUp: [] }));
      }
      case 'abort': {
        const over = busy ? idle.promise : undefined;
        aborted = true;
        wake();
        await over;
        return out(lines.answer(id, type));
      }
      case 'compact': {
        out(lines.compactionStart('manual'));
        const words = 'Nothing to compact (session too small)';
        if (script.compact === 'refused') {
          out(lines.compactionEnd('manual', { aborted: false, errorMessage: `Compaction failed: ${words}` }));
          return out(lines.refusal(id, type, words));
        }
        aborted = false;
        busy = true;
        if (script.compact === 'held') await until(() => false);
        out(lines.compactionEnd('manual', { aborted, ...(!aborted && { result: COMPACTED }) }));
        rest();
        return out(
          aborted ? lines.refusal(id, type, 'Compaction cancelled') : lines.answer(id, type, COMPACTED),
        );
      }
    }
    if (type !== 'extension_ui_response') out(lines.refusal(id, String(type), `Unknown command: ${type} ${command}`));
  };

  for (const line of script.early ?? []) out(line);
  const servers = (JSON.parse(process.env.VIBENCH_PI_SESSION ?? '{}').servers ?? []) as { name: string }[];
  const report = {
    failed: [],
    tools: servers.map(({ name }) => `mcp__${name}__tool`),
    known: true,
    authenticated: true,
  };
  if (script.report !== null) out(lines.report({ ...report, ...script.report }));
  let unread = '';
  process.stdin.setEncoding('utf8').on('data', (chunk: string) => {
    const got = (unread + chunk).split('\n');
    unread = got.pop()!;
    for (const line of got) {
      appendFileSync(join(dir, 'frames.jsonl'), `${line}\n`);
      if (!script.silent) void handle(JSON.parse(line));
    }
  });
  process.stdin.on('end', () => {
    if (!script.stubborn) process.exit(0);
  });
  if (script.stubborn) setInterval(() => {}, 1000);
}

/** The steps in the text of a prompt. A text of Pi's own making around it is not one. */
function stepsOf(text: string): Step[] {
  return text.startsWith('[{') ? (JSON.parse(text) as Step[]) : [{ say: `echo: ${text}` }];
}
