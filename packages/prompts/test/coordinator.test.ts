import { describe, expect, it } from '@vibench/test-kit';
import {
  deckCoordinatorBackground,
  guidelinesChangedText,
  threadEntry,
  composeDecisionRecorded,
  composeDoneCalls,
  composeRouterBatch,
  composeRouterList,
  composeRouterRecord,
  composeRouterStatus,
  composeStatusWritten,
  composeToolRejection,
  omittedNote,
  ROUTER_TOOL_TEXT,
  routerInterruptedText,
  routerSystemPrompt,
  deviceRestarted,
  deviceSections,
  workerRoleDefinition,
  workerAppend,
  workerFirst,
  workParam,
  workRefusalText,
  workerTurnText,
  workerStalledText,
} from '../src/index.ts';
import { MANUAL_WAIT, TIMED_WAIT } from '../src/coordinator/worker.ts';

// The coordinator's words (src/coordinator/): only their structure here, which parts there are and
// the branches. The wording itself is guarded once, by the coordinator package's verbatim snapshots
// (packages/coordinator/test/messages/), so that a change of words touches one place.

const said = (text: string, extra: Partial<Parameters<typeof composeRouterBatch>[0]['entries'][number]> = {}) => ({
  id: 'E:1',
  kind: 'user.message',
  from: 'user',
  to: null,
  at: '2026-12-01T10:00:00.000Z',
  expects: 'reply' as const,
  text,
  ...extra,
});

it.each(['unknown_model', 'unsupported_effort'] as const)(
  'gives a recovery action for %s when no choices are listed',
  (kind) => {
    const empty = workRefusalText({ kind, choices: [] });
    expect(empty).toContain('read_status');
    expect(empty).toMatch(/ask the user/i);
    expect(workRefusalText({ kind, choices: ['first', 'second'] })).toMatch(/Choose .*: first, second$/);
  },
);

describe('composeRouterBatch', () => {
  it("starts with when it was sent, and puts each entry between tags of this batch's suffix", () => {
    const text = composeRouterBatch({
      sentAt: '2026-12-01T10:00:01.000Z',
      suffix: 'k3f9',
      entries: [said('hello'), said('look', { id: 'E:2', expects: 'info' })],
    });
    expect(text.split('\n')[0]).toContain('2026-12-01T10:00:01.000Z');
    const open = [...text.matchAll(/<entry-k3f9 ([^>]*)>/g)].map((match) => match[1]);
    expect(open).toEqual([
      'id="E:1" kind="user.message" from="user" at="2026-12-01T10:00:00.000Z" expects="reply"',
      'id="E:2" kind="user.message" from="user" at="2026-12-01T10:00:00.000Z" expects="info"',
    ]);
    expect(text.match(/<\/entry-k3f9>/g)).toHaveLength(2);
  });

  it('names who an entry is for only when it is not the Router', () => {
    const text = composeRouterBatch({ sentAt: 't', suffix: 's', entries: [said('x', { to: 'writer' })] });
    expect(text).toContain('from="user" to="writer" at=');
  });

  it('keeps the words as written, blank lines, spaces and braces too', () => {
    const words = '  {{title}} $& \n\n  two  ';
    const text = composeRouterBatch({ sentAt: 't', suffix: 's', entries: [said(words)] });
    expect(text).toContain(`expects="reply">\n${words}\n</entry-s>`);
  });
});

describe('composeDoneCalls', () => {
  it('nothing when no call was made; else one line a call, with the ids it returned when there are some', () => {
    expect(composeDoneCalls([])).toBe('');
    const lines = composeDoneCalls([
      { tool: 'record_decision', args: '{"chose":"a"}', returned: ['D1'] },
      { tool: 'write_status', args: '{"next":"b"}', returned: [] },
    ]).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toBe('- record_decision {"chose":"a"} → D1');
    expect(lines[2]).toBe('- write_status {"next":"b"}');
  });

  it('after an in-project attempt, one sentence more after the calls, or alone when none was made; it does not say to run them again', () => {
    const note = 'Commands may already have run in an earlier attempt of this batch.';
    expect(composeDoneCalls([], true).startsWith(note)).toBe(true);
    const lines = composeDoneCalls([{ tool: 'write_status', args: '{}', returned: [] }], true).split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[2]!.startsWith(note)).toBe(true);
    expect(composeDoneCalls([], true)).not.toMatch(/again/i);
    expect(composeDoneCalls([{ tool: 'write_status', args: '{}', returned: [] }])).not.toContain(note);
  });
});

