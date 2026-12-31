import { type VisiblePart, visiblePart } from '@/lib/visible-part.ts';

let layer: HTMLElement | undefined;

/** An unseen box where fixed elements are laid out, one for the whole page; made again if it was taken out. */
function fixedLayer(): HTMLElement {
  if (layer?.isConnected) return layer;
  layer = document.createElement('div');
  layer.ariaHidden = 'true';
  layer.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
  document.body.append(layer);
  return layer;
}

/**
 * What of the page is seen above the keyboard now, to compare with `getBoundingClientRect()`. Safari moves the page
 * and tells its numbers at different moments (kb/notes/2026-12-30-ios-keyboard-viewport.md): do not work it out
 * from `window.innerHeight` or `visualViewport` elsewhere. The whole fixed layer where there is no visualViewport.
 */
export function visibleArea(): VisiblePart {
  const box = fixedLayer().getBoundingClientRect();
  return visiblePart(box, window.visualViewport ?? { height: box.height, offsetTop: 0 });
}
