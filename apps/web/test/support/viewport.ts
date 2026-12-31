// The on-screen keyboard as Safari tells of it, for tests in Chromium, which opens none.

interface Told {
  height: number;
  offsetTop: number;
}

/** Gives the window's `name` another value; the returned function gives it back its own. */
function stand(name: 'visualViewport' | 'innerHeight', value: unknown): () => void {
  const own = Object.getOwnPropertyDescriptor(window, name)!;
  Object.defineProperty(window, name, { value, configurable: true });
  return () => void Object.defineProperty(window, name, own);
}

/** Stands in for `window.visualViewport` until `restore`; `tell` changes its numbers and sends the event. */
export function fakeViewport(told: Told) {
  const viewport = Object.assign(new EventTarget(), {
    width: window.innerWidth,
    offsetLeft: 0,
    pageLeft: 0,
    pageTop: 0,
    scale: 1,
    ...told,
  });
  const restore = stand('visualViewport', viewport);
  return {
    tell(event: 'resize' | 'scroll', change: Partial<Told>) {
      Object.assign(viewport, change);
      viewport.dispatchEvent(new Event(event));
    },
    restore,
  };
}

/** Moves the page and all that is fixed to it up by `by`, as Safari does to show the field written in. */
export function pushPage(by: number): () => void {
  if (!by) return () => {};
  const { style } = document.documentElement;
  const before = style.cssText;
  // Safari takes the push off this too.
  const restore = stand('innerHeight', window.innerHeight - by);
  // A transform makes the root what fixed elements are laid out in; it is as tall as the window then.
  style.height = '100vh';
  style.transform = `translateY(${-by}px)`;
  return () => {
    style.cssText = before;
    restore();
  };
}
