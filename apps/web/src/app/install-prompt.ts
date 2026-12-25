import type { InstallFacts } from '@/lib/app-install.ts';

// The browser's side of installing the page as an App (kb/plans/2026-12-25-install-app/index.md I1): its
// beforeinstallprompt can come before React draws, so both entries call `appInstall.listen()` first of all
// (src/main.tsx, src/hosted/main.tsx, which must not import the runtime). The pages read it through app/runtime.ts;
// in the stories it is the pretend browser's (`world.install`). What the facts mean is lib/app-install.ts's.

/** Not in TypeScript's DOM: Chromium only. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

export interface InstallBrowser {
  /** window: beforeinstallprompt and appinstalled. */
  events: Pick<EventTarget, 'addEventListener'>;
  facts(): Pick<InstallFacts, 'userAgent' | 'touchPoints' | 'secure' | 'origin'>;
  /** Whether this is the App's own window; `changed` when a tab becomes one. */
  standalone(changed: () => void): boolean;
  /** Runs once after `ms`; returns what calls it off. */
  after(ms: number, run: () => void): () => void;
}

export interface AppInstall {
  /** From the entries, before React draws. */
  listen(): void;
  watch(listener: () => void): () => void;
  /** The same object until something changes. */
  facts(): InstallFacts;
  /** Opens the browser's dialog; nothing without one. Within the user's press. */
  install(): Promise<void>;
}

/** How long the browser is given to offer the dialog, after the page opens and again after it was used. */
export const OFFER_MS = 3000;

export function createAppInstall(browser: InstallBrowser): AppInstall {
  const listeners = new Set<() => void>();
  let held: InstallPromptEvent | undefined;
  let facts: InstallFacts | undefined;
  let forget = () => {};
  const read = (): InstallFacts => {
    facts ??= { ...browser.facts(), installed: false, prompt: 'waiting' };
    return facts;
  };
  const change = (next: Partial<InstallFacts>) => {
    facts = { ...read(), ...next };
    for (const listener of [...listeners]) listener();
  };
  const wait = () => {
    forget();
    forget = browser.after(OFFER_MS, () => change({ prompt: 'none' }));
  };
  return {
    listen: () => {
      browser.events.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        forget();
        held = event as InstallPromptEvent;
        change({ prompt: 'ready' });
      });
      browser.events.addEventListener('appinstalled', () => {
        forget();
        held = undefined;
        change({ installed: true, prompt: 'none' });
      });
      // Once the App's window, always: leaving full screen or the like does not take it back.
      const standalone = browser.standalone(() => change({ installed: true }));
      if (standalone) change({ installed: true });
      wait();
    },
    watch: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    facts: read,
    install: async () => {
      const event = held;
      if (!event) return;
      // It opens the dialog once. The browser may offer another at once, whether the user agreed or not.
      held = undefined;
      change({ prompt: 'waiting' });
      try {
        await event.prompt();
      } finally {
        if (!held && !read().installed) wait();
      }
    },
  };
}

function browserInstall(): InstallBrowser {
  return {
    events: window,
    facts: () => ({
      userAgent: navigator.userAgent,
      touchPoints: navigator.maxTouchPoints,
      secure: window.isSecureContext,
      origin: window.location.origin,
    }),
    standalone: (changed) => {
      const own = window.matchMedia('(display-mode: standalone)');
      own.addEventListener('change', () => own.matches && changed());
      return own.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    },
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  };
}

let made: AppInstall | undefined;
const real = () => (made ??= createAppInstall(browserInstall()));

/** This page's. Made at the first use: importing the module touches no browser. */
export const appInstall: AppInstall = {
  listen: () => real().listen(),
  watch: (listener) => real().watch(listener),
  facts: () => real().facts(),
  install: () => real().install(),
};
