// The theme the user picked in the menu, kept in this browser only: a phone and a computer each
// keep their own. The storage may be missing or refuse to be read (a private window, blocked site
// data): the choice is then auto, a pick holds until the page is reloaded, and nothing is thrown.
// index.html repeats the reading in a few lines of its own, so that the first frame is already
// in the picked theme: change the key or the values there too.

export type ThemeChoice = 'auto' | 'light' | 'dark';
export type Theme = 'light' | 'dark';

export const THEME_KEY = 'vibench.theme.v1';

/** The colour of the browser's chrome (the address bar, the phone's status bar) in each theme: the panel's enamel. */
export const THEME_COLOR: Record<Theme, string> = { light: '#dce8e3', dark: '#121a1e' };
/** A page of the Coordinator interface that has the window to itself (coordinator.css --bg). */
export const WORK_THEME_COLOR: Record<Theme, string> = { light: '#ffffff', dark: '#1b1b1b' };

/**
 * The palette a page is drawn in: Signal Box (/v1) keeps the enamel, every other page is in the
 * Coordinator's neutral greys (`<html data-palette>`, index.css). The layouts set it once the page is
 * known; index.html works it out from the address for the first frame (the same pattern: change
 * both), counting the old bookmarks that lead into /v1 (app/legacy-routes.ts) as Signal Box.
 */
export type Palette = 'coordinator' | 'signal-box';
const SIGNAL_BOX_PATH =
  /^\/(v1|home|herdr|prompts|agents|appearance|issues|workbench)(\/|$)|^\/projects\/[^/]+\/(board|issues)(\/|$)/i;

export function paletteAt(pathname: string): Palette {
  return SIGNAL_BOX_PATH.test(pathname) ? 'signal-box' : 'coordinator';
}

/**
 * What of a Coordinator page reaches the top of the window: the grey around the main pages (main-layout.css,
 * phone-shell.css), the white sheet of a Coordinator in a window of its own, or a page alone. index.html works out the
 * grey of a desktop for the first frame: change `greyAt` and the colours there too.
 */
export type Ground = 'grey' | 'sheet' | 'viewer' | 'page';
const GROUND_COLOR: Record<Ground, Record<Theme, string>> = {
  grey: { light: '#f2f2f1', dark: '#151515' },
  sheet: { light: '#ffffff', dark: '#1e1e1e' },
  // A file over the whole window: its card (index.css).
  viewer: { light: '#ffffff', dark: '#242424' },
  page: WORK_THEME_COLOR,
};

/** The pages with the sidebar beside them on a desktop (MainLayout.tsx). */
export function greyAt(pathname: string): boolean {
  return /^\/($|deck\/?$|projects(\/|$)|coordinators\/[^/]+\/?$)/i.test(pathname) && paletteAt(pathname) === 'coordinator';
}

/** The browser's chrome over a page of this palette, which has `ground` at its top. */
export function chromeColor(palette: Palette, theme: Theme, ground: Ground = 'page'): string {
  return (palette === 'coordinator' ? GROUND_COLOR[ground] : THEME_COLOR)[theme];
}

export type ThemeStorage = Pick<Storage, 'getItem' | 'setItem'>;

const CHOICES: readonly string[] = ['auto', 'light', 'dark'] satisfies ThemeChoice[];

export function readThemeChoice(storage: () => ThemeStorage | undefined = browserStorage): ThemeChoice {
  let held: string | null | undefined;
  try {
    held = storage()?.getItem(THEME_KEY);
  } catch {
    return 'auto';
  }
  return held && CHOICES.includes(held) ? (held as ThemeChoice) : 'auto';
}

export function saveThemeChoice(choice: ThemeChoice, storage: () => ThemeStorage | undefined = browserStorage): void {
  try {
    storage()?.setItem(THEME_KEY, choice);
  } catch {
    // Not kept this time; the page keeps the theme until it is reloaded.
  }
}

/** Auto follows the system; light and dark hold whatever the system says. */
export function resolveTheme(choice: ThemeChoice, systemDark: boolean): Theme {
  if (choice === 'auto') return systemDark ? 'dark' : 'light';
  return choice;
}

/** The browser's localStorage, when the browser lets the page have it. */
function browserStorage(): ThemeStorage | undefined {
  return typeof window === 'undefined' ? undefined : window.localStorage;
}
