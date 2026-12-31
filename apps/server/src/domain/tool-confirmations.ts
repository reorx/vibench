import { randomUUID } from 'node:crypto';
import type { CoordinatorsHost } from '@vibench/coordinator';
import type { CoordinatorToolConfirmation, CoordinatorToolDecisionInput, DeckCoordinatorRow } from '@vibench/http';

type Request = Parameters<NonNullable<CoordinatorsHost['confirmGlobal']>>[0];
type Decision = CoordinatorToolDecisionInput['decision'];

interface Waiting {
  request: Request;
  phase: CoordinatorToolConfirmation['phase'];
  since: string;
  resolve: (decision: Decision) => void;
}

/** The MCP caller owns both deadlines. Its signal covers cancellation, expiry and completion after approval. */
export class ToolConfirmations {
  private readonly waiting = new Map<string, Waiting>();
  readonly shutdown = new AbortController();

  private readonly changed: (id: string) => void;
  private readonly clock: () => number;

  constructor(changed: (id: string) => void, clock = () => performance.now()) {
    this.changed = changed;
    this.clock = clock;
  }

  wait(request: Request): Promise<Decision> {
    const { coordinatorId, signal, deadline } = request;
    if (signal.aborted || this.shutdown.signal.aborted || deadline <= this.clock()) return Promise.resolve('reject');
    const key = randomUUID();
    const { promise, resolve } = Promise.withResolvers<Decision>();
    this.waiting.set(key, { request, phase: 'pending', since: new Date().toISOString(), resolve });
    signal.addEventListener(
      'abort',
      () => {
        if (!this.waiting.delete(key)) return;
        resolve('reject');
        this.changed(coordinatorId);
      },
      { once: true },
    );
    this.changed(coordinatorId);
    return promise;
  }

  decide(id: string, key: string, decision: Decision): boolean {
    const item = this.waiting.get(key);
    if (
      !item ||
      item.request.coordinatorId !== id ||
      item.phase !== 'pending' ||
      item.request.signal.aborted ||
      this.shutdown.signal.aborted ||
      item.request.deadline <= this.clock()
    )
      return false;
    if (decision === 'approve') item.phase = 'checking';
    else this.waiting.delete(key);
    item.resolve(decision);
    this.changed(id);
    return true;
  }

  list(id: string): CoordinatorToolConfirmation[] {
    const now = this.clock();
    const wall = Date.now();
    const cards: CoordinatorToolConfirmation[] = [];
    for (const [key, { request, phase }] of this.waiting) {
      if (request.coordinatorId !== id || (phase === 'pending' && request.deadline <= now)) continue;
      const { tool, instruction, text, preview } = request;
      cards.push({
        key,
        phase,
        tool,
        instruction,
        text,
        preview,
        serverTime: new Date(wall).toISOString(),
        deadline: new Date(wall + request.deadline - now).toISOString(),
      });
    }
    return cards.sort((a, b) => a.deadline.localeCompare(b.deadline));
  }

  withCount<T extends { id: string }>(row: T): T & { pendingToolConfirmations?: number } {
    if (!this.waiting.size) return row;
    const count = this.list(row.id).filter((card) => card.phase === 'pending').length;
    return count ? { ...row, pendingToolConfirmations: count } : row;
  }

  /** A confirmation waits for the user too, which coordinatorRows cannot know: it is in memory only. */
  onDeck(row: DeckCoordinatorRow): DeckCoordinatorRow {
    const counted = this.withCount(row);
    if (!counted.pendingToolConfirmations) return counted;
    const since = [...this.waiting.values()]
      .filter((item) => item.request.coordinatorId === row.id && item.phase === 'pending')
      .map((item) => item.since);
    if (row.phase?.kind === 'waiting') since.push(row.phase.since);
    return { ...counted, phase: { kind: 'waiting', since: since.sort()[0]! } };
  }
}
