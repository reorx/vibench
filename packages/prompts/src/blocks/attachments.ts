import type { SessionImage } from '@vibench/protocol';
import { attachmentPlaceholder, findPlaceholders } from '@vibench/connection/attachments';
import { bytes, headAndTail } from '../fold.ts';

/** An attachment as it is on the device now. native: it goes to the agent as an image too. */
export interface Delivered {
  itemId: string;
  name: string;
  mime: string;
  size: number;
  path: string;
  native: boolean;
}

export interface PromptParts {
  description: string;
  /** Number of native images in preceding messages of the same input. */
  imageOffset?: number;
  /** The issue's attachments as delivered to the session's device; a preview has none. */
  attachments?: Delivered[];
  /** Attachments shown after the description, in the order they come there: not listed at its end. */
  shown?: readonly Pick<Delivered, 'itemId' | 'name'>[];
}

export interface ComposedPrompt {
  text: string;
  /** The images that go along natively, in the order of their numbers. */
  images: SessionImage[];
  /** With `shown`: how each of those is written, by its itemId; one not delivered is its placeholder. */
  shown?: ReadonlyMap<string, string>;
}

/** Starts the list of the attachments the description does not refer to. */
export const UNREFERENCED_ATTACHMENTS = '\n\nAttachments not referenced above:\n';

/**
 * The first message of a session, as laid out in PRD 5.2. Both the preview and the actual
 * start go through this function, so they differ only in the attachment placeholders.
 *
 * What the user wrote is not rewritten or trimmed, with one exception of the server's own making
 * (kb/docs/agent-messages.md): every `![[name]]` of a delivered attachment becomes its path on the
 * device — `[Image #N: path]` for an image that goes along natively (numbered by first appearance),
 * `[Image: path]` for another image, `[File: path]` for anything else — and the attachments it does
 * not mention are listed at the end the same way. Other `![[…]]` stay as they are. Plan mode adds
 * nothing to the text; it is a launch flag of the session.
 */
export function composePrompt(parts: PromptParts): ComposedPrompt {
  const { attachments = [], shown } = parts;
  if (attachments.length === 0 && !shown) return { text: parts.description, images: [] };
  const byName = new Map(attachments.map((attachment) => [attachment.name, attachment]));
  const numbers = new Map<string, number>();
  const images: SessionImage[] = [];
  const reference = (attachment: Delivered) => {
    if (attachment.native) {
      let number = numbers.get(attachment.itemId);
      if (number === undefined) {
        number = (parts.imageOffset ?? 0) + numbers.size + 1;
        numbers.set(attachment.itemId, number);
        images.push({ path: attachment.path, mime: attachment.mime as SessionImage['mime'] });
      }
      return `[Image #${number}: ${attachment.path}]`;
    }
    return attachment.mime.startsWith('image/') ? `[Image: ${attachment.path}]` : `[File: ${attachment.path}]`;
  };
  let text = '';
  let from = 0;
  const referenced = new Set<string>();
  for (const placeholder of findPlaceholders(parts.description, byName.keys())) {
    const attachment = byName.get(placeholder.name)!;
    referenced.add(attachment.itemId);
    text += parts.description.slice(from, placeholder.start) + reference(attachment);
    from = placeholder.end;
  }
  text += parts.description.slice(from);
  for (const { itemId } of shown ?? []) referenced.add(itemId);
  const rest = attachments.filter((attachment) => !referenced.has(attachment.itemId));
  if (rest.length) text += UNREFERENCED_ATTACHMENTS + rest.map(reference).join('\n');
  if (!shown) return { text, images };
  // Last, as they stand last: the numbers go up through the whole message.
  const byId = new Map(attachments.map((attachment) => [attachment.itemId, attachment]));
  const written = shown.map(({ itemId, name }) => {
    const attachment = byId.get(itemId);
    return [itemId, attachment ? reference(attachment) : attachmentPlaceholder(name)] as const;
  });
  return { text, images, shown: new Map(written) };
}

const KB = 1024;
/** The text files of a message are given whole up to this much together; past it, the two ends of each. */
const TEXTS_WHOLE = 16 * KB;
/** The end of a log says the most. */
const TEXT_HEAD = 2 * KB;
const TEXT_TAIL = 6 * KB;

/**
 * What the text files of a message say, to go after the whole of it, for an agent that cannot open files: its message
 * has their paths as any other's. Each stands as written between two lines that name it; '' without any.
 */
export function attachedTexts(files: readonly { name: string; text: string }[]): string {
  const whole = files.reduce((sum, { text }) => sum + bytes(text), 0) <= TEXTS_WHOLE;
  return files
    .map(({ name, text }) => {
      const said = whole ? text : endsOf(text);
      const end = said.endsWith('\n') ? '' : '\n';
      return `[System: text of ${name}, included because you cannot open files]\n${said}${end}[System: end of ${name}]`;
    })
    .join('\n\n');
}

function endsOf(text: string): string {
  const ends = headAndTail(text, TEXT_HEAD, TEXT_TAIL);
  if (!ends) return text;
  return `${ends.head}\n[… ${ends.omitted} chars omitted, a Worker can read the whole file at its path …]\n${ends.tail}`;
}
