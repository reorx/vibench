import type { SetupStepStatus } from '@vibench/http';
import { describe, expect, it } from 'vitest';
import { type AppInstall, createAppInstall, OFFER_MS } from '../src/app/install-prompt.ts';
import {
  installAddress,
  installDevice,
  type InstallFacts,
  installWay,
  tellsInstalled,
  thisDevice,
} from '../src/lib/app-install.ts';

// 安装 App (kb/plans/2026-12-25-install-app/index.md「上半页：装到这台 Mac」): which way each browser gets, and what
// app/install-prompt.ts makes of the browser's events.

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const CHROME = `${MAC} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36`;
const EDGE = `${CHROME} Edg/159.0.0.0`;
const SAFARI = `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.0 Safari/605.1.15`;
const OLD_SAFARI = `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Safari/605.1.15`;
const FIREFOX = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:148.0) Gecko/20100101 Firefox/148.0';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Mobile Safari/537.36';
const WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';

const facts = (change: Partial<InstallFacts> = {}): InstallFacts => ({
  userAgent: CHROME,
  touchPoints: 0,
  secure: true,
  origin: 'https://vibench.localhost',
  installed: false,
  prompt: 'none',
  ...change,
});

describe('这个浏览器怎么装', () => {
  it.each<[string, Partial<InstallFacts>, ReturnType<typeof installWay>]>([
    ['Chrome 给了安装框', { prompt: 'ready' }, 'button'],
    ['Edge 给了安装框', { userAgent: EDGE, prompt: 'ready' }, 'button'],
    ['Chrome 刚打开页面，还没回话', { prompt: 'waiting' }, 'button'],
    ['Chrome 没给', {}, 'menu'],
    ['Edge 没给', { userAgent: EDGE }, 'menu'],
    ['Android 的 Chrome 没给', { userAgent: ANDROID, touchPoints: 5 }, 'menu'],
    ['Mac 的 Safari', { userAgent: SAFARI }, 'safari'],
    ['Mac 的 Safari，不用等', { userAgent: SAFARI, prompt: 'waiting' }, 'safari'],
    ['Safari 17 以前没有「添加到程序坞」', { userAgent: OLD_SAFARI }, 'unsupported'],
    ['Firefox', { userAgent: FIREFOX, prompt: 'waiting' }, 'unsupported'],
    ['iPhone', { userAgent: IPHONE, touchPoints: 5 }, 'home_screen'],
    ['iPad 自称 Mac', { userAgent: SAFARI, touchPoints: 5 }, 'home_screen'],
    ['局域网 IP', { secure: false, prompt: 'waiting' }, 'insecure'],
    ['iPhone 上的局域网 IP：主屏幕也帮不上', { userAgent: IPHONE, touchPoints: 5, secure: false }, 'insecure'],
    ['已经在 App 窗口里', { installed: true }, 'installed'],
    ['Safari 的 App 窗口', { userAgent: SAFARI, installed: true }, 'installed'],
  ])('%s', (_name, change, way) => {
    expect(installWay(facts(change))).toBe(way);
  });

  it('局域网 http:// 永远不给「安装」；没有安装框、也不在等的，也不给', () => {
    for (const userAgent of [CHROME, EDGE, SAFARI, OLD_SAFARI, FIREFOX, IPHONE, ANDROID, WINDOWS])
      for (const touchPoints of [0, 5])
        for (const installed of [true, false])
          for (const prompt of ['ready', 'waiting', 'none'] as const) {
            const given = facts({ userAgent, touchPoints, installed, prompt });
            expect(installWay({ ...given, secure: false })).not.toBe('button');
            if (prompt === 'none') expect(installWay(given)).not.toBe('button');
          }
  });

  it('标题里的设备，和要不要画程序坞', () => {
    const say = (userAgent: string, touchPoints = 0) => [
      thisDevice({ userAgent, touchPoints }),
      installDevice({ userAgent, touchPoints }),
    ];
    expect(say(CHROME)).toEqual(['这台 Mac', 'mac']);
    expect(say(IPHONE, 5)).toEqual(['这台 iPhone', 'ios']);
    expect(say(SAFARI, 5)).toEqual(['这台 iPad', 'ios']);
    expect(say(ANDROID, 5)).toEqual(['这台设备', 'android']);
    expect(say(WINDOWS)).toEqual(['这台设备', 'other']);
  });

  it('换浏览器用同一个地址；局域网 IP 换成 localhost，端口不变', () => {
    const path = '/welcome?step=app';
    expect(installAddress('https://vibench.localhost', path, 'unsupported')).toBe(
      'https://vibench.localhost/welcome?step=app',
    );
    expect(installAddress('http://192.168.1.10:4638', path, 'insecure')).toBe('http://localhost:4638/welcome?step=app');
    expect(installAddress('http://192.168.1.10', path, 'insecure')).toBe('http://localhost/welcome?step=app');
  });
});

