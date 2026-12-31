import { createContext, type ReactNode, useContext, useLayoutEffect, useState } from 'react';
import { FeedbackProvider } from '@/components/Feedback.tsx';
import { useMediaQuery } from '@/components/use-media-query.ts';
import {
  chromeColor,
  type Ground,
  type Palette,
  paletteAt,
  readThemeChoice,
  resolveTheme,
  saveThemeChoice,
  type ThemeChoice,
} from '@/lib/theme.ts';

const SYSTEM_DARK = '(prefers-color-scheme: dark)';

const ThemeContext = createContext<{ choice: ThemeChoice; setChoice: (choice: ThemeChoice) => void } | null>(null);
const PaletteContext = createContext<(palette: Palette) => void>(() => {});
const GroundContext = createContext<(ground: Ground) => void>(() => {});

/**
 * The theme of the whole app, the login page's too. The CSS reads only `<html data-theme>`: auto is
 * worked out here into light or dark, and follows the system while it is picked. The first frame
 * already has it from the script in index.html; this keeps it up to date from then on.
 * `initial` stands in for what this browser kept (Storybook's theme global).
 * The palette (`<html data-palette>`) and the browser's chrome follow the interface on screen: the
 * first frame's guess from the address until a layout says which (usePalette).
 */
export function ThemeProvider({ initial, children }: { initial?: ThemeChoice; children: ReactNode }) {
  const [choice, setShown] = useState(() => initial ?? readThemeChoice());
  const theme = resolveTheme(choice, useMediaQuery(SYSTEM_DARK));
  const [palette, setPalette] = useState(firstPalette);
  const [ground, setGround] = useState<Ground>('page');
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useLayoutEffect(() => {
    document.documentElement.dataset.palette = palette;
    document.documentElement.dataset.ground = ground;
    showThemeColor(chromeColor(palette, theme, ground));
  }, [theme, palette, ground]);
  const setChoice = (next: ThemeChoice) => {
    saveThemeChoice(next);
    setShown(next);
  };
  return (
    <ThemeContext value={{ choice, setChoice }}>
      <PaletteContext value={setPalette}>
        <GroundContext value={setGround}>
          <FeedbackProvider>{children}</FeedbackProvider>
        </GroundContext>
      </PaletteContext>
    </ThemeContext>
  );
}

/** The interface's layout says which palette its pages are in; nothing is undone on leaving, the next one says its own. */
export function usePalette(palette: Palette) {
  const setPalette = useContext(PaletteContext);
  useLayoutEffect(() => setPalette(palette), [setPalette, palette]);
}

/**
 * What the page has at the top of the window: a phone's status bar and an app window's title bar are of its colour, and
 * so is what Chrome puts behind the window's buttons where the title bar is put away.
 */
export function useGround(ground: Ground) {
  const setGround = useContext(GroundContext);
  useLayoutEffect(() => {
    setGround(ground);
    return () => setGround('page');
  }, [setGround, ground]);
}

/** The Coordinator's frame, also while the login check holds back its layout. */
export function useWorkPageColor() {
  usePalette('coordinator');
}

/** The theme picked in the menu, and picking another: it is kept in this browser and shown at once. */
export function useTheme() {
  const held = useContext(ThemeContext);
  if (!held) throw new Error('useTheme outside ThemeProvider');
  return held;
}

function firstPalette(): Palette {
  const held = document.documentElement.dataset.palette;
  return held === 'coordinator' || held === 'signal-box' ? held : paletteAt(window.location.pathname);
}

function showThemeColor(color: string) {
  let chrome = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!chrome) {
    chrome = document.createElement('meta');
    chrome.name = 'theme-color';
    document.head.append(chrome);
  }
  chrome.content = color;
  // For what the page draws up against it (app/window-frame.css).
  document.documentElement.style.setProperty('--chrome', color);
}
