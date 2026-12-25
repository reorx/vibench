import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { expect, it } from '@vibench/test-kit';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';
import { exportIssueDisplay } from '../src/cli/issue-display-export.ts';
import { openDatabase } from '../src/db/client.ts';
import { ACTIVITY_KINDS, ATTENTION_REASONS, ISSUE_STATUSES } from '../src/db/schema.ts';
import { removeAfter } from './support/harness.ts';

const fixtures = join(import.meta.dirname, 'fixtures/decoupling');
const now = new Date('2026-12-13T03:00:00.000Z');

it('保留旧库里每个 Issue 的显示、动态顺序、项目统计和 Workbench 卡片', () => {
  const dir = removeAfter(mkdtempSync(join(tmpdir(), 'issue-display-')));
  const path = join(dir, 'legacy.sqlite');
  {
    using client = new DatabaseSync(path);
    client.exec(readFileSync(join(fixtures, 'legacy.sql'), 'utf8'));
    expect(client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }
  // Only the synthetic database goes through Server startup. The CLI always reads an existing schema.
  {
    using client = openDatabase(path, { migrationsFolder: process.env.VIBENCH_TEST_MIGRATIONS }).$client;
    client.exec('PRAGMA journal_mode = DELETE');
  }
  const wire = exportIssueDisplay(path, dir, now);
  const { issues } = wire;
  expect(new Set(issues.map(({ issue }) => issue.run.status))).toEqual(new Set(ISSUE_STATUSES));
  // All ten statuses in the old database, including the plan awaiting review.
  const closed = new Map([
    ['done', 'done'],
    ['cancelled', 'dropped'],
  ]);
  for (const { issue } of issues) {
    expect(issue.state).toBe(closed.get(issue.run.status) ?? 'open');
    expect(issue.planned).toBe(false);
    expect(issue).not.toHaveProperty('categoryId');
    expect(Object.keys(issue.run).filter((key) => key !== 'endedAt' && key in issue)).toEqual([]);
  }
  expect(new Set(issues.flatMap(({ issue }) => (issue.run.attention ? [issue.run.attention.reason] : [])))).toEqual(
    new Set(ATTENTION_REASONS),
  );
  // The API 108 database predates Deck. Its original wire and golden files must stay unchanged.
  const legacyKinds = new Set(issues.flatMap(({ activities }) => activities.map((a) => a.kind)));
  const deckKinds = Object.keys(deckExample().changes);
  expect(legacyKinds).toEqual(new Set(ACTIVITY_KINDS.filter((kind) => !deckKinds.includes(kind))));

  // API 149 adds a required observation: every legacy project migrated as a git repository. API 176 adds one to
  // every session: none of these tries the model again. API 206 adds one to every project: none is deleted.
  const since = (value: any) => {
    if (value?.currentBranch !== undefined) return { ...value, git: true, deletedAt: null };
    return value?.promptCacheExpiresAt === undefined ? value : { ...value, retrying: null };
  };
  const json = (folder: string, name: string) =>
    JSON.parse(readFileSync(join(folder, name), 'utf8'), (_key, value) =>
      folder === fixtures ? since(value) : value,
    );
  expect(json(dir, 'display.json')).toEqual(json(fixtures, 'display.golden.json'));
  expect(json(dir, 'wire.json')).toEqual(json(fixtures, 'wire.json'));
});
