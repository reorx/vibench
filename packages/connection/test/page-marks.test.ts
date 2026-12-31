import { describe, expect, it } from '@vibench/test-kit';
import { readFileSync } from 'node:fs';
import { PAGE_SKELETON } from '../src/artifact-page.ts';
import { markDocument, PAGE_MARKS_SCRIPT } from '../src/mark-document.ts';
import {
  ERROR_LIMIT,
  type PagePlace,
  type PageSays,
  pageSays,
  readPageSaid,
  readViewerSaid,
  SHOT_LIMIT,
  type ViewerSays,
  viewerSays,
} from '../src/page-marks.ts';
import { PAGE_MARKS_BUNDLE } from '../src/page-marks-script.gen.ts';
import { fc } from './support/property.ts';

// What the viewer and the script in a page say to each other (kb/plans/2026-12-23-viewer-annotation/index.md「页面脚本和
// 查看器之间的消息」). The page is an Agent's: whatever it sends is refused unless it is one of these. What the script
// does: apps/web/test/build/page-marks-checks.ts.

const place: PagePlace = {
  anchor: { path: [1, 0, 2], words: '保存', near: '到期提醒 保存' },
  words: '保存',
  selector: 'div.foot > button.save',
  rect: { x: -3, y: -3, w: 66, h: 38 },
  strokes: [{ tool: 'arrow', points: [[80, 20], [60, 10]] }], // prettier-ignore
  pageWidth: 1004,
};
const frame = { path: [1, 1], words: '', near: '工具条' };
const inside = { ...place, anchor: { ...place.anchor, frames: [frame, frame] } };
const FROM_VIEWER: ViewerSays[] = [
  { type: 'aim', on: true, touch: false },
  { type: 'marks', marks: [{ id: 'm1', n: 1, sent: false, place }], open: { id: null, place, tool: 'pen' } },
  { type: 'marks', marks: [], open: null },
  { type: 'show', id: 'm1' },
  { type: 'shoot', request: 'r1', place },
  { type: 'shoot', request: 'r2', place: inside },
  { type: 'whole', request: 'w' },
  { type: 'aim', on: true, touch: false, inner: true },
];
const FROM_PAGE: PageSays[] = [
  { type: 'ready' },
  { type: 'ready', started: true },
  { type: 'spilled', box: place.rect },
  { type: 'picked', fresh: true, place, box: { x: 1, y: 2, w: 3, h: 4 } },
  { type: 'opened', id: 'm1', box: { x: 0, y: -4, w: 20, h: 10 } },
  { type: 'moved', box: null, away: ['m1'] },
  { type: 'moved', box: { x: 1, y: -2, w: 3, h: 4 }, away: [] },
  { type: 'panned', left: 12.5, top: -3 },
  { type: 'steppedBack' },
  { type: 'escaped' },
  { type: 'switch', by: 1, hold: 'Control' },
  { type: 'switch', by: -1, hold: 'Meta' },
  { type: 'letGo', hold: 'Meta' },
  { type: 'failed', text: 'TypeError: <b>x</b> is not a function' },
  { type: 'shot', request: 'r1', png: new ArrayBuffer(3), width: 10, height: 20, partial: true },
  { type: 'shot', request: 'r1', png: null, width: 0, height: 0, partial: false },
];

const withMore = <T extends object>(said: T): T => ({ ...said, more: 1 });

