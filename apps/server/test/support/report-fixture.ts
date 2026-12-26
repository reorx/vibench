import { insertIssue } from './insert-issue.ts';
import '../../src/domain/issue-subscriptions.ts';
import { eq } from 'drizzle-orm';
import { openDatabase, type Tx } from '../../src/db/client.ts';
import { memoryDatabase } from './harness.ts';
import { categories, devices, projects, sessions, sessionItems, type SessionSource } from '../../src/db/schema.ts';
export const T = '2026-11-07T00:00:00.000Z';
export function addSession(db: Tx, id: string, source: SessionSource = 'start', origin?: 'review' | 'verification') {
  const session = db.insert(sessions).values({ id, issueId: 'i', deviceId: 'd', role: 'coding', cwd: '/repo', prompt: 'work', planMode: false, name: id, source, status: 'running', createdAt: T, updatedAt: T, turnCount: 1 }).returning().get();
  db.insert(sessionItems).values({ sessionId: id, kind: 'user_message', data: { kind: 'user_message', text: 'work', delivery: 'delivered', ...(origin ? { origin } : {}) }, createdAt: T, updatedAt: T }).run();
  db.insert(sessionItems).values({ sessionId: id, kind: 'turn_end', data: { kind: 'turn_end', outcome: 'completed', subtype: 'success' }, createdAt: T, updatedAt: T }).run();
  return session;
}
export function reportFixture(source: SessionSource = 'start') {
  const migrationsFolder = process.env.VIBENCH_TEST_MIGRATIONS;
  const db = migrationsFolder ? openDatabase(':memory:', { migrationsFolder }) : memoryDatabase(':memory:');
  db.insert(devices).values({ id: 'd', name: 'd', version: '1', os: 'macos', arch: 'arm64', createdAt: T }).run();
  db.insert(projects).values({ id: 'p', deviceId: 'd', name: 'p', path: '/repo', createdAt: T }).run();
  for (const [id, type] of [['c', 'in_progress'], ['review-category', 'in_review']] as const)
    db.insert(categories).values({ id, projectId: 'p', name: id, type, description: '', position: 0, createdAt: T, updatedAt: T }).run();
  insertIssue(db, { id: 'i', projectId: 'p', categoryId: 'c', number: 1, taskBranch: 'branch', title: 'task', description: '', planMode: false, workspace: 'main', status: 'running', createdAt: T, updatedAt: T });
  const subject = addSession(db, 's', source);
  const reporter = db.insert(sessions).values({ ...subject, id: 'r', role: 'side', source: 'report', subjectSessionId: 's' }).returning().get();
  db.update(sessions).set({ reportStatus: 'reporting', reportTurn: 1, reporterSessionId: 'r' }).where(eq(sessions.id, 's')).run();
  return { db, reporter, subject: db.select().from(sessions).where(eq(sessions.id, 's')).get()! };
}
