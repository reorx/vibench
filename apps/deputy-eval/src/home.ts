// Where the data lives. Never in the repository, never in ~/.vibench (the installed Vibench's own).
import { chmodSync, closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

export function evalHome(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const dir = resolve(env.DEPUTY_EVAL_HOME || join(homedir(), '.vibench.deputy-eval'));
  const live = join(homedir(), '.vibench');
  if (dir === live || dir.startsWith(live + sep)) throw new Error('数据目录不能在 ~/.vibench 里');
  return dir;
}

/** The database file, with the folder at 0700 and the file at 0600; SQLite gives its side files the file's mode. */
export function databaseFile(home = evalHome()): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  const file = join(home, 'eval.sqlite');
  closeSync(openSync(file, 'a', 0o600));
  chmodSync(file, 0o600);
  return file;
}
