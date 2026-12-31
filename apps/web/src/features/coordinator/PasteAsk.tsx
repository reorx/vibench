import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useMemo, useState } from 'react';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover.tsx';
import type { LongPaste } from '../../lib/attachments.ts';
import { usePhone } from './CoordinatorFrame.tsx';
import './paste-ask.css';

// A long text pasted into an input that takes files: how it goes in is asked over the input, where the `@` and `/`
// lists stand (kb/plans/2026-12-25-long-paste/index.md). The focus stays in the input: the user can go on typing, a
// phone keeps its keyboard, and the text goes where the caret is once they chose. Until then nothing is sent.

/** As a file, or as words in the input. */
export type PasteAs = 'file' | 'text';

const OPTIONS: readonly { as: PasteAs; name: string; about: string }[] = [
  { as: 'file', name: '作为附件插入', about: '存成 txt 文件，点开能看全文' },
  { as: 'text', name: '作为文字插入', about: '全部放进输入框' },
];

/** What is drawn as the input: the frame around the textarea where there is one. */
const frameOf = (field: HTMLElement) => field.closest<HTMLElement>('.composer, .dk-start-box') ?? field;

/** Where that is: a start box with its options open ends at the line under the words, not below them all. */
function placeOf(field: HTMLElement): DOMRect {
  const frame = frameOf(field);
  const { left, top, width, height } = frame.getBoundingClientRect();
  const line = frame.querySelector('.dk-start-tools:not(:last-child)');
  return new DOMRect(left, top, width, line ? line.getBoundingClientRect().bottom - top : height);
}

export interface PasteAsk {
  /** Asks about a pasted text, in place of the one asked about. */
  open: (paste: LongPaste) => void;
  asking: boolean;
  node: ReactNode;
  /** Spread on the textarea. */
  fieldProps: {
    onKeyDownCapture?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
    'aria-controls'?: string;
    'aria-activedescendant'?: string;
  };
}

/**
 * `draft`: which draft the input shows. Another one shown, the text is dropped: it is still on the clipboard.
 */
export function usePasteAsk(
  field: RefObject<HTMLTextAreaElement | null>,
  draft: string,
  onChoose: (text: string, as: PasteAs) => void,
): PasteAsk {
  const phone = usePhone();
  const listId = useId();
  const [held, setHeld] = useState<{ paste: LongPaste; at: number; draft: string } | null>(null);
  useEffect(() => () => setHeld(null), []);
  if (held && held.draft !== draft) setHeld(null);
  const anchor = useMemo(
    () => ({
      current: {
        getBoundingClientRect: () => (field.current ? placeOf(field.current) : new DOMRect()),
        // Followed as it grows with the words and scrolls.
        get contextElement() {
          return field.current ? frameOf(field.current) : undefined;
        },
      },
    }),
    [field],
  );
  const open = (paste: LongPaste) => setHeld({ paste, at: 0, draft });
  const close = () => setHeld(null);
  if (!held)
    return {
      open,
      asking: false,
      node: null,
      fieldProps: {},
    };

  const { paste, at } = held;
  const mark = (index: number) => setHeld({ ...held, at: (index + OPTIONS.length) % OPTIONS.length });
  const choose = (as: PasteAs) => {
    close();
    onChoose(paste.text, as);
  };
  /** Before the input's own keys, which would send, and those of a dialog around it, which would close it. */
  const onKeyDownCapture = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    const { key, shiftKey, altKey, ctrlKey, metaKey } = event;
    const moves = !altKey && !ctrlKey && !metaKey;
    if (key === 'Tab' && moves) mark(at + (shiftKey ? -1 : 1));
    else if ((key === 'ArrowDown' || key === 'ArrowUp') && moves && !shiftKey) mark(at + (key === 'ArrowUp' ? -1 : 1));
    else if (key === 'Enter' && !shiftKey) {
      if (!event.repeat) choose(OPTIONS[at]!.as);
    } else if (key === 'Escape') close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const optionId = (index: number) => `${listId}-${index}`;
  const count = (n: number) => n.toLocaleString('en-US');
  const node = (
    <Popover open onOpenChange={(kept) => !kept && close()}>
      <PopoverAnchor virtualRef={anchor} />
      <PopoverContent
        side="top"
        align="start"
        role="group"
        aria-label="粘贴的内容较长"
        className={`paste-ask gap-0 p-1 ${phone ? 'phone' : ''}`}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        // The text is nowhere yet: closed by a press elsewhere, it would look pasted.
        onInteractOutside={(event) => event.preventDefault()}
        // In the input the key is taken above, once.
        onEscapeKeyDown={(event) => {
          if (event.isComposing || event.target === field.current) event.preventDefault();
        }}
        onMouseDown={(event) => event.preventDefault()}
      >
        <div className="paste-ask-h">
          <b>粘贴的内容较长，怎么放进来？</b>
          <span>
            {count(paste.lines)} 行，{count(paste.chars)} 字
          </span>
          <button type="button" tabIndex={-1} onClick={close}>
            不粘贴{phone ? null : <kbd>Esc</kbd>}
          </button>
        </div>
        <div id={listId} role="listbox" aria-label="怎么放进来">
          {OPTIONS.map(({ as, name, about }, index) => (
            <div
              key={as}
              id={optionId(index)}
              role="option"
              aria-selected={index === at}
              onMouseMove={() => index !== at && mark(index)}
              onClick={() => choose(as)}
            >
              <span>
                <b>{name}</b>
                <small>{about}</small>
              </span>
              {phone ? null : <kbd aria-hidden>↵</kbd>}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
  return {
    open,
    asking: true,
    node,
    fieldProps: { onKeyDownCapture, 'aria-controls': listId, 'aria-activedescendant': optionId(at) },
  };
}
