import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentId } from '@vibench/protocol';
import type { SessionEvent } from '../../src/runner.ts';

// The native message sequences recorded against a real claude, codex, agy and pi (test/fixtures/, README.md says
// how each was made). A step is the package's send
// of an input, the send command's result, an interrupt and its result, or a protocol event.

type FixtureStep =
  | { send: string; text: string; inputId: string | null }
  | { receipt: string }
  | { interrupt: true }
  | { interruptReceipt: true }
  // Recorded in the sixth period's A0 (README.md): an answer, a stop, a compaction, a task stopped, and their results.
  | { answer: string; response: Record<string, unknown> }
  | { answerReceipt: string }
  | { stop: true }
  | { stopReceipt: true }
  | { compact: true }
  | { compactReceipt: true }
  | { stopTask: string }
  | { stopTaskReceipt: true }
  | { event: { name: SessionEvent['name']; ts: string; payload: Record<string, unknown> } };

export interface Fixture {
  agent: AgentId;
  source: string;
  note: string;
  steps: FixtureStep[];
}

export type FixtureName =
  | 'claude-idle'
  | 'claude-mid-turn'
  | 'claude-two-at-once'
  | 'claude-error'
  | 'claude-interrupt-tool'
  | 'claude-interrupt-early'
  | 'claude-background'
  | 'claude-tasks'
  | 'claude-task-outputs'
  | 'claude-replies'
  | 'claude-resume-lost-task'
  | 'claude-compact'
  | 'codex-turns'
  | 'codex-interrupt'
  | 'codex-no-phase'
  | 'agy-tools'
  | 'agy-mid-turn'
  | 'agy-interrupt'
  | 'agy-compact'
  | 'agy-mcp'
  | 'agy-background'
  | 'pi-tools'
  | 'pi-mid-turn'
  | 'pi-interrupt'
  | 'pi-compact'
  | 'pi-mcp'
  | 'pi-retry'
  | 'claude-question'
  | 'claude-question-interrupt'
  | 'claude-question-stop'
  | 'claude-plan'
  | 'codex-plan';

export function loadFixture(name: FixtureName): Fixture {
  return JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', `${name}.json`), 'utf8')) as Fixture;
}

/** The fixture's protocol events with seqs from 1, for a session of the given id. */
export function fixtureEvents(fixture: Fixture, sessionId = 'as_fixture'): SessionEvent[] {
  let seq = 0;
  return fixture.steps.flatMap((step) =>
    'event' in step ? [{ kind: 'event', sessionId, seq: ++seq, ...step.event } as SessionEvent] : [],
  );
}

/** The ids of the fixture's sends by label. */
export function inputIdsOf(fixture: Fixture): Record<string, string | null> {
  return Object.fromEntries(fixture.steps.flatMap((step) => ('send' in step ? [[step.send, step.inputId]] : [])));
}

export const messageOf = (event: SessionEvent): Record<string, unknown> =>
  event.name === 'session.message' ? event.payload.message : {};
