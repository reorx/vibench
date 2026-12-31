import { expect, it } from '@vibench/test-kit';
import { AUTOPILOT_ON, AUTOPILOT_SWITCH, autopilotSwitchedText, DEPUTY_LOOKS } from '@vibench/prompts';
import { deputyWorld } from './support/deputy.ts';

// Every text of autopilot, verbatim, as messages.test.ts has the others: what the deputy is sent and what the Router is
// told. The judging in the deputy's system prompt is what its accuracy was measured with: a change of it here means
// measuring again (kb/plans/2026-12-30-autopilot-levels/index.md).

it('what the deputy is sent and answered', async () => {
  const t = await deputyWorld();
  await t.ask(1);
  const [first] = (await t.up(), t.inputs());
  const tools = t.w.coordinators.toolsFor({ coordinatorId: t.id, sessionId: t.session() });
  await t.begin();
  const receipts = [
    t.judge([{ id: 'Q1', why: 'A colour, as they chose before.' }]),
    t.judge([{ id: 'Q1' }, { id: 'Q9' }]),
  ];
  await t.finish();
  t.w.say(t.id, 'Keep the pages plain.');
  t.w.coordinators.answerGroup(t.id, t.questions()[0]!.askedEntry, [{ n: 1, option: 'b' }], 'user-1', undefined, true);
  await t.answer();
  t.w.coordinators.setGuidelines(t.id, ['No emoji.'], []);
  t.w.coordinators.setDeputyPreferences('In this project, leave releases to me.', '');
  await t.ask(2);
  const next = t.inputs().at(-1);
  await t.begin();
  receipts.push(t.judge([{ id: 'Q2', touches: 'live' }, { id: 'Q3' }]));
  const texts = [
    ['System prompt', t.start().systemPrompt],
    [
      'Tools',
      JSON.stringify(
        tools.filter(({ name }) => name === 'answer_questions' || name === 'review_file'),
        null,
        2,
      ),
    ],
    ['First input of a session', first],
    ['The next input', next],
    ['What answer_questions returns', receipts.map((each) => (each.ok ? each.text : each.reason)).join('\n')],
  ];
  await expect(sections(texts)).toMatchFileSnapshot('./messages/deputy.txt');
});

it('what the Router is told', async () => {
  const t = await deputyWorld();
  const asked = await t.ask(2);
  await t.look([
    { id: 'Q1', why: 'A colour, as they chose before.', sure: 88 },
    { id: 'Q2', why: 'It goes public.', touches: 'live', sure: 95 },
  ]);
  const { seq } = t.records('question_decided')[0]!;
  const group = t.questions()[0]!.askedEntry;
  await t.answer();
  const listed = t.did('list', { what: 'questions' });
  t.w.coordinators.answerGroup(t.id, group, [{ n: 1, option: 'b' }], 'user-1', undefined, true);
  await t.w.settle();
  const answer = t.w.thread(t.id).findLast(({ kind }) => kind === 'user.answer')!;
  const texts = [
    [
      'In the system prompt while it is on',
      [
        AUTOPILOT_ON,
        AUTOPILOT_SWITCH,
        autopilotSwitchedText('low'),
        autopilotSwitchedText('mid'),
        autopilotSwitchedText('high'),
      ].join('\n\n'),
    ],
    ['autopilot_switched on, in a brief', autopilotSwitchedText('low', true)],
    ['autopilot_switched off', autopilotSwitchedText('off')],
    ['autopilot_switched off, in a brief', autopilotSwitchedText('off', true)],
    ['What ask_user returns', asked],
    ['question_decided', t.did('read', { id: `E:${seq}` })],
    ['list questions', listed],
    ['The user changed one', t.did('read', { id: `E:${answer.seq}` })],
  ];
  expect(asked).toContain(DEPUTY_LOOKS);
  await expect(sections(texts)).toMatchFileSnapshot('./messages/autopilot.txt');
});

const sections = (texts: (string | undefined)[][]) =>
  texts.map(([title, text]) => `===== ${title}\n\n${text}`).join('\n\n') + '\n';
