import type { HoldKey, SwitchPress } from '@vibench/connection/switch-keys';

// 「切换到最近看过的 Coordinator」 while its key is held: what is chosen, and where letting go leads. The rows are those of
// the first press and stay so (features/cmd-bar/RecentSwitcher.tsx).

/** Its list, and its key among 「快捷键」. */
export const SWITCHER_NAME = '切换到最近看过的 Coordinator';

export interface Switching<Row extends { id: string } = { id: string }> {
  rows: readonly Row[];
  at: number;
  hold: HoldKey;
  /** The one whose page is open, on the first row; null: none is. */
  current: string | null;
  /** The list is drawn. Let go of before that, it only goes there. */
  shown: boolean;
}

/** The first press: the one looked at before, or upwards the last row. Null: there is nothing to list. */
export function begun<Row extends { id: string }>(
  rows: readonly Row[],
  current: string | null,
  { by, hold }: SwitchPress,
): Switching<Row> | null {
  if (rows.length === 0) return null;
  const at = by < 0 ? rows.length - 1 : current === null ? 0 : Math.min(1, rows.length - 1);
  return { rows, at, hold, current, shown: false };
}

/** Pressed again: the list is there at once, to see where it stops. */
export function stepped<Row extends { id: string }>(was: Switching<Row>, by: 1 | -1): Switching<Row> {
  const { length } = was.rows;
  return { ...was, at: (was.at + by + length) % length, shown: true };
}

/** The Coordinator to go to; null: it is the one open. */
export function chosen({ rows, at, current }: Switching): string | null {
  const { id } = rows[at]!;
  return id === current ? null : id;
}