describe('routerInterruptedText', () => {
  const nothing = { words: [], calls: [], left: [] };

  it('names what the user had said, what took effect and what is left, each only when there is some', () => {
    const text = routerInterruptedText({
      words: ['E:1', 'E:4'],
      calls: [{ id: 'E:2', tool: 'send_to_worker', returned: ['T1'] }, { id: 'E:3' }],
      left: ['E:5'],
    });
    expect(text).toContain('E:1, E:4');
    expect(text).toContain('E:2 send_to_worker → T1; E:3.');
    expect(text).toMatch(/E:5\.$/);
    expect(text).not.toContain('\n');
    expect(routerInterruptedText(nothing)).not.toContain('E:');
    expect(routerInterruptedText({ ...nothing, left: ['E:5'] })).not.toMatch(/took effect|have said nothing/);
  });

  it('warns of commands only after an in-project turn', () => {
    expect(routerInterruptedText({ ...nothing, ranCommands: true })).toMatch(/commands may/i);
    expect(routerInterruptedText(nothing)).not.toMatch(/commands may/i);
  });
});

describe('deviceRestarted', () => {
  it('says when, in one paragraph, and does not tell the Router what to do', () => {
    const text = deviceRestarted('2026-12-01T10:04:03.186Z');
    expect(text).toContain('restarted at 2026-12-01T10:04:03.186Z.');
    expect(text).not.toContain('\n');
    expect(text).not.toMatch(/\b(you|please|check|must|should)\b/i);
  });
});

describe('composeRouterStatus', () => {
  it('shows the effective defaults of every role, explicit device absence and unknown availability', () => {
    const choice = (model: string) => ({ agent: 'claude', model, effort: null });
    const sections = deviceSections(
      { router: choice('r'), default: choice('d'), review: choice('v') },
      { claude: false },
    );
    for (const role of ['design', 'plan', 'execute', 'verify'])
      expect(sections[0]!.text).toContain(role + ': claude/d');
    expect(sections[0]!.text).not.toContain('advisor:');
    expect(sections[0]!.text).toContain('review: claude/v');
    expect(sections[1]!.text).toBe('- claude: unavailable\n- codex: unknown\n- agy: unknown');
  });
  const empty = { title: null, goal: null, summary: null, next: null, decisions: [], earlierDecisions: 0, entries: [] };

  it('has the three parts, the recent Decisions and the recent entries, and says when one is not there', () => {
    const text = composeRouterStatus({
      title: 'Shop',
      goal: 'a shop',
      summary: null,
      next: 'pay',
      decisions: [{ id: 'D1', text: 'Stripe' }],
      earlierDecisions: 0,
      entries: [{ seq: 1, kind: 'user.message', from: 'user', text: 'hello' }],
    });
    expect(text.split('\n\n')).toHaveLength(3);
    expect(text.match(/^## .+$/gm)).toEqual([
      '## Status of this Coordinator',
      '## Recent Decisions',
      '## Recent entries of the Thread',
    ]);
    for (const part of ['Title: Shop', 'a shop', 'pay', 'None.', 'D1 Stripe', '1 USER: hello'])
      expect(text).toContain(part);
  });

  it('a Decision of several lines: only its id begins a line; how many are before them, only when some are', () => {
    const section = (earlierDecisions: number) => {
      const decisions = [
        { id: 'D3', text: 'both:\n1. D9\nD9 too' },
        { id: 'D4', text: 'Stripe' },
      ];
      const text = composeRouterStatus({ ...empty, decisions, earlierDecisions, entries: null });
      return text.split('## Recent Decisions\n')[1]!.split('\n');
    };
    expect(section(0)).toEqual(['D3 both:', '  1. D9', '  D9 too', 'D4 Stripe']);
    expect(section(2)[0]).toContain('2 earlier Decisions');
    expect(section(2).slice(1)).toEqual(section(0));
  });

  it('without the entries (a brief has its own): no part for them, not even None.', () => {
    const text = composeRouterStatus({ ...empty, entries: null });
    expect(text).not.toContain('Recent entries');
    expect(text.match(/None\./g)).toHaveLength(5);
  });

  it('with nothing written: no title, None. for each part', () => {
    const text = composeRouterStatus(empty);
    expect(text.split('\n')[0]).not.toContain('"');
    expect(text.match(/None\./g)).toHaveLength(6);
  });
});

