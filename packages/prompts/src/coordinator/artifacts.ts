import { composePrompt, type Delivered } from '../blocks/attachments.ts';
import { invalidFollows, pageFormatText } from './acceptance-page.ts';

// Artifacts (kb/plans/coordinator/artifacts.md, D276) and the user's attachments to the Router (9b):
// submit_artifact's description, what it returns and why it refuses; the user's words with the
// placeholders of their attachments replaced by the paths on the device.

export const submitArtifactText =
  'Submit one file for the user to open as an Artifact. Changed source code is not an Artifact. HTML and Markdown include local files they reference within the same directory or its subdirectories. HTML is shown in a sandbox that allows only scripts: fetch, localStorage, opening a new window and reaching into an inner iframe’s window or document all fail, so keep data in the page itself, and give an inner iframe its data and scripts in srcdoc or talk to it with postMessage. The user often opens it on a phone: where a page shows a desktop screen, keep that screen 1280px wide on narrow windows, in a container that scrolls, instead of letting it shrink. The file is copied as it is now; submitting the same path again adds a version to the same Artifact, even across Workers. Include the version even for the first submission (A5-1). Refer to it by the returned ID in your reply.\n\n' +
  pageFormatText;

export const artifactParam: Record<'path' | 'title' | 'for_user' | 'kind', string> = {
  kind: 'Required except on plan and acceptance pages (omit it there): plan for what awaits approval (design, prototype, draft to send or checklist to execute), result for completed work or findings, other for supporting files.',
  path: 'Absolute path of the file, or relative to your working directory.',
  title: 'Short title for the user.',
  for_user:
    'What the user should check in this file, in one line in their language, shown to them as written. Set it only when work waits for their eyes on it.',
};
export const FOR_USER_LIMIT = 200;
export const forUserInvalid = `Write one non-blank line of at most ${FOR_USER_LIMIT} characters, or leave it out`;

const skipReasons = {
  outside: 'outside the main file’s directory',
  path_not_found: 'not found',
  not_a_file: 'not a regular file',
  changed: 'changed while reading',
  timeout: 'timed out',
  unreadable: 'could not read',
  too_large: 'size limit',
  too_many: 'file count limit',
};

type SkippedFile = { path: string; reason: keyof typeof skipReasons };
const skippedLines = (skipped: SkippedFile[], reasons: typeof skipReasons = skipReasons) => [
  ...(skipped.length ? ['Skipped:'] : []),
  ...skipped.map(({ path, reason }) => '- ' + JSON.stringify(path) + ' (' + reasons[reason] + ')'),
];
const referencedFiles = (count: number) => count + (count === 1 ? ' referenced file' : ' referenced files');

export function artifactSubmitted(id: string, previous?: string, included = 0, skipped: SkippedFile[] = []) {
  const result = id + (previous ? '. Updates ' + previous : '') + '. Refer to it by this ID in your reply.';
  if (!included && !skipped.length) return result;
  return [result, 'Included ' + referencedFiles(included) + '.', ...skippedLines(skipped)].join('\n');
}

/** What went along with a plan page: its spec and the files it references. */
export const planIncluded = (included: number, skipped: SkippedFile[]) =>
  [
    'Included the spec' + (included ? ' and ' + referencedFiles(included) : '') + '.',
    ...skippedLines(skipped, { ...skipReasons, outside: 'outside the spec’s directory' }),
  ].join('\n');

export type ArtifactRefusal =
  | {
      kind:
        | 'missing_kind'
        | 'page_kind'
        | 'invalid_follows'
        | 'path_not_found'
        | 'not_a_file'
        | 'changed'
        | 'unreachable'
        | 'timeout'
        | 'unreadable'
        | 'home_unknown'
        | 'unavailable';
    }
  | { kind: 'too_large'; maxBytes: number };

export function artifactRefusalText(refusal: ArtifactRefusal): string {
  switch (refusal.kind) {
    case 'missing_kind':
      return 'Set kind to plan, result or other and submit again.';
    case 'page_kind':
      return 'Omit kind for a plan page or an acceptance page. The filename determines it.';
    case 'invalid_follows':
      return invalidFollows;
    case 'path_not_found':
      return 'No file at this path. Check the path and submit again.';
    case 'not_a_file':
      return 'This path is not a regular file. Submit one file at a time.';
    case 'too_large':
      return 'The file is larger than ' + refusal.maxBytes / (1024 * 1024) + ' MiB. Submit a smaller file.';
    case 'changed':
      return 'The file kept changing while it was read. Submit it again once it is written.';
    case 'unreachable':
    case 'timeout':
      // Not "in a while": that brings retries one after another, each waiting up to 30 s, and scheduled ones (rl-att-mcp).
      return 'The file could not be read back from the device. Try once more at most; if it fails again, say so in your reply. Do not schedule a retry.';
    case 'unreadable':
      return 'The file could not be read. Check that it is readable and submit again.';
    case 'home_unknown':
      return 'Use an absolute path instead of ~/.';
    case 'unavailable':
      return 'Artifacts are not available in this Coordinator.';
  }
}

/** One attachment as the device has it: the shape of the sessions package's delivery. */
export type DeliveredAttachment = Omit<Delivered, 'native'>;

/**
 * The user's words as sent to an agent (9b): each `![[name]]` of an attachment becomes `[Image: path]` or
 * `[File: path]`, those not mentioned are listed after the words. Nothing else of the words changes.
 */
export function renderWithAttachments(text: string, delivered: readonly DeliveredAttachment[]): string {
  return composePrompt({ description: text, attachments: delivered.map((file) => ({ ...file, native: false })) }).text;
}
