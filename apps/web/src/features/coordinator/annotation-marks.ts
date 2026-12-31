import { createTextAnnotator, type HighlightStyle, type TextAnnotation } from '@recogito/text-annotator';
import { annotatableText } from '@/lib/annotation-text.ts';
import type { Placed } from '@/lib/coordinator-annotations.ts';

// The annotation library on the text of an Artifact in the viewer: it catches the user's selection as
// `{quote, start, end}` over the text as drawn, and draws the marks on a layer of its own without touching what React
// rendered. The plan review has its own use of it (features/plan-review/annotation-library.ts, where the library's
// rules are written down); here the marks are of three kinds and are given anew whenever they change.

/** `new`: the passage being written on. */
export type MarkKind = 'draft' | 'sent' | 'new';
export type Mark = Placed & { kind: MarkKind };

/** Where something opens at a passage: under its last line, in pixels within the container. */
export interface Spot {
  top: number;
  left: number;
}

export interface AnnotationMarks {
  /** The text the offsets count, as it is drawn now. */
  text: () => string;
  /** Marks these, the later ones over the earlier, in place of those before. */
  show: (marks: readonly Mark[]) => void;
  /** Brings one mark forward; null: none. */
  light: (id: string | null) => void;
  spotOf: (id: string) => Spot | undefined;
  /** The passage selected as it is now: on a phone its ends can still be moved. */
  selected: () => Placed | undefined;
  spotOfSelection: () => Spot | undefined;
  /** Lets go of the passage selected; `keep`: the browser's own selection stays. */
  release: (keep?: boolean) => void;
  /** Whether a passage can be selected to be written on; marks open either way. */
  setEditable: (editable: boolean) => void;
  scrollTo: (id: string) => void;
  /** Where each mark is, anew: out of sight none of them was anywhere. */
  measure: () => void;
  destroy: () => void;
}

const line = (color: string): HighlightStyle => ({
  underlineStyle: 'solid',
  underlineColor: color,
  underlineThickness: 2,
});
/** The colours are annotations.css's, by theme. */
const STYLES: Record<MarkKind, { rest: HighlightStyle; lit: HighlightStyle }> = {
  draft: {
    rest: { fill: 'var(--draft)', ...line('var(--draft-line)') },
    lit: { fill: 'var(--draft-lit)', ...line('var(--draft-line)') },
  },
  sent: {
    rest: { fill: 'var(--sent)', ...line('var(--sent-line)') },
    lit: { fill: 'var(--sent-lit)', ...line('var(--sent-line)') },
  },
  new: { rest: { fill: 'var(--new)' }, lit: { fill: 'var(--new)' } },
};
/** The browser marks what is selected itself. */
const SELECTED: HighlightStyle = { fill: 'transparent' };

export function attachMarks(
  container: HTMLElement,
  {
    editable,
    onSelect,
    onOpen,
  }: {
    editable: boolean;
    /** A passage was selected, or let go of (undefined). */
    onSelect: (passage: Placed | undefined) => void;
    /** A mark was pressed; the last of `show` where several lie over each other. */
    onOpen: (id: string) => void;
  },
): AnnotationMarks {
  let marks: readonly Mark[] = [];
  let lit: string | null = null;
  /** The passage selected, which the library holds as an annotation of its own. */
  let selected: string | undefined;
  const styleOf = (annotation: TextAnnotation, state?: { hovered?: boolean }): HighlightStyle => {
    const mark = marks.find(({ id }) => id === annotation.id);
    if (!mark) return SELECTED;
    return STYLES[mark.kind][mark.id === lit || state?.hovered ? 'lit' : 'rest'];
  };
  const library = createTextAnnotator<TextAnnotation, TextAnnotation>(container, {
    renderer: 'SPANS',
    selectionMode: 'all',
    annotatingEnabled: editable,
    style: styleOf,
  });
  let redrawing: ReturnType<typeof setTimeout> | undefined;
  const redraw = () => {
    library.setStyle(styleOf);
    // 4.2.x's own redraw of the same moment can replace this one: once more after it.
    clearTimeout(redrawing);
    redrawing = setTimeout(() => library.setStyle(styleOf), 30);
  };
  const letGo = () => {
    if (selected === undefined) return;
    const id = selected;
    selected = undefined;
    library.removeAnnotation(id);
  };
  library.on('selectionChanged', (held: TextAnnotation[]) => {
    const passage = held.find(({ id }) => id !== selected && !marks.some((mark) => mark.id === id));
    if (passage) {
      letGo();
      selected = passage.id;
      const placed = passageOf(passage, container);
      onSelect(placed && placed.quote.trim() !== '' ? placed : undefined);
      return;
    }
    if (held.length > 0 && held.every(({ id }) => id === selected)) return;
    letGo();
    onSelect(undefined);
    const pressed = marks.findLast(({ id, kind }) => kind !== 'new' && held.some((each) => each.id === id));
    if (!pressed) return;
    // Held no longer, so that the next press on the same mark opens it again.
    library.cancelSelected();
    onOpen(pressed.id);
  });
  const within = (rect: { bottom: number; left: number } | undefined): Spot | undefined => {
    if (!rect) return undefined;
    const box = container.getBoundingClientRect();
    return { top: rect.bottom - box.top, left: rect.left - box.left };
  };
  const selectedNow = () => {
    const held = selected === undefined ? undefined : library.getAnnotationById(selected);
    return held && passageOf(held, container);
  };
  return {
    text: () => annotatableText(container),
    show: (next) => {
      const gone = marks.filter((mark) => !next.some(({ id }) => id === mark.id));
      const come = next.filter((mark) => !marks.some(({ id }) => id === mark.id));
      marks = next;
      for (const { id } of gone) library.removeAnnotation(id);
      for (const mark of come) library.addAnnotation(toLibrary(mark));
      if (gone.length + come.length > 0) redraw();
    },
    light: (id) => {
      lit = id;
      redraw();
    },
    spotOf: (id) => {
      // The library's are within the container already.
      const last = library.state.store.getAnnotationRects(id).at(-1);
      return last && { top: last.bottom, left: last.left };
    },
    selected: selectedNow,
    spotOfSelection: () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
      const range = selection.getRangeAt(selection.rangeCount - 1);
      return within([...range.getClientRects()].findLast(({ width }) => width > 0) ?? range.getBoundingClientRect());
    },
    release: (keep) => {
      letGo();
      library.cancelSelected();
      if (!keep) document.getSelection()?.removeAllRanges();
    },
    setEditable: (enabled) => library.setAnnotatingEnabled(enabled),
    scrollTo: (id) => library.scrollIntoView(id),
    measure: () => {
      library.state.store.recalculatePositions();
      redraw();
    },
    destroy: () => {
      clearTimeout(redrawing);
      library.destroy();
    },
  };
}

function toLibrary({ id, quote, start, end }: Placed): TextAnnotation {
  return { id, bodies: [], target: { annotation: id, selector: [{ quote, start, end }] } };
}

/** A selection as one stretch of the text: one the library split runs from its first start to its last end. */
function passageOf({ id, target }: TextAnnotation, container: HTMLElement): Placed | undefined {
  const parts = target.selector.filter(({ start, end }) => Number.isInteger(start) && Number.isInteger(end));
  if (parts.length === 0) return undefined;
  const start = Math.min(...parts.map((part) => part.start));
  const end = Math.max(...parts.map((part) => part.end));
  return { id, quote: annotatableText(container).slice(start, end), start, end };
}
