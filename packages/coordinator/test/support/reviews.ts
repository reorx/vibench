import { and, asc, eq, gt } from 'drizzle-orm';
import { expect } from '@vibench/test-kit';
import type { SayOptions } from '../../src/index.ts';
import { crdNotices } from '../../src/schema.ts';
import { directWorld, type DirectOptions } from './direct.ts';
import { FakeDeviceFiles, FakeFiles } from './files.ts';

// A Coordinator whose Worker submits files the user is asked to review (request_review), for the tests of
// kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md.

export const CWD = '/work/app/';

export interface SubmitOptions {
  kind?: 'plan' | 'result' | 'other';
  title?: string;
  for_user?: string;
}

export async function reviewWorld(options: DirectOptions = {}) {
  const device = new FakeDeviceFiles();
  const files = new FakeFiles();
  const t = await directWorld({ deviceFiles: device, files, ...options });
  const { w, id } = t;
  let contents = 0;
  /** Submits the file with new bytes, or with those given. Returns the version's ID. */
  const submit = async (
    path: string,
    { title = path, ...more }: SubmitOptions = {},
    text = `# ${path} ${++contents}`,
    sessionId = t.session(),
  ): Promise<string> => {
    device.write(CWD + path, text);
    const caller = { coordinatorId: id, sessionId };
    const result = await w.coordinators.callToolAsync(caller, 'submit_artifact', {
      kind: 'other',
      path,
      title,
      ...more,
    });
    expect(result).toMatchObject({ ok: true });
    return /^A\d+-\d+/.exec(result.ok ? result.text : '')![0];
  };
  const request = (artifacts: string[], note?: string) =>
    w.call(id, 'request_review', { artifacts, ...(note === undefined ? {} : { note }) });
  const asked = (artifacts: string[], note?: string) => {
    const result = request(artifacts, note);
    expect(result).toMatchObject({ ok: true });
    return t.thread().findLast((e) => e.content.tool === 'request_review')!.seq;
  };
  const withdraw = (artifacts: string[], reason = 'Settled in the chat.') =>
    w.call(id, 'withdraw_review', { artifacts, reason });
  const say = (options: SayOptions, text = '') => w.coordinators.say(id, text, options);
  const markRead = (artifact: string) => say({ review: [{ artifact, verdict: 'read' }] });
  const lgtm = (artifact: string, refs?: SayOptions['refs']) =>
    say({ review: [{ artifact, verdict: 'lgtm' }], ...(refs && { refs }) });
  const shelve = (artifact: string, words?: string) =>
    say({ review: [{ artifact, verdict: 'shelved' }], ...(words && { refs: [{ to: artifact, text: words }] }) });
  const comment = (to: string, text = 'Shorter, please.') => say({ refs: [{ to, text }] });
  const state = (n: number) => w.coordinators.reviews(id).find((review) => review.n === n);
  /** The IDs waiting for the user, as asked, oldest request first. */
  const waiting = () => w.coordinators.reviewRequests(id).map((r) => r.artifacts.map((a) => a.id));
  const noticesAfter = (last: number) =>
    w.db
      .select()
      .from(crdNotices)
      .where(and(eq(crdNotices.coordinatorId, id), gt(crdNotices.id, last)))
      .orderBy(asc(crdNotices.id))
      .all();
  const before = noticesAfter(0).at(-1)?.id ?? 0;
  /** Those recorded since the world was ready. */
  const notices = () => noticesAfter(before);
  return {
    ...t,
    device,
    files,
    submit,
    request,
    asked,
    withdraw,
    say,
    markRead,
    lgtm,
    shelve,
    comment,
    state,
    waiting,
    notices,
  };
}

export type ReviewWorld = Awaited<ReturnType<typeof reviewWorld>>;
