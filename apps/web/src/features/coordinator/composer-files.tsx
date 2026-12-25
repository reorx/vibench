import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Plus } from 'lucide-react';
import { AttachmentPicker, AttachmentStrip } from '../attachments/AttachmentStrip.tsx';
import type { AttachmentDraft } from '../attachments/use-attachment-draft.ts';
import {
  classifyPaste,
  insertPlaceholders,
  longPaste,
  MESSAGE_PLACE,
  pastedFile,
  pickedAttachments,
  removePlaceholders,
} from '../../lib/attachments.ts';
import { type ComposerDraft, sendHold } from '../../lib/coordinator-draft.ts';
import { type PasteAsk, usePasteAsk } from './PasteAsk.tsx';

// The files of an input on the Coordinator's page, the Router's and a Worker's session's alike
// (coordinator-interactions.md「附件」): pasted or dropped into the text, their placeholders where the
// caret is, or picked with 「添加附件」 under the input; the strip of tiles under the text, and what holds
// the words back while one is uploading or failed. On a phone (`row`) a round ＋ left of the input picks
// them and the tiles stand in one line above it. The draft holds the files (lib/coordinator-draft.ts);
// without `attachments` the input takes words only and all of this is absent. A long text pasted is a file or words,
// as the user says when asked (PasteAsk.tsx).

type Selection = { start: number; end: number };

export interface ComposerFiles {
  /** The caret or selection the input last had: picked files go there, its end before it had one. */
  lastSelection: RefObject<Selection | null>;
  /** Notes where the caret is now. */
  remember: () => void;
  /** What was refused was for the words that now go: it says nothing about the next ones. */
  sent: () => void;
  /** Spread on the textarea. */
  fieldProps: {
    onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
    onDragOver: (event: DragEvent<HTMLTextAreaElement>) => void;
    onDragLeave: () => void;
    onDrop: (event: DragEvent<HTMLTextAreaElement>) => void;
    style: { outline: string; outlineOffset: number; borderRadius: number } | undefined;
  } & PasteAsk['fieldProps'];
  dragging: boolean;
  /** What is asked about a long text pasted: over the input, wherever this is put. */
  ask: ReactNode;
  /** It is asked: the text is nowhere yet, and what is written must not go without it. */
  asking: boolean;
  /** The tiles, what was refused and what holds the words back: under the text, or above it with `row`. */
  strip: ReactNode;
  /** 「＋ 添加附件」 and the count, for the line under the input. */
  picker: (className?: string) => ReactNode;
  /** A round ＋ (「加附件」) the size of the send button, for the left of a phone's input line. */
  iconPicker: ReactNode;
  /** The same selection and placeholder handling for an icon-only file button. */
  add: (files: File[]) => void;
}

/**
 * Spread on a draft's textarea: tells the draft while an input method is picking characters in it
 * (DraftStore.compose), so that nothing is put back under it.
 */
export function useComposition(begin: () => () => void) {
  const end = useRef<(() => void) | null>(null);
  const finish = () => {
    const done = end.current;
    end.current = null;
    // After the event: some browsers write the picked characters only then.
    if (done) setTimeout(done);
  };
  // An input that goes away has no end event.
  useEffect(
    () => () => {
      end.current?.();
      end.current = null;
    },
    [],
  );
  return {
    onCompositionStart: () => {
      const before = end.current;
      end.current = begin();
      before?.();
    },
    onCompositionEnd: finish,
    // Typed without the input method: it is done, whether or not the browser said so.
    onInput: (event: FormEvent<HTMLTextAreaElement>) => {
      if (!(event.nativeEvent as InputEvent).isComposing) finish();
    },
  };
}

