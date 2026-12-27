import { OWNER } from '@vibench/coordinator';
import type { Item } from '@vibench/http';
import type { SessionsApi } from '@vibench/sessions';
import type { WebEvent, WebEventBus } from '../bus.ts';
import type { Logger } from '../logger.ts';
import type { StallWatch } from '@vibench/perf';
import type { CoordinatorService } from './coordinators.ts';

export type CoordinatorPushSchedule = (flush: () => void) => () => void;

const schedulePush: CoordinatorPushSchedule = (flush) => {
  const timer = setTimeout(flush, 40);
  timer.unref();
  return () => clearTimeout(timer);
};

export function attachCoordinatorPush(
  service: CoordinatorService,
  sessions: SessionsApi,
  bus: WebEventBus,
  logger: Logger,
  stalls: StallWatch,
  schedule = schedulePush,
): () => void {
  const pending = new Map<string, () => void>();

  const changed = (id: string) => {
    if (pending.has(id)) return;
    pending.set(
      id,
      schedule(() => {
        pending.delete(id);
        try {
          stalls.run('push coordinator.updated', () => {
            const event = service.updated(id);
            if (event) bus.publish([event]);
          });
        } catch (error) {
          logger.warn('could not publish Coordinator update', { id, error: String(error) });
        }
      }),
    );
  };

  const unsubscribeCoordinator = service.coordinators.onChange(changed);
  const unsubscribeSessions = sessions.onChange(({ owner, sessionId, session, created, updated }) => {
    if (owner !== OWNER) return;
    // Every event of the Agent brings one of these, many a second: nothing to show, no summary worked out.
    if (!session && !created.length && !updated.length) return;
    const registration = service.sessionOwner(sessionId);
    if (!registration) return;
    changed(registration.coordinatorId);

    stalls.run('push session.item', () => {
      const events: WebEvent[] = [];
      for (const [type, ids] of [
        ['session.item.created', created],
        ['session.item.updated', updated],
      ] as const) {
        for (const id of ids) {
          const item = sessions.item(sessionId, id, { detail: false });
          if (item) events.push({ type, sessionId, item: item as Item });
        }
      }
      bus.publish(events);
    });
  });

  return () => {
    unsubscribeCoordinator();
    unsubscribeSessions();
    for (const cancel of pending.values()) cancel();
    pending.clear();
  };
}
