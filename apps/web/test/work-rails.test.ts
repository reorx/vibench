import { describe, expect, it } from 'vitest';
import { railWorkers } from '../src/lib/coordinator-work.ts';
import {
  closeRail,
  openRail,
  type OpenRails,
  parseRails,
  pullRail,
  RAIL_SPAN,
  RAIL_WIDTH,
  type Rails,
  railMost,
  type RailSide,
  railsFor,
  railsMinWidth,
  type RailWidths,
  railWidths,
  shownRails,
  startRails,
  THREAD_WIDTH,
} from '../src/lib/work-rails.ts';

const SIDES: RailSide[] = ['components', 'workers'];
const none = parseRails(null);

/** What the Thread has at `width`, the page scrolling sideways where it is too narrow. */
function thread(width: number, shown: Rails, widths: RailWidths = none.widths): number {
  const page = Math.max(width, railsMinWidth(shown));
  const { components, workers } = railWidths(page, shown, widths);
  return page - components - workers;
}

function numbers(seed: number) {
  let at = seed;
  return (below: number) => {
    at = (Math.imul(at, 1103515245) + 12345) >>> 0;
    return (at >>> 8) % below;
  };
}

// The window less the sidebar.
const sheet = (window: number) => window - 276;

describe('railsFor', () => {
  it.each([1024, 1280, 1440, 1728])('one opened alone stays, at %i', (window) => {
    for (const side of SIDES) {
      const wanted = { components: false, workers: false, [side]: true };
      expect(railsFor(sheet(window), wanted, side)).toEqual(wanted);
      expect(thread(sheet(window), wanted)).toBeGreaterThanOrEqual(THREAD_WIDTH);
    }
    expect(railsFor(sheet(window), none, null)).toEqual({ components: false, workers: false });
  });

  it('both: the one opened last where the Thread would be too narrow, both where there is room', () => {
    const both = { components: true, workers: true };
    for (const window of [1024, 1280, 1315]) {
      expect(railsFor(sheet(window), both, 'workers')).toEqual({ components: false, workers: true });
      expect(railsFor(sheet(window), both, 'components')).toEqual({ components: true, workers: false });
    }
    for (const window of [1316, 1440, 1728]) expect(railsFor(sheet(window), both, 'workers')).toEqual(both);
  });
});

describe('railWidths', () => {
  const both = { components: true, workers: true };
  const pulled = { components: 300, workers: 520 };

  it('as they were pulled where there is room, narrower together where there is not', () => {
    expect(railWidths(1400, both, pulled)).toEqual(pulled);
    expect(railWidths(1320, both, pulled)).toEqual(pulled);
    // 140 short: the 80 and 200 they have over their least give half each.
    expect(railWidths(1180, both, pulled)).toEqual({ components: 260, workers: 420 });
    expect(railWidths(1040, both, pulled)).toEqual({ components: 220, workers: 320 });
  });

  it('one alone has what the other gave up, and a closed one is a rail', () => {
    const workers = { components: false, workers: true };
    expect(railWidths(1039, workers, pulled)).toEqual({ components: RAIL_WIDTH, workers: 487 });
    expect(railWidths(1200, workers, pulled)).toEqual({ components: RAIL_WIDTH, workers: 520 });
    expect(railWidths(800, workers, pulled)).toEqual({ components: RAIL_WIDTH, workers: 320 });
    expect(railWidths(800, none, pulled)).toEqual({ components: RAIL_WIDTH, workers: RAIL_WIDTH });
  });

  it('whatever the window and what is kept: in their range, the Thread has its least, a wider window narrows neither', () => {
    const random = numbers(20261230);
    for (let run = 0; run < 3000; run++) {
      const widths = Object.fromEntries(
        SIDES.map((side) => [side, RAIL_SPAN[side].least + random(RAIL_SPAN[side].most - RAIL_SPAN[side].least + 1)]),
      ) as RailWidths;
      const shown = { components: random(3) > 0, workers: random(3) > 0 };
      const width = Math.max(740, railsMinWidth(shown)) + random(1200);
      const seen = railWidths(width, shown, widths);
      const wider = railWidths(width + random(200), shown, widths);
      for (const side of SIDES.filter((each) => shown[each])) {
        expect(seen[side]).toBeGreaterThanOrEqual(RAIL_SPAN[side].least);
        expect(seen[side]).toBeLessThanOrEqual(widths[side]);
        expect(wider[side]).toBeGreaterThanOrEqual(seen[side]);
      }
      expect(width - seen.components - seen.workers).toBeGreaterThanOrEqual(THREAD_WIDTH);
    }
  });
});

