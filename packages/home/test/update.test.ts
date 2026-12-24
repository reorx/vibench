import { describe, expect, it } from '@vibench/test-kit';
import type { UpdateRun } from '@vibench/http';
import {
  devicesNamed,
  goneRun,
  parseReadyPackage,
  parseUpdateFile,
  programsFor,
  skippedBetween,
  updatePaths,
  updateRunOf,
} from '../src/index.ts';

const run = {
  schema: 1,
  id: 'a1',
  kind: 'upgrade',
  from: '1.3.1',
  to: '1.4.0',
  notes: '更新',
  log: '/h/logs/upgrade-a1.log',
  state: 'failed',
  step: 'reverting',
  download: { received: 1, size: 2 },
  startedAt: 5,
  finishedAt: 9,
  restartLimitMs: 300000,
  failure: { code: 'start_server', message: '没起来。', outcome: 'reverted' },
};
const ready = {
  schema: 1,
  version: '1.4.0',
  from: '1.3.1',
  contentId: 'c'.repeat(64),
  notes: '',
  affectsPhone: false,
  downloadedAt: 1,
  checkedAt: 2,
};

describe.each([
  ['run/update.json', parseUpdateFile as (content: string) => object | undefined, run],
  ['ready.json', parseReadyPackage as (content: string) => object | undefined, ready],
])('%s', (_name, parse, whole) => {
  it('is read as it was written, with the fields of a later version', () => {
    expect(parse(JSON.stringify(whole))).toEqual(whole);
    const later = { ...whole, added: { by: 'a later version' } };
    expect(parse(JSON.stringify(later))).toEqual(later);
  });

  it('counts as not there when a field is missing or is something else, when it is half a file, or of another schema', () => {
    for (const key of Object.keys(whole)) {
      const { [key as keyof typeof whole]: _gone, ...rest } = whole as Record<string, unknown>;
      expect([key, parse(JSON.stringify(rest))]).toEqual([key, undefined]);
      expect([key, parse(JSON.stringify({ ...whole, [key]: { not: 'this' } }))]).toEqual([key, undefined]);
    }
    const text = JSON.stringify(whole);
    for (const broken of ['', 'null', '[]', text.slice(0, -5), JSON.stringify({ ...whole, schema: 2 })])
      expect(parse(broken)).toBeUndefined();
  });
});

it('a code of a later version is passed on; an outcome nobody knows is not', () => {
  const failed = (failure: object) => parseUpdateFile(JSON.stringify({ ...run, failure }));
  expect(failed({ ...run.failure, code: 'new_reason' })?.failure?.code).toBe('new_reason');
  expect(failed({ ...run.failure, outcome: 'sideways' })).toBeUndefined();
});

it('gives the web nothing but its own fields', () => {
  const file = parseUpdateFile(JSON.stringify({ ...run, request: { env: { HTTPS_PROXY: 'http://u:p@h' } }, pid: 1 }))!;
  const { schema: _schema, ...fields } = run;
  expect(updateRunOf(file)).toEqual({ ...fields, skipped: [] } as never);
});

it('the notes of the versions skipped are optional: files of versions before them are read, anything else there is not', () => {
  const skipped = [{ version: '1.3.5', notes: '- 一' }];
  expect(updateRunOf(parseUpdateFile(JSON.stringify({ ...run, skipped }))!).skipped).toEqual(skipped);
  expect(parseReadyPackage(JSON.stringify({ ...ready, skipped }))?.skipped).toEqual(skipped);
  for (const wrong of [null, 'x', [1], [{ version: '1.3.5' }]]) {
    expect(parseUpdateFile(JSON.stringify({ ...run, skipped: wrong }))).toBeUndefined();
    expect(parseReadyPackage(JSON.stringify({ ...ready, skipped: wrong }))).toBeUndefined();
  }
});

describe('the versions skipped', () => {
  const newer = (a: string, b: string) => Number(a.split('.')[1]) > Number(b.split('.')[1]);
  const recent = Array.from({ length: 40 }, (_, i) => ({ version: `1.${39 - i}.0`, notes: `- ${39 - i}` }));
  const between = (from: string, to: string, all = recent) => skippedBetween(all, from, to, newer).map(({ version }) => version);

  it('are those between the installed one and the new one, the newest first', () => {
    expect(between('1.39.0', '1.40.0')).toEqual([]);
    expect(between('1.38.0', '1.40.0')).toEqual(['1.39.0']);
    expect(between('1.36.0', '1.40.0')).toEqual(['1.39.0', '1.38.0', '1.37.0']);
    expect(between('1.0.0', '1.40.0')).toHaveLength(39);
    expect(between('1.36.0', '1.38.0', [...recent].reverse())).toEqual(['1.37.0']);
  });

  it('go by the numbers: the installed one need not be listed; without a list, or on the way back, there are none', () => {
    expect(between('1.36.0', '1.40.0', recent.filter(({ version }) => version !== '1.36.0'))).toHaveLength(3);
    expect(skippedBetween(undefined, '1.1.0', '1.40.0', newer)).toEqual([]);
    expect(between('1.40.0', '1.3.0')).toEqual([]);
    expect(between('1.4.0', '1.4.0')).toEqual([]);
  });
});

it('says what an update waits for, and for whom', () => {
  expect(programsFor(['linux-x64'])).toBe('Linux 设备的程序');
  expect(programsFor(['linux-x64', 'linux-arm64'])).toBe('Linux 设备的程序');
  expect(programsFor(['darwin-x64'])).toBe('Intel Mac 的程序');
  expect(programsFor(['darwin-x64', 'linux-arm64'])).toBe('Linux 设备和 Intel Mac 的程序');
  expect(devicesNamed(['树莓派'])).toBe('「树莓派」');
  expect(devicesNamed(['树莓派', '旧 iMac'])).toBe('「树莓派」和「旧 iMac」');
  expect(devicesNamed(['甲', '乙', '丙'])).toBe('「甲」「乙」等 3 台设备');
});

it('lies where both sides look', () => {
  expect(updatePaths('/h')).toEqual({
    progress: '/h/run/update.json',
    ready: '/h/versions/.ready',
    readyInfo: '/h/versions/.ready/ready.json',
    seen: '/h/run/update-seen.json',
  });
});

it('an update that nobody is doing any more has stopped; on the way back the old version is there again', () => {
  const underway = { ...run, state: 'running', finishedAt: null, failure: null, step: 'downloading' } as unknown as UpdateRun;
  const told = (more: Partial<UpdateRun>) => goneRun({ ...underway, ...more }, 77);
  expect(told({ kind: 'download' })).toEqual({
    ...underway,
    kind: 'download',
    state: 'failed',
    finishedAt: 77,
    download: null,
    failure: { code: 'crashed', outcome: 'unchanged', message: '更新程序意外停止。什么都没动，还是 1.3.1。' },
  });
  expect(told({ step: 'reverting' }).failure?.outcome).toBe('reverted');
});
