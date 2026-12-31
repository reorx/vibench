// What of a wording is the user's to change. The page imports this too: keep it free of anything of the service.

/** Where the fixed part about how to answer starts; the second is how the drafts before the four kinds wrote it. */
export const TAIL_MARKS = ['\n\nAnswer with a JSON array', '\n\nEach question comes with'];

/** A text as it is kept: without how to answer (not the user's to change, so a text pasted with it loses it). */
export function cleanText(edited: string): string {
  const lines = edited.replace(/\r\n/g, '\n');
  const at = TAIL_MARKS.map((mark) => lines.indexOf(mark)).find((i) => i >= 0);
  return (at === undefined ? lines : lines.slice(0, at)).trimEnd();
}

/** 「第 7 版的改稿 2」; a name that ends in Latin keeps a space before the Chinese. */
export const draftName = (version: string, n: number) =>
  `${version}${/[A-Za-z0-9]$/.test(version) ? ' ' : ''}的改稿 ${n}`;
