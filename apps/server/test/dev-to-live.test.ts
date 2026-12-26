import { seedLink } from './support/deck-link.ts';
import { coordinatorIssues } from '../src/db/schema.ts';
import { insertIssue, type Fixture } from './support/insert-issue.ts';
import { memoryDatabase } from './support/harness.ts';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from '@vibench/test-kit';
import { exportProject, importAll, importIssues, readExport, syncProject, writeExport } from '../src/cli/dev-to-live.ts';
import type { Db } from '../src/db/client.ts';
import { DEFAULT_CATEGORIES, seedCategories } from '../src/domain/kanban/categories.ts';
import { categories, devices, issueActivities, issueDependencies, issues, issueRuns, kanbanPlacements, issueRevisions, logins, projects, sessions, users } from '../src/db/schema.ts';

// 把 dev 的数据复制到 live：只复制账号、项目、Issue 和它们的依赖，不复制登录和会话。
// 把 dev 的一个项目导出成文件夹里的 JSON：项目一个文件，每个 Issue 一个文件。

const T0 = '2026-09-29T08:00:00.000Z';
const T1 = '2026-09-29T09:00:00.000Z';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vibench-export-'));
  dirs.push(dir);
  return dir;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function seedDev(): Db {
  const db = memoryDatabase(':memory:');
  db.insert(users)
    .values({ id: 'usr_dev', username: 'dev', passwordHash: 'hash-of-dev', createdAt: T0, updatedAt: T0 })
    .run();
  db.insert(logins)
    .values({ tokenHash: 'token', userId: 'usr_dev', createdAt: T0, lastSeenAt: T0, expiresAt: T1 })
    .run();
  db.insert(devices)
    .values({ id: 'dsp_mac', name: 'mac', version: '0.1.0', os: 'darwin', arch: 'arm64', createdAt: T0 })
    .run();
  db.insert(projects)
    .values({
      id: 'prj_a',
      deviceId: 'dsp_mac',
      name: 'vibench',
      path: '/code/vibench',
      currentBranch: 'master',
      createdAt: T0,
    })
    .run();
  seedTestCategories(db, 'prj_a');
  insertIssue(db, [
    issueRow('iss_1', 'prj_a', '分类和看板', { status: 'running' }),
    issueRow('iss_2', 'prj_a', '项目主页', { extraRequirements: '能打开' }),
  ]);
  db.insert(issueDependencies).values({ issueId: 'iss_2', dependsOnIssueId: 'iss_1' }).run();
  db.insert(sessions)
    .values({
      id: 'ses_1',
      issueId: 'iss_1',
      deviceId: 'dsp_mac',
      role: 'coding',
      cwd: '/code/vibench',
      prompt: '分类和看板',
      planMode: false,
      name: 'execution',
      source: 'start',
      status: 'running',
      createdAt: T0,
      updatedAt: T0,
    })
    .run();
  db.update(projects).set({ lastIssueNumber: 2 }).where(eq(projects.id, 'prj_a')).run();
  return db;
}

function issueRow(id: string, projectId: string, title: string, fields: Partial<Fixture> = {}) {
  return {
    deviceId: null, agent: 'claude' as const, provider: null, model: 'claude-opus-5-5', effort: null,
    attentionReason: null, attentionSince: null, attentionPushedSince: null, attentionActivityId: null, attentionReportId: null, attentionNote: null,
    shelvedReason: null, shelvedAt: null, endedAt: null,
    autoReview: false, reviewAgent: null, reviewProvider: null, reviewModel: null, reviewEffort: null,
    toMergeAt: null, mergeAgent: null, mergeProvider: null, mergeModel: null, mergeEffort: null, autoMerge: false,
    mainReleasedAt: null, mainReclaimedAt: null,
    verificationMode: 'off' as const, verificationAgent: null, verificationProvider: null, verificationModel: null, verificationEffort: null,
    claudeRuntimeOverride: null,
    initialKind: 'default' as const, designSkills: true,
    executeAgent: null, executeProvider: null, executeModel: null, executeEffort: null,
    id,
    number: Number(id.replace('iss_', '')) || 1,
    taskBranch: `vibench/${Number(id.replace('iss_', '')) || 1}`,
    projectId,
    categoryId: `cat_${projectId}_${categoryType(fields.status ?? 'draft')}`,
    title,
    description: `${title}的说明\n`,
    planMode: false,
    workspace: 'main' as const,
    extraRequirements: null,
    status: 'draft' as const,
    errorText: null,
    createdAt: T0,
    updatedAt: T0,
    ...fields,
  };
}

function categoryType(status: string) {
  return status === 'draft' ? 'backlog' : status === 'pending_acceptance' ? 'in_review' : ['done', 'cancelled'].includes(status) ? 'done' : 'in_progress';
}

