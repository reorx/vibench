import { describe, expect, it } from 'vitest';
import type { CoordinatorPreferredModel, DeviceCoordinatorPreferenceResponse } from '../src/lib/api/types.ts';
import { defaultsRows, defaultsView } from '../src/lib/setup-defaults.ts';

type Login = DeviceCoordinatorPreferenceResponse['agents'][number]['login'];
const AGENTS = ['claude', 'codex', 'agy'] as const;
const sonnet = { agent: 'claude', model: 'claude-sonnet-5-5', effort: null } as const;
const astra = { agent: 'codex', model: 'gpt-6.3-astra', effort: 'medium' } as const;

function read(
  logins: [Login, Login, Login],
  state: 'ok' | 'missing' | 'invalid' | 'unreadable' = 'missing',
  candidates: Pick<CoordinatorPreferredModel, 'text' | 'problem'>[] | null = null,
): DeviceCoordinatorPreferenceResponse {
  return {
    preference: {
      source: state === 'ok' ? 'global' : 'builtin',
      files: [
        {
          scope: 'global',
          path: '/Users/me/.agents/coordinator.yaml',
          state,
          problems: state === 'invalid' ? ['第 12 行写错了'] : [],
        },
      ],
      appliedAt: '',
      overrides: [],
      router: {
        models: (candidates ?? []).map((one) => ({ choice: null, ...one })),
        readProject: false,
        notify: true,
        workerMessages: true,
        contextLimit: null,
      },
      worker: { models: [] },
      roles: [
        { name: 'release', description: 'Publish a version.' },
        { name: 'plan', description: 'Plan.' },
      ] as never,
      guidelines: '',
    },
    agents: AGENTS.map((agent, i) => ({ agent, canRunCoordinator: true, login: logins[i]! })),
    models: candidates
      ? null
      : {
          coordinator: sonnet,
          worker: sonnet,
          roles: [
            { name: 'plan', choice: astra },
            { name: 'release', choice: sonnet },
          ],
        },
  };
}
const foot = (value: DeviceCoordinatorPreferenceResponse | undefined) => defaultsView(value).foot;

describe('第 3 步的表', () => {
  it('先写活再写角色名，Coordinator 在最前、Worker 在最后；自己加的角色用文件里的原文', () => {
    expect(defaultsRows(read(['ready', 'ready', 'not_installed'])).map(({ work, role }) => [work, role])).toEqual([
      ['和你对话，安排并跟进工作', 'Coordinator'],
      ['讨论需求、查原因、写技术方案', 'plan'],
      ['Publish a version.', 'release'],
      ['没有分工的 Worker', 'Worker'],
    ]);
  });

  it('还没查到时行都在、模型空着；Coordinator 选不出时只剩它一行', () => {
    expect(defaultsRows(undefined)).toHaveLength(10);
    expect(defaultsRows(undefined).map(({ role }) => role)).not.toContain('advisor');
    expect(defaultsRows(undefined).every(({ choice }) => choice === undefined)).toBe(true);
    expect(defaultsRows(read(['ready', 'ready', 'ready'], 'ok', []))).toEqual([
      { work: '和你对话，安排并跟进工作', role: 'Coordinator', choice: null },
    ]);
  });
});