describe('the tools', () => {
  it('each tool has a description and one for each of its parameters', () => {
    for (const tool of Object.values(ROUTER_TOOL_TEXT)) {
      expect(tool.description).not.toBe('');
      for (const text of Object.values(tool.params)) expect(text).not.toBe('');
    }
  });

  it("write_status says which parts it wrote, and the user's title only when it kept that", () => {
    expect(composeStatusWritten({ parts: ['goal', 'next'], userTitle: null })).toContain('goal, next');
    expect(composeStatusWritten({ parts: ['goal'], userTitle: null })).not.toContain('title');
    expect(composeStatusWritten({ parts: ['goal'], userTitle: 'Mine' })).toContain('"Mine"');
  });

  it('record_decision gives the id', () => {
    expect(composeDecisionRecorded('D3')).toContain('D3');
  });

  it('every rejection says what it is about', () => {
    const cases: [Parameters<typeof composeToolRejection>[0], string][] = [
      [{ kind: 'no_coordinator', coordinatorId: 'crd_9' }, 'crd_9'],
      [{ kind: 'coordinator_ended' }, 'ended'],
      [{ kind: 'session_replaced', sessionId: 'as_3' }, 'as_3'],
      [{ kind: 'no_tool', name: 'fly' }, 'fly'],
      [
        { kind: 'bad_arguments', issues: ['chose: expected string', 'why: required'] },
        'chose: expected string; why: required',
      ],
      [{ kind: 'status_first', missing: ['next', 'title'] }, 'next, title'],
      [{ kind: 'status_nothing' }, 'goal'],
      [{ kind: 'status_title' }, 'title'],
      [{ kind: 'not_found', ids: ['E:9', 'D2'] }, 'E:9, D2'],
      [{ kind: 'failed', message: 'boom' }, 'boom'],
    ];
    for (const [rejection, part] of cases) expect(composeToolRejection(rejection)).toContain(part);
  });

  it('list: one line each, the way to earlier entries only when there are more', () => {
    const line = { seq: 4, kind: 'user.message', from: 'user', text: 'hi' };
    expect(
      composeRouterList({ what: 'entries', of: { reader: 'router' }, lines: [line], earlier: null }).split('\n'),
    ).toEqual([expect.stringContaining('E:12'), '4 USER: hi']);
    expect(
      composeRouterList({ what: 'entries', of: { reader: 'router' }, lines: [line], earlier: 'E:4' }).split('\n'),
    ).toHaveLength(3);
    expect(composeRouterList({ what: 'entries', of: { reader: 'router' }, lines: [], earlier: null })).not.toBe('');
    expect(
      composeRouterList({
        what: 'decisions',
        lines: [
          { id: 'D1', text: 'a' },
          { id: 'D2', text: 'b' },
        ],
      }).split('\n'),
    ).toEqual(['D1 a', 'D2 b']);
    expect(composeRouterList({ what: 'decisions', lines: [] })).not.toBe('');
  });

  it('read: the id, a line per field, then each part of the content', () => {
    const text = composeRouterRecord({
      id: 'E:4',
      fields: [
        { name: 'kind', value: 'user.message' },
        { name: 'from', value: 'user' },
      ],
      body: [{ name: 'content', text: '  as written  ' }],
    });
    expect(text).toBe('E:4\nkind: user.message\nfrom: user\n\ncontent:\n  as written  ');
  });

  it('the note of a cut says how much was left out', () => {
    expect(omittedNote(1234)).toContain('1234');
  });
});

it('renders calls with only new IDs and keeps rejections visible', () => {
  const call = {
    seq: 1,
    kind: 'router.call',
    from: 'router',
    text: '',
    call: { tool: 'read', args: '{"id":"E:1"}', returned: ['E:1', 'T2'], rejected: false },
  };
  expect(threadEntry(call)).toBe('1 read({"id":"E:1"}) → T2');
  const long = {
    tool: 'create_task',
    args: JSON.stringify({ title: 'A'.repeat(300) }),
    returned: ['T12'],
    rejected: false,
    limit: 160,
  };
  const short = threadEntry({ ...call, call: long });
  expect(short).toMatch(/\) → T12 …$/);
  expect(short.length).toBe(162);
  expect(threadEntry({ ...call, call: { ...call.call, rejected: true } })).toBe('1 read({"id":"E:1"}) rejected');
});

