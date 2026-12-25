/** As the page reads a file (apps/web/src/lib/files.ts fileKind): a page, a PDF or an archive is no text to read. */
const TEXT_TYPES = ['text/plain', 'text/markdown', 'application/json', 'text/csv', 'text/x-diff'];

/** What an attached file says; undefined: it is no text, whatever its name says, or its bytes are gone. */
export function attachedText(mime: string, read: () => Uint8Array | undefined): string | undefined {
  if (!TEXT_TYPES.includes(mime.split(';')[0]!.trim())) return undefined;
  const bytes = read();
  // No text has a zero byte: a UTF-16 file, or a binary one with a text's name.
  if (!bytes || bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}
