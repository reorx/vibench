import { MAX_SUMMARY_CHARS } from '../items.ts';

// A tool call's line on the timeline, for the adapters of Claude, agy and Pi.

/** suffix: kept whole at the end of a line that has to be cut. */
export function oneLine(text: string, suffix = ''): string {
  const line = text.replace(/\s+/g, ' ').trim();
  const room = MAX_SUMMARY_CHARS - suffix.length;
  if (line.length <= room) return line + suffix;
  return `${line.slice(0, room - 1).replace(/[\uD800-\uDBFF]$/, '')}…${suffix}`;
}

/** Joins continued shell lines before oneLine discards the distinction between spaces and newlines. */
export function commandLine(command: string): string {
  return oneLine(
    command
      .trim()
      .replace(/\\\r?\n/g, '')
      .replace(/([;&|])[ \t]*\r?\n\s*/g, '$1 ')
      .replace(/\n+/g, ' ; '),
  );
}
