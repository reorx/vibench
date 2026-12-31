/** What is seen above the keyboard, in the coordinates of `getBoundingClientRect()`. */
export interface VisiblePart {
  top: number;
  bottom: number;
  /** How far the bottom of the fixed layer is below it: how much what lies at the bottom has to be lifted. */
  below: number;
}

/**
 * From the fixed layer (a `position: fixed; inset: 0` box) and the visual viewport. Not from `window.innerHeight`:
 * Safari takes how far it pushed the page off that as well.
 */
export function visiblePart(
  layer: { top: number; height: number },
  viewport: { height: number; offsetTop: number },
): VisiblePart {
  // Safari pushes the page up for the keyboard: the layer tells it at once, offsetTop up to 0.4 s later.
  const pushed = Math.max(viewport.offsetTop, -layer.top);
  const top = layer.top + pushed;
  const bottom = top + viewport.height;
  return { top, bottom, below: Math.max(0, layer.top + layer.height - bottom) };
}
