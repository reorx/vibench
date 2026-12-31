// The keys of 「切换到最近看过的 Coordinator」 (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」): one is held, the other
// pressed again and again. The page hears them (apps/web/src/app/shortcuts.tsx), and so does the script in a web page
// shown by the viewer (page/marks.ts), which has the keyboard once it was clicked.

export type HoldKey = 'Control' | 'Meta';

export interface SwitchPress {
  /** 1: down the list, -1: up. */
  by: 1 | -1;
  /** The key that is held: let go of, it opens the one chosen. */
  hold: HoldKey;
}

/** What of a KeyboardEvent says it. */
interface KeyLike {
  key: string;
  code: string;
  keyCode: number;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing: boolean;
}

/**
 * Ctrl+Tab, which only the window of the installed App gets, and ⌘E (Ctrl+E off a Mac), which a browser's tab gets too.
 * With Shift it goes up. The E goes by its place on the keyboard: an input method may make another character of it.
 */
export function switchOf(event: KeyLike, mac: boolean): SwitchPress | null {
  if (event.isComposing || event.keyCode === 229 || event.altKey) return null;
  const by = event.shiftKey ? -1 : 1;
  if (event.key === 'Tab') return event.ctrlKey && !event.metaKey ? { by, hold: 'Control' } : null;
  if (event.code !== 'KeyE' || event.metaKey !== mac || event.ctrlKey === mac) return null;
  return { by, hold: mac ? 'Meta' : 'Control' };
}

/** `navigator.platform` of a Mac, or of an iPad with a keyboard: its commands are with ⌘. */
export const onApple = (platform: string) => /Mac|iP(hone|ad|od)/.test(platform);