function seedTestCategories(db: Db, projectId: string) {
  db.insert(categories).values(DEFAULT_CATEGORIES.map((category, position) => ({ ...category, id: `cat_${projectId}_${category.type}`, projectId, position, createdAt: T0, updatedAt: T0 }))).run();
}

function joined(db: Db) {
  return db.select().from(issues)
    .innerJoin(issueRuns, eq(issueRuns.issueId, issues.id))
    .innerJoin(kanbanPlacements, eq(kanbanPlacements.issueId, issues.id))
    .innerJoin(issueRevisions, eq(issueRevisions.issueId, issues.id))
    .orderBy(issues.createdAt, issues.id).all()
    .map(row => ({ ...row.issues, ...row.issue_runs, categoryId: row.kanban_placements.categoryId, revision: row.issue_revisions.revision }));
}

function issuesOf(db: Db, projectId: string) {
  return joined(db).filter(issue => issue.projectId === projectId).map(issue => ({ ...issue, categoryId: db.select().from(categories).where(eq(categories.id, issue.categoryId)).get()!.type }));
}

it('只读旧库尚无启动版本时仍能导出、复制与重复同步', () => {
  const source = seedDev();
  source.$client.exec('DROP TABLE coordinator_issues; ALTER TABLE issue_revisions DROP COLUMN startRevision');
  const target = memoryDatabase(':memory:');
  expect(exportProject(source, 'vibench', T1).issues).toHaveLength(2);
  expect(importAll(source, target).projects[0]!.added).toHaveLength(2);
  expect(target.select().from(issueRevisions).all().map(row => row.startRevision)).toEqual([null, null]);
  expect(syncProject(source, target, 'vibench').unchanged).toBe(2);
});

function mixedDrafts() {
  const db = seedDev();
  db.delete(issueDependencies).run();
  db.delete(sessions).run();
  db.delete(issueRuns).where(eq(issueRuns.issueId, 'iss_1')).run();
  db.update(kanbanPlacements).set({ categoryId: 'cat_prj_a_backlog' }).run();
  return db;
}