describe('第 3 步的开场、文件和按钮', () => {
  it('登录了几家就写几家；只有一家时说明为什么都是它', () => {
    expect(defaultsView(read(['ready', 'ready', 'not_installed'])).lede).toContain(
      '按你登录的 Claude Code 和 Codex 排好了',
    );
    expect(defaultsView(read(['not_logged_in', 'ready', 'not_installed'])).lede).toContain('现在只登录了 Codex');
    expect(defaultsView(read(['ready', 'ready', 'ready'])).lede).toContain('Claude Code、Codex 和 Antigravity');
  });

  it('有一家没答复：说没算谁，能重新检查，不拦', () => {
    const view = defaultsView(read(['unknown', 'ready', 'not_installed']));
    expect(view.lede).toContain('Claude Code 还没有答复，下面先按 Codex 排');
    expect(view).toMatchObject({ recheck: true, foot: { ready: true } });
  });

  it('四种文件：没有就新建，有就不改，写错先用内置的，读不了不能继续', () => {
    const logins: [Login, Login, Login] = ['ready', 'ready', 'not_installed'];
    expect(defaultsView(read(logins)).file).toEqual({ kind: 'new', path: '~/.agents/coordinator.yaml' });
    expect(defaultsView(read(logins, 'ok')).file?.kind).toBe('kept');
    expect(defaultsView(read(logins, 'invalid')).file).toMatchObject({ kind: 'broken', problems: '第 12 行写错了' });
    expect(defaultsView(read(logins, 'unreadable')).file?.kind).toBe('unreadable');
    expect(foot(read(logins, 'invalid')).ready).toBe(true);
    expect(foot(read(logins, 'unreadable')).ready).toBe(false);
    expect(foot(undefined).ready).toBe(false);
  });

  it('选不出模型：不能继续；每种原因都有一句；没写是哪家的不猜', () => {
    const problems = (value: DeviceCoordinatorPreferenceResponse) => {
      const { file, foot } = defaultsView(value);
      expect(foot.ready).toBe(false);
      return file?.kind === 'no_model' ? file : undefined;
    };
    const off: [Login, Login, Login] = ['not_logged_in', 'ready', 'not_installed'];
    expect(
      problems(
        read(off, 'ok', [
          { text: 'sonnet', problem: 'unknown_model' },
          { text: 'claude/opus', problem: 'agent_unavailable' },
          { text: 'sol:medium', problem: 'router_unsupported' },
          { text: 'sol:max', problem: 'unsupported_effort' },
          { text: 'codex/sol/medium', problem: 'slash_effort' },
        ]),
      ),
    ).toEqual({
      kind: 'no_model',
      path: '~/.agents/coordinator.yaml',
      login: true,
      problems: [
        '你的文件给 Coordinator 写了 5 个模型，现在都用不了。',
        'sonnet：已登录的 Codex 里没有它。',
        'claude/opus：Claude Code 没登录。',
        'sol:medium：还不能运行 Coordinator。',
        'sol:max：不支持这个 effort。',
        'codex/sol/medium：effort 要写在冒号后面，改成 codex/sol:medium。',
        'Claude Code 没登录，Antigravity 没装。',
      ],
    });
  });

  it('写了 Pi 的：说的是 Pi，不拿登录了的几家来说', () => {
    const { file } = defaultsView(
      read(['ready', 'unknown', 'not_installed'], 'ok', [
        { text: 'pi/opsu', problem: 'unknown_model' },
        { text: 'pi/anthropic/opus', problem: 'unknown_model' },
        { text: 'pi/opus', problem: 'agent_unavailable' },
        { text: 'pi/sol', problem: 'catalog_unknown' },
      ]),
    );
    expect(file?.kind === 'no_model' && file.problems.slice(1, 5)).toEqual([
      'pi/opsu：这台设备上没有。',
      'pi/anthropic/opus：Pi 没有登录 anthropic，或者 anthropic 没有这个型号。',
      'pi/opus：Agent 不可用。',
      'pi/sol：没问到 Pi。',
    ]);
  });

  it('没问到模型列表：说没问到谁，给重新检查，不叫人去登录；没有文件时说的是内置配置', () => {
    const { file } = defaultsView(
      read(['unknown', 'unknown', 'unknown'], 'missing', [{ text: 'sonnet', problem: 'catalog_unknown' }]),
    );
    expect(file).toMatchObject({ kind: 'no_model', login: false });
    expect(file?.kind === 'no_model' && file.problems.slice(0, 2)).toEqual([
      '内置配置给 Coordinator 写了 1 个模型，现在都用不了。',
      'sonnet：没问到 Claude Code、Codex 和 Antigravity。',
    ]);
  });
});
