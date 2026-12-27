import type { AgentId, ProtocolError } from '@vibench/protocol';
import { DEFAULTS } from '@vibench/coordinator';
import { BUILTIN_PREFERENCE_YAML } from '@vibench/prompts';
import { describe, expect, it } from '@vibench/test-kit';
import { DEFAULT_WORK_HOURS } from '../../../packages/coordinator/src/clocks/work-hours.ts';
import { effectivePreference } from '../../../packages/coordinator/src/preference/effective.ts';
import { parsePreference } from '../../../packages/coordinator/src/preference/parse.ts';
import { confirmDefaults, issueDefault, PREFERENCE_TEXT, type DevicePreview } from '../src/domain/setup-guide/preference-file.ts';

// 「就用这些」 (kb/plans/2026-12-17-onboarding/setup-guide.md「第 3 步」): ~/.agents/coordinator.yaml is made when
// there is none and otherwise left alone. The device is a map of files here.

const PATH = '/Users/me/.agents/coordinator.yaml';
const choice = (agent: AgentId, model: string) => ({ agent, model, effort: 'medium' });
type Login = DevicePreview['agents'][number]['login'];
const logins = (claude: Login, codex: Login = 'ready'): DevicePreview['agents'] => [
  { agent: 'claude', login: claude },
  { agent: 'codex', login: codex },
];
const models = (roles: { name: string; choice: ReturnType<typeof choice> }[] = []) => ({
  coordinator: choice('codex', 'sol'),
  worker: choice('codex', 'sol-mini'),
  roles,
});

function device(options: { content?: string; unreadable?: string; models?: DevicePreview['models']; create?: () => ProtocolError | undefined } = {}) {
  const files = new Map(options.content === undefined ? [] : [[PATH, options.content]]);
  const created: string[] = [];
  return {
    files,
    created,
    preview: async (): Promise<DevicePreview> => ({
      preference: {
        files: [
          {
            scope: 'global',
            path: PATH,
            state: options.unreadable ? 'unreadable' : !files.has(PATH) ? 'missing' : files.get(PATH) === 'bad' ? 'invalid' : 'ok',
            problems: options.unreadable ? [options.unreadable] : [],
          },
        ],
      },
      agents: logins('ready'),
      models: options.models === undefined ? models() : options.models,
    }),
    create: async (path: string, content: string) => {
      created.push(path);
      const error = options.create?.();
      if (error) return { ok: false as const, error };
      files.set(path, content);
      return { ok: true as const };
    },
  };
}

describe('confirmDefaults', () => {
  it('没有文件：写进向导里给看的那份原文，再读一遍', async () => {
    const ports = device();
    expect((await confirmDefaults(ports)).preference.files[0]!.state).toBe('ok');
    expect(ports.files.get(PATH)).toBe(PREFERENCE_TEXT);
  });

  it.each(['roles: []', 'bad'])('已经有文件（%s）：不写，原文不变', async (content) => {
    const ports = device({ content });
    await confirmDefaults(ports);
    expect(ports.created).toEqual([]);
    expect(ports.files.get(PATH)).toBe(content);
  });

  it('有文件但读不了：写明原因，不当成没有', async () => {
    const ports = device({ unreadable: 'EACCES: permission denied' });
    await expect(confirmDefaults(ports)).rejects.toMatchObject({
      code: 'preference_unreadable',
      message: expect.stringContaining('EACCES'),
    });
    expect(ports.created).toEqual([]);
  });

  it.each([undefined, 'coordinator: {models: [nothing]}'])(
    'Coordinator 没有能用的模型（文件：%s）：不写也不算确认',
    async (content) => {
      const ports = device({ content, models: null });
      await expect(confirmDefaults(ports)).rejects.toMatchObject({ code: 'coordinator_model_unavailable' });
      expect(ports.created).toEqual([]);
    },
  );

  it('写到一半有别人先建了：算成功，用那一份', async () => {
    const ports = device({
      create: () => {
        ports.files.set(PATH, 'roles: []');
        return { code: 'file_exists', message: 'file exists' };
      },
    });
    await confirmDefaults(ports);
    expect(ports.files.get(PATH)).toBe('roles: []');
  });

  it('等答复超时：文件其实写好了就算成功，没写成就报超时', async () => {
    const late = { code: 'command_timeout', message: '等待 Dispatcher 答复超时' };
    const written = device({
      create: () => {
        written.files.set(PATH, PREFERENCE_TEXT);
        return late;
      },
    });
    await confirmDefaults(written);
    await expect(confirmDefaults(device({ create: () => late }))).rejects.toMatchObject(late);
  });

  it('设备不让写：原样带回设备说的原因', async () => {
    const error = { code: 'privacy_pending', message: 'macOS is waiting', detail: 'iCloud Drive' };
    await expect(confirmDefaults(device({ create: () => error }))).rejects.toMatchObject(error);
  });

  it('位置上有东西却读不到（指向别处的链接断了）：说出来，不算确认', async () => {
    const ports = device({ create: () => ({ code: 'file_exists', message: 'file exists' }) });
    await expect(confirmDefaults(ports)).rejects.toMatchObject({
      code: 'preference_unreadable',
      message: expect.stringContaining(PATH),
    });
  });
});

describe('写进新文件的内容', () => {
  const read = (text: string) => {
    expect(parsePreference(text).problems).toEqual([]);
    return effectivePreference([], { builtin: text, catalog: {}, appliedAt: 'x' });
  };

  it('原样就是内置的配置', () => {
    expect(read(PREFERENCE_TEXT)).toEqual(read(BUILTIN_PREFERENCE_YAML));
  });

  it('工作时段和定期检查是注释，去掉 # 就能用，写的是默认值', () => {
    const { router } = read(PREFERENCE_TEXT.replaceAll(/^  # ((work_hours|checks): ?.*|  \w+: .*)$/gm, '  $1'));
    expect(router).toMatchObject({
      workHours: DEFAULT_WORK_HOURS,
      checks: {
        taskAfterMs: DEFAULTS.taskCheckMs,
        flagEveryMs: DEFAULTS.flagCheckMs,
        fileEveryMs: DEFAULTS.fileCheckMs,
        muteTaskMaxMs: DEFAULTS.muteTaskMaxMs,
        muteFlagMaxMs: DEFAULTS.muteFlagMaxMs,
      },
    });
  });
});

describe('issueDefault', () => {
  const read = (claude: Login, roles?: Parameters<typeof models>[0]) => ({ agents: logins(claude), models: models(roles) });

  it.each(['not_installed', 'not_logged_in'] as const)('Claude 是 %s：用写代码的那个模型，没有这个角色就用 Worker 的', (login) => {
    const develop = choice('codex', 'sol-max');
    expect(issueDefault(read(login, [{ name: 'develop', choice: develop }]))).toEqual(develop);
    expect(issueDefault(read(login))).toEqual(choice('codex', 'sol-mini'));
  });

  it.each(['ready', 'unknown'] as const)('Claude 是 %s：不设', (login) => {
    expect(issueDefault(read(login))).toBeNull();
  });

  it('选出来的是 Pi：Issue 用不了，看下一个，都是 Pi 就不设', () => {
    const pi = choice('pi', 'anthropic/claude-opus-5-6');
    const develop = [{ name: 'develop', choice: pi }];
    expect(issueDefault(read('not_installed', develop))).toEqual(choice('codex', 'sol-mini'));
    expect(issueDefault({ agents: logins('not_installed'), models: { ...models(develop), worker: pi } })).toBeNull();
    expect(issueDefault({ agents: logins('not_installed'), models: { ...models(), worker: pi } })).toBeNull();
  });
});
