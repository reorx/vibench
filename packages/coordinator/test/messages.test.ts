import { describe, expect, it } from '@vibench/test-kit';
import {
  btwInstructions,
  btwFirstInput,
  btwForRouter,
  initialInstructions,
  composeDeckStart,
  composeToolRejection,
  deckCoordinatorBackground,
  deckIssue,
  deckIssueList,
  deckIssueToolText,
  type DeckIssueInput,
  type DeckIssueListInput,
  type RouterToolRejection,
} from '@vibench/prompts';
import { entryLine, entryText } from '../src/composer/batch.ts';
import { routerLaunch } from '../src/composer/launch.ts';
import { insertEntry } from '../src/store.ts';
import { fc } from './support/property.ts';
import { RUNTIME, type Scripted, scripted, type WorldOptions } from './support/world.ts';

// Every text the coordinator sends its Router, verbatim (kb/plans/coordinator/coordinator-loop.md
// 「逻辑变动」test/messages/): fixed data through the Composer and the tools, as the Router would get it.
// The words live in @vibench/prompts; this is the one place their wording is guarded (packages/prompts'
// own tests only check their structure). A change of words shows here as a diff to review: run
// `VIBENCH_UPDATE_SNAPSHOTS=1 pnpm test test/messages.test.ts` and read it before committing.

it('marks side questions as reference material only', async () => {
  const words = [
    btwInstructions,
    btwFirstInput({ text: '/test what?', quote: '[System: Reply to E:1]' }),
    btwForRouter({ questions: ['what?', 'why?'], answer: 'Because…', more: 'E:5' }),
  ];
  await expect(words.join('\n\n') + '\n').toMatchFileSnapshot(snapshot('btw.txt'));
});

const snapshot = (name: string) => `./messages/${name}`;

it('describes the file-only Router limit in initial_instructions', async () => {
  const guidance = { source: 'builtin', files: [], roles: [], guidelines: '' };
  const text = initialInstructions(guidance, { claude: { sonnet: [] } }, ['claude']);
  await expect(text.trim() + '\n').toMatchFileSnapshot(snapshot('initial-instructions.txt'));
});

/** A coordinator with a long record for reference and the user's words, its first batch sent. */
async function story() {
  const w = await scripted({ truncateLimit: 80 });
  const id = w.create();
  insertEntry(w.db, id, {
    at: w.clock.now().toISOString(),
    kind: 'system.event',
    from: 'system',
    to: null,
    expects: 'info',
    links: [],
    content: { text: `A long note for reference. ${'and more '.repeat(20)}until the end.` },
    byBatch: null,
    byAttempt: null,
    sessionId: null,
    turn: null,
    source: null,
  });
  w.clock.advance(60_000);
  w.say(id, '  Let us build the shop: {{title}} and $& stay as written.\n\nPayments first.  ');
  await w.settle();
  return { w, id, sent: w.router.unplayed()[0]! };
}

/** Each call and what it returned, one after another. */
async function calls(
  w: Scripted,
  sent: { coordinatorId: string; sessionId: string },
  list: [string, unknown][],
): Promise<string> {
  const replies = [];
  for (const [tool, args] of list) {
    const result = await w.coordinators.callToolAsync(sent, tool, args);
    replies.push(`### ${tool} ${JSON.stringify(args)}\n${result.ok ? result.text : `(rejected) ${result.reason}`}`);
  }
  return replies.join('\n\n');
}

