// Injected before React starts. Only component/prop names and aggregates cross the page boundary.
import {
  type Fiber,
  didFiberRender,
  getDisplayName,
  getTimings,
  instrument,
  isCompositeFiber,
  traverseContexts,
  traverseProps,
  traverseRenderedFibers,
  traverseState,
} from 'bippy';

export interface RenderRow {
  name: string;
  reason: string;
  count: number;
  selfMs: number;
}

declare global {
  interface Window {
    renders: { reset(): void; take(): RenderRow[] };
    benchStream: EventSource;
    benchRevision?: number;
  }
}

// The copy has no Dispatcher. Allow the bench to replay messages through the page's own SSE listener.
window.EventSource = class extends EventSource {
  constructor(url: string | URL, options?: EventSourceInit) {
    super(url, options);
    if (new URL(this.url).pathname !== '/api/stream') return;
    window.benchStream = this;
    this.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.type === 'coordinator.updated') window.benchRevision = message.rev;
    });
  }
};

function reasonOf(fiber: Fiber): string {
  if (!fiber.alternate) return '第一次画';
  const props: string[] = [];
  traverseProps(fiber, (name, next, prev) => {
    if (!Object.is(next, prev)) props.push(name);
  });
  // Recomputing a memo or updating a ref isn't a reason for React to run the component.
  const state = traverseState(
    fiber,
    (next, prev) => !!next?.queue && !!prev && !Object.is(next.memoizedState, prev.memoizedState),
  );
  const context = traverseContexts(
    fiber,
    (next, prev) => !!next && !!prev && !Object.is(next.memoizedValue, prev.memoizedValue),
  );
  const reasons = [props.length && 'props: ' + props.sort().join(', '), state && '自己的状态', context && 'context'];
  return reasons.filter(Boolean).join(' + ') || '只因为父组件重画';
}

const rows = new Map<string, RenderRow>();
let commits = 0;
let recording = false;
instrument({
  name: 'ui-bench',
  onCommitFiberRoot(_, root) {
    // Traverse even outside a sample: bippy needs the preceding tree to distinguish mounts from updates.
    commits++;
    traverseRenderedFibers(root, (fiber, phase) => {
      if (!recording || phase === 'unmount' || !isCompositeFiber(fiber) || !didFiberRender(fiber)) return;
      const name = getDisplayName(fiber.type) ?? '匿名组件';
      const reason = reasonOf(fiber);
      const key = name + '\n' + reason;
      const row = rows.get(key) ?? { name, reason, count: 0, selfMs: 0 };
      row.count++;
      row.selfMs += Math.max(0, getTimings(fiber).selfTime);
      rows.set(key, row);
    });
  },
});

window.renders = {
  reset() {
    if (!commits) throw new Error('没有接到 React 的更新');
    rows.clear();
    recording = true;
  },
  take() {
    recording = false;
    return [...rows.values()].sort((a, b) => b.selfMs - a.selfMs || b.count - a.count);
  },
};
