import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, linkSync, rmSync, symlinkSync, writeFileSync, lstatSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { StorageMeter } from '../src/commands/storage.ts';

test('physical blocks, external roots, hard links, per-session payloads and only the known records', async () => {
  const home = mkdtempSync(join(tmpdir(), 'storage-'));
  const root = join(home, 'root');
  const stateDir = join(root, 'dispatcher/a');
  const worktreeRoot = join(home, 'wt');
  const attachmentRoot = join(home, 'files');
  function file(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, Buffer.alloc(8192));
    return lstatSync(path).blocks * 512;
  }
  try {
    const size = file(join(root, 'versions/1/command'));
    file(join(root, 'backups/manual/db'));
    file(join(root, 'new/unknown'));
    file(join(root, 'data/vibench.sqlite'));
    file(join(stateDir, 'sessions.sqlite.bak-before'));
    file(join(worktreeRoot, 'demo/15/code'));
    file(join(attachmentRoot, 'photo'));
    symlinkSync(home, join(root, 'current'));
    linkSync(join(root, 'versions/1/command'), join(root, 'new/duplicate'));
    const db = new Database(join(stateDir, 'sessions.sqlite'));
    db.exec(`create table as_sessions(id,agent,agent_session_id,transcript_path);
      create table as_events(session_id,payload);
      create table as_items(session_id,data,detail);
      insert into as_sessions values('a','agy','abc',null),('b','codex','def',null),('c','claude','ghi','${home}/ghi.jsonl'),('d','agy','../other',null),('e','pi','jkl','${home}/.pi/agent/sessions/x/1_jkl.jsonl'),('f','pi','mno','sessions/mno.jsonl');
      insert into as_events values('a','你'),('a','1');
      insert into as_items values('a','hello','!');`);
    db.close();
    const agy = join(home, '.gemini/antigravity-cli');
    for (const path of [
      'conversations/abc.db',
      'conversations/abc.db-wal',
      'conversations/abc.db-shm',
      'brain/abc/x',
      'brain/no/x',
      'conversations/no.db',
    ])
      file(join(agy, path));
    file(join(home, '.codex/sessions/2026/01/01/rollout-2026-def.jsonl'));
    file(join(home, '.pi/agent/sessions/x/1_jkl.jsonl'));
    file(join(home, 'ghi.jsonl'));
    file(join(home, 'ghi/a'));
    const meter = new StorageMeter(
      { home, vibenchHome: root, stateDir, worktreeRoot, attachmentRoot },
      { codexHome: join(home, '.codex') },
    );
    const first = meter.measure();
    expect(meter.measure()).toBe(first);
    const { entries, store } = await first;
    expect(entries.filter((x) => x.error)).toEqual([]);
    expect(entries.find((x) => x.path === join(worktreeRoot, 'demo/15'))).toMatchObject({
      source: 'worktrees',
      bytes: size,
    });
    expect(entries.find((x) => x.path === attachmentRoot)).toMatchObject({ source: 'attachments', bytes: size });
    expect(entries.find((x) => x.path.endsWith('.bak-before'))?.bytes).toBe(size);
    expect(
      entries.filter((x) => x.path.endsWith('/new') || x.path.endsWith('/versions/1')).reduce((n, x) => n + x.bytes, 0),
    ).toBe(size * 2);
    expect(entries.find((x) => x.path.endsWith('/current'))?.bytes).toBe(0);
    expect(store?.bytes).toBe(lstatSync(join(stateDir, 'sessions.sqlite')).size);
    expect(store?.sessions[0]).toMatchObject({ id: 'a', eventBytes: 4, itemBytes: 6 });
    expect(store?.sessions.map((s) => s.agentBytes)).toEqual([size * 4, size, size * 2, null, size, null]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a stalled scan does not hide siblings; the overall deadline returns finished measurements', async () => {
  const home = mkdtempSync(join(tmpdir(), 'measure-'));
  try {
    for (const name of ['logs', 'new']) mkdirSync(join(home, name));
    writeFileSync(join(home, 'bin'), Buffer.alloc(8192));
    const deadlines: AbortController[] = [];
    let stalled = 0;
    const ready = Promise.withResolvers<void>();
    const result = new StorageMeter(
      {
        home,
        vibenchHome: home,
        worktreeRoot: join(home, 'worktrees'),
        attachmentRoot: join(home, 'attachments'),
        stateDir: join(home, 'dispatcher/x'),
      },
      {
        deadline: () => {
          const c = new AbortController();
          deadlines.push(c);
          return c.signal;
        },
        directory: async (path, signal) => {
          if (++stalled === 2) ready.resolve();
          return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
        },
      },
    ).measure();
    await ready.promise;
    deadlines[0]!.abort();
    const { entries } = await result;
    expect(entries.filter((e) => e.error === 'timeout')).toHaveLength(2);
    expect(entries.find((e) => e.path.endsWith('/bin'))?.bytes).toBe(8192);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
