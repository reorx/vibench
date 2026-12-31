import type { CoordinatorArtifact, CoordinatorQuestion } from './api/types.ts';
import { fileKind } from './files.ts';
import { dayLabel } from './format.ts';
import { REPORT_KINDS, type ReportKind } from './report-kinds.ts';

// The Artifacts of a Coordinator as the page lists them
// (kb/plans/2026-12-16-artifact-versions-and-storage/artifact-versions.md). Every submission is a
// snapshot of its own, a version: A5-1, then A5-2 when the same path is submitted again, whichever
// Worker does. A file is one path: before versions each submission took a new number, and those are one
// file too. Order goes by `entry`, when each was submitted, never by number.

type FileFormat = 'page' | 'doc' | 'image' | 'diff' | 'text' | 'other';
export type ArtifactKind = ReportKind | FileFormat;

/** What each is called: beside its icon, in the head of its record. */
export const KIND_WORDS: Record<ArtifactKind, string> = {
  plan: REPORT_KINDS.plan.name,
  result: REPORT_KINDS.result.name,
  page: '网页',
  doc: '文档',
  image: '图片',
  diff: 'diff',
  text: '文本',
  other: '其他',
};

/** What an Artifact is, by its MIME: a page, a document (Markdown), an image, a diff, a text, or anything else. */
export function artifactKind(mime: string): FileFormat {
  const type = mime.split(';')[0]!.trim();
  if (type === 'text/markdown') return 'doc';
  if (type === 'text/x-diff') return 'diff';
  const kind = fileKind(mime);
  return kind === 'pdf' ? 'other' : kind;
}

/** What one is in a list: a plan or a result, else its format. */
export const listedKind = ({ mime, kind }: Pick<CoordinatorArtifact, 'mime' | 'kind'>): ArtifactKind =>
  kind ?? artifactKind(mime);

// A list is narrowed by two things (kb/plans/2026-12-29-artifact-seen/index.md): the type, what a file is to the user,
// and the format, what it is made of. A plan page and a result page are of one format, whichever type they are.

/** 类型. `none`: it says neither, such as a picture, a log, and what was submitted before files had a type. */
export type ArtifactType = ReportKind | 'none';
/** 格式. `items`: a plan page or a result page. */
export type ArtifactFormat = 'items' | FileFormat;

interface Choice {
  name: string;
  /** What it means: a type's on its hint, a format's beside its name. */
  means: string;
}

/** In the order they are listed. */
export const TYPES: Record<ArtifactType, Choice> = {
  plan: { name: REPORT_KINDS.plan.name, means: '还没做，要你点头的：方案页、设计稿、待发的稿' },
  result: { name: REPORT_KINDS.result.name, means: '做完或查到的：结果页、调查报告' },
  none: { name: '其他', means: '没写是方案还是结果的：截图、日志、以前交的文件' },
};
export const FORMATS: Record<ArtifactFormat, Choice> = {
  items: { name: '逐项页', means: '方案页、结果页' },
  page: { name: KIND_WORDS.page, means: 'HTML' },
  doc: { name: KIND_WORDS.doc, means: 'Markdown' },
  image: { name: KIND_WORDS.image, means: '' },
  diff: { name: KIND_WORDS.diff, means: '' },
  text: { name: KIND_WORDS.text, means: '' },
  other: { name: KIND_WORDS.other, means: 'zip、PDF 等' },
};

export const artifactType = ({ kind }: Pick<CoordinatorArtifact, 'kind'>): ArtifactType => kind ?? 'none';

export const artifactFormat = ({ mime, page }: Pick<CoordinatorArtifact, 'mime' | 'page'>): ArtifactFormat =>
  page ? 'items' : artifactKind(mime);

type ArtifactKey = Pick<CoordinatorArtifact, 'n' | 'version'>;

/** The ID of one version, `A5-2`: how it is written everywhere but the left column, where `A5` is the file. */
export const artifactId = ({ n, version }: ArtifactKey) => `A${n}-${version}`;

/** An Artifact's ID as written; `version` null when it names none. Null for anything else. */
export function parseArtifactId(id: string): { n: number; version: number | null } | null {
  const match = /^A([1-9]\d*)(?:-([1-9]\d*))?$/.exec(id);
  return match && { n: Number(match[1]), version: match[2] ? Number(match[2]) : null };
}

