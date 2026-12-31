import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { WindowStrip } from './WindowStrip.tsx';

/**
 * The notices across the top of a page (the versions, Claude's protection), held there while it
 * scrolls, under the room for the window's buttons (WindowStrip.tsx). Pages that fill the window and the sticky top bar leave room for them through
 * `--top-banners-height`. `<html data-notices>`: there is one now. The styles go by that and not by `:has()`, which has
 * the browser look the whole page over at every letter typed.
 */
export function TopBanners({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const notices = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const update = () =>
      document.documentElement.style.setProperty('--top-banners-height', `${ref.current?.getBoundingClientRect().height ?? 0}px`);
    const observer = new ResizeObserver(update);
    if (ref.current) observer.observe(ref.current);
    const say = () => document.documentElement.toggleAttribute('data-notices', !!notices.current?.childElementCount);
    const changes = new MutationObserver(say);
    if (notices.current) changes.observe(notices.current, { childList: true });
    say();
    update();
    return () => {
      observer.disconnect();
      changes.disconnect();
      document.documentElement.removeAttribute('data-notices');
      document.documentElement.style.removeProperty('--top-banners-height');
    };
  }, []);
  return (
    <div ref={ref} className="sticky top-0 z-40 shrink-0">
      <WindowStrip />
      <div ref={notices}>{children}</div>
    </div>
  );
}
