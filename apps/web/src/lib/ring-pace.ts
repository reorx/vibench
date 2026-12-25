/** The animation of 「正在工作」, as features/coordinator/working-ring.css names it. */
const RING = 'crd-ring';

/**
 * Keeps the rings of 「正在工作」 turning together. A CSS animation runs from the moment its element came, so
 * Workers that began at different times would each be at another angle: every ring is moved to the page's own
 * zero as it starts. Returns what stops it.
 */
export function keepRingsInStep(page: Document): () => void {
  const align = (event: AnimationEvent) => {
    if (event.animationName !== RING) return;
    // The ring is drawn on ::before, which only the subtree of the element has.
    for (const animation of (event.target as Element).getAnimations({ subtree: true }))
      if ((animation as CSSAnimation).animationName === RING) animation.startTime = 0;
  };
  page.addEventListener('animationstart', align);
  return () => page.removeEventListener('animationstart', align);
}
