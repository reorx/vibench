// The new interface's keys (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」): which one a press is, and how it is
// written. What each does is registered where it is done (app/shortcuts.tsx).

const KEYS = ['l', 'k', 'p', 'o', 'f', '.', 'g'] as const;
export type ShortcutKey = (typeof KEYS)[number];

export type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'keyCode' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing'
>;

export { type HoldKey, onApple, type SwitchPress, switchOf } from '@vibench/connection/switch-keys';

/** The press belongs to an input method: Safari says so by the 229 alone. */
export const composing = (event: Pick<KeyLike, 'isComposing' | 'keyCode'>) =>
  event.isComposing || event.keyCode === 229;

/**
 * The shortcut pressed, if any. On a Mac only with ⌘: Ctrl+K, Ctrl+F and Ctrl+P edit the text there. The period goes
 * by its place on the keyboard, since Chinese punctuation makes another character of it.
 */
export function shortcutOf(event: KeyLike, mac: boolean): ShortcutKey | null {
  if (composing(event) || event.altKey || event.shiftKey) return null;
  if (event.metaKey !== mac || event.ctrlKey === mac) return null;
  const key = event.code === 'Period' ? '.' : event.key.toLowerCase();
  return KEYS.find((each) => each === key) ?? null;
}

/** One row down (1) or up (-1) in a list: the arrows, and on a Mac Ctrl+N and Ctrl+P as in its own lists; else 0. */
export function stepOf(event: KeyLike, mac: boolean): 1 | -1 | 0 {
  if (composing(event)) return 0;
  if (event.key === 'ArrowDown') return 1;
  if (event.key === 'ArrowUp') return -1;
  if (!mac || !event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return 0;
  const key = event.key.toLowerCase();
  return key === 'n' ? 1 : key === 'p' ? -1 : 0;
}

/** 「⌘K」 on a Mac, 「Ctrl+K」 elsewhere. */
export const shortcutName = (key: ShortcutKey, mac: boolean) => (mac ? '⌘' : 'Ctrl+') + key.toUpperCase();

/** 「Ctrl+Tab」 in the window of the App, 「⌘E」 in a browser's tab, which keeps Ctrl+Tab to itself. */
export const switchName = (app: boolean, mac: boolean) => (app ? 'Ctrl+Tab' : mac ? '⌘E' : 'Ctrl+E');

/** What moves in a list, for the line of keys under it. */
export const stepNames = (mac: boolean) => (mac ? '↑↓ 或 Ctrl+N/P' : '↑↓');