it('两个 Issue 只有一条执行，导出、JSON 导入、整库复制和同步都保留这个区别', () => {
  const source = mixedDrafts();
  const target = memoryDatabase(':memory:');
  const json = memoryDatabase(':memory:');
  const counts = (db: Db) => [issues, issueRuns, kanbanPlacements, issueRevisions].map(table => db.select().from(table).all().length);
  const exported = exportProject(source, 'vibench', T1);
  expect(exported.issues.map(i => [i.id, i.run?.status ?? null])).toEqual([['iss_1', null], ['iss_2', 'draft']]);
  const dir = tempDir();
  expect(writeExport(dir, exported)).toHaveLength(3);
  expect(readJson(join(dir, 'issues', 'iss_1.json'))).toMatchObject({ run: null });
  expect(counts(source)).toEqual([2, 1, 2, 2]);
  expect(counts(target)).toEqual([0, 0, 0, 0]);
  expect(importAll(source, target).projects[0]!.added).toHaveLength(2);
  expect(counts(target)).toEqual([2, 1, 2, 2]);
  expect(syncProject(source, target, 'vibench').unchanged).toBe(2);
  expect(target.select().from(issueRuns).all()).toEqual(source.select().from(issueRuns).all());
  importAll(source, json);
  json.delete(issues).run();
  const input = readExport(dir);
  const report = importIssues(json, input, { now: new Date(T1) });
  expect(report.added).toHaveLength(2);
  expect(json.select().from(issueRuns).get()?.issueId).toBe(report.added[1]!.id);
  expect(importIssues(json, input, { now: new Date(T1) }).existing).toHaveLength(2);
  expect(counts(json)).toEqual([2, 1, 2, 2]);
  for (const db of [source, target, json]) {
    expect(db.$client.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    db.$client.close();
  }
});

it('有关联的轻 Issue 不能导出或搬库，目标关联也不能被同 ID 覆盖，整批不写', () => {
  const source = mixedDrafts();
  const target = memoryDatabase(':memory:');
  const linked = mixedDrafts();
  seedLink(linked, 'prj_a', 'iss_1');
  const before = linked.select().from(issues).all();
  expect(before).toHaveLength(2);
  expect(linked.select().from(issueRuns).all()).toHaveLength(1);
  const reason = /iss_1.*Coordinator.*crd_linked/;
  expect(() => exportProject(linked, 'vibench', T1)).toThrow(reason);
  target.$client.exec("CREATE TRIGGER forbid_write BEFORE INSERT ON users BEGIN SELECT RAISE(ABORT, 'unexpected write'); END");
  expect(() => importAll(linked, target)).toThrow(reason);
  expect(() => syncProject(linked, target, 'vibench')).toThrow(reason);
  expect(target.select().from(projects).all()).toEqual([]);
  expect(target.select().from(users).all()).toEqual([]);
  expect(target.select().from(issues).all()).toEqual([]);
  source.update(issues).set({ title: '不要覆盖' }).run();
  expect(() => syncProject(source, linked, 'vibench')).toThrow(reason);
  expect(() => importAll(source, linked)).toThrow(reason);
  expect(linked.select().from(issues).all()).toEqual(before);
  expect(linked.select().from(coordinatorIssues).all()).toHaveLength(1);
  for (const db of [source, target, linked]) db.$client.close();
});

it('JSON 导入拒绝携带关联的文件，不把历史链接重定向到新编号', () => {
  const db = mixedDrafts();
  const dir = tempDir();
  const exported = exportProject(db, 'vibench', T1);
  writeExport(dir, exported);
  const path = join(dir, 'issues', 'iss_2.json');
  const row = { ...exported.issues[1], title: '新标题', coordinatorIssues: [{ coordinatorId: 'crd_linked' }] };
  writeFileSync(path, JSON.stringify(row));
  expect(() => readExport(dir)).toThrow(/Coordinator/);
  const linked = { ...exported, coordinatorIssues: [{ coordinatorId: 'crd_linked' }] };
  expect(() => importIssues(db, linked, { now: new Date(T1) })).toThrow(/Coordinator/);
  expect(() => writeExport(dir, linked)).toThrow(/Coordinator/);
  expect(db.select().from(issues).all()).toHaveLength(2);
  expect(db.select().from(issueRuns).all()).toHaveLength(1);
  db.$client.close();
});

it('源无行而目标已有执行，拒绝覆盖，整批回滚', () => {
  const source = mixedDrafts();
  const target = seedDev();
  expect(() => syncProject(source, target, 'vibench')).toThrow('已有执行');
  expect(target.select().from(issueRuns).all()).toHaveLength(2);
  expect(target.select().from(issueDependencies).all()).toHaveLength(1);
  source.$client.close();
  target.$client.close();
});

describe('把 dev 的全部数据导入 live', () => {
  it('fresh 导入保留 live 账号、绑定已注册设备、活动 Issue 变草稿且不复制 dev 在线状态', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    live.insert(users).values({ id: 'usr_live', username: 'live', passwordHash: 'live-hash', createdAt: T0, updatedAt: T0 }).run();
    live.insert(devices).values({ id: 'dsp_live', name: 'live', version: '1', os: 'darwin', arch: 'arm64', createdAt: T0, lastConnectedAt: T1 }).run();
    const source = issuesOf(dev, 'prj_a');
    importAll(dev, live, { deviceId: 'dsp_live', freshData: true });
    expect(live.select().from(users).all().map(u => u.id)).toEqual(['usr_live']);
    expect(live.select().from(devices).all().map(d => d.id)).toEqual(['dsp_live']);
    expect(live.select().from(projects).all()[0]!.deviceId).toBe('dsp_live');
    expect(issuesOf(live, 'prj_a')).toEqual(source.map(issue => ({ ...issue, status: 'draft', categoryId: 'backlog', errorText: null })));
    expect(live.select().from(issueDependencies).all()).toEqual(dev.select().from(issueDependencies).all());
    expect(issuesOf(dev, 'prj_a')).toEqual(source);
    expect(live.select().from(sessions).all()).toEqual([]);
    dev.$client.close();live.$client.close();
  });

  it.each(['pending_acceptance', 'pending_merge'] as const)('fresh 导入重置 %s，保留合并配置且不复制会话，主分支的释放和重新占用清空', (status) => {
    const dev = seedDev();
    dev.update(issueRuns).set({ status, toMergeAt: T1, mergeAgent: 'codex', mergeModel: 'gpt-test', mergeEffort: 'high', autoMerge: true, extraRequirements: '能用', verificationMode: 'auto', mainReleasedAt: T1, mainReclaimedAt: T0 }).where(eq(issueRuns.issueId, 'iss_1')).run();
    const live = memoryDatabase(':memory:');
    live.insert(users).values({ id: 'usr_live', username: 'live', passwordHash: 'live-hash', createdAt: T0, updatedAt: T0 }).run();
    live.insert(devices).values({ id: 'dsp_live', name: 'live', version: '1', os: 'darwin', arch: 'arm64', createdAt: T0, lastConnectedAt: T1 }).run();
    importAll(dev, live, { deviceId: 'dsp_live', freshData: true });
    expect(live.select().from(issueRuns).where(eq(issueRuns.issueId, 'iss_1')).get()).toMatchObject({ status: 'draft', toMergeAt: null, mergeAgent: 'codex', mergeModel: 'gpt-test', mergeEffort: 'high', autoMerge: true, verificationMode: 'auto', mainReleasedAt: null, mainReclaimedAt: null });
    expect(dev.select().from(issueRuns).where(eq(issueRuns.issueId, 'iss_1')).get()!.verificationMode).toBe('auto');
    expect(live.select().from(sessions).all()).toEqual([]);
    dev.$client.close();live.$client.close();
  });

  it('fresh 导入拒绝未知设备或已有业务数据，事务不留下部分结果', () => {
    const dev = seedDev();const live = memoryDatabase(':memory:');
    expect(() => importAll(dev, live, { deviceId: 'missing', freshData: true })).toThrow('device');
    expect(live.select().from(users).all()).toEqual([]);
    importAll(dev, live);
    expect(() => importAll(dev, live, { deviceId: 'dsp_mac', freshData: true })).toThrow('empty');
    dev.$client.close();live.$client.close();
  });
  it('fresh 导入拒绝离线设备和空账号，不借用 dev 登录能力', () => {
    const dev = seedDev();const live = memoryDatabase(':memory:');
    live.insert(devices).values({ id: 'dsp_live', name: 'live', version: '1', os: 'darwin', arch: 'arm64', createdAt: T0 }).run();
    expect(() => importAll(dev, live, { deviceId: 'dsp_live', freshData: true })).toThrow('online');
    live.update(devices).set({ lastConnectedAt: T1 }).run();
    expect(() => importAll(dev, live, { deviceId: 'dsp_live', freshData: true })).toThrow('accounts');
    expect(live.select().from(users).all()).toEqual([]);
    dev.$client.close();live.$client.close();
  });
  it('复制账号、设备、项目、Issue 和依赖，字段原样保留', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');

    importAll(dev, live);

    expect(live.select().from(users).all()).toEqual(dev.select().from(users).all());
    expect(live.select().from(devices).all()).toEqual(dev.select().from(devices).all());
    expect(live.select().from(projects).all()).toEqual(dev.select().from(projects).all());
    expect(issuesOf(live, 'prj_a')).toEqual(issuesOf(dev, 'prj_a'));
    expect(live.select().from(issueDependencies).all()).toEqual([{ issueId: 'iss_2', dependsOnIssueId: 'iss_1' }]);
  });

  it('不复制登录和会话', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');

    importAll(dev, live);

    expect(live.select().from(logins).all()).toEqual([]);
    expect(live.select().from(sessions).all()).toEqual([]);
  });

  it('live 已经有账号时不动它（只有一个账号）', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    live
      .insert(users)
      .values({ id: 'usr_me', username: 'me', passwordHash: 'hash-of-me', createdAt: T1, updatedAt: T1 })
      .run();

    const report = importAll(dev, live);

    expect(
      live
        .select()
        .from(users)
        .all()
        .map((user) => user.username),
    ).toEqual(['me']);
    expect(report.users).toEqual({ copied: [], skipped: ['dev'] });
  });

  it('live 的 Dispatcher 已经登记过同一台设备时，保留 live 的记录', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    live
      .insert(devices)
      .values({ id: 'dsp_mac', name: 'mac', version: '0.2.0', os: 'darwin', arch: 'arm64', createdAt: T1 })
      .run();

    importAll(dev, live);

    expect(
      live
        .select()
        .from(devices)
        .all()
        .map((device) => device.version),
    ).toEqual(['0.2.0']);
  });

  it('运行两次，第二次什么都不改', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    importAll(dev, live);

    const report = importAll(dev, live);

    expect(report.projects).toEqual([
      { name: 'vibench', created: false, added: [], updated: [], unchanged: 2, onlyInLive: [] },
    ]);
    expect(issuesOf(live, 'prj_a')).toHaveLength(2);
  });
});

