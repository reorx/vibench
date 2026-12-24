// A Flag the user reports as handled (kb/plans/2026-12-24-flag-handled/index.md): the note that stands in when they wrote
// none, how the Router reads the report, and the reminder when it did nothing with one.

/** The user's words when they report a Flag and write nothing; the page shows it before they send. */
export const HANDLED_DEFAULT_NOTE = '请先验证一下，再决定要不要关。';

export interface HandledFlag {
  flag: string;
  title: string;
}

/** After the user's note: which Flag it is about. */
export const handledLabel = ({ flag, title }: HandledFlag) =>
  `[System: the user reports ${flag} “${title.replace(/\s+/gu, ' ').trim()}” as handled]`;

/** Where a Flag that is reported stands, on its line in a list. */
export const reportedText = ({ checking }: { checking: boolean }) =>
  checking ? 'reported as handled, being verified' : 'reported as handled by the user';

/** flag_reminder: once, after the turn that read the report ended with nothing done to the Flag. */
export function flagReminder(flags: readonly string[]): string {
  const one = flags.length === 1;
  return (
    `The user reported ${flags.join(', ')} as handled and nothing was done with ${one ? 'it' : 'them'}. ` +
    `Close ${one ? 'it' : 'each one'}, call update_flag with checking if you are having it verified, or update its ` +
    'impact and state to what the user has left to do. Otherwise the user is asked again.'
  );
}
