// The two columns beside a Coordinator's Thread, each a narrow rail until it is opened
// (kb/docs/coordinator/ui/00-layout.md「两边的窄条」): which are open, as the user left them and as there is room.

export type RailSide = 'components' | 'workers';

export type Rails = Record<RailSide, boolean>;
export type RailWidths = Record<RailSide, number>;

/**
 * What the user opened and how wide they pulled it, kept in this browser for every Coordinator; `last`: the one opened
 * last.
 */
export interface WantedRails extends Rails {
  last: RailSide | null;
  widths: RailWidths;
}

/**
 * What this page has open: `wanted`, and beside it what a link opened (a Task's number, a Worker's name), which is
 * not kept. `last`: the one opened last, by either.
 */
export interface OpenRails {
  wanted: WantedRails;
  linked: Rails;
  last: RailSide | null;
}

export const RAILS_KEY = 'vibench.work.rails.v1';

/** As in work-rails.css. */
export const RAIL_WIDTH = 52;
/** How wide an open column can be pulled, and is until it has been. */
export const RAIL_SPAN: Record<RailSide, { least: number; usual: number; most: number }> = {
  components: { least: 220, usual: 280, most: 420 },
  workers: { least: 320, usual: 440, most: 720 },
};
/** The least the Thread is left with while a column is open. */
export const THREAD_WIDTH = 500;

const other = (side: RailSide): RailSide => (side === 'components' ? 'workers' : 'components');

const within = (side: RailSide, width: number, most = RAIL_SPAN[side].most): number =>
  Math.max(RAIL_SPAN[side].least, Math.min(most, Math.round(width)));

/** What is saved; anything else there is as if nothing was. */
export function parseRails(saved: string | null): WantedRails {
  let value: Partial<WantedRails> | null = null;
  try {
    value = JSON.parse(saved ?? 'null') as Partial<WantedRails> | null;
  } catch {
    // As if nothing was.
  }
  const width = (side: RailSide) => {
    const held: unknown = value?.widths?.[side];
    return typeof held === 'number' ? within(side, held) : RAIL_SPAN[side].usual;
  };
  return {
    components: value?.components === true,
    workers: value?.workers === true,
    last: value?.last === 'components' || value?.last === 'workers' ? value.last : null,
    widths: { components: width('components'), workers: width('workers') },
  };
}

/** What stands open at `width`: both, or where the Thread would be too narrow the one opened last. */
export function railsFor(width: number, wanted: Rails, opened: RailSide | null): Rails {
  const { components, workers } = wanted;
  if (!components || !workers || width - RAIL_SPAN.components.least - RAIL_SPAN.workers.least >= THREAD_WIDTH)
    return { components, workers };
  const kept = opened ?? 'components';
  return { components: kept === 'components', workers: kept === 'workers' };
}

/** How narrow the page may be with these open; under it the window scrolls sideways. */
export function railsMinWidth({ components, workers }: Rails): number {
  if (!components && !workers) return 0;
  const least = (side: RailSide, open: boolean) => (open ? RAIL_SPAN[side].least : RAIL_WIDTH);
  return THREAD_WIDTH + least('components', components) + least('workers', workers);
}

/**
 * How wide the two are at `width` with `shown` open: as the user pulled them. Where that leaves the Thread too little,
 * the open ones give way together, each by its share of what it has over its least.
 */
export function railWidths(width: number, shown: Rails, widths: RailWidths): RailWidths {
  const wanted = (side: RailSide) => (shown[side] ? widths[side] : RAIL_WIDTH);
  const spare = (side: RailSide) => (shown[side] ? widths[side] - RAIL_SPAN[side].least : 0);
  const over = wanted('components') + wanted('workers') + THREAD_WIDTH - width;
  const all = spare('components') + spare('workers');
  const gives = (side: RailSide) => (over <= 0 || all === 0 ? 0 : Math.ceil((spare(side) * Math.min(over, all)) / all));
  const at = (side: RailSide) => wanted(side) - gives(side);
  return { components: at('components'), workers: at('workers') };
}

/** How wide `side` can be pulled at `width`: the other keeps what it is seen at, the Thread its least. */
export function railMost(width: number, shown: Rails, widths: RailWidths, side: RailSide): number {
  const rest = railWidths(width, shown, widths)[other(side)];
  return within(side, width - THREAD_WIDTH - rest);
}

/**
 * Pulled to `to` by the user: kept. The other one is kept as it is seen, where there was not the room for what it was
 * pulled to: it stays where it stands when this one is let go.
 */
export function pullRail(rails: OpenRails, side: RailSide, to: number, width: number): OpenRails {
  const shown = shownRails(rails, width);
  const rest = other(side);
  const held = rails.wanted.widths;
  const widths = { ...held, [side]: within(side, to) };
  if (shown[rest]) widths[rest] = railWidths(width, shown, held)[rest];
  return { ...rails, wanted: { ...rails.wanted, widths } };
}

export function startRails(wanted: WantedRails, linked: Partial<Rails> = {}): OpenRails {
  const { components = false, workers = false } = linked;
  // Come for a Task, or for a Worker: that one is the one to see. Both: the Worker's session.
  const last = workers ? 'workers' : components ? 'components' : wanted.last;
  return { wanted, linked: { components, workers }, last };
}

export function shownRails({ wanted, linked, last }: OpenRails, width: number): Rails {
  return railsFor(
    width,
    { components: wanted.components || linked.components, workers: wanted.workers || linked.workers },
    last,
  );
}

/** `by`: the user, whose choice is kept, or a link, whose is not. */
export function openRail(rails: OpenRails, side: RailSide, by: 'user' | 'link'): OpenRails {
  if (by === 'user') return { ...rails, wanted: { ...rails.wanted, [side]: true, last: side }, last: side };
  return { ...rails, linked: { ...rails.linked, [side]: true }, last: side };
}

/** Closed by the user. The other one, where it had no room, is closed for good: it does not come up in this one's place. */
export function closeRail(rails: OpenRails, side: RailSide, width: number): OpenRails {
  const rest = other(side);
  const seen = shownRails(rails, width)[rest];
  const left = (held: Rails): Rails => ({ ...held, [side]: false, [rest]: held[rest] && seen });
  return { wanted: { ...rails.wanted, ...left(rails.wanted) }, linked: left(rails.linked), last: rails.last };
}
