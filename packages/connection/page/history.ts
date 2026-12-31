// The steps of the page's own stay in the page (kb/plans/2026-12-30-prototype-back/index.md). A frame shares the history
// of the tab: what a prototype adds to it with every screen, the browser's back and the viewer's own would go through
// first. So a step is made by replacing the entry of the frame, and the history the page sees is kept here.
//
// `location.hash = …` cannot be had that way, nor heard of before it is done. Those entries stay, each with its place
// written in its state: gone back onto one, the page is put as it was, and whoever is around told to go on back.

interface Step {
  url: string;
  state: unknown;
  /** Where the page was scrolled to as it was left. */
  scroll: readonly [number, number];
}

/** What an entry of the frame holds in the browser. */
interface Held {
  vibench: number;
  state: unknown;
}

const heldOf = (state: unknown): Held | undefined =>
  typeof state === 'object' && state !== null && 'vibench' in state ? (state as Held) : undefined;

/** Where a link to `#…` leads. An address that is no text finds nothing. */
function goTo(hash: string): void {
  const id = hash.slice(1);
  let words = id;
  try {
    words = decodeURIComponent(id);
  } catch {
    // As it is written, then.
  }
  const found = id ? (document.getElementById(id) ?? document.getElementById(words)) : null;
  if (found) found.scrollIntoView();
  else if (!id || words.toLowerCase() === 'top') window.scrollTo(0, 0);
}

/**
 * Keeps the page's own steps out of the browser's history. Before any script of the page. `steppedBack`: the browser went
 * back onto one that could not be kept out.
 */