it('keeps only exceptional facts after a Worker reply in a Router brief', () => {
  const facts = { sessionNumber: 3, turn: 2, outcome: 'completed', cwd: '/home' };
  expect(workerTurnText('done', facts, [], [], true)).toBe('done');
  const text = workerTurnText(
    'stop',
    { ...facts, outcome: 'interrupted', error: 'oops', limit: { continueAt: 'tomorrow' } },
    [],
    [{ path: 'plan.md', artifact: null }],
    true,
  );
  for (const fact of ['Outcome: interrupted', 'Error: oops', 'tomorrow', 'Documents without an Artifact: plan.md'])
    expect(text).toContain(fact);
  expect(text).not.toMatch(/Session:|Directory:|Turn:/);
});

it('mentions notify_router only for enabled Workers, independently of the Task permission', () => {
  for (const canWriteTasks of [true, false]) {
    for (const notifyRouter of [true, false]) {
      const input = workerFirst({ name: 'guide', role: 'advisor', canWriteTasks, notifyRouter }, [], 'go');
      expect(input.includes('notify_router')).toBe(false);
      for (const workerMessages of [false, true]) {
        const system = workerAppend({ name: 'guide', role: 'advisor', canWriteTasks, notifyRouter, workerMessages });
        expect(system.includes('notify_router')).toBe(notifyRouter);
        expect(system.includes('message_worker')).toBe(workerMessages);
        expect(system).toContain('an authorization');
      }
      expect(input.includes('create_task')).toBe(canWriteTasks);
    }
  }
});

it('shows the Router each role’s actual assignment without the Worker-only instructions', () => {
  const lines = workParam.role!.split('\n');
  for (const role of ['design', 'plan', 'execute', 'review', 'verify']) {
    const line = lines.find((s) => s.startsWith(role + ': '));
    expect(line).toBeDefined();
    const worker = { name: 'helper', role, ...workerRoleDefinition(role) };
    const assignment = line!.slice(role.length + 2);
    expect(assignment.length).toBeGreaterThan(0);
    expect(workerAppend(worker)).toContain('Role: ' + role + ' — ' + assignment);
    expect(workerFirst(worker, [], 'go')).toContain('Role: ' + role + ' — ' + assignment);
  }
  expect(workParam.role).not.toMatch(/advisor|Bash|plan-writing skill|screenshot|Inspect the diff/);
});

it('reserves planning for plan Workers and decomposition for those with Task writes', () => {
  for (const role of ['design', 'plan', 'execute', 'review', 'verify', null]) {
    for (const canWriteTasks of [true, false]) {
      const worker = { name: 'helper', role, ...workerRoleDefinition(role), canWriteTasks, planDir: '/answers' };
      for (const text of [workerAppend(worker), workerFirst(worker, [], 'go')]) {
        expect(text.includes('plan-writing skill')).toBe(role === 'plan');
        expect(text.includes('completion criteria') && text.includes('shared paths')).toBe(
          role === 'plan' && canWriteTasks,
        );
        expect(text.includes('/answers')).toBe(false);
      }
    }
  }
});

