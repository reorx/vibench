// A LocalRunner on a device store of its own, for the tests that start a session without the Dispatcher around it
// (since B10 the local runner is the only thing that starts sessions). Events the sessions report go to `events`
// (the package's intake is not what these tests are about); the caller closes `close()`.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { SessionEvent } from '@vibench/sessions';
import { ClaudeGuard } from '../../src/agents/claude/guard.ts';
import type { AgentDriver } from '../../src/agents/interface.ts';
import { DriverRegistry } from '../../src/agents/registry.ts';
import { LocalRunner, type LocalRunnerOptions } from '../../src/local-runner.ts';
import { createLogger, type Logger } from '../../src/log.ts';
import { DEFAULT_DEADLINES, defaultPrivacy, type AgentDeadlines, type PrivacyOptions } from '../../src/privacy.ts';
import { openDeviceStore } from '../../src/session-store.ts';

export const DEVICE = 'dsp_test';

export interface LocalRunnerSetup {
  /** A directory of its own for the store, the guard's home, the Vibench home and the attachments. */
  dir: string;
  drivers: AgentDriver[];
  terminal?: LocalRunnerOptions['terminal'];
  privacy?: PrivacyOptions;
  deadlines?: AgentDeadlines;
  guard?: ClaudeGuard;
  log?: Logger;
  claudeAuthReapFailed?: boolean;
}

export function localRunner(setup: LocalRunnerSetup) {
  const { dir } = setup;
  mkdirSync(join(dir, 'home'), { recursive: true });
  const log = setup.log ?? createLogger('error');
  const store = openDeviceStore(join(dir, 'sessions.sqlite'), { log });
  if (store.state !== 'ready') throw new Error(store.reason);
  const guard = setup.guard ?? new ClaudeGuard(join(dir, 'home'));
  const runner = new LocalRunner({
    deviceId: DEVICE,
    db: store.db,
    drivers: new DriverRegistry(setup.drivers),
    terminal: setup.terminal,
    guard,
    log,
    privacy: setup.privacy ?? { ...defaultPrivacy(join(dir, 'home'), {}), locations: [] },
    deadlines: setup.deadlines ?? DEFAULT_DEADLINES,
    place: { vibenchHome: join(dir, 'vibench'), serverHost: '127.0.0.1' },
    attachmentRoot: join(dir, 'attachments'),
    claim: () => {},
    stopping: () => false,
    claudeAuthReapFailed: () => setup.claudeAuthReapFailed ?? false,
    onFailure: () => {},
  });
  const events: SessionEvent[] = [];
  runner.events.online((event) => events.push(event));
  return {
    runner,
    guard,
    events,
    close: () => store.close(),
    /** The first event of this name (the count-th), once the session has reported it. */
    async waitForEvent(name: SessionEvent['name'], count = 1, timeoutMs = 5000): Promise<SessionEvent> {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = events.filter((event) => event.name === name)[count - 1];
        if (found) return found;
        await Bun.sleep(5);
      }
      throw new Error(`timed out waiting for ${name} #${count}`);
    },
  };
}