/** Every Artifact ID in a text, at the boundaries packages/coordinator/src/components/artifacts.ts reads them by. */
export function artifactIdsIn(text: string): string[] {
  return text.match(/(?<![\p{L}\p{N}_-])A[1-9]\d*(?:-[1-9]\d*)?(?![\p{L}\p{N}_-])/gu) ?? [];
}

/** What an ID in someone's words names: `A5` is the latest A5, in an old message too. */
export function namedArtifact(id: string, list: readonly CoordinatorArtifact[]): CoordinatorArtifact | undefined {
  const key = parseArtifactId(id);
  if (!key) return undefined;
  const same = list.filter(({ n }) => n === key.n);
  if (key.version !== null) return same.find(({ version }) => version === key.version);
  return same.reduce<CoordinatorArtifact | undefined>((a, b) => (a && a.version > b.version ? a : b), undefined);
}

/** An ID a record holds, written in full: a bare one is from before versions, when each had only its first. */
export function storedId(id: string): string {
  const key = parseArtifactId(id);
  return key ? artifactId({ n: key.n, version: key.version ?? 1 }) : id;
}

/** The Artifact a record holds the ID of. */
export function storedArtifact(id: string, list: readonly CoordinatorArtifact[]): CoordinatorArtifact | undefined {
  return namedArtifact(storedId(id), list);
}

const newestFirst = (a: CoordinatorArtifact, b: CoordinatorArtifact) => b.entry - a.entry;

/** Every version of this file, the latest first. */
export function versionsOf({ path }: CoordinatorArtifact, list: readonly CoordinatorArtifact[]): CoordinatorArtifact[] {
  return list.filter((each) => each.path === path).sort(newestFirst);
}

/** The latest version of this file, when it is another one; null when this is. */
export function newerThan(artifact: CoordinatorArtifact, list: readonly CoordinatorArtifact[]) {
  const [latest] = versionsOf(artifact, list);
  return latest && latest.entry > artifact.entry ? latest : null;
}

/** One row of the left column: a file, its versions with the latest first. */
export interface ArtifactFile {
  versions: CoordinatorArtifact[];
}

/** The files, the last submitted first. */
export function artifactFiles(list: readonly CoordinatorArtifact[]): ArtifactFile[] {
  const files = new Map<string, ArtifactFile>();
  for (const artifact of [...list].sort(newestFirst)) {
    const file = files.get(artifact.path);
    if (file) file.versions.push(artifact);
    else files.set(artifact.path, { versions: [artifact] });
  }
  return [...files.values()];
}

/** What the list is narrowed to; null for any. */
export interface ArtifactFilter {
  type: ArtifactType | null;
  format: ArtifactFormat | null;
}

/** The files whose latest version is of this type and this format, in the order they were in. */
export function filterFiles(files: readonly ArtifactFile[], { type, format }: ArtifactFilter): ArtifactFile[] {
  return files.filter(({ versions }) => {
    const latest = versions[0]!;
    return (type === null || artifactType(latest) === type) && (format === null || artifactFormat(latest) === format);
  });
}

/** The types and formats these files have, in their order; `count`: how many of a format are of the type chosen. */
export function filterChoices(files: readonly ArtifactFile[], type: ArtifactType | null) {
  const having = <T extends string>(all: Record<T, Choice>, of: (latest: CoordinatorArtifact) => T) => {
    const had = new Set(files.map(({ versions }) => of(versions[0]!)));
    return (Object.keys(all) as T[]).filter((each) => had.has(each));
  };
  return {
    types: having(TYPES, artifactType),
    formats: having(FORMATS, artifactFormat).map((format) => ({
      format,
      count: filterFiles(files, { type, format }).length,
    })),
  };
}

/** 「没有「类型：方案」又是「格式：文档」的文件。」 */
export function nothingWords({ type, format }: ArtifactFilter): string {
  const chosen = [type && `「类型：${TYPES[type].name}」`, format && `「格式：${FORMATS[format].name}」`];
  return `没有${chosen.filter(Boolean).join('又是')}的文件。`;
}

