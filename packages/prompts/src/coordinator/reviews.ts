// Files the user is asked to review (kb/plans/2026-12-21-worker-questions-and-artifact-loop/artifact-review.md):
// what the two calls return, the reminder to ask, and the facts the program adds where the Router reads of a file:
// where it stands, what else waits for the user, what came after the version they saw (K8: facts here, no advice).

export type ReviewState = 'waiting' | 'lgtm' | 'read' | 'comments' | 'shelved' | 'withdrawn';

const one = (ids: readonly string[], single: string, several: string) => (ids.length === 1 ? single : several);
const list = (ids: readonly string[]) => ids.join(', ');

/** What request_review returns: what the user sees when it is not the version named, and what they had shelved. */
export function reviewRequested(ids: string[], newer: { asked: string; shown: string }[], shelved: string[]): string {
  return [
    `The user has been asked to review ${list(ids)}. Their answer arrives as a message.`,
    ...newer.map(({ asked, shown }) => `They will see ${shown}, submitted after ${asked}.`),
    ...(shelved.length ? [`The user had shelved ${list(shelved)}. It waits for them again.`] : []),
  ].join(' ');
}

export const reviewWithdrawn = (ids: string[]) => `Withdrawn: ${list(ids)}. The user is no longer asked to review.`;

/** Why the Router is reminded of a file: what to check was written, the user commented on it, its Worker plans or designs. */
export type ReviewReminderReason = 'for_user' | 'revised' | 'plan';

/** review_reminder: once, after the batch that brought these files ended without asking the user to look. */
export function reviewReminder(files: readonly { id: string; why: ReviewReminderReason }[]): string {
  const of = (why: ReviewReminderReason) => files.filter((file) => file.why === why).map((file) => file.id);
  const [asked, revised, planned] = [of('for_user'), of('revised'), of('plan')];
  return [
    ...(asked.length
      ? [`${list(asked)} ${one(asked, 'was', 'were')} submitted for the user to look at and nobody has asked them.`]
      : []),
    ...(revised.length
      ? [
          `${list(revised)} ${one(revised, 'is a new version of a file', 'are new versions of files')} the user commented on and nobody has asked them to look again.`,
        ]
      : []),
    ...(planned.length
      ? [
          `${list(planned)} came from a planning or design Worker and nothing says whether the user should see ${one(planned, 'it', 'them')}.`,
        ]
      : []),
    `Call request_review if they need to see ${one(
      files.map((file) => file.id),
      'it',
      'any of them',
    )}. Otherwise carry on.`,
  ].join(' ');
}

/** Where a file stands, on its line in a list; version: the one it is about, when that is not the line's own. */
export function reviewStateText(state: ReviewState, version?: string): string {
  const text = {
    waiting: 'waiting for the user',
    lgtm: 'LGTM from the user',
    read: 'read by the user',
    comments: 'commented on by the user',
    shelved: 'shelved by the user',
    withdrawn: 'review withdrawn',
  }[state];
  return version ? `${text} (${version})` : text;
}

/** On the line of a file submitted for the user, and in its record: they have not opened its latest version. */
export const NOT_OPENED = 'not opened by the user';

/** In the record of a version they have: that it no longer says they have not leaves the Router to guess. */
export const OPENED = 'opened by the user';

export const reviewsHeading = 'Files waiting for the user or shelved by them';

/** A file in the Status that waits for the user, or that they shelved: which, and the Task it holds up. */
export function reviewLine(file: {
  /** The version the user is asked about: the latest while it waits, the one they shelved. */
  id: string;
  title: string;
  state: 'waiting' | 'shelved';
  task: string | null;
  /** A version submitted after the one they shelved. */
  newer?: string;
}): string {
  return [
    `${file.id} ${file.title}`,
    reviewStateText(file.state),
    file.task,
    file.newer && `${file.newer} submitted since`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Under an Artifact of a Worker's turn: what the user is to check, and what they already know of the file. */
export function submittedReviewLines(file: {
  forUser?: string | null;
  review?: { state: ReviewState; version: string; entry: string } | null;
}): string[] {
  const { forUser, review } = file;
  const known =
    review?.state === 'waiting'
      ? `Already waiting for the user since ${review.entry}. They see the latest version.`
      : review?.state === 'shelved'
        ? `The user shelved ${review.version} in ${review.entry}.`
        : review?.state === 'comments'
          ? `The user commented on ${review.version} in ${review.entry}.`
          : undefined;
  return [...(forUser ? ['  For the user to check: ' + forUser] : []), ...(known ? ['  ' + known] : [])];
}

/** After the user's words on a file or their answers: what else they still have in front of them; '': nothing. */
export const stillWaiting = (ids: readonly string[]) =>
  ids.length ? `[System: Still waiting for the user: ${list(ids)}.]` : '';

/** The user dealt with a version, and later ones are there by the time the Router reads it. */
export const submittedAfter = (ids: readonly string[]) =>
  ids.length ? `[System: ${list(ids)} ${one(ids, 'was', 'were')} submitted after the version they saw.]` : '';

/** In the quiet record: what the user put aside, each with the Task it holds up. */
export const shelvedText = (files: readonly { id: string; task: string | null }[]) =>
  `Shelved by the user: ${files.map(({ id, task }) => id + (task ? ` (${task})` : '')).join(', ')}.`;

/** A message of the user in one line of a list, when there is more to it than its text. */
export function pointedSummary(
  review: readonly { artifact: string; verdict: 'lgtm' | 'read' | 'shelved' }[],
  comments: ReadonlyMap<string, number>,
): string {
  const of = (verdict: 'lgtm' | 'read' | 'shelved') =>
    review.filter((r) => r.verdict === verdict).map((r) => r.artifact);
  const [lgtm, shelved, read] = [of('lgtm'), of('shelved'), of('read')];
  const counted = [...comments].map(([id, count]) => id + (count > 1 ? ` (${count})` : ''));
  return [
    read.length ? 'read ' + list(read) : '',
    lgtm.length ? 'LGTM on ' + list(lgtm) : '',
    shelved.length ? 'shelved ' + list(shelved) : '',
    counted.length ? 'comments on ' + list(counted) : '',
  ]
    .filter(Boolean)
    .join('; ');
}
