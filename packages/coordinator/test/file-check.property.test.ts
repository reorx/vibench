import { describe, expect, it } from '@vibench/test-kit';
import { fileCheckOf } from '../src/clocks/file-check.ts';
import { DEFAULT_WORK_HOURS, workMsBetween } from '../src/clocks/work-hours.ts';
import { fc } from './support/property.ts';

// The look at the files the user has not opened (kb/plans/2026-12-25-unreviewed-artifacts), for any files, versions,
// reviews and times, against the pure function: what it never lists, that it lists the rest, and that it lists a
// version once however many looks there are.

const MIN = 60_000;
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const LIMITS = { fileCheckMs: 60 * MIN, workHours: DEFAULT_WORK_HOURS, timeZone: 'UTC' };
const iso = (minute: number) => new Date(T0 + minute * MIN).toISOString();
/** Two days: a night and a break on either side. */
const LATEST = 2 * 24 * 60;
const minute = fc.integer({ min: 0, max: LATEST });
/** Mostly nothing, or hardly any version would be left to list. */
const rarely = <T>(of: fc.Arbitrary<T>) =>
  fc.oneof({ weight: 4, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: of });

type Row = Parameters<typeof fileCheckOf>[0][number];
type Review = Parameters<typeof fileCheckOf>[1][number];

/** A file: its versions in the order they came, and where it stands with the user. */
const file = (n: number) =>
  fc.record({
    versions: fc
      .array(
        fc.record({
          createdAt: minute,
          page: fc.constantFrom(null, { items: [] }),
          kind: fc.constantFrom(null, 'plan', 'result', 'other' as const),
          forUser: fc.constantFrom(null, '按钮的文字'),
          openedAt: rarely(minute.map(iso)),
          clearedAt: rarely(minute.map(iso)),
          checkListedAt: rarely(minute.map(iso)),
        }),
        { minLength: 1, maxLength: 3 },
      )
      .map((versions) =>
        versions
          .toSorted((a, b) => a.createdAt - b.createdAt)
          .map((version, i): Row => ({ ...version, n, version: i + 1, createdAt: iso(version.createdAt) })),
      ),
    review: fc.option(
      fc.record({
        n: fc.constant(n),
        state: fc.constantFrom('waiting', 'lgtm', 'read', 'comments', 'shelved', 'withdrawn' as const),
        version: fc.integer({ min: 1, max: 3 }),
      }),
      { nil: undefined, freq: 2 },
    ),
  });
const facts = fc.tuple(file(1), file(2), file(3), file(4)).map((files) => ({
  files: files.flatMap(({ versions }) => versions),
  reviews: files.flatMap(({ review }): Review[] => (review ? [review] : [])),
}));
const now = fc.integer({ min: 0, max: LATEST + 24 * 60 }).map(iso);

/** Whether the look must list this version, said from the facts one by one. */
function due(row: Row, files: Row[], reviews: Review[], at: string): boolean {
  const review = reviews.find(({ n }) => n === row.n);
  return (
    !files.some(({ n, version }) => n === row.n && version > row.version) &&
    (row.page !== null || row.forUser !== null || row.kind === 'plan' || row.kind === 'result') &&
    row.openedAt === null &&
    row.clearedAt === null &&
    row.checkListedAt === null &&
    !['waiting', 'shelved', 'withdrawn'].includes(review?.state ?? '') &&
    !(review && review.version >= row.version) &&
    workMsBetween(Date.parse(row.createdAt), Date.parse(at), LIMITS.workHours, LIMITS.timeZone) >= LIMITS.fileCheckMs
  );
}

describe('the look at the files (property, fixed seed)', () => {
  it('lists the versions nobody has seen or asked about, and no other', () => {
    fc.assert(
      fc.property(facts, now, ({ files, reviews }, at) => {
        const listed = fileCheckOf(files, reviews, at, LIMITS).map(({ file }) => file);
        expect(listed).toEqual(files.filter((row) => due(row, files, reviews, at)));
      }),
    );
  });

  it('lists a version at most once, however many looks there are', () => {
    fc.assert(
      fc.property(facts, fc.array(now, { minLength: 2, maxLength: 6 }), ({ files, reviews }, looks) => {
        const seen = new Set<string>();
        let rows = files;
        for (const at of looks.toSorted()) {
          const listed = new Set(fileCheckOf(rows, reviews, at, LIMITS).map(({ file }) => file));
          for (const { n, version } of listed) {
            expect(seen).not.toContain(`A${n}-${version}`);
            seen.add(`A${n}-${version}`);
          }
          rows = rows.map((row) => (listed.has(row) ? { ...row, checkListedAt: at } : row));
        }
      }),
    );
  });
});