describe('把 dev 的一个项目的 Issue 同步到 live 的同名项目', () => {
  it('新增的 Issue 加进去，改过的 Issue 覆盖成 dev 的样子', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    importAll(dev, live);
    dev.update(issueRuns).set({ status: 'done' }).where(eq(issueRuns.issueId, 'iss_1')).run();
    dev.update(kanbanPlacements).set({ categoryId: 'cat_prj_a_done', updatedAt: T1 }).where(eq(kanbanPlacements.issueId, 'iss_1')).run();
    dev.update(issueRevisions).set({ revision: T1 }).where(eq(issueRevisions.issueId, 'iss_1')).run();
    dev
      .update(issues)
      .set({ description: '改过的说明', state: 'done', updatedAt: T1 })
      .where(eq(issues.id, 'iss_1'))
      .run();
    insertIssue(dev, issueRow('iss_3', 'prj_a', 'import cli session'));

    const report = syncProject(dev, live, 'vibench');

    expect(issuesOf(live, 'prj_a')).toEqual(issuesOf(dev, 'prj_a'));
    expect(report).toEqual({
      name: 'vibench',
      created: false,
      added: ['import cli session'],
      updated: ['分类和看板'],
      unchanged: 1,
      onlyInLive: [],
    });
  });

  it('依赖变了也算改过', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    importAll(dev, live);
    dev.delete(issueDependencies).run();

    const report = syncProject(dev, live, 'vibench');

    expect(live.select().from(issueDependencies).all()).toEqual([]);
    expect(report.updated).toEqual(['项目主页']);
  });

  it('dev 里删掉的 Issue 在 live 里保留，并在结果里列出来', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    importAll(dev, live);
    dev.delete(issueDependencies).run();
    dev.delete(sessions).run();
    dev.delete(issues).where(eq(issues.id, 'iss_1')).run();

    const report = syncProject(dev, live, 'vibench');

    expect(issuesOf(live, 'prj_a').map((issue) => issue.id)).toEqual(['iss_1', 'iss_2']);
    expect(report.onlyInLive).toEqual(['分类和看板']);
  });

  it('live 的同名项目是另外建的时，Issue 放到 live 的那个项目下', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');
    live
      .insert(devices)
      .values({ id: 'dsp_mac', name: 'mac', version: '0.1.0', os: 'darwin', arch: 'arm64', createdAt: T0 })
      .run();
    live
      .insert(projects)
      .values({ id: 'prj_live', deviceId: 'dsp_mac', name: 'vibench', path: '/code/vibench', createdAt: T1 })
      .run();

    seedCategories(live, 'prj_live', T1);
    const report = syncProject(dev, live, 'vibench');

    const assigned = joined(live);
    for (const issue of assigned) {
      expect(live.select().from(categories).where(eq(categories.id, issue.categoryId)).get()?.projectId).toBe('prj_live');
      expect(issue.categoryId).not.toBe(joined(dev).find(row => row.id === issue.id)?.categoryId);
    }
    expect(syncProject(dev, live, 'vibench').unchanged).toBe(2);
    expect(issuesOf(live, 'prj_live').map((issue) => issue.id)).toEqual(['iss_1', 'iss_2']);
    expect(
      live
        .select()
        .from(projects)
        .all()
        .map((project) => project.id),
    ).toEqual(['prj_live']);
    expect(report.created).toBe(false);
  });

  it('live 里还没有这个项目时，照 dev 的样子建一个', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');

    const report = syncProject(dev, live, 'vibench');

    expect(live.select().from(projects).all()).toEqual(dev.select().from(projects).all());
    expect(report.created).toBe(true);
    expect(report.added).toEqual(['分类和看板', '项目主页']);
  });

  it('dev 里没有这个名字的项目时报错，不改 live', () => {
    const dev = seedDev();
    const live = memoryDatabase(':memory:');

    expect(() => syncProject(dev, live, 'nope')).toThrow('dev 里没有名为 nope 的项目');
    expect(live.select().from(projects).all()).toEqual([]);
  });
});

