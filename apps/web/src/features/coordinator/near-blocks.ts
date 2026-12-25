// The blocks of a scrolled column that lie near its view, kept up to date by the browser as they come and go
// (IntersectionObserver), so that what keeps the reader's place (use-scroll-anchor.ts) and what reports how far
// they read (use-thread-read.ts) measure only those. Measuring every marked element costs as much as the Thread
// is long, and measuring one far from the view makes the browser lay out what it skips there
// (`content-visibility`, coordinator.css). The blocks are the children of what the column scrolls.
//
// It also marks each block once the browser has laid it out (`data-drawn`): only then may the browser skip it,
// at the height it remembered then. A block skipped before it was ever drawn would stand at an estimate, and
// the reader's place would move as it is drawn at its own height.

interface Column {
  /** The blocks the observer last said are near. */
  near: Set<Element>;
  /** The blocks it has said anything about; one it has not yet (just drawn) is measured itself. */
  told: WeakSet<Element>;
}

const columns = new WeakMap<HTMLElement, Column>();

/** How far past the view a block still counts as near, as a share of the view's height, above and below. */
const NEAR = 0.5;

/**
 * Keeps the blocks near `scroll`'s view from now until the returned function is called. `onNear`: the blocks near
 * it changed. `onResize`: blocks or the column itself changed size, as the browser lays them out, before it
 * paints; also once for all of them when they are first watched.
 */
export function watchNear(scroll: HTMLElement, onNear: () => void, onResize: () => void): () => void {
  const content = scroll.firstElementChild;
  const column: Column = { near: new Set(), told: new WeakSet() };
  const intersection = new IntersectionObserver(
    (changes) => {
      for (const change of changes) {
        column.told.add(change.target);
        if (change.isIntersecting) column.near.add(change.target);
        else column.near.delete(change.target);
      }
      onNear();
    },
    { root: scroll, rootMargin: `${NEAR * 100}% 0px` },
  );
  const sizes = new ResizeObserver((changes) => {
    for (const { target } of changes) if (target !== scroll && target instanceof HTMLElement) target.dataset.drawn ??= '';
    onResize();
  });
  sizes.observe(scroll);
  const watch = (block: Element) => {
    intersection.observe(block);
    sizes.observe(block);
  };
  const unwatch = (block: Element) => {
    intersection.unobserve(block);
    sizes.unobserve(block);
    column.near.delete(block);
    column.told.delete(block);
  };
  const blocks = new MutationObserver((records) => {
    for (const record of records) {
      record.removedNodes.forEach((node) => node instanceof Element && unwatch(node));
      record.addedNodes.forEach((node) => node instanceof Element && node.parentElement === content && watch(node));
    }
  });
  if (content) {
    for (const block of content.children) watch(block);
    blocks.observe(content, { childList: true });
  }
  columns.set(scroll, column);
  return () => {
    columns.delete(scroll);
    blocks.disconnect();
    intersection.disconnect();
    sizes.disconnect();
  };
}

/**
 * The marked elements (`data-anchor`) in the blocks near `scroll`'s view (`view`: its box), in order. A block drawn
 * since the observer last said is measured itself, and every block when the column was just taken elsewhere (`jumped`):
 * what the observer said is of the old view until the next frame. Not watched: every marked element in the column.
 */
export function marksNear(scroll: HTMLElement, view: { top: number; bottom: number }, jumped = false): HTMLElement[] {
  const column = columns.get(scroll);
  const content = scroll.firstElementChild;
  if (!column || !content) return [...scroll.querySelectorAll<HTMLElement>('[data-anchor]')];
  const margin = (view.bottom - view.top) * NEAR;
  const marks: HTMLElement[] = [];
  for (const block of content.children) {
    if (!jumped && column.told.has(block)) {
      if (!column.near.has(block)) continue;
    } else {
      const { top, bottom } = block.getBoundingClientRect();
      if (bottom < view.top - margin || top > view.bottom + margin) continue;
    }
    if (block instanceof HTMLElement && block.dataset.anchor !== undefined) marks.push(block);
    marks.push(...block.querySelectorAll<HTMLElement>('[data-anchor]'));
  }
  return marks;
}