/** The text where the caret is, or in place of what is selected, as if the browser had pasted it. */
function insertText(field: HTMLTextAreaElement, text: string) {
  field.focus({ preventScroll: true });
  // Deprecated, but in every browser, and nothing else leaves the user an undo.
  if (document.execCommand('insertText', false, text)) return;
  field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end');
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

export function useComposerFiles(
  field: RefObject<HTMLTextAreaElement | null>,
  draft: Pick<ComposerDraft, 'text' | 'attachments'> & Partial<Pick<ComposerDraft, 'front'>>,
  onDraft: (text: string) => void,
  attachments: AttachmentDraft | undefined,
  /**
   * `draftKey`: which draft this is, for an input that shows one after another. `onCaret`: the caret was moved for
   * words put in front of it.
   */
  options: { draftKey?: string; row?: boolean; onCaret?: (caret: number) => void } = {},
): ComposerFiles {
  const picking = useRef<HTMLInputElement>(null);
  const lastSelection = useRef<Selection | null>(null);
  const [refused, setRefused] = useState<{ name: string; reason: string }[]>([]);
  const [dragging, setDragging] = useState(false);
  const hold = sendHold(draft);
  // Words taken back come in front of what is being written: the caret stays in the words it was in, where
  // the browser would leave it at the end.
  const drawn = useRef(draft);
  const { onCaret } = options;
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = draft;
    const at = lastSelection.current;
    const front = (draft.front ?? 0) - (before.front ?? 0);
    // Or another draft is shown in this input, and not this one with words back.
    if (front <= 0 || !at || draft.text.length !== front + before.text.length || !draft.text.endsWith(before.text))
      return;
    const moved = (offset: number) => front + Math.min(offset, before.text.length);
    const selection = { start: moved(at.start), end: moved(at.end) };
    lastSelection.current = selection;
    onCaret?.(selection.start);
    if (document.activeElement === field.current) field.current?.setSelectionRange(selection.start, selection.end);
  }, [draft, field, onCaret]);
  const textNow = () => field.current?.value ?? draft.text;
  const currentSelection = () => {
    const at = field.current;
    return at ? { start: at.selectionStart, end: at.selectionEnd } : null;
  };
  /** Adds files, their placeholders where `selection` is (the text's end without one). */
  const addFiles = (files: File[], selection = lastSelection.current, focus = false) => {
    if (!attachments) return;
    const added = attachments.add(files);
    setRefused(added.refused);
    if (added.names.length === 0) return;
    const text = textNow();
    const inserted = insertPlaceholders(text, selection ?? { start: text.length, end: text.length }, added.names);
    onDraft(inserted.text);
    lastSelection.current = { start: inserted.caret, end: inserted.caret };
    const at = field.current;
    if (focus && at) requestAnimationFrame(() => at.setSelectionRange(inserted.caret, inserted.caret));
  };
  const { node: ask, asking, ...pasteAsk } = usePasteAsk(field, options.draftKey ?? '', (text, as) => {
    const at = field.current;
    if (!at) return;
    if (as === 'text') return insertText(at, text);
    at.focus({ preventScroll: true });
    addFiles([pastedFile(text)], currentSelection(), true);
  });
  // Deck and the phone supply their own file inputs in place of AttachmentPicker.
  const addPicked = (files: File[]) => addFiles(pickedAttachments(files, navigator));
  const carriesFiles = (event: DragEvent) => attachments !== undefined && event.dataTransfer.types.includes('Files');
  const removeFile = (key: string) => {
    const name = attachments?.remove(key);
    if (name !== undefined) onDraft(removePlaceholders(textNow(), name));
  };
  const insertFile = (name: string) => {
    const text = textNow();
    const inserted = insertPlaceholders(text, lastSelection.current ?? { start: text.length, end: text.length }, [
      name,
    ]);
    onDraft(inserted.text);
    lastSelection.current = { start: inserted.caret, end: inserted.caret };
  };
  return {
    lastSelection,
    add: addPicked,
    remember: () => {
      const at = currentSelection();
      if (at) lastSelection.current = at;
    },
    sent: () => setRefused([]),
    dragging,
    ask,
    asking,
    fieldProps: {
      onPaste: (event) => {
        if (!attachments) return;
        const pasted = classifyPaste(event.clipboardData);
        if (pasted.length > 0) {
          event.preventDefault();
          addFiles(pasted, currentSelection(), true);
          return;
        }
        const long = longPaste(event.clipboardData, attachments.items.length);
        if (!long) return;
        event.preventDefault();
        pasteAsk.open(long);
      },
      onDragOver: (event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        setDragging(true);
      },
      onDragLeave: () => setDragging(false),
      onDrop: (event) => {
        setDragging(false);
        if (!carriesFiles(event)) return;
        event.preventDefault();
        addFiles(Array.from(event.dataTransfer.files), currentSelection(), true);
      },
      style: dragging ? { outline: '2px solid var(--conn)', outlineOffset: 4, borderRadius: 4 } : undefined,
      ...pasteAsk.fieldProps,
    },
    strip:
      attachments && (attachments.items.length > 0 || refused.length > 0) ? (
        <div className={options.row ? 'composer-files' : 'composer-files mt-2'}>
          <AttachmentStrip
            draft={attachments}
            description={draft.text}
            onAdd={(files) => addFiles(files)}
            onRemove={removeFile}
            onInsert={insertFile}
            refused={refused}
            place={MESSAGE_PLACE}
            compact
            row={options.row}
            picker={false}
          />
          {hold ? (
            <p role="status" className="mt-1 text-xs text-muted-foreground">
              {hold}
            </p>
          ) : null}
        </div>
      ) : null,
    picker: (className) =>
      attachments ? (
        <AttachmentPicker count={attachments.items.length} onAdd={(files) => addFiles(files)} className={className} />
      ) : null,
    iconPicker: attachments ? (
      <>
        <button
          type="button"
          className="mob-icon mob-attach"
          aria-label="加附件"
          onClick={() => picking.current?.click()}
        >
          <Plus size={20} aria-hidden />
        </button>
        <input
          ref={picking}
          type="file"
          multiple
          hidden
          aria-label="选择附件"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // The same file can be picked again later.
            event.target.value = '';
            if (files.length) addPicked(files);
          }}
        />
      </>
    ) : null,
  };
}