describe('pullRail', () => {
  const both = (widths: RailWidths) => startRails({ ...none, components: true, workers: true, widths });

  it('keeps what it was pulled to, within its range', () => {
    const rails = both(none.widths);
    expect(pullRail(rails, 'workers', 600, 1600).wanted.widths).toEqual({ components: 280, workers: 600 });
    expect(pullRail(rails, 'workers', 9000, 1600).wanted.widths.workers).toBe(720);
    expect(pullRail(rails, 'components', 10, 1600).wanted.widths.components).toBe(220);
  });

  it('let go, both stand where they were seen, however little room there was', () => {
    const random = numbers(7);
    for (let run = 0; run < 1000; run++) {
      const rails = both({ components: 220 + random(201), workers: 320 + random(401) });
      const width = 1040 + random(700);
      const side = SIDES[random(2)]!;
      const shown = shownRails(rails, width);
      const seen = railWidths(width, shown, rails.wanted.widths);
      const most = railMost(width, shown, rails.wanted.widths, side);
      expect(most).toBeGreaterThanOrEqual(seen[side]);
      const to = RAIL_SPAN[side].least + random(most - RAIL_SPAN[side].least + 1);
      const after = pullRail(rails, side, to, width).wanted.widths;
      expect(railWidths(width, shown, after)).toEqual({ ...seen, [side]: to });
    }
  });
});

describe('open and close', () => {
  it('keeps what the user opened, not what a link did', () => {
    const user = openRail(startRails(none), 'components', 'user');
    expect(user.wanted).toMatchObject({ components: true, workers: false, last: 'components' });
    const linked = openRail(user, 'workers', 'link');
    expect(linked.wanted).toEqual(user.wanted);
    expect(shownRails(linked, 1000)).toEqual({ components: false, workers: true });
    expect(shownRails(linked, 1300)).toEqual({ components: true, workers: true });
  });

  it('opens at once what the address points at', () => {
    expect(shownRails(startRails(none, { workers: true }), 1000)).toEqual({ components: false, workers: true });
    const kept = parseRails('{"components":true,"workers":false,"last":"components"}');
    expect(shownRails(startRails(kept, { workers: true }), 1000)).toEqual({ components: false, workers: true });
  });

  it('closing one does not bring up the other, which had no room', () => {
    const both = openRail(openRail(startRails(none), 'components', 'user'), 'workers', 'user');
    const closed = closeRail(both, 'workers', 1000);
    expect(shownRails(closed, 1000)).toEqual({ components: false, workers: false });
    expect(closed.wanted.components).toBe(false);
    // Where both stood, the other stays.
    expect(shownRails(closeRail(both, 'workers', 1300), 1300)).toEqual({ components: true, workers: false });
  });
});

it('reads only what it wrote', () => {
  expect(parseRails('{"components":true,"workers":false,"last":"components"}')).toEqual({
    components: true,
    workers: false,
    last: 'components',
    widths: { components: 280, workers: 440 },
  });
  const wide = (widths: unknown) => parseRails(JSON.stringify({ widths })).widths;
  expect(wide({ components: 300, workers: 520 })).toEqual({ components: 300, workers: 520 });
  expect(wide({ components: 3, workers: 9000 })).toEqual({ components: 220, workers: 720 });
  for (const widths of [null, 3, 'a', [], { components: '300', workers: null }])
    expect(wide(widths)).toEqual({ components: 280, workers: 440 });
  for (const saved of [null, '', 'x{', 'null', '3', '"a"', '[]', '{"components":"yes","last":"left"}'])
    expect(parseRails(saved)).toEqual({
      components: false,
      workers: false,
      last: null,
      widths: { components: 280, workers: 440 },
    });
});

it('whatever is pressed at whatever width: the Thread is never squeezed, what was opened is open, what was closed is not', () => {
  const random = numbers(20261229);
  for (let run = 0; run < 300; run++) {
    let rails: OpenRails = startRails(none, { workers: random(4) === 0, components: random(4) === 0 });
    for (let step = 0; step < 12; step++) {
      const width = 740 + random(1400);
      const side = SIDES[random(2)]!;
      const before = shownRails(rails, width);
      const close = random(2) === 0;
      rails = close ? closeRail(rails, side, width) : openRail(rails, side, random(2) ? 'user' : 'link');
      const shown = shownRails(rails, width);
      expect(shown[side]).toBe(!close);
      if (close) expect(shown).toEqual({ ...before, [side]: false });
      if (shown.components || shown.workers) expect(thread(width, shown)).toBeGreaterThanOrEqual(THREAD_WIDTH);
    }
  }
});

it('the rail of Workers: who waits for the user, then errors, who works, the rest; none archived', () => {
  const worker = (name: string, state: string, status = 'active') =>
    ({ name, status, state: { state } }) as unknown as Parameters<typeof railWorkers>[0][number] & { name: string };
  const workers = [
    worker('a', 'idle'),
    worker('b', 'working'),
    worker('c', 'idle', 'archived'),
    worker('d', 'error'),
    worker('e', 'waiting_user'),
    worker('f', 'working'),
    worker('g', 'waiting_system'),
  ];
  expect(railWorkers(workers).map(({ name }) => name)).toEqual(['e', 'd', 'b', 'f', 'a', 'g']);
});
