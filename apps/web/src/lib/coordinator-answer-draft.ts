import type { CoordinatorQuestion } from './api/types.ts';
import type { AnswerChoice, PanelDraft } from './coordinator-answers.ts';
import type { DraftStorage } from './question-draft.ts';
import { DIFFERS, type FeedbackDraft, type Writing } from './question-feedback.ts';

// The answer panel's drafts, one per (Coordinator, group), and the submission each may be waiting on.
// Drafts are kept in the tab's storage, so closing the panel, switching groups and reloading keep
// them; what is on its way and why it failed is memory only. All of it is held here rather than in a
// component: the panel can be closed, or move between columns, while a submission is out. Logging out
// or forgetting the host clears everything, and a receipt that comes back afterwards touches nothing.

const PREFIX = 'vibench:coordinator-answers:';
const keyOf = (id: string, group: number) => `${PREFIX}${id}:${group}`;

/** The part of the browser's Storage used here: the keys are walked to clear them all. */
export type AnswerStorage = DraftStorage & Pick<Storage, 'length' | 'key'>;

export interface CancelDraft {
  numbers: number[];
  reason: string;
  single: boolean;
  checking?: boolean;
  retryRead?: boolean;
  conflict?: boolean;
}

export interface AnswerFailure {
  group: number;
  text: string;
}

/**
 * `source` is the edge to the browser: a storage that is not there, refuses (a private window, no room
 * left) or holds something unusable never stops the panel from being filled in. What it would not
 * take is then held in memory, and is gone with the tab.
 */
