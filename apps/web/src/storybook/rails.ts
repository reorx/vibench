import { RAILS_KEY, type RailSide } from '@/lib/work-rails.ts';

/**
 * The columns beside a Coordinator's Thread, as if the user had opened them before: they start narrow
 * (kb/docs/coordinator/ui/00-layout.md「两边的窄条」), and a story about what is in one has it open.
 * None: both narrow again, for a test that cleans up after itself. Both fit beside the sidebar from a window of 1316 on (narrower than usual under 1496); under it the last one here stays.
 */
export function keepOpen(...sides: RailSide[]): void {
  window.localStorage.setItem(
    RAILS_KEY,
    JSON.stringify({
      components: sides.includes('components'),
      workers: sides.includes('workers'),
      last: sides.at(-1) ?? null,
    }),
  );
}