describe('告诉 Server 装好了', () => {
  const guide = (status: SetupStepStatus, completedAt: string | null = null) => ({
    steps: [{ id: 'app' as const, status }],
    completedAt,
  });
  const here = { local: true, installed: true };

  it('本机入口、装好了、第 7 步还没打勾才说；跳过以后又装了也说', () => {
    expect(tellsInstalled(guide('todo'), here)).toBe(true);
    expect(tellsInstalled(guide('skipped'), here)).toBe(true);
    expect(tellsInstalled(guide('done'), here)).toBe(false);
    expect(tellsInstalled(guide('todo'), { ...here, installed: false })).toBe(false);
    expect(tellsInstalled(undefined, here)).toBe(false);
  });

  it('托管页面不说；向导已经完成的不说', () => {
    expect(tellsInstalled(guide('todo'), { ...here, local: false })).toBe(false);
    expect(tellsInstalled(guide('skipped', '2026-12-25T00:00:00.000Z'), here)).toBe(false);
  });
});

/** A browser moved by hand: its events, its App window and its clock. */
function pretendBrowser(standalone = false) {
  const events = new EventTarget();
  let becameApp = () => {};
  let timer: (() => void) | undefined;
  const dialogs: ((outcome: 'accepted' | 'dismissed') => void)[] = [];
  const install: AppInstall = createAppInstall({
    events,
    facts: () => ({ userAgent: CHROME, touchPoints: 0, secure: true, origin: 'https://vibench.localhost' }),
    standalone: (changed) => {
      becameApp = changed;
      return standalone;
    },
    after: (ms, run) => {
      expect(ms).toBe(OFFER_MS);
      timer = run;
      return () => {
        if (timer === run) timer = undefined;
      };
    },
  });
  install.listen();
  return {
    install,
    dialogs,
    prompt: () => install.facts().prompt,
    offer: () => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => new Promise((resolve) => void dialogs.push((outcome) => resolve({ outcome }))),
      });
      events.dispatchEvent(event);
      return event;
    },
    installed: () => events.dispatchEvent(new Event('appinstalled')),
    becomeApp: () => becameApp(),
    pass: () => {
      const run = timer;
      timer = undefined;
      run?.();
    },
    waiting: () => timer !== undefined,
  };
}

describe('浏览器的安装框', () => {
  it('页面画出来之前就给的，留着；浏览器自己的提示收起来；等的时间到了也不丢', () => {
    const page = pretendBrowser();
    expect(page.prompt()).toBe('waiting');
    expect(page.offer().defaultPrevented).toBe(true);
    expect(page.waiting()).toBe(false);
    let told = 0;
    page.install.watch(() => (told += 1));
    expect(page.prompt()).toBe('ready');
    expect(page.install.facts()).toBe(page.install.facts());
    expect(told).toBe(0);
  });

  it('等了 3 秒没给：不再等；之后又给了照样能用', () => {
    const page = pretendBrowser();
    page.pass();
    expect(page.prompt()).toBe('none');
    page.offer();
    expect(page.prompt()).toBe('ready');
  });

  it('只能用一次：框开着时不能再点，取消以后等一会儿，没有再给就算没有', async () => {
    const page = pretendBrowser();
    page.offer();
    const pressed = page.install.install();
    expect(page.prompt()).toBe('waiting');
    await page.install.install();
    expect(page.dialogs).toHaveLength(1);
    page.pass();
    expect(page.prompt()).toBe('waiting');
    page.dialogs[0]!('dismissed');
    await pressed;
    expect(page.prompt()).toBe('waiting');
    page.pass();
    expect(page.prompt()).toBe('none');
  });

  it('取消以后浏览器又给了一次：还能装', async () => {
    const page = pretendBrowser();
    page.offer();
    const pressed = page.install.install();
    page.dialogs[0]!('dismissed');
    await pressed;
    page.offer();
    expect(page.prompt()).toBe('ready');
    expect(page.waiting()).toBe(false);
    void page.install.install();
    expect(page.dialogs).toHaveLength(2);
  });

  it('框还开着时又给了一次：关上以后不会过一会儿就没了', async () => {
    const page = pretendBrowser();
    page.offer();
    const pressed = page.install.install();
    page.offer();
    page.dialogs[0]!('dismissed');
    await pressed;
    expect(page.waiting()).toBe(false);
    expect(page.prompt()).toBe('ready');
  });

  it('装好了：不管框的答复和它谁先到，之后都是装好了', async () => {
    for (const first of ['answer', 'installed']) {
      const page = pretendBrowser();
      page.offer();
      const pressed = page.install.install();
      if (first === 'installed') page.installed();
      page.dialogs[0]!('accepted');
      await pressed;
      if (first === 'answer') page.installed();
      expect(page.install.facts()).toMatchObject({ installed: true, prompt: 'none' });
      page.pass();
      expect(page.install.facts().installed).toBe(true);
    }
  });

  it('一打开就是 App 窗口；标签页被移进 App 窗口', () => {
    expect(pretendBrowser(true).install.facts().installed).toBe(true);
    const page = pretendBrowser();
    expect(page.install.facts().installed).toBe(false);
    page.becomeApp();
    expect(page.install.facts().installed).toBe(true);
  });
});