describe('把 dev 的一个项目导出成 JSON', () => {
  it('导出的内容是项目、它的每个 Issue 和依赖，字段原样保留，按创建的先后排列', () => {
    const dev = seedDev();
    dev.update(issueRuns).set({ provider: 'api' }).where(eq(issueRuns.issueId, 'iss_1')).run();

    const exported = exportProject(dev, 'vibench', T1);

    function asExport(row: ReturnType<typeof issueRow>) {
      const { id, projectId, number, title, description, createdAt, updatedAt, endedAt, categoryId, ...run } = row;
      return {
        id, projectId, number, title, description, createdAt, updatedAt, endedAt, categoryId,
        state: 'open', planned: false, categoryType: categoryType(run.status), run: { issueId: id, ...run, endedAt },
      };
    }
    expect(exported).toEqual({
      formatVersion: 2,
      exportedAt: T1,
      project: dev.select().from(projects).get(),
      issues: [
        { ...asExport(issueRow('iss_1', 'prj_a', '分类和看板', { status: 'running', provider: 'api' })), dependsOn: [] },
        { ...asExport(issueRow('iss_2', 'prj_a', '项目主页', { extraRequirements: '能打开' })), dependsOn: ['iss_1'] },
      ],
    });
  });

  it('别的项目的 Issue 不在里面', () => {
    const dev = seedDev();
    dev
      .insert(projects)
      .values({ id: 'prj_b', deviceId: 'dsp_mac', name: 'demo', path: '/code/demo', createdAt: T1 })
      .run();
    seedTestCategories(dev, 'prj_b');
    insertIssue(dev, issueRow('iss_9', 'prj_b', '计算器'));

    expect(exportProject(dev, 'vibench', T1).issues.map((issue) => issue.id)).toEqual(['iss_1', 'iss_2']);
    expect(exportProject(dev, 'demo', T1).issues.map((issue) => issue.id)).toEqual(['iss_9']);
  });

  it('dev 里没有这个名字的项目时报错', () => {
    expect(() => exportProject(seedDev(), 'nope', T1)).toThrow('dev 里没有名为 nope 的项目');
  });

  it('写到文件夹里：project.json 是项目和 Issue 的 id 列表，issues/ 下每个 Issue 一个以 id 命名的文件', () => {
    const exported = exportProject(seedDev(), 'vibench', T1);
    const dir = join(tempDir(), 'vibench', 'backup');

    const written = writeExport(dir, exported);

    expect(readdirSync(dir).sort()).toEqual(['issues', 'project.json']);
    expect(readdirSync(join(dir, 'issues')).sort()).toEqual(['iss_1.json', 'iss_2.json']);
    expect(readJson(join(dir, 'project.json'))).toEqual({
      formatVersion: 2,
      exportedAt: T1,
      project: exported.project,
      issues: ['iss_1', 'iss_2'],
    });
    expect(readJson(join(dir, 'issues', 'iss_1.json'))).toEqual(exported.issues[0]);
    expect(readJson(join(dir, 'issues', 'iss_2.json'))).toEqual(exported.issues[1]);
    expect(written).toEqual([
      join(dir, 'project.json'),
      join(dir, 'issues', 'iss_1.json'),
      join(dir, 'issues', 'iss_2.json'),
    ]);
  });

  it('文件是缩进的 JSON，中文不转义，以换行结尾', () => {
    const dir = tempDir();

    writeExport(dir, exportProject(seedDev(), 'vibench', T1));

    const text = readFileSync(join(dir, 'issues', 'iss_2.json'), 'utf8');
    expect(text).toContain('\n  "title": "项目主页",\n');
    expect(text.endsWith('}\n')).toBe(true);
  });

  it('文件夹里已经有上一次导出的文件时，同名的覆盖，dev 里已经删掉的 Issue 的文件保留', () => {
    const dev = seedDev();
    const dir = tempDir();
    writeExport(dir, exportProject(dev, 'vibench', T0));
    writeFileSync(join(dir, 'issues', 'iss_0.json'), '{"id":"iss_0"}\n');
    dev.update(issues).set({ title: '项目主页 v2' }).where(eq(issues.id, 'iss_2')).run();

    writeExport(dir, exportProject(dev, 'vibench', T1));

    expect(readdirSync(join(dir, 'issues')).sort()).toEqual(['iss_0.json', 'iss_1.json', 'iss_2.json']);
    expect(readJson(join(dir, 'issues', 'iss_2.json'))).toMatchObject({ title: '项目主页 v2' });
    expect(readJson(join(dir, 'project.json'))).toMatchObject({ exportedAt: T1, issues: ['iss_1', 'iss_2'] });
  });
});

