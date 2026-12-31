import { uploads } from '../features/attachments/uploads.ts';
import type { DraftAttachment } from '../features/attachments/use-attachment-draft.ts';
import { type KeptAttachment, keptAttachments } from './attachments.ts';
import { keptTarget, replyHold, type ReplyTarget } from './coordinator-refs.ts';
import { isBlank } from './forms.ts';

// What the user is writing to a Coordinator's Router, one draft per Coordinator, held by whoever renders
// the work page so it outlives the input (an End takes it away, going home unmounts the page). Sent, the
// words leave the draft in the same step (`take`) for the list of what is on its way (coordinator-outbox.ts),
// which draws them in the conversation: they are never in both, where the next Enter would send them again.
// What is written then is a new draft, and can go at once. Words the user takes back from there, or a message
// they cancelled, come in front of what is there (`putBack`), to edit and send again. While an input method is
// picking characters in the input (`compose`) they wait until it is done: changing the text would break it off.
//
// The draft holds the files that go with the words too (coordinator-interactions.md「附件（9b）」),
// each uploaded as it is added (features/attachments). They go only when every one is uploaded, the
// words may then be blank. They leave and come back with the words.
//
// The message the words reply to is part of the draft as well (「回复一条消息」): it goes, comes back and is handed
// over with them. One picked since stands when words come back: they join it.

/** Words and the files that go with them. */
export interface DraftContent {
  text: string;
  /** The files to go with the words, in the order added. */
  attachments: readonly DraftAttachment[];
  /** The message the words reply to; absent for words that reply to none. */
  reply?: ReplyTarget;
}

export interface ComposerDraft extends DraftContent {
  /** Counts every change of the text, so the same text written again is a different edit. */
  edit: number;
  /** How many characters came back in front of the words so far: an input moves its caret by what is new of it. */
  front: number;
}

const NO_DRAFT: ComposerDraft = { text: '', attachments: [], edit: 0, front: 0 };

/** What a reload hands over of one draft: its text alone as before, or with the uploads done and what it replies to. */
type KeptDraft = string | { text: string; attachments: KeptAttachment[]; reply?: ReplyTarget };

export interface DraftStore {
  get(id: string): ComposerDraft;
  edit(id: string, text: string): void;
  /** Changes the draft's files from what they are when the change lands (an upload done). */
  attach(id: string, change: (current: DraftAttachment[]) => DraftAttachment[]): void;
  /** Has the draft reply to `target`, in place of the one before; null: to none. The words stay as they are. */
  reply(id: string, target: ReplyTarget | null): void;
  /** Puts words and files back in the draft, in front of what is there, on lines of their own. */
  putBack(id: string, content: DraftContent): void;
  /**
   * An input method began picking characters in the draft's input: until the function returned is
   * called, nothing is put back.
   */
  compose(id: string): () => void;
  /** Forgets every draft: another account or host. */
  clear(): void;
  /** What is written, by Coordinator; undefined when there is nothing. What waits to be put back is in it. */
  unsent(): Record<string, KeptDraft> | undefined;
  /**
   * Takes the draft's words and files out to be sent; null when there is nothing to send or something holds
   * them: a file is not uploaded (sendHold), or a reply starts with an @name (replyHold).
   */
  take(id: string): DraftContent | null;
  subscribe(listener: () => void): () => void;
  /** Changes only when a draft does: for useSyncExternalStore. */
  snapshot(): Readonly<Record<string, ComposerDraft>>;
}

/** Why the draft cannot go yet though it has files, as the input says it; undefined when nothing holds it. */
export function sendHold(draft: Pick<ComposerDraft, 'attachments'>): string | undefined {
  return attachmentHold(draft.attachments, '发');
}

export function attachmentHold(items: readonly DraftAttachment[], action: '发' | '保存') {
  const failed = items.find((item) => item.status === 'failed');
  if (failed) return `有附件上传失败：${failed.error ? failed.error + '。' : ''}重试或删掉之后才能${action}`;
  if (items.some((item) => item.held === 'connection')) return `连接断了，连上后自动重传；传完才能${action}`;
  if (items.some((item) => item.status === 'uploading'))
    return action === '发' ? '附件上传中，传完才能发' : '附件上传中';
  return undefined;
}

/** Whether the draft has anything to send: words, or files. */
export function hasContent(draft: ComposerDraft): boolean {
  return !isBlank(draft.text) || draft.attachments.length > 0;
}

/** `first` in front of `then`, on lines of their own; they reply to what was picked last. */
function joined(first: DraftContent, then: DraftContent): DraftContent {
  return {
    text: first.text !== '' && then.text !== '' ? `${first.text}\n${then.text}` : first.text + then.text,
    attachments: [...first.attachments, ...then.attachments],
    reply: then.reply ?? first.reply,
  };
}

/** Whether something holds the draft back: its files, or whom it is written to. */
function heldBack(draft: ComposerDraft): boolean {
  return sendHold(draft) !== undefined || replyHold(draft) !== undefined;
}

/** Whether Enter or the button sends the draft now. */
export function canSend(draft: ComposerDraft): boolean {
  return hasContent(draft) && !heldBack(draft);
}

/**
 * The desktop input's 发送 button (KI-162): there while the draft has files, which Enter alone did not
 * tell how to send; words alone go with Enter as before. Held back as Enter is. The phone's input
 * always has its own.
 */
export function sendButton(draft: ComposerDraft): { disabled: boolean } | undefined {
  if (draft.attachments.length === 0) return undefined;
  return { disabled: !canSend(draft) };
}