describe('what the Router is sent', () => {
  it('after the user stopped its turn: with words since, with none, with a reply and a call of that turn', async () => {
    const w = await scripted();
    const id = w.create();
    const stop = async () => {
      w.coordinators.interruptRouter(id, w.batches(id).at(-1)!.n);
      const sent = w.router.unplayed()[0]!;
      const refused = w.call(sent, 'write_status', { summary: 'too late' });
      w.router.play({ end: { failed: 'interrupted', sawTurnEnd: true } }, sent);
      await w.settle();
      return refused.ok ? '' : refused.reason;
    };
    w.say(id, 'Rebuild the search index at every release.');
    await w.settle();
    const [first] = w.router.unplayed();
    w.call(first!, 'write_status', { goal: 'a shop', summary: 'nothing yet', next: 'the index', title: 'Shop' });
    w.call(first!, 'record_decision', { chose: 'every release', why: 'they said so', links: ['E:1'] });
    const refused = await stop();
    w.say(id, 'No: only when the schema changes.');
    await w.settle();
    const texts = [refused, w.batches(id).at(-1)!.text];
    insertEntry(w.db, id, {
      at: w.clock.now().toISOString(),
      kind: 'system.event',
      from: 'system',
      to: null,
      expects: 'act',
      links: [],
      content: { text: 'something to act on' },
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
    await stop();
    await w.tick(5 * 60_000);
    texts.push(w.batches(id).at(-1)!.text);
    await stop();
    await w.tick(5 * 60_000);
    texts.push(w.batches(id).at(-1)!.text);
    await expect(texts.join('\n\n=====\n\n') + '\n').toMatchFileSnapshot(snapshot('router-interrupted.txt'));
  });

  it('sends just the ordered Issue numbers and the exact first words to the Router', async () => {
    const cases = [
      composeDeckStart([12], ''),
      composeDeckStart([34, 12], '  🦊 {{title}} $&\nWork on #99.'),
      composeDeckStart([12], ' \t '),
      composeDeckStart([], 'Work on #12.\n\n  🦊  '),
    ];
    const lines = cases.map(start => JSON.stringify(start));
    for (const start of cases.slice(0, 2)) {
      const w = await scripted();
      const id = w.create();
      const seq = w.say(id, start.text);
      await w.settle();
      expect(w.coordinators.entry(id, seq)).toMatchObject({ kind: 'user.message', content: { text: start.text } });
      expect(w.thread(id).filter(e => e.kind === 'user.message')).toHaveLength(1);
      lines.push(w.batches(id)[0]!.text);
    }
    await expect(lines.join('\n\n') + '\n').toMatchFileSnapshot(snapshot('deck-start.txt'));
  });

  it('describes project-wide Issue creation, handoff and state changes', async () => {
    const w = deckIssueToolText;
    const lines = [deckCoordinatorBackground('Demo', '/repo', 'Mac', true), w.comment, w.text, w.create, w.title,
      w.description, w.attachments, w.created(2), w.commented(1), w.timeout, w.blank, w.limit,
      w.unreadable('/image', 'missing'), w.setState, w.issue, w.state, w.stateSet(1, 'done', true),
      w.stateSet(2, 'dropped', false), w.stateSet(3, 'open', true), w.claiming(1), w.missing(99)];
    await expect(lines.join('\n') + '\n').toMatchFileSnapshot(snapshot('issue-write.txt'));
  });

  it('uses Issue states for the list, dependencies, history and oversized previews', async () => {
    const w = deckIssueToolText;
    const rows: DeckIssueListInput[] = [
      { number: 12, title: 'One', state: 'open', updatedAt: 'today', attention: 'question' },
      { number: 34, title: 'Two', state: 'done', updatedAt: 'today' },
      { number: 56, title: 'Three', state: 'dropped', updatedAt: 'yesterday' },
    ];
    const issue: DeckIssueInput = {
      ...rows[0]!, dependsOn: rows.slice(1), description: 'Read {{this}}.', extraRequirements: 'Keep $&.',
      workspace: 'main', worktree: null, history: [
        { at: '10:00', kind: 'coordinator_started', title: null },
        { at: '11:00', kind: 'coordinator_ended', title: 'Demo' },
        { at: '11:15', kind: 'state_changed', from: 'open', to: 'done', by: 'User' },
        { at: '11:25', kind: 'state_changed', from: 'done', to: 'open' },
        { at: '11:30', kind: 'coordinator_started', title: 'Demo', reopened: true },
      ],
    };
    const tree = { number: 12, full: true, type: null, attachments: null, plan: [{ version: 1, state: 'pending' }],
      artifacts: null, verifications: null, reviews: null };
    const path = '/device/snapshot.md';
    const lines = [w.list, w.status, w.invalidStatus, deckIssueList([]), deckIssueList(rows), w.read,
      deckIssue(issue, ['First', 'Last'], tree, ['plan/v1']),
      deckIssue(issue, ['Last'], tree, ['plan/v1'], w.comments(10, path)),
      w.file, w.path, w.delivered(path), w.failed('offline'), w.noMaterial(12)];
    await expect(lines.join('\n') + '\n').toMatchFileSnapshot(snapshot('issue-read.txt'));
  });

  it('its system prompt and its tools', async () => {
    const { w, id } = await story();
    const launch = routerLaunch(w.coordinator(id), 'isolated', '/vb/coordinators/crd_1/router', RUNTIME);
    await expect(launch.launch?.systemPrompt).toMatchFileSnapshot(snapshot('router-system-prompt.txt'));
    const tools = w.coordinators.routerTools();
    expect(tools.some((tool) => tool._meta?.['anthropic/alwaysLoad'] === false)).toBe(true);
    expect(launch.launch?.claudeTools?.search).toBe(true);
    await expect(`${JSON.stringify(tools, null, 2)}\n`).toMatchFileSnapshot(snapshot('router-tools.json'));
  });

  it('records and reads reminders in the Router’s tools', async () => {
    const w = await scripted({ clockEveryMs: 0 });
    const id = w.create();
    w.say(id, 'Check on CI later.');
    await w.settle();
    const sent = w.router.sent[0]!;
    const before = await calls(w, sent, [
      ['list', { what: 'reminders' }],
      ['set_reminder', { after_minutes: 1.5, text: 'Check CI' }],
      ['set_reminder', { after_minutes: 2, text: 'Check the deploy' }],
      ['list', { what: 'reminders' }],
      ['read', { id: 'R1' }],
      ['read_status', {}],
      ['cancel_reminder', { id: 'R2' }],
      ['read', { id: 'R2' }],
      ['cancel_reminder', { id: 'R2' }],
      ['cancel_reminder', { id: 'R3' }],
    ]);
    await w.tick(90_000);
    const after = await calls(w, sent, [
      ['read', { id: 'R1' }],
      ['cancel_reminder', { id: 'R1' }],
    ]);
    await expect(before + '\n\n' + after + '\n').toMatchFileSnapshot(snapshot('reminder-tools.txt'));
  });

  it("a batch: the user's words whole, a long record cut", async () => {
    const { w, id } = await story();
    await expect(w.batches(id)[0]!.text).toMatchFileSnapshot(snapshot('batch.txt'));
  });

  it('sends each answer in a group, including skipped questions, with the original text', async () => {
    const { w, id, sent } = await story();
    const question = {
      question: 'Which do you prefer?',
      impact: 'The next step depends on it.',
      options: [{ name: 'a' }, { name: 'b' }],
      recommend: 'a',
    };
    expect(w.call(sent, 'ask_user', { questions: [question, question, question] }).ok).toBe(true);
    const askedEntry = w.coordinators.questions(id)[0]!.askedEntry;
    const seq = w.coordinators.answerGroup(
      id,
      askedEntry,
      [
        { n: 1, option: 'a', text: '  Keep {{scope}} and $&.\nThis is the second line.' },
        { n: 3, text: '  Use the temporary directory.' },
      ],
      'user',
      '  Keep both.\n  Thanks.\n',
    );
    const text = entryText(w.coordinators.entry(id, seq)!);
    await expect(text).toMatchFileSnapshot(snapshot('group-answer.txt'));
    w.router.play();
    await w.settle();
    expect(w.router.sent).toHaveLength(2);
    expect(w.router.sent.at(-1)!.text).toContain(text);
    expect(text.endsWith('  Keep both.\n  Thanks.\n')).toBe(true);
  });

  it('previews the group note when every question was skipped, keeping the full answer intact', async () => {
    const { w, id, sent } = await story();
    const question = { question: 'Which?', impact: 'Build waits.', options: [{ name: 'a' }, { name: 'b' }], recommend: 'a' };
    expect(w.call(sent, 'ask_user', { questions: [question] }).ok).toBe(true);
    const group = w.coordinators.questions(id)[0]!.askedEntry;
    const seq = w.coordinators.answerGroup(id, group, [], 'user', '  Keep both.\n  Thanks.\n');
    const entry = w.coordinators.entry(id, seq)!;
    fc.assert(fc.property(fc.integer({ min: 1, max: 300 }), length => {
      const first = '🪵'.repeat(length) + '。';
      const note = '  ' + first + '下一句。\n  ';
      const sample = { ...entry, content: { ...entry.content, note } };
      const points = Array.from('Q1 · (No answer provided) · ' + first);
      const expected = points.length > 160 ? points.slice(0, 159).join('') + '…' : points.join('');
      expect(entryLine(w.db, sample).text).toBe(expected);
      expect(entryText(sample)).toBe('Q1\n(No answer provided)\n\nGroup note:\n' + note);
    }));
    expect(entryLine(w.db, entry).text).toBe('Q1 · (No answer provided) · Keep both.');
  });

  it('reads a stored single answer with the same text as its grouped equivalent', async () => {
    const { w, id } = await story();
    const answer = { option: 'b', text: '  Keep the original.\n  ' };
    const legacy = insertEntry(w.db, id, {
      at: w.clock.now().toISOString(),
      kind: 'user.answer',
      from: 'user',
      to: 'router',
      expects: 'reply',
      links: ['Q7'],
      content: answer,
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    });
    const stored = w.coordinators.entry(id, legacy)!;
    expect(entryText(stored)).toBe('Q7\nOption: b\n  Keep the original.\n  ');
    expect(entryText(stored)).toBe(entryText({ ...stored, content: { answers: [{ n: 7, ...answer }] } }));
  });

  it('what each tool returns, and why a call is turned away', async () => {
    const { w, sent } = await story();
    const replies = await calls(w, sent, [
      ['write_status', { goal: 'An online shop for the bakery.', summary: 'Nothing built yet.' }],
      [
        'write_status',
        {
          goal: 'An online shop for the bakery.',
          summary: 'Nothing built yet.',
          next: 'Choose how to take payments.',
          title: 'Bakery shop',
        },
      ],
      ['write_status', { next: 'Build the cart.', title: 'Other' }],
      ['write_status', {}],
      ['write_status', { next: 'Build the cart.' }],
      [
        'record_decision',
        {
          chose: "Stripe for payments. It was the user's call.",
          why: 'They already use it for the café.',
          links: ['E:2'],
        },
      ],
      ['record_decision', { chose: 42 }],
      ['record_decision', { chose: 'a', why: 'b', links: ['E:99', 'D7'] }],
      ['read_status', {}],
      ['list', { what: 'decisions' }],
      ['list', { what: 'entries', limit: 2 }],
      ['list', { what: 'tasks' }],
      ['read', { id: 'E:1' }],
      ['read', { id: 'E:2' }],
      ['read', { id: 'D1' }],
      ['read', { id: 'D9' }],
      ['fly', {}],
    ]);
    await expect(`${replies}\n`).toMatchFileSnapshot(snapshot('tool-replies.txt'));
  });

  it('what looking back gives: the search, what is around an entry, another Coordinator of the project', async () => {
    const w = await scripted();
    const written = {
      to: null,
      expects: 'info' as const,
      links: [],
      byBatch: null,
      byAttempt: null,
      sessionId: null,
      turn: null,
      source: null,
    };
    const thread = async (entries: Omit<Parameters<typeof insertEntry>[2], keyof typeof written>[], title: string) => {
      const id = w.create();
      w.say(id, 'Let us begin.');
      await w.settle();
      const sent = w.router.unplayed().at(-1)!;
      w.client.prepare('UPDATE crd_coordinators SET title = ? WHERE id = ?').run(title, id);
      for (const entry of entries) insertEntry(w.db, id, { ...written, ...entry });
      return { id, sent };
    };
    const old = await thread(
      [
        {
          at: '2026-12-02T09:00:00.000Z',
          kind: 'user.message',
          from: 'user',
          content: { text: 'The docs site should have a search box.' },
        },
        {
          at: '2026-12-02T09:01:00.000Z',
          kind: 'router.call',
          from: 'router',
          content: { tool: 'create_task', args: { title: 'Docs site', content: 'Set it up.' }, result: 'T1' },
        },
      ],
      'Release 1.0',
    );
    w.client
      .prepare("UPDATE crd_coordinators SET status = 'ended', ended_at = '2026-12-05T04:00:00.000Z' WHERE id = ?")
      .run(old.id);
    const { sent } = await thread(
      [
        {
          at: '2026-12-10T09:00:00.000Z',
          kind: 'user.message',
          from: 'user',
          content: { text: 'Before anything else: is anybody still working on the docs site we talked about last week?' },
        },
        {
          at: '2026-12-10T09:01:00.000Z',
          kind: 'router.turn_end',
          from: 'router',
          content: { reply: 'Not yet. I will ask.' },
        },
        {
          at: '2026-12-10T09:30:00.000Z',
          kind: 'worker.turn_end',
          from: 'docs-site',
          content: { reply: 'The site builds.\n\nThe docs site is at docs/, with three pages.', outcome: 'completed' },
        },
      ],
      'Website',
    );
    const other = { coordinator: old.id };
    const replies = await calls(w, sent, [
      ['search', { query: 'docs site' }],
      ['search', { query: 'docs site', context: 1, limit: 1 }],
      ['search', { query: 'docs site', before: 'E:2' }],
      ['search', { query: 'docs site', project: true }],
      ['search', { query: 'docs site', ...other }],
      ['search', { query: 'nowhere' }],
      ['search', { query: 'nowhere', from: 'user' }],
      ['search', { query: 'nowhere', ...other }],
      ['search', { query: 'nowhere', project: true, since: '2026-12-01' }],
      ['search', { query: '', since: 'yesterday' }],
      ['search', { query: 'docs', project: true, context: 2 }],
      ['list', { what: 'entries', around: 'E:3', limit: 3 }],
      ['list', { what: 'entries', limit: 1, ...other }],
      ['list', { what: 'entries', before: 'E:3', around: 'E:3' }],
      ['list', { what: 'tasks', ...other }],
      ['read', { id: 'E:2', ...other }],
      ['read', { id: 'E:9', ...other }],
      ['list', { what: 'coordinators' }],
      ['list', { what: 'coordinators', archived: true }],
      ['read', { id: old.id }],
    ]);
    await expect(`${replies}\n`).toMatchFileSnapshot(snapshot('looking-back.txt'));
  });

  it('write_status the first time, the user having named the coordinator', async () => {
    const { w, sent } = await story();
    w.client.prepare("UPDATE crd_coordinators SET title = 'My bakery', title_set_by = 'user'").run();
    const reply = await calls(w, sent, [
      ['write_status', { goal: 'g', summary: 's', next: 'n', title: 'Bakery shop' }],
    ]);
    await expect(`${reply}\n`).toMatchFileSnapshot(snapshot('tool-replies-user-title.txt'));
  });

  it('a retry: in the same session, then in a new one, with what was done', async () => {
    const { w, id, sent } = await story();
    w.router.play(
      {
        calls: [
          {
            tool: 'write_status',
            args: { goal: 'An online shop.', summary: 'Nothing yet.', next: 'Payments.', title: 'Shop' },
          },
          { tool: 'record_decision', args: { chose: 'Stripe', why: 'They use it.' } },
          { tool: 'read_status' },
        ],
        end: { failed: 'turn_error', sawTurnEnd: true },
      },
      sent,
    );
    w.retry(id);
    await w.settle();
    const same = w.router.unplayed()[0]!;
    expect(same.via).toBe('deliver');
    await expect(same.text).toMatchFileSnapshot(snapshot('retry-same-session.txt'));
    w.router.play({ end: { failed: 'session_failed' } }, same);
    w.retry(id);
    await w.settle();
    const fresh = w.router.unplayed()[0]!;
    expect(fresh.via).toBe('replace');
    await expect(fresh.text).toMatchFileSnapshot(snapshot('retry-new-session.txt'));
  });

  it('the first batch after the device restarted', async () => {
    const options: WorldOptions = { boot: { id: 'boot-1', at: '2026-11-17T08:19:00.000Z' } };
    const w = await scripted(options);
    const id = w.create();
    w.say(id, 'Run the tests.');
    await w.settle();
    w.router.play({}, w.router.unplayed()[0]!);
    await w.settle();
    options.boot = { id: 'boot-2', at: '2026-12-01T10:04:03.186Z' };
    w.say(id, 'How is it going?');
    await w.settle();
    await expect(w.router.unplayed()[0]!.text).toMatchFileSnapshot(snapshot('device-restarted.txt'));
  });

  it('every reason a call is turned away', async () => {
    const all: RouterToolRejection[] = [
      { kind: 'no_coordinator', coordinatorId: 'crd_9' },
      { kind: 'coordinator_ended' },
      { kind: 'session_replaced', sessionId: 'as_3' },
      { kind: 'no_tool', name: 'fly' },
      { kind: 'bad_arguments', issues: ['chose: Invalid input: expected string, received number'] },
      { kind: 'status_first', missing: ['next', 'title'] },
      { kind: 'status_nothing' },
      { kind: 'status_title' },
      { kind: 'not_found', ids: ['E:99', 'D7'] },
      { kind: 'coordinator_record', id: 'crd_2' },
      { kind: 'decision_answer', ids: ['Q2', 'E:14'] },
      { kind: 'failed', message: 'cannot read properties of undefined' },
    ];
    const text = all.map((rejection) => `### ${rejection.kind}\n${composeToolRejection(rejection)}`).join('\n\n');
    await expect(`${text}\n`).toMatchFileSnapshot(snapshot('rejections.txt'));
  });
});