it('gives every Worker the file rule and its screenshot instructions by behavior, whatever its role is called', () => {
  const own = 'Look at the page once.';
  const configured = (role: string, behavior: { readOnly?: boolean; independentCheck?: boolean } = {}) => ({
    name: 'helper',
    role,
    roleDescription: 'General work.',
    roleInstructions: own,
    canWriteTasks: false,
    readOnly: false,
    independentCheck: false,
    ...behavior,
  });
  const workers = [
    ...[null, 'advisor', 'design', 'plan', 'execute', 'verify', 'review'].map((role) => ({
      name: 'helper',
      role,
      ...workerRoleDefinition(role),
    })),
    configured('my-coder'),
    configured('execute', { readOnly: true }),
    configured('execute', { independentCheck: true }),
    { ...configured('my-planner'), canWriteTasks: true },
  ];
  for (const worker of workers) {
    const system = workerAppend(worker);
    const { readOnly, independentCheck } = worker;
    expect(system).toMatch(/user needs to open.*page or document.*screenshots.*working directory.*paths/i);
    expect(/screenshots before the work is finished.*one Markdown file/i.test(system)).toBe(!independentCheck);
    // Whoever only reads or plans shows the user no change (K8); whoever may plan submits it as its page.
    const finishes = !readOnly && !worker.canWriteTasks;
    const plans = !readOnly && !independentCheck;
    expect(system.includes('submit an acceptance page')).toBe(finishes);
    expect(system.includes('one plan page per approval')).toBe(plans);
    expect(system.includes('Submit every plan or design you write')).toBe(!plans);
    expect(system.includes('every spec as its plan page')).toBe(plans);
    expect(system.includes('thirty seconds')).toBe(finishes);
    expect(system.includes('one minute')).toBe(plans);
    expect(system.includes('technical reader')).toBe(plans);
    expect(system.includes('spec contradicts')).toBe(finishes);
    expect(system.includes('Draw one PNG')).toBe(plans);
    if (plans) {
      expect(system).toMatch(/方案.*spec/);
      expect(system).toMatch(/Skip pure copy.*Verify existing names.*label proposed ones.*unnamed roles/);
      expect(system).toMatch(/after\.image.*needs_user.*extra planned.*phone width/);
      expect(system).toContain('Preserve IDs and unresolved needs_user');
    }
    // What holds for both kinds of page is said once.
    for (const shared of [
      /will look nothing up|no prior context or lookups/,
      /Open every image before submitting/,
      /without Task numbers/,
    ])
      expect(system.split(shared)).toHaveLength(finishes || plans ? 2 : 1);
    expect(system.includes('If the implementer submitted an acceptance page')).toBe(independentCheck && !readOnly);
    expect(system.includes(own)).toBe('roleInstructions' in worker);
    for (const text of [system, workerFirst(worker, [], 'go')])
      expect(/screenshot only.*problem/i.test(text)).toBe(independentCheck);
  }
});

it('tells every Worker, whatever its role, to bound its waits, right after the progress notes', () => {
  const custom = { name: 'helper', role: 'my-coder', roleDescription: 'General work.', canWriteTasks: false };
  const roles = [null, 'advisor', 'design', 'plan', 'execute', 'verify', 'review'];
  for (const worker of [...roles.map((role) => ({ name: 'helper', role, ...workerRoleDefinition(role) })), custom]) {
    const sections = workerAppend(worker).split('\n\n');
    const waits = sections.filter((section) => section.includes('nohup'));
    expect(waits).toHaveLength(1);
    expect(sections[sections.indexOf(waits[0]!) - 1]).toContain('add_task_note');
    // What the Router asks of a wait (routerSystemPrompt) is what the Worker is told to state.
    expect(waits[0]).toMatch(/normally takes.*progress.*outer limit/);
    expect(waits[0]).toMatch(/end a turn.*normally takes.*so far.*latest progress.*time.*look again/);
    expect(waits[0]).toMatch(/&.*nohup.*setsid/);
  }
});

it('formats structured summaries of the other active Workers', () => {
  const text = workerFirst(
    { name: 'guide', role: 'advisor', canWriteTasks: true },
    [
      { name: 'builder', role: null, tasks: [2], cwd: '/work' },
      { name: 'reader', role: 'review', tasks: [], cwd: '/review' },
    ],
    'begin',
  );
  expect(text).toContain('Other active Workers:\nbuilder · T2 · /work\nreader · review · /review\n\n');
});

