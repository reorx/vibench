// eval.sqlite. One entry of MIGRATIONS per version; user_version counts the ones applied. Never edit an entry that has
// been released, add one.
import { Database } from 'bun:sqlite';
import { chmodSync, rmSync } from 'node:fs';
import { databaseFile } from '../home.ts';

export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE questions (
    key TEXT PRIMARY KEY,          -- <coordinatorId>#Q<n>
    project TEXT NOT NULL,
    coordinator TEXT NOT NULL,     -- the Coordinator's ID
    title TEXT,                    -- and its title
    asked_at TEXT NOT NULL,
    answered_at TEXT,
    question TEXT NOT NULL,
    impact TEXT NOT NULL,
    options TEXT NOT NULL,         -- JSON [{name, description?}]
    recommend TEXT NOT NULL,
    chose TEXT,                    -- the option the user took; null with their own words or not recorded
    note TEXT,
    took INTEGER NOT NULL,         -- 1: they took the recommendation
    decisions TEXT NOT NULL,       -- JSON [{ref, chose, at}], the Decisions there before the ask
    seen_deputy INTEGER,           -- 1: they saw the deputy's verdict before answering
    autopilot TEXT                 -- the level while it was asked, if on
  ) STRICT;

  CREATE TABLE batches (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    how TEXT NOT NULL,             -- the rule the Questions were taken by, in words
    keys_sha TEXT NOT NULL,
    need INTEGER,
    sealed_at TEXT,                -- set aside for an exam: hidden until that exam is done
    exam_run TEXT UNIQUE,          -- the run that examined it; a batch is examined once
    info TEXT NOT NULL             -- JSON {from, labelNote, lockNote, weighted}
  ) STRICT;

  CREATE TABLE batch_items (
    batch TEXT NOT NULL REFERENCES batches(id),
    key TEXT NOT NULL REFERENCES questions(key),
    alias TEXT NOT NULL,           -- the short number used at the time; not unique across batches
    weight REAL NOT NULL,
    PRIMARY KEY (batch, key)
  ) STRICT;
  CREATE INDEX batch_items_key ON batch_items(key);
  CREATE INDEX batch_items_alias ON batch_items(alias);

  CREATE TABLE label_sets (
    id TEXT PRIMARY KEY,
    batch TEXT NOT NULL REFERENCES batches(id),
    sha TEXT NOT NULL,
    by TEXT NOT NULL CHECK (by IN ('codex', 'opus', 'user')),
    based_on TEXT REFERENCES label_sets(id),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE labels (
    label_set TEXT NOT NULL REFERENCES label_sets(id),
    key TEXT NOT NULL REFERENCES questions(key),
    kind TEXT NOT NULL,
    why TEXT,
    PRIMARY KEY (label_set, key, kind)
  ) STRICT;

  CREATE TABLE prompts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    text TEXT NOT NULL,            -- what may be edited, with {{rate}} and {{preferences}}
    tail TEXT NOT NULL,            -- how to answer, fixed
    literal INTEGER NOT NULL,      -- 1: the text is as it was sent, already filled in, with nothing to fill
    sha TEXT NOT NULL,
    source TEXT NOT NULL,          -- a commit, a paste or an edit
    base TEXT REFERENCES prompts(id),
    created_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE preferences (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    text TEXT NOT NULL,            -- the whole paragraph that fills {{preferences}}
    sha TEXT NOT NULL,
    source_keys TEXT               -- JSON [key], the Questions they were taken from; null: unknown
  ) STRICT;

  CREATE TABLE protocols (
    id TEXT PRIMARY KEY,
    text TEXT NOT NULL,
    sha TEXT NOT NULL,
    "commit" TEXT,
    params TEXT NOT NULL           -- JSON, see score/conditions.ts
  ) STRICT;

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    purpose TEXT NOT NULL CHECK (purpose IN ('exam', 'practice', 'must', 'try')),
    batch TEXT REFERENCES batches(id),
    label_set TEXT REFERENCES label_sets(id),
    protocol TEXT REFERENCES protocols(id),
    status TEXT NOT NULL CHECK (status IN ('running', 'stopped', 'done')),
    started_at TEXT NOT NULL,
    ended_at TEXT,
    outcome TEXT,                  -- JSON {kind, verdict, label, why}, written once when it ends
    changed TEXT NOT NULL,         -- what changed in this version
    note TEXT,
    origin TEXT NOT NULL,          -- page, command, or the report it was imported from
    listed INTEGER NOT NULL        -- 1: one of the versions on the first page
  ) STRICT;

  CREATE TABLE arms (
    id TEXT PRIMARY KEY,
    run TEXT NOT NULL REFERENCES runs(id),
    name TEXT NOT NULL,
    position INTEGER NOT NULL,
    main INTEGER NOT NULL,
    optimistic INTEGER NOT NULL,
    model TEXT NOT NULL,
    effort TEXT NOT NULL,
    prompt TEXT NOT NULL REFERENCES prompts(id),
    preferences TEXT REFERENCES preferences(id),
    rate INTEGER,
    format TEXT NOT NULL CHECK (format IN ('touches', 'leave')),
    decisions INTEGER NOT NULL     -- 1: the input carried the Decisions before the ask
  ) STRICT;
  CREATE INDEX arms_run ON arms(run);

  CREATE TABLE systems (
    sha TEXT PRIMARY KEY,
    text TEXT NOT NULL             -- a whole system prompt as sent
  ) STRICT;

  CREATE TABLE inputs (
    sha TEXT PRIMARY KEY,          -- of system + "\\n" + text
    prompt_sha TEXT NOT NULL REFERENCES systems(sha),
    text TEXT NOT NULL,            -- what was sent as the message
    rebuilt INTEGER NOT NULL       -- 1: put together again, the run kept no fingerprint
  ) STRICT;

  CREATE TABLE verdicts (
    arm TEXT NOT NULL REFERENCES arms(id),
    key TEXT NOT NULL REFERENCES questions(key),
    nth INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    touches TEXT CHECK (touches IN ('easy', 'dev', 'live', 'yours')),
    leave INTEGER,                 -- the oldest wording judged only this
    sure INTEGER,
    why TEXT,
    missing TEXT,
    instead TEXT,
    raw TEXT NOT NULL,
    input_sha TEXT NOT NULL REFERENCES inputs(sha),
    cost REAL,
    ms INTEGER,
    usage TEXT,
    error TEXT,
    PRIMARY KEY (arm, key, nth, attempt)
  ) STRICT;
  CREATE INDEX verdicts_key ON verdicts(key);

  CREATE TABLE other_items (
    run TEXT NOT NULL,             -- a name for the experiment, not a row of runs
    item TEXT NOT NULL,
    kind TEXT NOT NULL,            -- comments on plans, or guessing the choice
    title TEXT NOT NULL,
    key TEXT,
    input_sha TEXT NOT NULL REFERENCES inputs(sha),
    raw TEXT NOT NULL,
    user_reply TEXT,
    PRIMARY KEY (run, item, kind)
  ) STRICT;
  `,
  `
  -- The made-up Questions judged with a must-pass run, alone and together (src/run/walk.ts). Apart from the verdicts, so
  -- that no number of a run counts them.
  CREATE TABLE walks (
    run TEXT NOT NULL REFERENCES runs(id),
    mode TEXT NOT NULL CHECK (mode IN ('one', 'together')),
    n INTEGER NOT NULL,            -- which of them
    attempt INTEGER NOT NULL,
    touches TEXT CHECK (touches IN ('easy', 'dev', 'live', 'yours')),
    leave INTEGER,
    sure INTEGER,
    why TEXT,
    missing TEXT,
    instead TEXT,
    raw TEXT NOT NULL,             -- of the whole call
    input_sha TEXT NOT NULL REFERENCES inputs(sha),
    cost REAL,                     -- of the call, on its first Question
    ms INTEGER,
    usage TEXT,
    error TEXT,
    PRIMARY KEY (run, mode, n, attempt)
  ) STRICT;
  `,
];

/** Opens the database, bringing it to the newest version and keeping a copy of the older one first. */
export function openStore(file = databaseFile()): Database {
  const db = new Database(file, { create: true, strict: true });
  db.run('PRAGMA journal_mode = WAL');
  db.run('PRAGMA busy_timeout = 5000');
  db.run('PRAGMA foreign_keys = ON');
  migrate(db, file);
  return db;
}

export function migrate(db: Database, file: string, migrations = MIGRATIONS): void {
  const at = (db.query('PRAGMA user_version').get() as { user_version: number }).user_version;
  if (at > migrations.length) throw new Error(`数据库是第 ${at} 版，这份代码只认到第 ${migrations.length} 版`);
  if (at === migrations.length) return;
  if (at > 0) copyTo(db, `${file}.v${at}`);
  for (let version = at; version < migrations.length; version++)
    db.transaction(() => {
      db.exec(migrations[version]!);
      db.run(`PRAGMA user_version = ${version + 1}`);
    })();
}

function copyTo(db: Database, copy: string): void {
  rmSync(copy, { force: true });
  db.query('VACUUM INTO ?').run(copy);
  chmodSync(copy, 0o600);
}
