import { defaultNotificationSettings } from '@vibench/connection/notification-sounds';
import { type ApiClient, ApiError } from '../../src/lib/api/client.ts';
import type { NotificationSettings, SoundChoice } from '../../src/lib/api/types.ts';

// What the server takes as the account's notification settings, and what it refuses. Run against the real one
// (apps/server/test/notification-settings.test.ts) and the stories' (test/notification-settings.test.ts): the same
// answers.

type Input = Record<string, unknown>;

const saved = (change: (events: Input) => unknown = () => undefined): Input => {
  const settings = structuredClone(defaultNotificationSettings()) as unknown as { events: Input };
  change(settings.events);
  return settings;
};
const sound = (choice: unknown) => saved((events) => (events.question = { notify: true, sound: choice }));

/** Each is saved over the one before. */
const INPUTS: Record<string, Input> = {
  'the defaults': saved(),
  'a type off, another without a sound': saved((events) => {
    events.reply = { notify: false, sound: { kind: 'builtin', id: 'tap' } };
    events.review = { notify: true, sound: { kind: 'none' } };
  }),
  'another built-in sound': sound({ kind: 'builtin', id: 'bell' }),
  'a type missing': saved((events) => delete events.flag),
  'a type there is not': saved((events) => (events.issue = { notify: true, sound: { kind: 'none' } })),
  'no events': {},
  'a field more': { ...saved(), quiet: true },
  'a field more in a type': saved((events) => (events.flag = { ...(events.flag as object), volume: 3 })),
  'on and off in words': saved((events) => (events.flag = { ...(events.flag as object), notify: 'yes' })),
  'no sound at all': saved((events) => (events.flag = { notify: true })),
  'a sound there is not': sound({ kind: 'builtin', id: 'whistle' }),
  'a sound with a name of Object’s': sound({ kind: 'builtin', id: 'constructor' }),
  'a recorded one there is not': sound({ kind: 'custom', id: 'nsnd_1' }),
  'a recorded one without its ID': sound({ kind: 'custom' }),
  'a kind there is not': sound({ kind: 'file', id: 'rise' }),
  'a built-in one without its ID': sound({ kind: 'builtin' }),
  'none, with an ID': sound({ kind: 'none', id: 'rise' }),
};

/** For each input what it came to, and what is read afterwards: which types are off, and the sounds not by default. */
export async function notificationSettingsContract(
  api: Pick<ApiClient, 'getNotificationSettings' | 'saveNotificationSettings'>,
) {
  const answers: Record<string, string> = {};
  for (const [name, input] of Object.entries(INPUTS)) {
    const result = await api.saveNotificationSettings(input as unknown as NotificationSettings).then(
      () => 'saved',
      (error: unknown) => (error instanceof ApiError ? `${error.status} ${error.code}` : String(error)),
    );
    answers[name] = `${result}: ${summary((await api.getNotificationSettings()).settings)}`;
  }
  return answers;
}

function summary({ events }: NotificationSettings): string {
  const usual = defaultNotificationSettings().events;
  const differs = (Object.keys(usual) as (keyof typeof usual)[]).flatMap((event) => {
    const { notify, sound: choice } = events[event];
    const words = [...(notify ? [] : ['off']), ...(name(choice) === name(usual[event].sound) ? [] : [name(choice)])];
    return words.length ? [`${event} ${words.join(' ')}`] : [];
  });
  return differs.join(', ') || 'defaults';
}
const name = (choice: SoundChoice) => (choice.kind === 'none' ? 'silent' : choice.id);

const kept = '400 invalid_request: question bell';
export const expectedNotificationSettings: Record<string, string> = {
  'the defaults': 'saved: defaults',
  'a type off, another without a sound': 'saved: review silent, reply off',
  'another built-in sound': 'saved: question bell',
  'a type missing': kept,
  'a type there is not': kept,
  'no events': kept,
  'a field more': kept,
  'a field more in a type': kept,
  'on and off in words': kept,
  'no sound at all': kept,
  'a sound there is not': kept,
  'a sound with a name of Object’s': kept,
  'a recorded one there is not': '404 sound_not_found: question bell',
  'a recorded one without its ID': kept,
  'a kind there is not': kept,
  'a built-in one without its ID': kept,
  'none, with an ID': kept,
};
