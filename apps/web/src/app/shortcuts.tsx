import { createContext, type ReactNode, useContext, useLayoutEffect, useMemo, useRef } from 'react';
import { useStable } from '@/features/coordinator/stable.ts';
import { type HoldKey, onApple, shortcutOf, type ShortcutKey, type SwitchPress, switchOf } from '@/lib/shortcuts.ts';

// The one place that listens for the new interface's keys (kb/docs/web/home-and-projects.md「快捷键和 cmd bar」). A
// page or a layer only says what a key does while it is there, and none of them listens on its own: two would both
// answer the same press.

export const mac = onApple(navigator.platform);

/** Does the key's work. False: not mine, ask the next; nobody's, and the browser keeps the key. */
export type RunShortcut = () => boolean;

/** The switcher, which is there for as long as a key is held (features/cmd-bar/RecentSwitcher.tsx). */
export interface HeldKeys {
  /** The key it is held open by; null: it is not open. */
  hold: () => HoldKey | null;
  /** Opens it, or goes on by a row. False: there is nothing to list. */
  press: (press: SwitchPress) => boolean;
  /** Goes to the row chosen. */
  letGo: () => void;
  cancel: () => void;
}

interface Shortcuts {
  /** False on the phone and in the setup guide: nothing answers, and no key is written anywhere. */
  on: boolean;
  /** Those that answer each key, the latest last. */
  held: Map<ShortcutKey, RunShortcut[]>;
  switcher: { here: HeldKeys | null };
}

const ShortcutContext = createContext<Shortcuts | null>(null);

const MODIFIERS = new Set(['Control', 'Meta', 'Shift', 'Alt', 'CapsLock']);

/** `base`: what the keys do on every page, asked after everything a page or a layer has for them. */
export function ShortcutScope({
  on,
  base,
  children,
}: {
  on: boolean;
  base: Partial<Record<ShortcutKey, RunShortcut>>;
  children: ReactNode;
}) {
  const scope = useMemo<Shortcuts>(() => ({ on, held: new Map(), switcher: { here: null } }), [on]);
  const answers = useStable((key: ShortcutKey) =>
    [...(scope.held.get(key) ?? [])]
      .reverse()
      .concat(base[key] ?? [])
      .some((run) => run()),
  );
  const switched = useRef(false);
  /** Whether the press is the switcher's: its own keys, and every key while it is open. */
  const switching = useStable((event: KeyboardEvent): boolean => {
    const { here } = scope.switcher;
    if (!here) return false;
    const press = switchOf(event, mac);
    const hold = here.hold();
    if (press) {
      if (!event.repeat) switched.current = here.press(press);
      if (!switched.current) return false;
    } else if (hold === null) return false;
    // Let go of where the page did not hear it.
    else if (!event.getModifierState(hold) && event.key !== hold) {
      here.cancel();
      return false;
    } else if (event.key === 'Escape') here.cancel();
    else if (event.key === 'Enter') here.letGo();
    if (!MODIFIERS.has(event.key)) event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  });
  const letGo = useStable((event: KeyboardEvent) => {
    const { here } = scope.switcher;
    if (here && event.key === here.hold()) here.letGo();
  });
  // Gone to another App with the key still held, nobody hears it let go of.
  const cancel = useStable(() => scope.switcher.here?.cancel());
  // A key held down repeats: it does its work once, and the browser gets no more of it than of the first press.
  const taken = useRef(new Set<ShortcutKey>());
  useLayoutEffect(() => {
    if (!on) return;
    const press = (event: KeyboardEvent) => {
      if (switching(event)) return;
      const key = shortcutOf(event, mac);
      if (!key) return;
      if (!event.repeat) {
        taken.current.delete(key);
        if (answers(key)) taken.current.add(key);
      }
      if (taken.current.has(key)) event.preventDefault();
    };
    // Before the page's own keys: an input that takes every press would keep these too.
    window.addEventListener('keydown', press, true);
    window.addEventListener('keyup', letGo, true);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', press, true);
      window.removeEventListener('keyup', letGo, true);
      window.removeEventListener('blur', cancel);
    };
  }, [on, answers, switching, letGo, cancel]);
  return <ShortcutContext value={scope}>{children}</ShortcutContext>;
}

/** What `key` does while this is on the page and `on`. The latest to say so is asked first. */
export function useShortcut(key: ShortcutKey, run: RunShortcut, on = true): void {
  const scope = useContext(ShortcutContext);
  const latest = useStable(run);
  useLayoutEffect(() => {
    if (!scope || !on) return;
    const { held } = scope;
    held.set(key, [...(held.get(key) ?? []), latest]);
    return () =>
      void held.set(
        key,
        (held.get(key) ?? []).filter((each) => each !== latest),
      );
  }, [scope, key, latest, on]);
}

/** For the switcher, while it can be opened. */
export function useHeldKeys(keys: HeldKeys): void {
  const switcher = useContext(ShortcutContext)?.switcher;
  useLayoutEffect(() => {
    if (!switcher) return;
    switcher.here = keys;
    return () => {
      if (switcher.here === keys) switcher.here = null;
    };
  }, [switcher, keys]);
}

/** The switcher's keys as a web page shown in a frame tells of them: pressed there, this page does not hear them. */
export function useToldKeys(): (said: ({ type: 'switch' } & SwitchPress) | { type: 'letGo'; hold: HoldKey }) => void {
  const switcher = useContext(ShortcutContext)?.switcher;
  return useStable((said) => {
    const here = switcher?.here;
    if (said.type === 'switch') here?.press({ by: said.by, hold: said.hold });
    else if (here?.hold() === said.hold) here.letGo();
  });
}

/** Whether the keys work here, and so whether to write them beside what they open. */
export const useShortcutsOn = () => useContext(ShortcutContext)?.on === true;

/** Whether a dialog or a file is open over `node`: a key pressed there is not for the page under it. */
export const underDialog = (node: Element | null) => !node || node.closest('[aria-hidden="true"], [inert]') !== null;
