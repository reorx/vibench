export interface FoldLimits {
  maxBytes: number;
  maxLines: number;
  headBytes: number;
  tailBytes: number;
  tailLines: number;
}

type KeepWhole = (text: string) => readonly { start: number; end: number }[];

const encoder = new TextEncoder();
const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' });
export const bytes = (text: string) => encoder.encode(text).length;

export function foldHead(text: string, headBytes: number, keepWhole?: KeepWhole) {
  const { head, clipped } = firstLines(text, headBytes, keepWhole);
  return head + (clipped ? '…' : '');
}

function firstLines(text: string, headBytes: number, keepWhole?: KeepWhole) {
  const head = [];
  for (const [line] of text.matchAll(/[^\r\n]+/g)) {
    if (line.trim()) head.push(line);
    if (head.length === 2) break;
  }
  const lines = head.join('\n');
  if (bytes(lines) <= headBytes) return { head: lines, clipped: false };
  let used = 0;
  for (const { segment, index } of graphemes.segment(lines)) {
    used += bytes(segment);
    if (used > headBytes) {
      const ref = keepWhole?.(lines).find(({ start, end }) => start < index && index < end);
      return { head: lines.slice(0, ref?.start ?? index), clipped: true };
    }
  }
  return { head: lines, clipped: false };
}

// Prefer whole lines when they leave at least half the budget. For a long line
// prefer a sentence or word boundary. The caller checks the final grapheme and file.
function lastBytes(text: string, tailBytes: number) {
  const encoded = encoder.encode(text.slice(-tailBytes));
  let offset = Math.max(0, encoded.length - tailBytes);
  while ((encoded[offset]! & 0xc0) === 0x80) offset++;
  const suffix = new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoded.subarray(offset));
  const from = text.length - suffix.length;
  if (!from || /[\r\n]/.test(text[from - 1]!)) return from;
  const next = /\r\n?|\n/.exec(suffix);
  if (next && bytes(suffix.slice(next.index + next[0].length)) >= tailBytes / 2)
    return from + next.index + next[0].length;
  const line = suffix.slice(0, next?.index);
  const near = line.slice(0, Math.floor(line.length / 2));
  const hit = /[。！？；!?;]["”」』）)]*\s*|\.\s+/.exec(near) ?? /\s+/.exec(near);
  return from + (hit ? hit.index + hit[0].length : 0);
}

/** Where the first bytes end: at the end of a line when that leaves at least half the budget, else within the line. */
function firstBytes(text: string, headBytes: number) {
  const { read } = encoder.encodeInto(text, new Uint8Array(headBytes));
  const line = [...text.slice(0, read + 1).matchAll(/\r\n?|\n/g)].at(-1);
  return line && bytes(text.slice(0, line.index)) >= headBytes / 2 ? line.index : read;
}

/**
 * The two ends of a text too long to be given whole, as written, and how many code points are between them;
 * null: it is no longer than they are together.
 */
export function headAndTail(text: string, headBytes: number, tailBytes: number) {
  if (bytes(text) <= headBytes + tailBytes) return null;
  const segments = graphemes.segment(text);
  const end = segments.containing(firstBytes(text, headBytes))!.index;
  let start = lastBytes(text, tailBytes);
  const at = segments.containing(start);
  if (at && at.index < start) start = at.index + at.segment.length;
  let omitted = 0;
  for (const _ of text.slice(end, start)) omitted++;
  return { head: text.slice(0, end), tail: text.slice(start), omitted };
}

function afterFence(text: string, start: number) {
  let inside = false;
  for (const fence of text.matchAll(/^ {0,3}```[^\r\n]*/gm)) {
    if (fence.index < start) inside = !inside;
    else {
      const after = fence.index + fence[0].length;
      if (inside && bytes(text.slice(after)) >= bytes(text.slice(start)) / 2) return after;
      break;
    }
  }
  return start;
}

export function needsFold(text: string, limits: FoldLimits) {
  return bytes(text) > limits.maxBytes || text.split(/\r\n?|\n/, limits.maxLines + 1).length > limits.maxLines;
}

// Worker bubbles count the raw input, but display its file list separately.
export function foldText(text: string, limits: FoldLimits, keepWhole?: KeepWhole, raw = text) {
  if (!needsFold(raw, limits)) return null;
  const body = text.trimEnd();
  let start = lastBytes(body, limits.tailBytes);
  // Only scan the byte-limited suffix, even for a message containing thousands of lines.
  const lines = [...body.slice(start).matchAll(/\r\n?|\n/g)].at(-limits.tailLines);
  if (lines) start += lines.index + lines[0].length;
  start = afterFence(body, start);
  const ref = keepWhole?.(text).find((range) => range.start < start && start < range.end);
  if (ref) start = ref.end;
  const at = graphemes.segment(body).containing(start);
  if (at && at.index < start) start = at.index + at.segment.length;
  while (body[start] === '\n' || body[start] === '\r') start++;

  const { head, clipped } = firstLines(body.slice(0, start), limits.headBytes, keepWhole);
  const tail = body.slice(start);
  return {
    head,
    clipped,
    tail,
    midLine: start > 0 && !/[\r\n]/.test(body[start - 1]!),
    omitted: Array.from(text).length - Array.from(head).length - Array.from(tail).length,
  };
}