export function keepSteps(steppedBack: () => void): void {
  const own = History.prototype;
  const { replaceState } = own;
  const getter = (of: object, name: string) => Object.getOwnPropertyDescriptor(of, name)!.get!;
  const stateOf = getter(own, 'state');
  const lengthOf = getter(own, 'length');
  const eventState = getter(PopStateEvent.prototype, 'state');
  const restoration = Object.getOwnPropertyDescriptor(own, 'scrollRestoration')!;

  const first = stateOf.call(history) as unknown;
  const kept = heldOf(first);
  const before = lengthOf.call(history) as number;
  /** Which of the entries of the frame is the one now, from the first on. The page may have been loaded anew. */
  let place = kept?.vibench ?? 0;
  let steps: Step[] = [{ url: location.href, state: kept ? kept.state : first, scroll: [0, 0] }];
  let at = 0;
  let restores: ScrollRestoration = 'auto';
  /** As the page last told of it: WebKit has gone to a # by the time it says so. */
  let scrolled: readonly [number, number] = [0, 0];
  /** The address a link is being followed to, in place of the entry. */
  let following: string | null = null;

  const add = (state: unknown, scroll: readonly [number, number]) => {
    steps[at] = { ...steps[at]!, scroll };
    steps = [...steps.slice(0, at + 1), { url: location.href, state, scroll: [0, 0] }];
    at += 1;
  };
  /** The entry of the browser says what the page is at. */
  const put = () => {
    const { url, state } = steps[at]!;
    try {
      replaceState.call(history, { vibench: place, state } satisfies Held, '', url);
      // Of every entry anew: WebKit begins each with `auto`, and would scroll the page as it is gone back onto.
      restoration.set!.call(history, 'manual');
    } catch (error) {
      // Safari takes so many in ten seconds. Going back is then what it is without this.
      console.warn('Vibench could not keep a step of this page', error);
    }
  };
  put();

  const change = (state: unknown, url: string | URL | null | undefined) => {
    // What it refuses, it refuses the page, and nothing is kept of it.
    replaceState.call(history, { vibench: place, state } satisfies Held, '', url);
    return structuredClone(state);
  };
  const go = (by = 0) => {
    const steppedBy = Math.trunc(Number(by)) || 0;
    if (!steppedBy) return location.reload();
    setTimeout(() => {
      const to = steps[at + steppedBy];
      if (!to) return;
      const oldURL = location.href;
      steps[at] = { ...steps[at]!, scroll: [window.scrollX, window.scrollY] };
      const now = (at += steppedBy);
      put();
      window.dispatchEvent(new PopStateEvent('popstate', { state: to.state }));
      // The page has drawn itself by now, and may have gone on from there.
      if (restores === 'auto' && at === now)
        window.scrollTo({ left: to.scroll[0], top: to.scroll[1], behavior: 'instant' });
      if (oldURL.split('#')[1] !== to.url.split('#')[1])
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: to.url }));
    });
  };
  Object.assign(own, {
    pushState(state: unknown, _title: string, url?: string | URL | null) {
      const scroll = [window.scrollX, window.scrollY] as const;
      add(change(state, url), scroll);
    },
    replaceState(state: unknown, _title: string, url?: string | URL | null) {
      const next = change(state, url);
      steps[at] = { ...steps[at]!, url: location.href, state: next };
    },
    go,
    back: () => go(-1),
    forward: () => go(1),
  });
  const tells = (name: string, get: () => unknown, set?: (value: never) => void) =>
    Object.defineProperty(own, name, { configurable: true, enumerable: true, get, ...(set && { set }) });
  tells('state', () => steps[at]!.state);
  tells('length', () => before + steps.length - 1);
  tells(
    'scrollRestoration',
    () => restores,
    (value: ScrollRestoration) => {
      if (value === 'auto' || value === 'manual') restores = value;
    },
  );

  window.addEventListener('scroll', () => (scrolled = [window.scrollX, window.scrollY]), { passive: true });

  /** The last one was no step of the page's, and is not told to it. */
  let quiet = false;
  const listen = { capture: true };
  window.addEventListener(
    'popstate',
    (event) => {
      if (!event.isTrusted) return;
      const held = heldOf(eventState.call(event));
      quiet = held !== undefined;
      if (!held) {
        // The page went to another # just now, with a link or by itself; or to the one it is at, which clears its state.
        if (location.href === steps[at]!.url) steps[at] = { ...steps[at]!, state: null };
        else {
          add(null, scrolled);
          if (following !== location.href) place += 1;
        }
        following = null;
        return put();
      }
      event.stopImmediatePropagation();
      const isBack = held.vibench < place;
      place = held.vibench;
      put();
      if (isBack) steppedBack();
    },
    listen,
  );
  window.addEventListener(
    'hashchange',
    (event) => {
      if (event.isTrusted && quiet) event.stopImmediatePropagation();
    },
    listen,
  );

  const follow = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    const [from] = event.composedPath();
    const link = from instanceof Element ? from.closest('a') : null;
    const href = link?.getAttribute('href')?.trim();
    if (!link || !href?.startsWith('#') || (link.target && link.target !== '_self') || link.hasAttribute('download'))
      return;
    // It leads elsewhere.
    if (document.querySelector('base[href]')) return;
    const oldURL = location.href;
    const newURL = new URL(oldURL.split('#', 1)[0] + href).href;
    const isThere = newURL === oldURL;
    // The browser refuses to follow it in a blob: page at an opaque origin, and takes one in a srcdoc page to lead to the
    // page around it. replaceState may go there in both.
    const isRefused = location.protocol === 'blob:' || location.protocol === 'about:';
    if (!isRefused) {
      // The browser adds nothing for a link to where it is.
      if (isThere) return;
      event.preventDefault();
      following = newURL;
      return location.replace(href);
    }
    event.preventDefault();
    if (!isThere) {
      const scroll = [window.scrollX, window.scrollY] as const;
      change(null, newURL);
      add(null, scroll);
      window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
      window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL }));
    }
    goTo(href);
  };
  // After every listener of the page, those of its window too: what it follows by itself is not followed here.
  window.addEventListener(
    'click',
    () => {
      window.removeEventListener('click', follow);
      window.addEventListener('click', follow, { once: true });
    },
    listen,
  );
}
