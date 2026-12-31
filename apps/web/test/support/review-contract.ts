import type { ApiClient } from '../../src/lib/api/client.ts';
import type { CoordinatorMessageReview } from '../../src/lib/api/types.ts';

// Only these actions belong to the Worker or Router. The user always goes through the Web client.
interface ReviewDriver {
  submit(name: string, options: { title: string; forUser?: string; kind?: 'result' }): Promise<string>;
  ask(artifacts: string[], note: string): void;
  withdraw(artifacts: string[], reason: string): void;
}

const closed = { status: 409, code: 'review_not_open' };
const invalid = { status: 400, code: 'invalid_request' };
const waiting = ['waiting', 'waiting'];
export const expectedReviewContract = {
  unasked: closed,
  unaskedShelf: closed,
  asked: waiting,
  together: {
    expects: 'reply',
    text: '',
    links: ['A2-2', 'A1-1'],
    refs: [{ to: 'A2-2', text: '再短一点' }],
    review: [{ artifact: 'A1-1', verdict: 'lgtm' }],
    files: [
      [1, 'lgtm', 1, 0],
      [2, 'comments', 2, 1],
    ],
    attention: [],
  },
  afterComments: { shelf: closed, approved: 'lgtm' },
  cancelled: waiting,
  quiet: { expects: 'info', links: ['A1-1'], review: [{ artifact: 'A1-1', verdict: 'shelved' }], state: 'shelved' },
  withdrawn: { state: 'withdrawn', reason: '合进方案了', approval: closed },
  missing: invalid,
  repeated: invalid,
  toWorker: invalid,
  empty: invalid,
  withWords: 'reply',
  result: {
    unasked: closed,
    stale: closed,
    again: closed,
    state: 'read',
    expects: 'info',
    cancelled: 'waiting',
    rejected: Array(6).fill({ status: 400, code: 'invalid_message' }),
  },
};

export async function reviewContract(api: ApiClient, id: string, driver: ReviewDriver) {
  const first = await driver.submit('plan.md', { title: '方案', forUser: '看范围' });
  const second = await driver.submit('notes.md', { title: '说明' });
  const approve = (artifact: string): CoordinatorMessageReview => ({ artifact, verdict: 'lgtm' });
  const shelve = (artifact: string): CoordinatorMessageReview => ({ artifact, verdict: 'shelved' });
  const send = (review: CoordinatorMessageReview[], text = '') => api.sendCoordinatorMessage(id, text, [], { review });
  const refusal = (review: CoordinatorMessageReview[], text = '') =>
    send(review, text).then(
      () => null,
      ({ status, code }) => ({ status, code }),
    );
  const read = async () => (await api.getCoordinator(id)).parts;
  const states = async () => (await read()).reviews!.map(({ state }) => state);

  const unasked = await refusal([approve(first)]);
  const unaskedShelf = await refusal([shelve(first)]);
  driver.ask([first, second], '先看方案');
  const requested = (await read()).reviews!;
  // Use the request itself as the origin: clocks and absolute Thread positions differ.
  const request = requested[0]!.request!;
  const atRequest = (rows: typeof requested) =>
    rows.map(({ state, entry, at }) => (entry === request.entry && at === request.at ? state : 'different request'));
  const asked = atRequest(requested);
  const revised = await driver.submit('notes.md', { title: '说明第二版' });
  const { entry } = await api.sendCoordinatorMessage(id, '', [], {
    refs: [{ to: revised, text: '再短一点' }],
    review: [approve(first)],
  });
  if (entry.kind !== 'user.message') throw new Error(entry.kind);
  const { reviews, summary } = await read();
  const together = {
    expects: entry.expects,
    text: entry.content.text,
    links: entry.links,
    refs: entry.content.refs,
    review: entry.content.review,
    files: reviews!.map(({ n, state, version, comments }) => [n, state, version, comments]),
    attention: summary!.attention,
  };
  const shelf = await refusal([shelve(second)]);
  const approval = await send([approve(second)]);
  const approved = (await read()).reviews![1]!;
  const afterComments = { shelf, approved: approved.request?.entry === request.entry && approved.state };
  await api.cancelCoordinatorMessage(id, approval.entry.seq);
  await api.cancelCoordinatorMessage(id, entry.seq);
  const cancelled = atRequest((await read()).reviews!);

  const { entry: silent } = await send([shelve(first)]);
  if (silent.kind !== 'user.message') throw new Error(silent.kind);
  const quiet = {
    expects: silent.expects,
    links: silent.links,
    review: silent.content.review,
    state: (await states())[0],
  };
  driver.withdraw([second], '合进方案了');
  const { state, reason } = (await read()).reviews![1]!;
  const withdrawn = { state, reason, approval: await refusal([approve(second)]) };
  const missing = await refusal([approve('A1-9')]);
  const repeated = await refusal([approve(first), shelve(first)]);
  const toWorker = await refusal([approve(first)], '@builder 好');
  const empty = await refusal([], ' ');
  await api.cancelCoordinatorMessage(id, silent.seq);
  const withWords = (await send([shelve(first)], '下周再说')).entry.expects;
  const mark = (artifact: string): CoordinatorMessageReview => ({ artifact, verdict: 'read' });
  const old = await driver.submit('result.md', { title: '结果', kind: 'result' });
  const before = await refusal([mark(old)]);
  driver.ask([old], '看结果');
  const latest = await driver.submit('result.md', { title: '结果新版', kind: 'result' });
  const stale = await refusal([mark(old)]);
  const rejected = [
    await refusal([mark(first)]),
    await refusal([approve(latest)]),
    await refusal([shelve(latest)]),
    await refusal([mark(latest)], '有意见'),
    await refusal([mark(latest)], '@builder 好'),
    await refusal([mark(latest)], ' '),
  ];
  const marked = (await send([mark(latest)])).entry;
  const resultState = (await states()).at(-1);
  const again = await refusal([mark(latest)]);
  await api.cancelCoordinatorMessage(id, marked.seq);
  return {
    result: {
      unasked: before,
      stale,
      again,
      rejected,
      state: resultState,
      expects: marked.expects,
      cancelled: (await states()).at(-1),
    },
    unasked,
    unaskedShelf,
    asked,
    together,
    afterComments,
    cancelled,
    quiet,
    withdrawn,
    missing,
    repeated,
    toWorker,
    empty,
    withWords,
  };
}
