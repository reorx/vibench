import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  applyKeptSignalCss,
  applySignalCss,
  readSignalCss,
  saveSignalCss,
  SIGNALS_KEY,
  SIGNALS_STYLE_ID,
} from '../src/lib/signal-cache.ts';
import { chromeColor, greyAt, paletteAt, THEME_COLOR, THEME_KEY } from '../src/lib/theme.ts';

// The signal colours this browser last applied (kb/plans/2026-11-10-theme-settings/appearance-settings.md 决策 5):
// the CSS the Web made, kept so that index.html's first-frame script can put it in before React
// starts. The storage may be missing or refuse to be read, as for the theme: nothing is thrown.

const TEAL = ':root:root {\n  --sig-work-lamp: var(--hue-teal-lamp);\n}\n';

/** A storage that keeps what it is given. */
function memory(seed: Record<string, string> = {}) {
  const held = new Map(Object.entries(seed));
  return {
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
    held,
  };
}
const refused = () => {
  throw new DOMException('denied', 'SecurityError');
};
const throwing = {
  getItem: () => {
    throw new Error('quota');
  },
  setItem: () => {
    throw new Error('quota');
  },
};

describe('配色缓存', () => {
  it('没有存过是空串', () => {
    expect(readSignalCss(() => memory())).toBe('');
    expect(readSignalCss(() => undefined)).toBe('');
  });

  it('存进去的 CSS 原样读回来，空串也存（回到默认配色时清掉上一次的）', () => {
    const storage = memory();
    saveSignalCss(TEAL, () => storage);
    expect(storage.held.get(SIGNALS_KEY)).toBe(TEAL);
    expect(readSignalCss(() => storage)).toBe(TEAL);
    saveSignalCss('', () => storage);
    expect(storage.held.get(SIGNALS_KEY)).toBe('');
    expect(readSignalCss(() => storage)).toBe('');
  });

  it('读写抛错时不抛出，读到空串', () => {
    expect(readSignalCss(refused)).toBe('');
    expect(readSignalCss(() => throwing)).toBe('');
    expect(() => saveSignalCss(TEAL, refused)).not.toThrow();
    expect(() => saveSignalCss(TEAL, () => throwing)).not.toThrow();
    expect(() => saveSignalCss(TEAL, () => undefined)).not.toThrow();
  });

  it('只有一个键，不分主机', () => {
    expect(SIGNALS_KEY).toBe('vibench.signals.v1');
    expect(SIGNALS_STYLE_ID).toBe('vibench-signals');
  });
});

/** Just enough of a document for applySignalCss and the first-frame script. */
function fakeDocument() {
  const head: {
    children: FakeElement[];
    appendChild(child: FakeElement): FakeElement;
    append(child: FakeElement): void;
  } = {
    children: [],
    appendChild(child) {
      head.children = head.children.filter((held) => held !== child);
      head.children.push(child);
      return child;
    },
    append(child) {
      head.appendChild(child);
    },
  };
  return {
    head,
    documentElement: { dataset: {} as Record<string, string> },
    theme: { content: '' },
    createElement: (tag: string): FakeElement => ({ tagName: tag.toUpperCase(), id: '', textContent: '' }),
    getElementById: (id: string) => head.children.find((child) => child.id === id) ?? null,
    querySelector(selector: string) {
      if (selector !== 'meta[name="theme-color"]') throw new Error(`not in the fake: ${selector}`);
      return this.theme;
    },
  };
}
interface FakeElement {
  tagName: string;
  id: string;
  textContent: string;
}

describe('applySignalCss', () => {
  it('第一次放一个 <style id="vibench-signals"> 到 head 最后，之后只换它的内容', () => {
    const doc = fakeDocument();
    doc.head.children.push({ tagName: 'LINK', id: '', textContent: '' });
    applySignalCss(TEAL, doc as unknown as Document);
    expect(doc.head.children.map(({ tagName, id }) => `${tagName}#${id}`)).toEqual(['LINK#', 'STYLE#vibench-signals']);
    expect(doc.getElementById(SIGNALS_STYLE_ID)!.textContent).toBe(TEAL);
    applySignalCss('', doc as unknown as Document);
    expect(doc.head.children).toHaveLength(2);
    expect(doc.getElementById(SIGNALS_STYLE_ID)!.textContent).toBe('');
  });

  it('首帧脚本插过的那个接着用', () => {
    const doc = fakeDocument();
    const early = { tagName: 'STYLE', id: SIGNALS_STYLE_ID, textContent: TEAL };
    doc.head.children.push(early);
    applySignalCss('', doc as unknown as Document);
    expect(doc.head.children).toEqual([early]);
    expect(early.textContent).toBe('');
  });
});

// The hosted page's first-frame script is a file of its own, async: WebKit runs one that came in before
// its first paint only once the entry has run, and a slow one comes after React has drawn. The hosted
// entry puts the kept colours in itself before React draws (private archive: 2026-11-11-ts-p2-fix.md).
describe('applyKeptSignalCss', () => {
  it('首帧脚本还没插：照存的插进去', () => {
    const doc = fakeDocument();
    applyKeptSignalCss(() => memory({ [SIGNALS_KEY]: TEAL }), doc as unknown as Document);
    expect(doc.head.children).toEqual([{ tagName: 'STYLE', id: SIGNALS_STYLE_ID, textContent: TEAL }]);
  });

  it('首帧脚本已经插过：不动它，不插第二份', () => {
    const doc = fakeDocument();
    const early = { tagName: 'STYLE', id: SIGNALS_STYLE_ID, textContent: TEAL };
    doc.head.children.push(early);
    applyKeptSignalCss(() => memory({ [SIGNALS_KEY]: ':root:root {}\n' }), doc as unknown as Document);
    expect(doc.head.children).toEqual([early]);
    expect(early.textContent).toBe(TEAL);
  });

  it('没存过、存的是空串、或读不了：什么都不插，也不抛出', () => {
    for (const storage of [
      () => memory(),
      () => memory({ [SIGNALS_KEY]: '' }),
      () => throwing,
      refused,
      () => undefined,
    ]) {
      const doc = fakeDocument();
      expect(() => applyKeptSignalCss(storage, doc as unknown as Document)).not.toThrow();
      expect(doc.head.children).toEqual([]);
    }
  });
});

