import type { SetupGuide } from '@vibench/http';
import { guessDeviceName } from './passkey.ts';
import { isIos } from './push-support.ts';

// Installing the page as an App (kb/plans/2026-12-25-install-app/index.md): which of the ways this browser has, and
// the words that depend on the device. Pure: app/install-prompt.ts listens to the browser.

/** What the browser says of installing, as app/install-prompt.ts holds it. */
export interface InstallFacts {
  userAgent: string;
  /** navigator.maxTouchPoints: an iPad's Safari calls itself a Mac. */
  touchPoints: number;
  /** window.isSecureContext: nothing installs from http:// on a LAN address. */
  secure: boolean;
  /** location.origin, for the address to open in another browser. */
  origin: string;
  /** This is the App's own window, or the browser has just installed it from this page. */
  installed: boolean;
  /**
   * The browser's own install dialog. ready: it can be opened now. waiting: the page has just opened, or the dialog was
   * just used, and the browser may still offer it. none: it does not.
   */
  prompt: 'ready' | 'waiting' | 'none';
}

/**
 * installed: nothing to do. insecure: not at this address. home_screen: an iPhone or iPad. button: the browser's own
 * dialog, one press away. safari: 添加到程序坞 of a Mac's Safari. menu: Chrome or Edge without the dialog, mostly because
 * it was installed before. unsupported: another browser.
 */
export type InstallWay = 'installed' | 'insecure' | 'home_screen' | 'button' | 'safari' | 'menu' | 'unsupported';

export function installWay(facts: InstallFacts): InstallWay {
  const { userAgent, touchPoints, secure, installed, prompt } = facts;
  if (installed) return 'installed';
  if (!secure) return 'insecure';
  if (isIos(userAgent, touchPoints)) return 'home_screen';
  if (prompt === 'ready') return 'button';
  if (macSafari(userAgent)) return 'safari';
  // Until the browser had its time to offer the dialog, the button is drawn and cannot be pressed.
  if (/Chrome\//.test(userAgent)) return prompt === 'waiting' ? 'button' : 'menu';
  return 'unsupported';
}

/** 添加到程序坞 is there from Safari 17 on. */
function macSafari(userAgent: string): boolean {
  if (!/Macintosh/.test(userAgent) || !/Safari\//.test(userAgent) || /Chrome\/|Firefox\//.test(userAgent)) return false;
  return Number(/Version\/(\d+)/.exec(userAgent)?.[1] ?? 0) >= 17;
}

/** The computer or phone this page is open on, where 安装 installs it. */
export type InstallDevice = 'mac' | 'ios' | 'android' | 'other';

export function installDevice({ userAgent, touchPoints }: Pick<InstallFacts, 'userAgent' | 'touchPoints'>): InstallDevice {
  if (isIos(userAgent, touchPoints)) return 'ios';
  const name = guessDeviceName(userAgent, touchPoints);
  return name === 'Mac' ? 'mac' : name === 'Android' ? 'android' : 'other';
}

/** 这台 Mac, 这台 iPhone, 这台 iPad; 这台设备 for the rest. */
export function thisDevice({ userAgent, touchPoints }: Pick<InstallFacts, 'userAgent' | 'touchPoints'>): string {
  const name = guessDeviceName(userAgent, touchPoints);
  return ['Mac', 'iPhone', 'iPad'].includes(name) ? `这台 ${name}` : '这台设备';
}

export const isEdge = (userAgent: string) => /Edg(e|A|iOS)?\//.test(userAgent);

/** The address to open where installing works: this page's in another browser, or this Mac's own localhost. */
export function installAddress(origin: string, path: string, way: 'insecure' | 'unsupported'): string {
  if (way === 'unsupported') return origin + path;
  const { port } = new URL(origin);
  return `http://localhost${port && `:${port}`}${path}`;
}

/**
 * Whether the page tells the Server that the App is installed: only the host's own page, which the seventh step of
 * 设置向导 is about, and only while that step can still be ticked.
 */
export function tellsInstalled(
  guide: Pick<SetupGuide, 'steps' | 'completedAt'> | undefined,
  { local, installed }: { local: boolean; installed: boolean },
): boolean {
  if (!guide || !local || !installed || guide.completedAt) return false;
  return guide.steps.some(({ id, status }) => id === 'app' && status !== 'done');
}
