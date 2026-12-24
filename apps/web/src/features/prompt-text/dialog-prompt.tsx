import { useMemo, useState } from 'react';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';
import type { PromptSegment } from '@/lib/api/types.ts';
import { isBlank } from '@/lib/forms.ts';
import { type PromptDraft, draftFromSegments, draftStatus, draftSummary } from '@/lib/prompt-draft.ts';

// A merge or rebase dialog's prompt (Issue #100): what the server previewed, what the user made of
// it for this time only, and the line under it that says which. Unchanged, nothing extra goes out and
// the server renders the prompt again as it starts, as before; changed, the dialog sends the text.

export interface DialogPrompt {
  draft: PromptDraft;
  setDraft: (draft: PromptDraft) => void;
  /** Back to what the server previewed. */
  reset: () => void;
  changed: boolean;
  /** Nothing but whitespace: it cannot start. */
  blank: boolean;
  /** The request's `prompt`: the text when the user changed it, else nothing. */
  prompt: { prompt: string } | Record<string, never>;
  status: string;
}

export function useDialogPrompt(preview: { text: string; segments: PromptSegment[] }, clean: string): DialogPrompt {
  const original = useMemo(() => {
    const draft = draftFromSegments(preview.segments ?? []);
    // Pieces that do not make the text (they always do): the text alone, no tags.
    return draft.text === preview.text ? draft : { text: preview.text, tags: [] };
  }, [preview]);
  const [draft, setDraft] = useState(original);
  const summary = draftSummary(draft, original);
  const blank = isBlank(draft.text);
  const changed = draft.text !== preview.text;
  useUnsavedEdit('prompt', changed);
  return {
    draft,
    setDraft,
    reset: () => setDraft(original),
    changed,
    blank,
    prompt: changed ? { prompt: draft.text } : {},
    status: draftStatus(summary, blank, clean),
  };
}

/** The line under the editor, with 全部还原 once something changed. */
export function DialogPromptStatus({ prompt, disabled }: { prompt: DialogPrompt; disabled?: boolean }) {
  return (
    <p
      role="status"
      className="flex flex-wrap items-baseline gap-x-2 text-[0.8125rem] leading-relaxed text-muted-foreground"
    >
      <span className={prompt.blank ? 'text-foreground' : undefined}>{prompt.status}</span>
      {prompt.changed && (
        <button
          type="button"
          disabled={disabled}
          onClick={prompt.reset}
          className="rounded-sm text-foreground underline underline-offset-4 hover:bg-accent disabled:opacity-50"
        >
          全部还原
        </button>
      )}
    </p>
  );
}