/** A Coordinator's contents are cleared together: until a new one is submitted, nothing of any file is left. */
export function allCleared(list: readonly CoordinatorArtifact[]): boolean {
  return list.length > 0 && list.every(({ clearedAt }) => clearedAt !== null);
}

export interface ArtifactGroup {
  /** The day or the latest submitting Worker; null when there is one group by time, which needs no heading. */
  label: string | null;
  rows: ArtifactFile[];
}

/** What waits for the user, what they shelved, the others. */
export type ArtifactRank = 0 | 1 | 2;

/**
 * What the left column draws. By time: the first `limit` rows (null for all), under their days when
 * they span more than one. By Worker: every row, under its latest Worker.
 * `rank`: the first two kinds come before the others. By time they stand over the days and none of them is held
 * back; by Worker they come first in their own group.
 * `rest`: how many files are not shown.
 */
export function artifactGroups(
  files: readonly ArtifactFile[],
  {
    by,
    now,
    limit,
    rank = () => 2,
  }: {
    by: 'time' | 'worker';
    now: Date;
    limit: number | null;
    rank?: (latest: CoordinatorArtifact) => ArtifactRank;
  },
): { groups: ArtifactGroup[]; rest: number } {
  const place = (row: ArtifactFile) => rank(row.versions[0]!);
  const rows = [...files].sort((a, b) => place(a) - place(b));
  if (by === 'worker') {
    // The groups keep the order of their last submission.
    const workers = [...new Set(files.map((row) => row.versions[0]!.worker))];
    const grouped = new Map(
      workers.map((worker) => [worker, rows.filter((row) => row.versions[0]!.worker === worker)]),
    );
    return { groups: Array.from(grouped, ([label, rows]) => ({ label, rows })), rest: 0 };
  }
  const first = rows.filter((row) => place(row) < 2).length;
  const shown = limit === null ? rows : rows.slice(0, Math.max(limit, first));
  const groups: ArtifactGroup[] = [];
  for (const row of shown.slice(first)) {
    const label = dayLabel(new Date(row.versions[0]!.createdAt), now);
    const last = groups.at(-1);
    if (last?.label === label) last.rows.push(row);
    else groups.push({ label, rows: [row] });
  }
  if (groups.length === 1) groups[0]!.label = null;
  if (first > 0) {
    const others = groups[0]?.label === null ? groups.shift()!.rows : [];
    groups.unshift({ label: null, rows: [...shown.slice(0, first), ...others] });
  }
  return { groups, rest: rows.length - shown.length };
}

/**
 * The files a group of Questions is asked with. One version of each, the latest, but for what the Questions
 * write out: those versions, all of them. Only names in the Questions themselves promote an image.
 */
export function questionFiles(questions: readonly CoordinatorQuestion[], list: readonly CoordinatorArtifact[]) {
  const words = questions.flatMap((q) => [q.question, q.impact, ...q.options.flatMap((o) => [o.name, o.description])]);
  const written = new Set(artifactIdsIn(words.join('\n')));
  // The Server already pinned a bare `A5` to the version it was asked with.
  const named = (a: CoordinatorArtifact) => written.has(artifactId(a)) || written.has(`A${a.n}`);
  const given = new Set(questions.flatMap((q) => q.materials).map((id) => storedArtifact(id, list)));
  const materials = [...given].filter((a) => a !== undefined);
  const files = materials.filter((a) => {
    const same = materials.filter(({ path }) => path === a.path);
    return same.some(named) ? named(a) : !newerThan(a, same);
  });
  const reads = (a: CoordinatorArtifact) =>
    a.page ? a.page.kind === 'plan' : ['page', 'doc'].includes(artifactKind(a.mime));
  const main = files.filter((a) => named(a) || reads(a));
  if (!main.length && files[0]) main.push(files[0]);
  const rest = files.filter((a) => !main.includes(a));
  const unit = rest.every((a) => artifactKind(a.mime) === 'image') ? '张图' : '个文件';
  return { main: main.map(artifactId), rest: rest.map(artifactId), label: '另有 ' + rest.length + ' ' + unit };
}
