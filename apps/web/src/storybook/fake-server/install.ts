import type { AppInstall } from '@/app/install-prompt.ts';
import type { InstallFacts } from '@/lib/app-install.ts';
import type { Stage } from './stage.ts';
import type { InstallWorld } from './world.ts';

// This browser's installing of the page as an App, as `world.install` has it: storybook/runtime.ts hands it to the pages
// as `appInstall`. Without it, a Mac's Chrome that offers its dialog, on the host's own address. Its dialog answers at
// once, as the world says; `change` is what the browser does by itself.

const DEFAULT: InstallFacts = {
  userAgent:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36',
  touchPoints: 0,
  secure: true,
  origin: 'https://vibench.localhost',
  installed: false,
  prompt: 'ready',
};

export interface FakeInstall extends AppInstall {
  change(next: InstallWorld): void;
}

export function fakeInstall(stage: Stage): FakeInstall {
  const listeners = new Set<() => void>();
  let from: InstallWorld | undefined;
  let facts = DEFAULT;
  const change = (next: InstallWorld) => {
    stage.world.install = { ...stage.world.install, ...next };
    for (const listener of [...listeners]) listener();
  };
  return {
    listen: () => {},
    watch: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    facts: () => {
      if (from !== stage.world.install) {
        from = stage.world.install;
        const { answer: _, ...known } = from ?? {};
        facts = { ...DEFAULT, ...known };
      }
      return facts;
    },
    install: async () => {
      change(stage.world.install?.answer === 'dismissed' ? { prompt: 'none' } : { prompt: 'none', installed: true });
    },
    change,
  };
}