describe('标注的消息', () => {
  it('每一种都读得回来，多带的东西不跟着走，另一边的消息不认', () => {
    for (const said of FROM_VIEWER) {
      expect(readViewerSaid(viewerSays(withMore(said)))).toEqual(said);
      expect(readPageSaid(viewerSays(said))).toBeUndefined();
    }
    for (const said of FROM_PAGE) {
      expect(readPageSaid(pageSays(withMore(said)))).toEqual(said);
      expect(readViewerSaid(pageSays(said))).toBeUndefined();
    }
    const more = { ...place, more: 1, anchor: { ...place.anchor, more: 1 } } as PagePlace;
    const box = { x: 1, y: 2, w: 3, h: 4 };
    expect(readPageSaid(pageSays({ type: 'picked', fresh: false, place: more, box }))).toEqual({ type: 'picked', fresh: false, place, box }); // prettier-ignore
  });

  it('太长、太多、不是数、太大的都不认', () => {
    const picked = (change: object) =>
      readPageSaid({ vibenchMark: { type: 'picked', fresh: true, box: place.rect, place: { ...place, ...change } } });
    expect(picked({})).toBeDefined();
    expect(picked({ anchor: { ...place.anchor, frames: Array(8).fill(frame) } })).toBeDefined();
    const withExtra = picked({ anchor: { ...place.anchor, frames: [withMore(frame)] } });
    expect(withExtra?.type === 'picked' && withExtra.place.anchor.frames).toEqual([frame]);
    for (const frames of [
      null,
      {},
      [],
      [, frame],
      Array(9).fill(frame),
      [{ ...frame, path: [-1] }],
      [{ ...frame, path: Array(2) }],
      [false],
    ])
      expect(picked({ anchor: { ...place.anchor, frames } })).toBeUndefined();
    for (const change of [
      { words: 'x'.repeat(121) },
      { selector: 'x'.repeat(301) },
      { anchor: { ...place.anchor, near: 'x'.repeat(201) } },
      { anchor: { ...place.anchor, path: [-1] } },
      { anchor: { ...place.anchor, path: [0.5] } },
      { anchor: { ...place.anchor, path: Array(1001).fill(0) } },
      { rect: { ...place.rect, w: -1 } },
      { rect: { ...place.rect, x: Number.NaN } },
      { pageWidth: 0 },
      { strokes: [{ tool: 'knife', points: [[0, 0]] }] },
      { strokes: [{ tool: 'pen', points: [] }] },
      { strokes: [{ tool: 'pen', points: [[0, Number.POSITIVE_INFINITY]] }] },
    ])
      expect(picked(change)).toBeUndefined();
    const failed = (text: unknown) => readPageSaid({ vibenchMark: { type: 'failed', text } });
    expect(failed('x'.repeat(ERROR_LIMIT))).toBeDefined();
    for (const text of ['x'.repeat(ERROR_LIMIT + 1), '', ' \n', undefined, { toString: 'x' }]) expect(failed(text)).toBeUndefined();
    const shot = (png: unknown) =>
      readPageSaid({ vibenchMark: { type: 'shot', request: 'r', png, width: 1, height: 1, partial: false } });
    expect(shot(new ArrayBuffer(SHOT_LIMIT))).toBeDefined();
    for (const png of [new ArrayBuffer(SHOT_LIMIT + 1), new ArrayBuffer(0), 'data:image/png;base64,', new Uint8Array(3)])
      expect(shot(png)).toBeUndefined();
  });

  it('任意的东西：不抛错，认下的再读一遍还是它自己（property，固定 seed）', () => {
    // Near misses: one of the messages with something in it changed.
    const paths = (value: unknown, at: string[] = []): string[][] =>
      typeof value === 'object' && value !== null && !(value instanceof ArrayBuffer)
        ? [...(at.length ? [at] : []), ...Object.entries(value).flatMap(([key, each]) => paths(each, [...at, key]))]
        : [at];
    const known = [...FROM_VIEWER.map(viewerSays), ...FROM_PAGE.map(pageSays)];
    const near = fc.constantFrom(...known).chain((message) =>
      fc.tuple(fc.constantFrom(...paths(message)), fc.anything()).map(([path, value]) => {
        const copy = structuredClone(message) as Record<string, unknown>;
        const holder = path.slice(0, -1).reduce((at, key) => at[key] as Record<string, unknown>, copy);
        holder[path.at(-1)!] = value;
        return copy;
      }),
    );
    const framed = fc.anything().map((frames) => ({
      vibenchMarks: { type: 'shoot', request: 'r', place: { ...place, anchor: { ...place.anchor, frames } } },
    }));
    let read = 0;
    fc.assert(
      fc.property(fc.oneof(near, framed, fc.anything()), (data) => {
        const page = readPageSaid(data);
        if (page) expect(readPageSaid(pageSays(page))).toEqual(page);
        const viewer = readViewerSaid(data);
        if (viewer) expect(readViewerSaid(viewerSays(viewer))).toEqual(viewer);
        if (page || viewer) read++;
      }),
      { numRuns: 2000 },
    );
    expect(read).toBeGreaterThan(20);
  });
});

describe('带标注脚本的网页', () => {
  it('片段补外壳，完整的文档不补；去掉页面自己的 CSP 和跳转；脚本在 doctype 后，只有一份', () => {
    expect(markDocument('<title>x</title><p>1</p>')).toBe(
      `<!doctype html>${PAGE_MARKS_SCRIPT}${PAGE_SKELETON.slice(15)}<title>x</title><p>1</p>`,
    );
    const page = '<!doctype html><meta http-equiv="Content-Security-Policy" content="script-src \'none\'"><p>$& 1</p>';
    expect(markDocument(`\uFEFF${page}`)).toBe(`<!doctype html>${PAGE_MARKS_SCRIPT}<p>$& 1</p>`);
    const start = ' <!-- abc -->\n<!DOCTYPE html>';
    expect(markDocument(start + '<html>1')).toBe(start + PAGE_MARKS_SCRIPT + '<html>1');
    const short = '<!--><!doctype html>';
    expect(markDocument(short + '<html>1')).toBe(short + PAGE_MARKS_SCRIPT + '<html>1');
    expect(markDocument('<html>1')).toBe(PAGE_MARKS_SCRIPT + '<html>1');
  });

  it('脚本里没有会提前结束它的字', () => {
    expect(PAGE_MARKS_BUNDLE.length).toBeGreaterThan(1000);
    expect(PAGE_MARKS_BUNDLE).not.toMatch(/<\/script|<!--/i);
  });

  it('生成的脚本和源码一致（不一致就运行 pnpm gen:page-marks）', async () => {
    // Bun builds it; under Vitest there is none.
    if (!('Bun' in globalThis)) return;
    const { builtPageMarks, PAGE_MARKS_FILE } = await import('../scripts/page-marks-build.ts');
    expect(await builtPageMarks()).toBe(readFileSync(PAGE_MARKS_FILE, 'utf8'));
  });
});
