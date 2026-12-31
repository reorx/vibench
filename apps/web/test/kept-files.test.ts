import { describe, expect, test } from 'vitest';
import { type KeptFile, showFile } from '../src/lib/kept-files.ts';

const ids = (files: readonly KeptFile[]) => files.map(({ id }) => id);
const after = (shown: readonly string[], most: number) =>
  shown.reduce<readonly KeptFile[]>((files, id) => showFile(files, id, most), []);

describe('留着哪几份看过的文件', () => {
  test('新的接在末尾，回到看过的不挪位置', () => {
    expect(ids(after(['plan', 'page', 'plan', 'spec', 'page'], 6))).toEqual(['plan', 'page', 'spec']);
  });

  test('超出时丢掉最久没看的，不是最早打开的', () => {
    expect(ids(after(['a', 'b', 'c', 'a', 'd'], 3))).toEqual(['a', 'c', 'd']);
  });

  test('正在看的没变就原样返回，窗口变窄、能留的变少了也不动', () => {
    const files = after(['a', 'b', 'c'], 6);
    expect(showFile(files, 'c', 6)).toBe(files);
    expect(showFile(files, 'c', 2)).toBe(files);
    expect(ids(showFile(files, 'b', 2))).toEqual(['b', 'c']);
  });

  test('只留一份时，换文件就只剩新的', () => {
    expect(ids(after(['a', 'b'], 1))).toEqual(['b']);
  });

  test('任意顺序地看：相对位置不变，不超过上限，正在看的总在，留下的正是最近看的几份', () => {
    let seed = 20261230;
    const below = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * limit);
    };
    for (let round = 0; round < 200; round += 1) {
      const most = 1 + below(6);
      let files: readonly KeptFile[] = [];
      let recent: string[] = [];
      for (let step = 0; step < 40; step += 1) {
        const id = `f${below(9)}`;
        const before = ids(files);
        files = showFile(files, id, most);
        const now = ids(files);
        recent = [id, ...recent.filter((each) => each !== id)];
        expect(new Set(now)).toEqual(new Set(recent.slice(0, most)));
        expect(now).toHaveLength(Math.min(recent.length, most));
        const stayed = before.filter((each) => now.includes(each));
        expect(now.slice(0, stayed.length)).toEqual(stayed);
        recent = recent.slice(0, most);
      }
    }
  });
});
