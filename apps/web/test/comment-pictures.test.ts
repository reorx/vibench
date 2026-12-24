import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { choosePictures, createPictureStore, newPictureId } from '../src/lib/comment-pictures.ts';

// The bytes of the pictures of comments not sent, in this browser (kb/plans/2026-12-23-viewer-annotation/index.md
// 「数据变动」).

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 23, 6);
const png = (text: string) => new Blob([text], { type: 'image/png' });

/** The addresses the page was given of its pictures, and those it gave back. */
function addresses() {
  const live = new Map<string, Blob>();
  let made = 0;
  return {
    live,
    createObjectURL: (blob: Blob) => {
      const url = `blob:${(made += 1)}`;
      live.set(url, blob);
      return url;
    },
    revokeObjectURL: (url: string) => void live.delete(url),
  };
}

function open(idb: () => IDBFactory | undefined, now = NOW) {
  const urls = addresses();
  return { urls, store: createPictureStore({ idb, now: () => now, urls }) };
}

const text = async (blob: Blob | undefined) => blob && [await blob.text(), blob.type];

/** Its address once it is read. */
async function shown({ store }: ReturnType<typeof open>, id: string) {
  await new Promise<void>((resolve) => {
    const check = () => store.url(id) !== undefined && resolve();
    store.subscribe(check);
    store.show(id);
    check();
  });
  return store.url(id);
}

describe('哪些能放进一条意见', () => {
  const file = (name: string, type = 'image/png', size = 10) => ({ name, type, size });

  it('不是图片的、超过 16 MB 的不收，写明是哪个；浏览器不认识类型的看后缀', () => {
    const files = [
      file('a.png'),
      file('b.pdf', 'application/pdf'),
      file('c.jpg', 'image/jpeg', 16 * 1024 * 1024 + 1),
      file('d.heic', ''),
      file('e.txt', ''),
      file('f.png', 'image/png', 16 * 1024 * 1024),
    ];
    const { chosen, refused } = choosePictures(files, 0);
    expect(chosen.map(({ name }) => name)).toEqual(['a.png', 'd.heic', 'f.png']);
    expect(refused).toEqual([
      '这里只能放图片，没放进来：b.pdf、e.txt',
      '一张图片最大 16 MB，没放进来：c.jpg',
    ]);
  });

  it('一条意见最多 20 张，连已经放好的', () => {
    const { chosen, refused } = choosePictures([file('a.png'), file('b.png'), file('c.png')], 18);
    expect(chosen.map(({ name }) => name)).toEqual(['a.png', 'b.png']);
    expect(refused).toEqual(['一条意见最多放 20 张图片，没放进来：c.png']);
    expect(choosePictures([file('a.png')], 23).chosen).toEqual([]);
  });
});

describe('没发的图片存在这个浏览器里', () => {
  beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => undefined));

  it('关掉再打开都在，去掉的不在了', async () => {
    const idb = new IDBFactory();
    const first = open(() => idb).store;
    const [a, b] = [newPictureId(NOW), newPictureId(NOW)];
    await first.put(a, png('甲'));
    await first.put(b, png('乙'));
    await first.drop([a]);
    expect(first.kept()).toBe(true);
    const again = open(() => idb).store;
    expect(await text(await again.read(b))).toEqual(['乙', 'image/png']);
    expect(await again.read(a)).toBeUndefined();
    await again.clear();
    expect(await open(() => idb).store.read(b)).toBeUndefined();
  });

  it.each([
    ['没有 IndexedDB', () => undefined],
    [
      '不让用',
      () => {
        throw new Error('SecurityError');
      },
    ],
  ])('浏览器%s：这一页上还在，并且说得出来', async (_, idb) => {
    const { store } = open(idb);
    let told = 0;
    store.subscribe(() => (told += 1));
    await store.put('a', png('甲'));
    expect([store.kept(), told > 0]).toEqual([false, true]);
    expect(await text(await store.read('a'))).toEqual(['甲', 'image/png']);
    await store.sweep(new Set());
    await store.drop(['a']);
    await expect(store.read('a')).rejects.toThrow();
    expect(store.kept()).toBe(true);
  });

  it('启动时删掉没有意见引用的；一天之内的留着，别的标签页可能正写着', async () => {
    const idb = new IDBFactory();
    const { store } = open(() => idb);
    const [held, old, fresh] = [newPictureId(NOW - 9 * DAY), newPictureId(NOW - 2 * DAY), newPictureId(NOW - DAY / 2)];
    for (const id of [held, old, fresh]) await store.put(id, png(id));
    await store.sweep(new Set([held]));
    const there = await Promise.all([held, old, fresh].map((id) => store.read(id)));
    expect(there.map((blob) => blob !== undefined)).toEqual([true, false, true]);
  });

  it('画出来要的地址：一张一个，去掉或清掉时还给浏览器；找不到的说得出来', async () => {
    const idb = new IDBFactory();
    const tab = open(() => idb);
    await tab.store.put('a', png('甲'));
    await tab.store.put('b', png('乙'));
    expect(tab.store.url('a')).toBeUndefined();
    const url = await shown(tab, 'a');
    expect(await text(tab.urls.live.get(url!))).toEqual(['甲', 'image/png']);
    expect(await shown(tab, 'a')).toBe(url);
    await shown(tab, 'b');
    expect(tab.urls.live.size).toBe(2);
    await tab.store.drop(['a']);
    expect(tab.urls.live.size).toBe(1);
    await tab.store.clear();
    expect(tab.urls.live.size).toBe(0);
    expect(await shown(tab, 'a')).toBeNull();
  });
});