describe('从导出的 JSON 往一个项目里加 Issue', () => {
  const NOW = new Date('2026-11-04T10:00:00.000Z');
  // seedDev 的 iss_1 在运行，iss_2 是草稿，devExport 再加一个完成的和一个取消的。
  const ALL = ['[running] 分类和看板', '项目主页', '[done] 做完了的', '[cancelled] 取消了的'];

  // 目标库：同名项目里已经有一个 live 自己的 Issue。
  function seedTarget(): Db {
    const db = memoryDatabase(':memory:');
    db.insert(users).values({ id: 'usr_live', username: 'live', passwordHash: 'live-hash', createdAt: T0, updatedAt: T0 }).run();
    db.insert(devices).values({ id: 'dsp_live', name: 'live', version: '0.1.0', os: 'darwin', arch: 'arm64', createdAt: T0 }).run();
    db.insert(projects).values({ id: 'prj_live', deviceId: 'dsp_live', name: 'vibench', path: '/code/vibench', createdAt: T0 }).run();
    seedCategories(db, 'prj_live', T0);
    insertIssue(db, { ...issueRow('iss_live', 'prj_live', '已有的'), categoryId: categoryOf(db, 'prj_live', 'todo') });
    db.update(projects).set({ lastIssueNumber: 1 }).where(eq(projects.id, 'prj_live')).run();
    return db;
  }

  function categoryOf(db: Db, projectId: string, type: string): string {
    return db.select().from(categories).where(eq(categories.projectId, projectId)).all().find((category) => category.type === type)!.id;
  }

  // dev 的导出：配置和 live 新建的默认值都不一样，有依赖，有完成和取消的。
  function devExport() {
    const dev = seedDev();
    dev.update(issues).set({ createdAt: T1 }).where(eq(issues.id, 'iss_2')).run();
    dev.update(issueRuns).set({
      agent: 'codex', model: 'gpt-5.5', effort: 'high', planMode: true, workspace: 'worktree', deviceId: 'dsp_mac',
      autoReview: true, reviewAgent: 'claude', reviewModel: 'claude-sonnet-5-5', verificationMode: 'off',
      claudeRuntimeOverride: { gitInstructions: false }, errorText: '旧的错误',
    }).where(eq(issueRuns.issueId, 'iss_2')).run();
    insertIssue(dev, [
    issueRow('iss_3', 'prj_a', '做完了的', { status: 'done', createdAt: T1 }),
    issueRow('iss_4', 'prj_a', '取消了的', { status: 'cancelled', createdAt: T1 }),
  ]);
    return exportProject(dev, 'vibench', T1);
  }

  function addedIssues(db: Db) {
    return joined(db).filter(issue => issue.projectId === 'prj_live').filter((issue) => issue.id !== 'iss_live');
  }

  it('只带过来标题、描述和额外验收要求：新 id 的草稿进 Backlog，配置都是新建 Issue 的默认值', () => {
    const live = seedTarget();

    importIssues(live, devExport(), { now: NOW });

    const added = addedIssues(live);
    expect(added.map((issue) => issue.title)).toEqual(ALL);
    const home = added[1]!;
    expect(home.id).toMatch(/^iss_/);
    expect(home.id).not.toBe('iss_2');
    expect(home).toMatchObject({
      projectId: 'prj_live',
      categoryId: categoryOf(live, 'prj_live', 'backlog'),
      title: '项目主页',
      description: '项目主页的说明\n',
      extraRequirements: '能打开',
      status: 'draft',
      errorText: null,
      deviceId: null,
      agent: 'claude',
      model: 'opus',
      effort: null,
      planMode: false,
      workspace: 'main',
      verificationMode: 'auto',
      autoReview: false,
      reviewAgent: null,
      reviewModel: null,
      claudeRuntimeOverride: null,
      endedAt: null,
    });
  });

  it('导入在目标项目接着编号，按来源顺序，不保留来源序号', () => {
    const live = seedTarget();
    const exported = devExport();
    exported.issues.forEach((issue, index) => { issue.number = 100 + index; });
    importIssues(live, exported, { now: NOW });
    expect(addedIssues(live).map(issue => [issue.number, issue.taskBranch])).toEqual([
      [2, 'vibench/2'], [3, 'vibench/3'], [4, 'vibench/4'], [5, 'vibench/5'],
    ]);
  });

  it('按导出的先后排在 Backlog 最前面，并且记一条「创建」的动态', () => {
    const live = seedTarget();

    importIssues(live, devExport(), { now: NOW });

    const added = addedIssues(live);
    expect(added.map((issue) => issue.createdAt)).toEqual(['2026-11-04T10:00:00.000Z', '2026-11-04T10:00:00.001Z', '2026-11-04T10:00:00.002Z', '2026-11-04T10:00:00.003Z']);
    expect(added.every((issue) => issue.updatedAt === issue.createdAt)).toBe(true);
    const activities = live.select().from(issueActivities).where(eq(issueActivities.issueId, added[1]!.id)).all();
    expect(activities[0]!.position).toBeGreaterThan(0);
    expect(activities).toMatchObject([{ kind: 'created', data: { title: '项目主页', description: '项目主页的说明\n', extraRequirements: '能打开' }, createdAt: added[1]!.createdAt }]);
  });

  it('不带依赖：导出里的 dependsOn 不导入', () => {
    const live = seedTarget();

    importIssues(live, devExport(), { now: NOW });

    expect(live.select().from(issueDependencies).all()).toEqual([]);
  });

  it('不是草稿的也作为草稿导入，标题前加上原来的状态，描述不变', () => {
    const live = seedTarget();

    importIssues(live, devExport(), { now: NOW });

    const added = addedIssues(live);
    expect(added.map((issue) => [issue.title, issue.status])).toEqual(ALL.map((title) => [title, 'draft']));
    expect(added.map((issue) => issue.description)).toEqual(['分类和看板的说明\n', '项目主页的说明\n', '做完了的的说明\n', '取消了的的说明\n']);
    const activity = live.select().from(issueActivities).where(eq(issueActivities.issueId, added[3]!.id)).get();
    expect(activity?.data).toEqual({ title: '[cancelled] 取消了的', description: '取消了的的说明\n', extraRequirements: null });
  });

  it('只增加：已有的 Issue 不删不改；标题和描述都相同的已经在了，跳过，所以再导一次不会重复', () => {
    const live = seedTarget();
    const before = live.select().from(issues).where(eq(issues.id, 'iss_live')).get();

    const first = importIssues(live, devExport(), { now: NOW });
    const second = importIssues(live, devExport(), { now: new Date('2026-11-04T11:00:00.000Z') });

    expect(first.added.map((issue) => issue.title)).toEqual(ALL);
    expect(first.existing).toEqual([]);
    expect(second.added).toEqual([]);
    expect(second.existing).toEqual(ALL);
    expect(addedIssues(live)).toHaveLength(4);
    expect(live.select().from(issues).where(eq(issues.id, 'iss_live')).get()).toEqual(before);
  });

  it('标题相同、描述改过的算新的，照样导入', () => {
    const live = seedTarget();
    importIssues(live, devExport(), { now: NOW });
    const exported = devExport();
    exported.issues[1] = { ...exported.issues[1]!, description: '改过的说明' };

    const report = importIssues(live, exported, { now: new Date('2026-11-04T11:00:00.000Z') });

    expect(report.added.map((issue) => issue.title)).toEqual(['项目主页']);
    expect(addedIssues(live).map((issue) => issue.description)).toEqual(['分类和看板的说明\n', '项目主页的说明\n', '做完了的的说明\n', '取消了的的说明\n', '改过的说明']);
  });

  it('目标项目默认与导出的项目同名，project 指定别的项目；没有这个项目时报错，什么都不写', () => {
    const live = seedTarget();
    live.insert(projects).values({ id: 'prj_other', deviceId: 'dsp_live', name: 'other', path: '/code/other', createdAt: T0 }).run();
    seedCategories(live, 'prj_other', T0);

    const report = importIssues(live, devExport(), { now: NOW, project: 'other' });

    expect(report.project).toBe('other');
    expect(live.select().from(issues).where(eq(issues.projectId, 'prj_other')).all().map((issue) => issue.title)).toEqual(ALL);
    expect(() => importIssues(live, devExport(), { now: NOW, project: 'nope' })).toThrow('没有名为 nope 的项目');
    expect(live.select().from(issues).all()).toHaveLength(5);
  });

  it('有一个 Issue 的标题是空的就报错，整批都不写', () => {
    const live = seedTarget();
    const exported = devExport();
    exported.issues[1] = { ...exported.issues[1]!, title: '  ' };

    expect(() => importIssues(live, exported, { now: NOW })).toThrow('iss_2');
    expect(addedIssues(live)).toEqual([]);
  });

  it('读回 writeExport 写的文件夹：按 project.json 列的 Issue，文件夹里多出来的旧文件不读', () => {
    const exported = devExport();
    const dir = tempDir();
    writeExport(dir, exported);
    writeFileSync(join(dir, 'issues', 'iss_0.json'), '{"id":"iss_0"}\n');

    const read = readExport(dir);

    expect(read.project.name).toBe('vibench');
    expect(read.issues.map((issue) => issue.id)).toEqual(['iss_1', 'iss_2', 'iss_3', 'iss_4']);
    expect(read.issues[1]).toMatchObject({ title: '项目主页', description: '项目主页的说明\n', run: { extraRequirements: '能打开', status: 'draft' } });
  });

  it('project.json 列了但文件不在时报错，指出是哪个文件', () => {
    const dir = tempDir();
    writeExport(dir, devExport());
    rmSync(join(dir, 'issues', 'iss_2.json'));

    expect(() => readExport(dir)).toThrow('iss_2.json');
  });
});