export function createAnswerStore(source: () => AnswerStorage | undefined) {
  /** Drafts the storage would not take. */
  const unkept = new Map<string, string>();
  const sending = new Set<string>();
  const cancellations = new Map<string, CancelDraft>();
  const failed = new Map<string, string>();
  const listeners = new Set<() => void>();
  let version = 0;
  /** How many times everything was cleared: which of them a receipt belongs to. */
  let clears = 0;

  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };

  const read = (key: string): string | null => {
    const memory = unkept.get(key);
    if (memory !== undefined) return memory;
    try {
      return source()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };

  const keep = (key: string, text: string) => {
    try {
      const storage = source();
      if (!storage) throw new Error('no storage');
      storage.setItem(key, text);
      unkept.delete(key);
    } catch {
      unkept.set(key, text);
    }
  };

  const drop = (key: string) => {
    unkept.delete(key);
    try {
      source()?.removeItem(key);
    } catch {
      // Nothing to do about it.
    }
  };

  /** A partial cancellation returns to review. A deputy correction leaves the cancellation draft alone. */
  const keepOthers = (key: string, sent: readonly number[], lastOpen?: boolean) => {
    const rest = Object.fromEntries(
      Object.entries(parsed(key)).filter(
        ([name]) => name !== 'current' && !(lastOpen && name === 'note') && !sent.includes(Number(name)),
      ),
    );
    if (lastOpen !== undefined) cancellations.delete(key);
    if (lastOpen === false) rest.current = null;
    if (Object.keys(rest).length > 0) keep(key, JSON.stringify(rest));
    else drop(key);
  };

  /** What is kept under a key, each item that is one: it may be from another version of the web. */
  const parsed = (key: string): PanelDraft => {
    const text = read(key);
    if (text === null) return {};
    try {
      const kept: unknown = JSON.parse(text);
      if (!isRecord(kept)) return {};
      const choices = Object.fromEntries(
        Object.entries(kept).flatMap(([n, item]) => (/^\d+$/.test(n) && isChoice(item) ? [[n, checked(item)]] : [])),
      ) as Record<number, AnswerChoice>;
      return {
        ...choices,
        ...(typeof kept.note === 'string' && { note: kept.note }),
        ...((kept.current === null || (typeof kept.current === 'number' && Number.isSafeInteger(kept.current))) && {
          current: kept.current,
        }),
      };
    } catch {
      return {};
    }
  };

  return {
    cancel: (id: string, group: number) => cancellations.get(keyOf(id, group)),
    setCancel(id: string, group: number, value?: CancelDraft) {
      const key = keyOf(id, group);
      if (value) cancellations.set(key, value);
      else cancellations.delete(key);
      failed.delete(key);
      changed();
    },
    /** The draft of a group, as far as it still fits its Questions: an item that does not is dropped. */
    draft(id: string, group: number, questions: readonly CoordinatorQuestion[]): PanelDraft {
      const kept = parsed(keyOf(id, group));
      const { current, note, ...choices } = kept;
      const valid = Object.fromEntries(
        questions.flatMap(({ n, options }) => {
          const item = choices[n];
          if (!item) return [];
          const unknown = item.option !== undefined && !options.some((option) => option.name === item.option);
          return unknown ? [] : [[n, item] as const];
        }),
      );
      return {
        ...valid,
        ...(note !== undefined && { note }),
        ...(current !== undefined && { current }),
      };
    },

    change(id: string, group: number, change: (draft: PanelDraft) => PanelDraft): void {
      const key = keyOf(id, group);
      keep(key, JSON.stringify(change(parsed(key))));
      changed();
    },

    /** The group closed: its draft says nothing any more. */
    clear(id: string, group: number): void {
      const key = keyOf(id, group);
      if (!cancellations.delete(key) && read(key) === null) return;
      drop(key);
      changed();
    },

    sending: (id: string, group: number) => sending.has(keyOf(id, group)),

    failure: (id: string, group: number) => failed.get(keyOf(id, group)) ?? null,

    /** Every group of this Coordinator whose last submission failed. */
    failures(id: string): AnswerFailure[] {
      const mine = `${PREFIX}${id}:`;
      return [...failed]
        .filter(([key]) => key.startsWith(mine))
        .map(([key, text]) => ({ group: Number(key.slice(mine.length)), text }));
    },

    /** The page moved on to another command: the earlier reasons are no longer shown. */
    dismiss(id: string): void {
      let any = false;
      for (const key of failed.keys()) if (key.startsWith(`${PREFIX}${id}:`)) any = failed.delete(key) || any;
      if (any) changed();
    },

    /**
     * Sends a group's submission once: false at once while one is on its way. True when it went
     * through, and the draft is cleared; false when it failed, with the draft kept and the reason held
     * for this group. A submission is never sent again by itself. `only`: it was about these Questions, and
     * what is written for the others of the group stays.
     */
    async submit(
      id: string,
      group: number,
      send: () => Promise<unknown>,
      words: (error: unknown) => string,
      only?: readonly number[],
      lastOpen?: boolean,
    ): Promise<boolean> {
      const key = keyOf(id, group);
      if (sending.has(key)) return false;
      const sentAfter = clears;
      sending.add(key);
      failed.delete(key);
      changed();
      let failure: { error: unknown } | undefined;
      await send().catch((error: unknown) => {
        failure = { error };
      });
      // Another account or host by now: the receipt is about a draft that is gone.
      if (clears !== sentAfter) return false;
      sending.delete(key);
      if (failure) failed.set(key, words(failure.error));
      else if (only) keepOthers(key, only, lastOpen);
      else drop(key);
      changed();
      return !failure;
    },

    /** Logging out, or the hosted page forgetting its host. */
    clearAll(): void {
      clears += 1;
      unkept.clear();
      sending.clear();
      cancellations.clear();
      failed.clear();
      try {
        const storage = source();
        const keys = Array.from({ length: storage?.length ?? 0 }, (_, index) => storage!.key(index));
        for (const key of keys) if (key?.startsWith(PREFIX)) storage!.removeItem(key);
      } catch {
        // Nothing to do about it.
      }
      changed();
    },

    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** Changes whenever anything here does: for useSyncExternalStore. */
    version: () => version,
  };
}

function isChoice(value: unknown): value is AnswerChoice {
  if (!isRecord(value) || typeof value.text !== 'string' || typeof value.skipped !== 'boolean') return false;
  return value.option === undefined || typeof value.option === 'string';
}

/** The answer stays whatever became of what was said with it. */
function checked({ feedback, ...choice }: AnswerChoice): AnswerChoice {
  return isRecord(feedback) ? { ...choice, feedback: feedbackKept(feedback) } : choice;
}

function feedbackKept({ needless, differs, why, writing }: Record<string, unknown>): FeedbackDraft {
  const known = differs === null || DIFFERS.some(([key]) => key === differs);
  const held = isRecord(writing) ? writing : {};
  return {
    ...(typeof needless === 'boolean' && { needless }),
    ...(known && { differs: differs as FeedbackDraft['differs'] }),
    ...(typeof why === 'string' && { why }),
    ...((isWriting(held.why) || isWriting(held.preference)) && {
      writing: {
        ...(isWriting(held.why) && { why: held.why }),
        ...(isWriting(held.preference) && { preference: held.preference }),
      },
    }),
  };
}

const isWriting = (value: unknown): value is Writing =>
  isRecord(value) && typeof value.text === 'string' && ['one', 'project', 'all'].includes(value.use as string);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
