import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepArtifacts } from '../src/artifacts.ts';
import { PI_KEY, PI_SESSIONS, writePiWrapper } from '../src/pi.ts';

// `stack up --pi`: the program the Dispatcher starts as pi. Here a script stands in for pi, no model is asked.

let root: string;
let bin: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "vibench-stack-pi's-"));
  bin = join(root, 'bin');
  mkdirSync(bin);
  const script = '#!/bin/sh\necho "HOME=$HOME"\necho "DIR=$PI_CODING_AGENT_DIR"\nprintf "%s\\n" "$@"\n';
  writeFileSync(join(bin, 'pi'), script, { mode: 0o755 });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function run(wrapper: string, ...args: string[]) {
  const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, 'agent-home') };
  const { status, stdout } = spawnSync(wrapper, args, { env, encoding: 'utf8' });
  const [home, dir, ...given] = stdout.split('\n').slice(0, -1);
  return { status, home, dir, given };
}
const session = ['--mode', 'rpc', '--model', 'anthropic/claude-haiku-5-5', '--system-prompt', ''];

describe('stack up --pi 的包装脚本', () => {
  it('用用户自己的 HOME，会话记录写到这次的目录，别的参数原样', () => {
    const wrapper = writePiWrapper(root);
    expect(run(wrapper, ...session)).toEqual({
      status: 0,
      home: `HOME=${homedir()}`,
      dir: 'DIR=',
      given: ['--session-dir', join(root, PI_SESSIONS), ...session],
    });
    expect(run(wrapper, '--version').given).toEqual(['--version']);
  });

  it('不替用户更新 Pi 和它的模型目录', () => {
    const wrapper = writePiWrapper(root);
    for (const args of [['update'], ['update', '--models']])
      expect(run(wrapper, ...args)).toMatchObject({ status: 1, given: [] });
  });

  it('--pi-agent-dir 换一份配置，HOME 也不是用户的', () => {
    const wrapper = writePiWrapper(root, "/tmp/it's empty");
    expect(run(wrapper, ...session)).toMatchObject({
      home: `HOME=${join(root, 'agent-home')}`,
      dir: "DIR=/tmp/it's empty",
    });
  });

  it('写了测试用的密钥，指定了模型的会话就用它；删掉又用登录的', () => {
    const wrapper = writePiWrapper(root);
    const key = join(root, PI_KEY);
    writeFileSync(key, 'not a key\n');
    expect(run(wrapper, ...session).given.slice(0, 4)).toEqual([
      '--session-dir',
      join(root, PI_SESSIONS),
      '--api-key',
      'not a key',
    ]);
    // Pi takes a key only along with a model: asking which models there are goes without.
    expect(run(wrapper, '--mode', 'rpc', '--no-session').given).not.toContain('--api-key');
    rmSync(key);
    expect(run(wrapper, ...session).given).not.toContain('--api-key');
  });
});

it('收尾时把 Pi 的会话记录留在日志目录', () => {
  const logs = join(root, 'logs');
  mkdirSync(join(root, PI_SESSIONS, '--repo--'), { recursive: true });
  mkdirSync(logs);
  writeFileSync(join(root, PI_SESSIONS, '--repo--', 'one.jsonl'), '{}\n');
  keepArtifacts(root, logs);
  expect(existsSync(join(logs, PI_SESSIONS))).toBe(true);
  expect(readFileSync(join(logs, PI_SESSIONS, '--repo--', 'one.jsonl'), 'utf8')).toBe('{}\n');
});
