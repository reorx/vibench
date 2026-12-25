import type { Element, ElementContent, Root } from 'hast';
import { inlineTokens } from './coordinator-thread.ts';

// A reply is markdown; the Worker names and short IDs written in its words are references, and a line of bold words
// alone is a heading, which is how agents write one.

/** Their words are read as they are written, or already lead somewhere. A code that is a Worker's name alone is one. */
const AS_WRITTEN = new Set(['a', 'button', 'code', 'pre']);

/** Wraps each Worker name in a `span[data-worker]` and each short ID in a `span[data-ref]`. */
export function rehypeRefs(workerNames: readonly string[]): (tree: Root) => void {
  return (tree) => mark(tree, workerNames);
}

/**
 * Marks a paragraph of the reply that is bold words alone, with or without a colon, `p.lead` when something follows it:
 * it is spaced as the heading of that (coordinator.css). Words on the next line of the same paragraph become their own.
 */
export function rehypeLeads(): (tree: Root) => void {
  return (tree) => {
    const last = tree.children.findLastIndex((child) => child.type === 'element');
    tree.children = tree.children.flatMap((child, at) =>
      child.type === 'element' && child.tagName === 'p' ? leadOf(child, at < last) : [child],
    );
  };
}

function leadOf(paragraph: Element, followed: boolean): Element[] {
  const [bold, next, ...rest] = paragraph.children;
  if (bold?.type !== 'element' || bold.tagName !== 'strong') return [paragraph];
  if (next && next.type !== 'text') return [paragraph];
  const [line, colon, end] = /^([：:]?)[^\S\n]*(\n|$)/.exec(next?.value ?? '') ?? [];
  if (line === undefined) return [paragraph];
  const lead: Element = {
    ...paragraph,
    properties: { ...paragraph.properties, className: ['lead'] },
    children: colon ? [bold, { type: 'text', value: colon }] : [bold],
  };
  if (end) return [lead, { ...paragraph, children: [{ type: 'text', value: next!.value.slice(line.length) }, ...rest] }];
  return rest.length === 0 && followed ? [lead] : [paragraph];
}

/** The last two characters of a paragraph or a list item, with the punctuation after them. */
const LAST_WORDS = /\p{Script=Han}{2}\p{P}*\s*$/u;

/** Puts them in a `span.last-words`, which does not break (index.css): the last line is never one character. */
export function rehypeLastWords(): (tree: Root) => void {
  return keepLastWords;
}

/**
 * The plugins that keep a last line of one character away: Safari's alone. Elsewhere `text-wrap: pretty` does it, and
 * in Safari that shortens every line (index.css).
 */
export const LAST_LINES =
  typeof CSS !== 'undefined' && CSS.supports('font', '-apple-system-body') ? [rehypeLastWords] : [];

function keepLastWords(parent: Root | Element): void {
  for (const child of parent.children) if (child.type === 'element' && child.tagName !== 'pre') keepLastWords(child);
  if (parent.type !== 'element' || (parent.tagName !== 'p' && parent.tagName !== 'li')) return;
  const at = parent.children.findLastIndex((child) => (child.type === 'text' ? child.value.trim() : !isList(child)));
  const text = parent.children[at];
  const from = text?.type === 'text' ? text.value.search(LAST_WORDS) : -1;
  if (text?.type !== 'text' || from < 0) return;
  const before: ElementContent[] = from > 0 ? [{ type: 'text', value: text.value.slice(0, from) }] : [];
  parent.children.splice(at, 1, ...before, {
    type: 'element',
    tagName: 'span',
    properties: { className: ['last-words'] },
    children: [{ type: 'text', value: text.value.slice(from) }],
  });
}

function isList(child: ElementContent): boolean {
  return child.type === 'element' && (child.tagName === 'ul' || child.tagName === 'ol');
}

function mark(parent: Root | Element, names: readonly string[]): void {
  parent.children = (parent.children as ElementContent[]).flatMap((child) => {
    if (child.type === 'text') return pieces(child.value, names);
    const name = codedName(child, names);
    if (name) return [workerSpan(name)];
    if (child.type === 'element' && !AS_WRITTEN.has(child.tagName)) mark(child, names);
    return [child];
  });
}

/** The Worker an inline `code` names, its words being that name and no more. A block's is in a `pre`, not walked. */
function codedName(child: ElementContent, names: readonly string[]): string | null {
  if (child.type !== 'element' || child.tagName !== 'code' || child.children.length !== 1) return null;
  const only = child.children[0]!;
  return only.type === 'text' && names.includes(only.value) ? only.value : null;
}

function workerSpan(name: string): Element {
  return {
    type: 'element',
    tagName: 'span',
    properties: { dataWorker: name },
    children: [{ type: 'text', value: name }],
  };
}

function pieces(value: string, names: readonly string[]): ElementContent[] {
  const out: ElementContent[] = [];
  let plain = '';
  const flush = () => {
    if (plain) out.push({ type: 'text', value: plain });
    plain = '';
  };
  for (const token of inlineTokens(value, names)) {
    if (token.kind !== 'worker' && token.kind !== 'ref') {
      plain += token.raw;
      continue;
    }
    flush();
    out.push({
      type: 'element',
      tagName: 'span',
      properties: token.kind === 'worker' ? { dataWorker: token.text } : { dataRef: token.text },
      children: [{ type: 'text', value: token.text }],
    });
  }
  flush();
  return out;
}