describe('routerSystemPrompt', () => {
  it('keeps source rules next to unsettled assignments in both modes', () => {
    const rules = (['isolated', 'in-project'] as const).map((mode) => {
      const prompt = routerSystemPrompt(mode);
      const sections = prompt.split('\n\n');
      const index = sections.findIndex((section) => section.startsWith('When assigning a Task'));
      expect(sections[index]).toMatch(/For unsettled work.*words.*with quote.*facts.*sources/);
      expect(sections[index + 1]).toMatch(/^A fact is/);
      expect(prompt.match(/A fact is/g)).toHaveLength(1);
      return sections.slice(index, index + 2);
    });
    expect(rules[1]).toEqual(rules[0]);
  });

  it('uses the same dispatch and approval rules before Task creation in both modes', () => {
    const rules = (['isolated', 'in-project'] as const).map((mode) => {
      const sections = routerSystemPrompt(mode).split('\n\n');
      return sections[sections.findIndex((s) => s.startsWith('Create a Task')) - 1];
    });
    expect(rules[0]).toMatch(/small change.*execute.*bug report.*plan Worker/i);
    expect(rules[0]).toMatch(/design Worker.*approval.*choice/i);
    expect(routerSystemPrompt('isolated')).not.toMatch(/advisor/i);
    expect(rules[1]).toBe(rules[0]);
  });

  it('has every plan page that needs approval reviewed, and tells who implements it where both are', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const section = routerSystemPrompt(mode)
        .split('\n\n')
        .find((s) => s.includes('plan page'));
      expect(section).toMatch(/explained technical names.*titles and notes alone.*one revision/);
      expect(section).toMatch(/request_review for every plan page.*approval.*nothing to judge/);
      expect(section).toMatch(/implementers.*version ID and spec path.*cover every promise/);
    }
  });

  it('limits screenshot requests when creating Tasks in both modes', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const section = routerSystemPrompt(mode)
        .split('\n\n')
        .find((s) => s.includes('Create a Task'));
      expect(section).toMatch(/screenshots.*only when the user/i);
    }
  });

  it('distinguishes the user’s own words, group notes included, from Question answers in both modes', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const section = routerSystemPrompt(mode)
        .split('\n\n')
        .find((s) => s.includes('record_decision'));
      expect(section).toMatch(/chat.*direct conversation.*group note/);
      expect(section).toMatch(/Do not record Question answers.*exception.*changes or ends an existing Decision/);
    }
  });

  it('puts implementation after approval and before assignment with preferences', () => {
    const preference = { source: 'global', files: [], roles: [], guidelines: '' };
    for (const mode of ['isolated', 'in-project'] as const) {
      const section = routerSystemPrompt(mode, preference)
        .split('\n\n')
        .find((s) => s.includes('request_review'));
      expect(section).toMatch(
        /LGTM.*ask even though.*approved plan or design.*implementation in the same turn.*stop there.*whether to do it.*For multiple Tasks/,
      );
    }
  });

  it('is one text, with nothing left to fill in', () => {
    expect(routerSystemPrompt()).toEqual(expect.any(String));
    expect(routerSystemPrompt()).not.toMatch(/\{\{/);
  });

  it("ends in the user's own guidelines, after those of the file, with or without a config file; none adds nothing", () => {
    const file = { source: 'global', files: [], roles: [], guidelines: 'FILE' };
    for (const preference of [file, { ...file, guidelines: '' }, null]) {
      const plain = routerSystemPrompt('isolated', preference);
      expect(routerSystemPrompt('isolated', preference, undefined, true, [])).toBe(plain);
      const own = routerSystemPrompt('isolated', preference, undefined, true, ['ONE', 'TWO']);
      expect(own.startsWith(plain + '\n\n')).toBe(true);
      expect(own.endsWith('\n1. ONE\n2. TWO')).toBe(true);
    }
  });

  it('a change of them gives the whole list to the Router, and in a brief only that they changed', () => {
    expect(guidelinesChangedText('user', ['ONE', 'TWO'])).toMatch(/\n1\. ONE\n2\. TWO$/);
    expect(guidelinesChangedText('user', [])).not.toContain('\n');
    expect(guidelinesChangedText('user', ['ONE'], true)).not.toContain('ONE');
  });

  it('in-project: the same prompt with one section more, before what is said of replies', () => {
    const isolated = routerSystemPrompt().split('\n\n');
    const inProject = routerSystemPrompt('in-project').split('\n\n');
    expect(routerSystemPrompt('isolated')).toBe(routerSystemPrompt());
    expect(inProject).toHaveLength(isolated.length + 1);
    expect(inProject.toSpliced(-3, 1)).toEqual(isolated);
    expect(inProject.at(-3)).toMatch(/read-only tools and Bash/);
  });

  it('in both modes, one section on what the clocks wake it for, naming set_reminder and the states it reads', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const sections = routerSystemPrompt(mode).split('\n\n');
      const clocks = sections.filter((section) => section.includes('waiting_system'));
      expect(clocks).toHaveLength(1);
      expect(clocks[0]).toContain('set_reminder');
      // G4: a stalled Worker may be interrupted; how is the interrupt's own section.
      expect(clocks[0]).toMatch(/interrupt it/);
      expect(clocks[0]).not.toContain('interrupt_worker');
    }
  });

  it('in both modes, judges a wait for background tasks by evidence, in one section after the clocks', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const sections = routerSystemPrompt(mode).split('\n\n');
      const index = sections.findIndex((section) => section.includes('waiting_system')) + 1;
      const wait = sections[index]!;
      expect(wait).toMatch(/background tasks.*evidence/);
      expect(wait).toMatch(/normally takes.*so far.*progress.*time/);
      // The Worker first, then another one; the user hears of it until it is settled.
      expect(wait).toMatch(/have the Worker.*open another Worker.*without changing files.*reply to the user/i);
      expect(wait).toMatch(/set_reminder/);
      // The rule lives here only: neither the interrupt nor the clocks say what to do about a background task.
      const others = sections.filter((_, i) => i !== index);
      expect(others.filter((section) => /background task looks stuck/.test(section))).toEqual([]);
      expect(sections[index - 1]).toMatch(/in a turn.*one reminder alone/i);
    }
  });

  it('in both modes, one section on the Task check: what to do with each, and to write its ID down', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const sections = routerSystemPrompt(mode).split('\n\n');
      const checks = sections.filter((section) => section.includes('Task check'));
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatch(/Question.*review.*blocking Flag.*reminder.*Task’s ID.*mute_check/);
      expect(checks[0]).toMatch(/not ask the user again/i);
      // A blocking Flag names its Tasks wherever one is called for.
      expect(sections.find((section) => section.includes('open a Flag with the exact steps'))).toMatch(
        /can_act_now.*urgent.*Tasks.*blocking.*links/,
      );
    }
  });

  it('in both modes, one section on interrupting: interrupt_worker before message_worker', () => {
    for (const mode of ['isolated', 'in-project'] as const) {
      const interrupts = routerSystemPrompt(mode)
        .split('\n\n')
        .filter((section) => section.includes('interrupt_worker'));
      expect(interrupts).toHaveLength(1);
      expect(interrupts[0]!.indexOf('interrupt_worker')).toBeLessThan(interrupts[0]!.indexOf('message_worker'));
    }
  });

  it('a stalled Worker in a turn can be interrupted; one with only background tasks running is not said to be', () => {
    const stall = { worker: 'w', session: 1, line: 'silent' as const, count: 1, since: 's', lastedMs: 60_000 };
    const facts = { lastOutputAt: null, activity: null, usedTokens: null, tasks: [] };
    expect(workerStalledText({ ...stall, ...facts, backgroundOnly: false })).toContain('interrupt_worker');
    expect(workerStalledText({ ...stall, ...facts, backgroundOnly: true })).not.toContain('interrupt');
    expect(workerStalledText({ ...stall, ...facts, line: 'turn', backgroundOnly: true })).not.toContain('interrupt');
  });

  it('names both usage-limit waits by the words of the Worker’s turn record: only the timed one goes on by itself', () => {
    const manual = workerTurnText('', { limit: { manual: true, manualReason: 'reset_unknown' } });
    const timed = workerTurnText('', { limit: { manual: false, continueAt: '2026-12-11T10:00:00.000Z' } });
    expect(manual).toContain(MANUAL_WAIT);
    expect(manual).not.toContain(TIMED_WAIT);
    expect(timed).toContain(TIMED_WAIT);
    expect(timed).not.toContain(MANUAL_WAIT);
    for (const mode of ['isolated', 'in-project'] as const) {
      const clocks = routerSystemPrompt(mode)
        .split('\n\n')
        .find((section) => section.includes('waiting_system'))!;
      expect(clocks).toContain(MANUAL_WAIT);
      expect(clocks).toContain(TIMED_WAIT);
    }
  });
});

it('warns Router and Workers only outside a repository', () => {
  const warning = 'The project directory is not a git repository. Do not create a repository or use worktrees in it.';
  expect(deckCoordinatorBackground('Demo', '/demo', 'Mac', false)).toContain('on Mac. ' + warning);
  expect(deckCoordinatorBackground('Demo', '/demo', 'Mac', true)).not.toContain(warning);
});