it('sync 保留目标序号和任务分支，新行接着计数器编号，fresh 从 1 开始', () => {
  const dev = seedDev();
  const live = memoryDatabase(':memory:');
  dev.update(projects).set({ lastIssueNumber: 100 }).run();
  importAll(dev, live);
  expect(issuesOf(live, 'prj_a').map(i => i.number)).toEqual([1, 2]);
  live.update(issues).set({ number: 20 }).where(eq(issues.id, 'iss_1')).run();
  live.update(issueRuns).set({ taskBranch: 'vibench/legacy' }).where(eq(issueRuns.issueId, 'iss_1')).run();
  live.update(projects).set({ lastIssueNumber: 20 }).run();
  insertIssue(dev, issueRow('iss_3', 'prj_a', '新的'));
  syncProject(dev, live, 'vibench');
  expect(issuesOf(live, 'prj_a').map(i => [i.number, i.taskBranch])).toEqual([
    [20, 'vibench/legacy'], [2, 'vibench/2'], [21, 'vibench/21'],
  ]);
  expect(syncProject(dev, live, 'vibench').unchanged).toBe(3);
  dev.$client.close(); live.$client.close();
});

it('导出第 2 版，导入无版本号的旧文件也保留状态前缀和额外要求', () => {
  const db = seedDev();
  const dir = tempDir();
  writeExport(dir, exportProject(db, 'vibench', T1));
  expect(readJson(join(dir, 'project.json'))).toMatchObject({ formatVersion: 2 });
  expect(readJson(join(dir, 'issues/iss_1.json'))).toMatchObject({
    categoryType: 'in_progress',
    run: { status: 'running' },
  });
  writeFileSync(join(dir, 'project.json'), JSON.stringify({ project: { name: 'vibench' }, issues: ['old'] }));
  writeFileSync(
    join(dir, 'issues/old.json'),
    JSON.stringify({
      id: 'old',
      title: '旧文件',
      description: '内容',
      status: 'cancelled',
      extraRequirements: '离线也能打开',
    }),
  );
  const result = importIssues(db, readExport(dir), { now: new Date(T1) });
  expect(result.added[0]!.title).toBe('[cancelled] 旧文件');
  expect(
    db.$client.prepare('SELECT extraRequirements FROM issue_runs WHERE issueId = ?').get(result.added[0]!.id),
  ).toEqual({ extraRequirements: '离线也能打开' });
});
