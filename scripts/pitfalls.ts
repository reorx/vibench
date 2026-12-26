// `pnpm pitfalls <files or directories>`: what went wrong in them before, to read before changing them. Two sources:
// the notes in kb/notes/ whose frontmatter has `paths` (postmortems first of all), and the reliability checklist.
// The same lookup, by what is not committed yet, ends every package test (test-lock.ts) and `pnpm test --changed`.
// When to write a postmortem and how: kb/docs/reliability-checklist.md「短复盘」.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { within } from './public-snapshot/rules.ts';
import {
  type ChangeSet,
  isDocument,
  isSource,
  type Match,
  matchChecklist,
  parseAddedLines,
} from './reliability-checklist.ts';

const NOTES = 'kb/notes';
const CHECKLIST = 'kb/docs/reliability-checklist.md';
/** Postmortems shown at once; of the others only the names. */
const SHOWN = 3;
/** Files named in the hint's command. With more it goes without: it then looks up the same changes itself. */
const NAMED = 5;

export interface PitfallNote {
  file: string;
  title: string;
  created: string;
  /** One line for who is about to change the files. */
  lesson: string;
  /** From the root. With a final slash a directory with all that is in it, without one a file. */
  paths: string[];
}
export interface NoteMatch {
  note: PitfallNote;
  path: string;
}