/**
 * The key of the draft of words to a Worker in its session: one per Coordinator and Worker (web.md P5),
 * in the same store as the Router's, whose keys are the Coordinators' ids. A NUL cannot be in either.
 */
export function workerDraftKey(id: string, name: string): string {
  return `${id}\u0000${name}`;
}

/** The key the Coordinators' drafts are handed over a reload under (connection/reload-drafts.ts). */
const COORDINATOR_DRAFTS = 'coordinators';

interface Handover {
  keep(key: string, current: () => unknown, lifetime: 'app'): () => void;
  take<T>(key: string, recognise: (kept: unknown) => T | undefined): T | undefined;
}

/**
 * The app's draft store: every Coordinator's draft is written down just before a reload or navigation,
 * whichever page is open, and put back after it, with the files uploaded by then.
 */
export function createKeptDraftStore(handover: Handover): DraftStore {
  const store = createDraftStore();
  const kept = handover.take(COORDINATOR_DRAFTS, (value) =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined,
  );
  for (const [id, value] of Object.entries(kept ?? {})) {
    if (typeof value === 'string') {
      store.edit(id, value);
      continue;
    }
    if (typeof value !== 'object' || value === null) continue;
    const { text, attachments, reply } = value as Record<string, unknown>;
    if (typeof text !== 'string') continue;
    store.edit(id, text);
    const files = keptAttachments(attachments) ?? [];
    if (files.length > 0) store.attach(id, () => files.map(fromKept));
    const target = keptTarget(reply);
    if (target) store.reply(id, target);
  }
  handover.keep(COORDINATOR_DRAFTS, () => store.unsent(), 'app');
  return store;
}

/** An upload a reload handed over, as it was done. */
export function fromKept(kept: KeptAttachment): DraftAttachment {
  return { key: kept.id, name: kept.name, mime: kept.mime, size: kept.size, status: 'done', upload: kept };
}

/** The uploads done of a draft, as a reload keeps them. */
export function keptOf(attachments: readonly DraftAttachment[]): KeptAttachment[] {
  return attachments.flatMap((item) => {
    if (item.status !== 'done' || !item.upload) return [];
    const { id, name, mime, size, width, height } = item.upload;
    return [{ id, name, mime, size, width, height }];
  });
}

/** Lets go of the page's copies of files that leave the draft. */
export function release(attachments: readonly DraftAttachment[]) {
  for (const item of attachments) {
    uploads.cancel(item.key);
    if (item.url) URL.revokeObjectURL(item.url);
  }
}

export function createDraftStore(): DraftStore {
  let drafts: Readonly<Record<string, ComposerDraft>> = {};
  /** The inputs an input method is at work in, by draft, and what waits to be put back once each is done. */
  const composing = new Map<string, Set<object>>();
  const waiting = new Map<string, DraftContent>();
  const listeners = new Set<() => void>();
  const get = (id: string) => drafts[id] ?? NO_DRAFT;
  const set = (id: string, draft: ComposerDraft) => {
    drafts = { ...drafts, [id]: draft };
    for (const listener of listeners) listener();
  };
  const back = (id: string, content: DraftContent) => {
    const draft = get(id);
    const next = joined(content, draft);
    const front = draft.front + next.text.length - draft.text.length;
    set(id, { ...draft, ...next, edit: draft.edit + 1, front });
  };
  return {
    get,
    clear: () => {
      for (const { attachments } of [...Object.values(drafts), ...waiting.values()]) release(attachments);
      waiting.clear();
      drafts = {};
      for (const listener of listeners) listener();
    },
    unsent: () => {
      const written = [...new Set([...Object.keys(drafts), ...waiting.keys()])].flatMap((id): [string, KeptDraft][] => {
        const held = waiting.get(id);
        const { text, attachments, reply } = held ? joined(held, get(id)) : get(id);
        const files = keptOf(attachments);
        if (files.length > 0 || reply) return [[id, { text, attachments: files, ...(reply && { reply }) }]];
        return text !== '' ? [[id, text]] : [];
      });
      return written.length > 0 ? Object.fromEntries(written) : undefined;
    },
    edit: (id, text) => {
      const draft = get(id);
      set(id, { ...draft, text, edit: draft.edit + 1 });
    },
    attach: (id, change) => {
      const draft = get(id);
      const next = change([...draft.attachments]);
      const same =
        next.length === draft.attachments.length && next.every((item, index) => item === draft.attachments[index]);
      if (!same) set(id, { ...draft, attachments: next });
    },
    reply: (id, target) => {
      const draft = get(id);
      if (draft.reply?.seq !== target?.seq) set(id, { ...draft, reply: target ?? undefined });
    },
    putBack: (id, content) => {
      const held = waiting.get(id);
      if (composing.has(id)) waiting.set(id, held ? joined(content, held) : content);
      else back(id, content);
    },
    compose: (id) => {
      const inputs = composing.get(id) ?? new Set();
      const input = {};
      composing.set(id, inputs.add(input));
      return () => {
        if (!inputs.delete(input) || inputs.size > 0) return;
        composing.delete(id);
        const held = waiting.get(id);
        waiting.delete(id);
        if (held) back(id, held);
      };
    },
    take: (id) => {
      const draft = get(id);
      if (!canSend(draft)) return null;
      const { text, attachments, reply } = draft;
      set(id, { ...draft, text: '', attachments: [], reply: undefined, edit: draft.edit + 1 });
      return { text, attachments, ...(reply && { reply }) };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => drafts,
  };
}
