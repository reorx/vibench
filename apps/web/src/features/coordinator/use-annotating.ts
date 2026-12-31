import { useMemo, useState, useSyncExternalStore } from 'react';
import { useSentAnnotations } from '@/app/coordinator-queries.ts';
import { annotationDrafts, draftPictures } from '@/app/runtime.ts';
import type { DraftPicture } from '@/lib/comment-pictures.ts';
import {
  type AnnotationDraft,
  type CommentBody,
  commentCount,
  type DraftMark,
  type Placed,
  type SentGroup,
  sentGroups,
} from '@/lib/coordinator-annotations.ts';
import type { PageItem } from '@/lib/acceptance-page.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { localId } from '@/lib/local-id.ts';

/** What the viewer was opened for: the comments on a version; with `entry`, those a message sent. */
export interface AnnotationFocus {
  entry?: number;
}

/** The text of the file shown, once it is drawn: its passages can be gone to. */
export interface AnnotatedPassages {
  /** Which file of the version, as `Annotating.file`. */
  file: string | undefined;
  /** Those the text does not say. */
  unplaced: ReadonlySet<string>;
  jump: (id: string) => void;
}

/** The comments on the version shown in the viewer, and what can be written. Sending them: use-reviewing.ts. */
export interface Annotating {
  /** `A3-2`. */
  artifact: string;
  /** The file shown of those that came along with it, by its path there; undefined: the main one. */
  file: string | undefined;
  /** Passages of the file shown can be annotated: it is Markdown. Any other takes words on the whole version. */
  passages: boolean;
  /** Those of an acceptance page, each of which takes comments; null: another file. */
  items: readonly PageItem[] | null;
  draft: AnnotationDraft;
  /** False when the browser refused to keep the drafts, or a picture: they are gone with the page. */
  kept: boolean;
  sent: readonly SentGroup[];
  /** Why what was sent could not be read. */
  sentError: string | null;
  onReadSent: () => void;
  /** Nothing can be written or sent once the Coordinator ended. */
  ended: boolean;
  /**
   * Whether the list stands beside the text (the desktop): by itself for a version with comments, sent or not, and
   * away for one with none. What the user pressed holds for that version until the viewer closes.
   */
  panel: boolean;
  setPanel: (open: boolean) => void;
  focus: AnnotationFocus | undefined;
  add: (passage: Placed, body: CommentBody) => void;
  addItem: (item: string, body: CommentBody) => void;
  addMark: (mark: DraftMark) => void;
  changeMark: (mark: DraftMark) => void;
  /** The picture of a mark is taken, or could not be; the mark may be gone meanwhile. */
  took: (mark: string, taken: { shot: DraftPicture | null; partial: boolean }) => void;
  /** Of a passage's, an item's or a mark's. */
  edit: (id: string, body: CommentBody) => void;
  remove: (id: string) => void;
  /** The words on the whole file, and the pictures that go with them. */
  write: (words: string) => void;
  writePictures: (change: (pictures: readonly DraftPicture[]) => readonly DraftPicture[]) => void;
  /** Closes the viewer and goes to a message of the Thread; absent where no Thread is behind it. */
  onThread?: (entry: number) => void;
}

/** `artifact`: the version shown, undefined when nothing can be said of it (a user's file, content cleared). */
export function useAnnotating({
  id,
  artifact,
  file,
  passages,
  items,
  ended,
  focus,
  onThread,
}: {
  id: string;
  artifact: string | undefined;
  file: string | undefined;
  passages: boolean;
  items: readonly PageItem[] | null;
  ended: boolean;
  focus: AnnotationFocus | undefined;
  onThread?: (entry: number) => void;
}): Annotating | undefined {
  const drafts = annotationDrafts;
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(id, artifact ?? ''));
  const draftsKept = useSyncExternalStore(drafts.subscribe, drafts.kept);
  const picturesKept = useSyncExternalStore(draftPictures.subscribe, draftPictures.kept);
  const read = useSentAnnotations(id, artifact);
  const sent = useMemo(() => sentGroups(read.data?.annotations ?? []), [read.data]);
  const [panels, setPanels] = useState<Readonly<Record<string, boolean>>>({});
  if (artifact === undefined) return undefined;
  const setPanel = (open: boolean) => setPanels((held) => ({ ...held, [artifact]: open }));
  const panel = panels[artifact] ?? (commentCount(draft) > 0 || sent.length > 0);
  // Once there it stays: with its last comment taken off it does not go from under the pointer.
  if (panel && panels[artifact] === undefined) setPanel(true);
  return {
    artifact,
    file,
    passages,
    items,
    draft,
    kept: draftsKept && picturesKept,
    sent,
    sentError: read.error && !read.data ? errorWords(read.error) : null,
    onReadSent: () => void read.refetch(),
    ended,
    panel,
    setPanel,
    focus,
    add: ({ quote, start, end }, body) => {
      drafts.add(id, artifact, { id: localId(), quote, start, end, ...body, ...(file && { file }) });
    },
    addItem: (item, body) => drafts.addItem(id, artifact, { id: localId(), item, ...body }),
    addMark: (mark) => drafts.addMark(id, artifact, mark),
    changeMark: (mark) => drafts.changeMark(id, artifact, mark),
    took: (mark, { shot, partial }) => {
      const held = drafts.get(id, artifact).marks.find((each) => each.id === mark);
      if (held) {
        const { partial: _, ...rest } = held;
        drafts.changeMark(id, artifact, { ...rest, shot, ...(partial && { partial }) });
      } else if (shot) void draftPictures.drop([shot.id]);
    },
    edit: (annotation, { text, pictures }) => drafts.edit(id, artifact, annotation, text, pictures),
    remove: (annotation) => drafts.remove(id, artifact, annotation),
    write: (words) => drafts.write(id, artifact, words),
    writePictures: (change) => drafts.writePictures(id, artifact, change),
    onThread,
  };
}