export function git(root: string, args: string[]): string {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}：${r.stderr.trim() || `退出码 ${r.status}`}`);
  return r.stdout;
}

/** What changed from `base` to the working tree, uncommitted and untracked files included. */
export function changeSince(root: string, base: string): Required<ChangeSet> {
  const paths = git(root, ['diff', '--name-only', '--no-renames', '-z', base, '--']).split('\0').filter(Boolean);
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']).split('\0').filter(Boolean);
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=0', base, '--'];
  const addedLines = parseAddedLines(git(root, ['-c', 'core.quotePath=false', ...diff]));
  for (const path of untracked.filter(isSource)) addedLines[path] = linesOf(root, path);
  return { paths: [...paths, ...untracked], addedLines, untracked };
}

const linesOf = (root: string, path: string) => readFileSync(join(root, path), 'utf8').split('\n');

// ---- notes ----

/** A YAML scalar on one line. Only quotes around the whole value are syntax, all else is text. */
function scalar(raw: string): string {
  const text = raw.trim();
  const double = /^"((?:[^"\\]|\\.)*)"$/.exec(text)?.[1];
  if (double !== undefined) return double.replace(/\\(["\\])/g, '$1');
  return /^'((?:[^']|'')*)'$/.exec(text)?.[1]?.replaceAll("''", "'") ?? text;
}

/** A note's `paths` and `lesson`; null without `paths`. Reads the forms people write, not YAML. */
export function readNote(file: string, text: string): PitfallNote | null {
  const [, front, body] = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text) ?? [];
  if (front === undefined || body === undefined) return null;
  const value = (key: string) => scalar(new RegExp(`^${key}:(.*)$`, 'm').exec(front)?.[1] ?? '');
  const inline = /^\[(.*)\]$/.exec(value('paths'))?.[1];
  const items = /^paths:[ \t]*\n((?:[ \t]*- .*(?:\n|$))+)/m.exec(front)?.[1];
  const listed = inline?.split(',') ?? items?.split('\n').map((line) => line.replace(/^[ \t]*- /, '')) ?? [];
  const places = listed.map(scalar).filter(Boolean);
  if (!places.length) return null;
  const title = /^# (.+)$/m.exec(body)?.[1] ?? file;
  return { file, title, created: value('created'), lesson: value('lesson'), paths: places };
}

/** The notes with `paths` at the top of kb/notes/; none without the folder, as in the public repository. */
export function pitfallNotes(root: string): PitfallNote[] {
  if (!existsSync(join(root, NOTES))) return [];
  return readdirSync(join(root, NOTES))
    .filter((name) => name.endsWith('.md'))
    .sort()
    .flatMap((name) => readNote(`${NOTES}/${name}`, readFileSync(join(root, NOTES, name), 'utf8')) ?? []);
}

/** How closely a note's path names what it covers; a file most of all. */
const depth = (place: string) => (place.endsWith('/') ? place.split('/').length : Number.MAX_VALUE);

/** The notes for these files: for a file itself before a directory, a deep directory before a shallow one, then the newest. */
export function matchNotes(notes: PitfallNote[], paths: string[]): NoteMatch[] {
  return notes
    .flatMap((note) => {
      const places = note.paths.toSorted((a, b) => depth(b) - depth(a));
      const place = places.find((p) => paths.some((path) => within([p], path)));
      return place ? [{ note, place, path: paths.find((path) => within([place], path))! }] : [];
    })
    .sort((a, b) => depth(b.place) - depth(a.place) || b.note.created.localeCompare(a.note.created))
    .map(({ note, path }) => ({ note, path }));
}

/** The paths in the notes that no file has: it was moved or deleted, or the path is written in a way that never matches. */
export function missingPaths(root: string, notes: PitfallNote[]): NoteMatch[] {
  if (!notes.length) return [];
  const listed = git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']).split('\0');
  const there = (place: string) => listed.some((file) => within([place], file) && existsSync(join(root, file)));
  return notes.flatMap((note) => note.paths.filter((path) => !there(path)).map((path) => ({ note, path })));
}

// ---- output ----

/** The text of「核对」for each item of the checklist, by its number. */
export function checksOf(doc: string): Record<string, string> {
  const checks: Record<string, string> = {};
  for (const item of doc.split(/^### /m)) {
    const id = /^R\d+/.exec(item)?.[0];
    const text = /^- \*\*核对\*\*：([\s\S]*?)\n- \*\*来历\*\*/m.exec(item)?.[1];
    if (id && text) checks[id] = text.replace(/^ {2}/gm, '').trim();
  }
  return checks;
}

const others = (found: NoteMatch[]) =>
  found.length > SHOWN
    ? [
        `另有 ${found.length - SHOWN} 篇：${found
          .slice(SHOWN)
          .map((m) => m.note.file)
          .join('、')}`,
      ]
    : [];

/** One line for each note, for the ends of the test commands. */
export const noteLines = (found: NoteMatch[]): string[] => [
  ...found.slice(0, SHOWN).map(({ note }) => `  复盘 · ${note.title} — ${note.file}`),
  ...others(found).map((line) => `  ${line}`),
];

const indented = (text: string) => text.replace(/^(?=.)/gm, '  ');

function describe(root: string, title: string, found: NoteMatch[], hits: Match[]): string {
  if (!found.length && !hits.length) return '没有相关的老坑';
  const checks = checksOf(readFileSync(join(root, CHECKLIST), 'utf8'));
  const shown = found.slice(0, SHOWN);
  return [
    `${title}，看这 ${shown.length + hits.length} 条：`,
    ...shown.map(
      ({ note, path }) =>
        `复盘 · ${note.title}\n${indented([note.lesson, `因为 ${path}。全文 ${note.file}`].filter(Boolean).join('\n'))}`,
    ),
    ...others(found),
    ...hits.map(({ id, title, path }) => `${id} · ${title}\n${indented(`${checks[id]}\n因为 ${path}`)}`),
  ].join('\n\n');
}

/** What is not committed yet, by the added lines. Without `untracked`: halfway, a new file is never in a commit. */
function uncommitted(root: string) {
  const { paths, addedLines } = changeSince(root, 'HEAD');
  return { found: matchNotes(pitfallNotes(root), paths), hits: matchChecklist({ paths, addedLines }) };
}

const quoted = (path: string) => (/^[\w./@+-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);

/** The lines after a package's tests; empty when nothing is hit. */
export function pitfallHint(root: string): string {
  const { found, hits } = uncommitted(root);
  if (!found.length && !hits.length) return '';
  const files = [...new Set([...found.slice(0, SHOWN), ...hits].map((m) => m.path))];
  return [
    '老坑（按还没提交的改动）：',
    ...noteLines(found),
    ...hits.map((m) => `  ${m.id} · ${m.title} — ${m.path}`),
    ['要核对什么：pnpm -w pitfalls', ...(files.length > NAMED ? [] : files.map(quoted))].join(' '),
  ].join('\n');
}

// ---- pnpm pitfalls ----

/** How many of the path's leading parts are there from `base`. */
function known(base: string, path: string): number {
  const parts = path.split('/');
  const gone = parts.findIndex((_, i) => !existsSync(join(base, ...parts.slice(0, i + 1))));
  return gone < 0 ? parts.length : gone;
}

/** The files a path stands for, from the root, whether it is given from there or from where the command was started. */
function filesOf(root: string, from: string, arg: string): { name: string; files: string[]; problem?: string } {
  const full = isAbsolute(arg) ? arg : join(known(from, arg) < known(root, arg) ? root : from, arg);
  const name = relative(root, full) || '.';
  if (name === '..' || name.startsWith('../'))
    return { name: arg, files: [], problem: `${arg} 不在这个仓库里，没有查` };
  const stat = statSync(full, { throwIfNoEntry: false });
  if (stat?.isFile()) return { name, files: [name] };
  const place = name === '.' || !(stat || arg.endsWith('/')) ? name : `${name}/`;
  if (!stat)
    return {
      name: place,
      files: [place],
      problem: `还没有 ${place} 这个${arg.endsWith('/') ? '目录' : '文件'}，只按路径查`,
    };
  const list = ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', name];
  const files = git(root, list).split('\0').filter(Boolean);
  return { name: place, files: files.length ? files : [place] };
}

const USAGE = `用法：pnpm pitfalls <要改的文件或目录>…，列出它们以前出过的问题和要核对什么。
不写文件时，按还没提交的改动查。在包目录里用 pnpm -w pitfalls。`;

export function main(args: string[], { root, from }: { root: string; from: string }): number {
  const asked = args.filter((arg) => arg !== '--');
  if (asked.some((arg) => arg.startsWith('-'))) {
    console.log(USAGE);
    return 2;
  }
  if (!asked.length) {
    const { found, hits } = uncommitted(root);
    console.log(describe(root, '按还没提交的改动', found, hits));
    return 0;
  }
  const places = asked.map((arg) => filesOf(root, from, arg));
  for (const { problem } of places) if (problem) console.log(problem);
  const paths = [...new Set(places.flatMap((place) => place.files))];
  // There is no diff yet: all that is in a file now counts as added.
  const readable = paths.filter((p) => !isDocument(p) && statSync(join(root, p), { throwIfNoEntry: false })?.isFile());
  const addedLines = Object.fromEntries(readable.map((path) => [path, linesOf(root, path)]));
  const names = places.map((place) => place.name);
  const title = `改 ${names.length > 3 ? `${names[0]} 等 ${names.length} 处` : names.join('、')} 之前`;
  const hits = matchChecklist({ paths, addedLines }, { before: true });
  console.log(describe(root, title, matchNotes(pitfallNotes(root), paths), hits));
  return 0;
}

if (import.meta.main)
  process.exitCode = main(process.argv.slice(2), {
    root: dirname(import.meta.dirname),
    from: process.env.INIT_CWD ?? process.cwd(),
  });