// index.html's script runs before anything else, as the page's first frame is drawn: it repeats
// applyKeptSignalCss in a few lines of its own. Run here against a fake window, it has to agree with
// it. The hosted build moves the same script into a file of its own (build/web-build.ts).

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code]) => code!);

function firstFrame(
  storage: () => ReturnType<typeof memory> | typeof throwing,
  doc = fakeDocument(),
  pathname = '/',
  desktop = false,
  name = '',
) {
  const window = {
    name,
    location: { pathname },
    get localStorage() {
      return storage();
    },
    matchMedia: (query: string) => ({ matches: query === '(min-width: 768px)' && desktop }),
  };
  for (const code of scripts) new Function('window', 'document', code)(window, doc);
  return doc;
}

describe('首帧脚本', () => {
  it('首帧按地址选配色：只有 Signal Box（/v1 和去那里的旧书签）是搪瓷色，托管脚本晚到时保留页面设好的标题栏', () => {
    for (const theme of ['light', 'dark'] as const) {
      const storage = () => memory({ [THEME_KEY]: theme });
      const work = theme === 'light' ? '#ffffff' : '#1b1b1b';
      const panel = THEME_COLOR[theme];
      for (const desktop of [false, true]) {
        const frame = (path: string) => firstFrame(storage, fakeDocument(), path, desktop);
        const color = (path: string) => frame(path).theme.content;
        // The main pages have the sidebar's grey at the top on a desktop, but in a window opened for one Coordinator.
        for (const path of ['/', '/deck', '/coordinators/abc', '/projects', '/projects/p', '/projects/p/settings']) {
          expect(greyAt(path)).toBe(true);
          expect(color(path)).toBe(chromeColor('coordinator', theme, desktop ? 'grey' : 'page'));
          const own = firstFrame(storage, fakeDocument(), path, desktop, 'coordinator-1');
          expect(own.theme.content).toBe(work);
        }
        for (const path of [
          '/storage',
          '/devices',
          '/devices/d1',
          '/account',
          '/connection',
          '/coordinators/c/report',
          '/welcome',
          '/login',
          '/nothing-here',
        ]) {
          expect(greyAt(path)).toBe(false);
          expect(color(path)).toBe(work);
        }
        for (const path of [
          '/v1',
          '/v1/devices',
          '/V1/projects/p',
          '/home',
          '/workbench/issues/i',
          '/issues/i',
          '/projects/p/board',
          '/prompts',
        ]) {
          expect(color(path)).toBe(panel);
        }
        // The same reading as the page's (lib/theme.ts paletteAt), which the layouts then confirm.
        for (const path of [
          '/',
          '/v1',
          '/v1x',
          '/home',
          '/homes',
          '/projects/p/board',
          '/projects/p/boards',
          '/devices',
          '/issues',
        ]) {
          expect(frame(path).documentElement.dataset.palette).toBe(paletteAt(path));
        }
      }
      const started = fakeDocument();
      started.documentElement.dataset.theme = theme;
      started.theme.content = panel;
      expect(firstFrame(storage, started, '/', true).theme.content).toBe(panel);
    }
  });

  it('只有一段内联脚本：主题和配色一起（托管构建把它整段搬进一个文件）', () => {
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain(`'${THEME_KEY}'`);
    expect(scripts[0]).toContain(`'${SIGNALS_KEY}'`);
    expect(scripts[0]).toContain(`'${SIGNALS_STYLE_ID}'`);
  });

  it('存过配色：插进 <style id="vibench-signals">，内容和存的一样', () => {
    const storage = memory();
    saveSignalCss(TEAL, () => storage);
    const doc = firstFrame(() => storage);
    expect(doc.head.children).toEqual([{ tagName: 'STYLE', id: SIGNALS_STYLE_ID, textContent: TEAL }]);
    // And the page takes the same element over.
    applySignalCss('', doc as unknown as Document);
    expect(doc.head.children).toHaveLength(1);
  });

  it('入口已经插过（托管页面在 WebKit 里，主题脚本在入口之后才运行）：不插第二份，主题照常设上', () => {
    const storage = memory({ [SIGNALS_KEY]: TEAL });
    const doc = fakeDocument();
    applyKeptSignalCss(() => storage, doc as unknown as Document);
    const byEntry = doc.head.children[0];
    firstFrame(() => storage, doc);
    expect(doc.head.children).toEqual([byEntry]);
    expect(doc.documentElement.dataset.theme).toBe('light');
  });

  it('没存过、存的是空串、或读不了：什么都不插，主题照常设上', () => {
    for (const storage of [memory(), memory({ [SIGNALS_KEY]: '' }), throwing]) {
      const doc = firstFrame(() => storage);
      expect(doc.head.children).toEqual([]);
      expect(doc.documentElement.dataset.theme).toBe('light');
    }
    const doc = firstFrame(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(doc.head.children).toEqual([]);
    expect(doc.documentElement.dataset.theme).toBe('light');
  });
});
