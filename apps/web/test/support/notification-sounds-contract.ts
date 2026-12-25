import { CUSTOM_SOUND_LIMITS, encodeWav } from '@vibench/connection/notification-sounds';
import { type ApiClient, ApiError } from '../../src/lib/api/client.ts';
import type { NotificationPreferences, SoundChoice } from '../../src/lib/api/types.ts';
import { withEvent } from '../../src/lib/notification-settings.ts';

// What the server takes as a recorded sound, what it refuses, and what becomes of a type that has one when it is
// deleted. Run against the real one (apps/server/test/notification-sounds.test.ts) and the stories'
// (test/notification-sounds.test.ts): the same answers.

type Api = Pick<
  ApiClient,
  | 'getNotificationSettings'
  | 'saveNotificationSettings'
  | 'addNotificationSound'
  | 'readNotificationSound'
  | 'renameNotificationSound'
  | 'removeNotificationSound'
>;

const { sampleRate, count } = CUSTOM_SOUND_LIMITS;

/** A tone that is `ms` long, as the page would send it. */
export function tone(ms: number, rate: number = sampleRate): Uint8Array<ArrayBuffer> {
  const samples = new Float32Array(Math.round((ms / 1000) * rate));
  return encodeWav(
    samples.map((_, i) => Math.sin(i / 9) * 0.4),
    rate,
  );
}
const changed = (at: number, to: number) => {
  const wav = tone(300);
  wav[at] = to;
  return wav;
};

/** Each comes after the one before: `say` keeps what it came to, and what the account has afterwards. */
export async function notificationSoundsContract(api: Api): Promise<Record<string, string>> {
  const said: Record<string, string> = {};
  const say = async (name: string, doing: Promise<unknown>) => {
    const result = await doing.then(
      () => 'done',
      (error: unknown) => (error instanceof ApiError ? `${error.status} ${error.code}` : String(error)),
    );
    said[name] = `${result}: ${summary(await api.getNotificationSettings())}`;
  };
  const idOf = async (name: string) =>
    (await api.getNotificationSettings()).sounds.find((sound) => sound.name === name)!.id;
  const use = async (choice: SoundChoice) =>
    api.saveNotificationSettings(
      withEvent((await api.getNotificationSettings()).settings, 'question', { sound: choice }),
    );

  await say('one', api.addNotificationSound('有问题', tone(300)));
  await say('without a name', api.addNotificationSound('  ', tone(300)));
  await say('with a name of 21', api.addNotificationSound('字'.repeat(21), tone(300)));
  await say('with a name of 20, each of two units', api.addNotificationSound('🔔'.repeat(20), tone(300)));
  await say('no WAV file', api.addNotificationSound('文字', new TextEncoder().encode('ding dong')));
  await say('nothing', api.addNotificationSound('空的', new Uint8Array()));
  await say('two channels', api.addNotificationSound('立体声', changed(22, 2)));
  await say('cut short', api.addNotificationSound('半个', tone(300).slice(0, 5000)));
  await say('another rate', api.addNotificationSound('别的采样率', tone(300, 48_000)));
  await say('too short', api.addNotificationSound('太短', tone(199)));
  await say('as short as it may be', api.addNotificationSound('最短', tone(200)));
  await say('too long', api.addNotificationSound('太长', tone(5001)));
  await say('as long as it may be', api.addNotificationSound('最长', tone(5000)));
  await say('larger than any is', api.addNotificationSound('太大', tone(6000)));

  const id = await idOf('有问题');
  said['read back'] = String(Buffer.from(await api.readNotificationSound(id)).equals(Buffer.from(tone(300))));
  await say('one there is not, read', api.readNotificationSound('nsnd_none'));
  await say('used for a type', use({ kind: 'custom', id }));
  await say('one there is not, used', use({ kind: 'custom', id: 'nsnd_none' }));
  await say('another name', api.renameNotificationSound(id, '有事找你'));
  await say('no name', api.renameNotificationSound(id, ' '));
  await say('one there is not, renamed', api.renameNotificationSound('nsnd_none', '名字'));
  await say('deleted while a type has it', api.removeNotificationSound(id));
  await say('deleted twice', api.removeNotificationSound(id));
  await say('deleted while no type has it', api.removeNotificationSound(await idOf('最长')));

  const { sounds } = await api.getNotificationSettings();
  for (let i = sounds.length; i < count; i++) await api.addNotificationSound(`第 ${i + 1} 个`, tone(200));
  const more = await api.addNotificationSound('多一个', tone(200)).catch((error: unknown) => error);
  said['one too many'] = more instanceof ApiError ? `${more.status} ${more.code} ${more.message}` : 'taken';
  await api.removeNotificationSound(await idOf('最短'));
  const { sounds: last } = await api.addNotificationSound('刚好', tone(200));
  said['one in place of another'] = `${last.length}, the last: ${last.at(-1)!.name}`;
  return said;
}

function summary({ settings, sounds }: NotificationPreferences): string {
  const { sound } = settings.events.question;
  const custom = sound.kind === 'custom' && sounds.find(({ id }) => id === sound.id);
  const used = sound.kind === 'none' ? 'silent' : custom ? custom.name : sound.id;
  return `question ${used}; ${sounds.map(({ name, durationMs }) => `${name} ${durationMs}`).join(', ')}`;
}

const bells = `${'🔔'.repeat(20)} 300`;
const two = `question rise; 有问题 300, ${bells}`;
const three = `${two}, 最短 200`;
const four = `${three}, 最长 5000`;
const used = four.replace('question rise', 'question 有问题');
const renamed = used.replaceAll('有问题', '有事找你');
const left = `question rise; ${bells}, 最短 200, 最长 5000`;
export const expectedNotificationSounds: Record<string, string> = {
  one: 'done: question rise; 有问题 300',
  'without a name': '400 invalid_request: question rise; 有问题 300',
  'with a name of 21': '400 invalid_request: question rise; 有问题 300',
  'with a name of 20, each of two units': `done: ${two}`,
  'no WAV file': `400 sound_invalid: ${two}`,
  nothing: `400 sound_invalid: ${two}`,
  'two channels': `400 sound_invalid: ${two}`,
  'cut short': `400 sound_invalid: ${two}`,
  'another rate': `400 sound_invalid: ${two}`,
  'too short': `400 sound_invalid: ${two}`,
  'as short as it may be': `done: ${three}`,
  'too long': `400 sound_invalid: ${three}`,
  'as long as it may be': `done: ${four}`,
  'larger than any is': `413 request_too_large: ${four}`,
  'read back': 'true',
  'one there is not, read': `404 sound_not_found: ${four}`,
  'used for a type': `done: ${used}`,
  'one there is not, used': `404 sound_not_found: ${used}`,
  'another name': `done: ${renamed}`,
  'no name': `400 invalid_request: ${renamed}`,
  'one there is not, renamed': `404 sound_not_found: ${renamed}`,
  'deleted while a type has it': `done: ${left}`,
  'deleted twice': `404 sound_not_found: ${left}`,
  'deleted while no type has it': `done: ${left.replace(', 最长 5000', '')}`,
  'one too many': '409 sound_limit_reached 最多 12 个提示音，先删掉一个',
  'one in place of another': '12, the last: 刚好',
};
