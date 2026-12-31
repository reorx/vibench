import {
  workerReactivatedText,
  workerArchivedText,
  handedBackText,
  interruptRequestedText,
  questionsCancelledText,
  userCancelledQuestionsText,
} from '@vibench/prompts';
import type { EntryRow } from '../schema.ts';
import type {
  WorkerReactivatedContent,
  WorkerArchivedContent,
  HandedBackContent,
  InterruptRequestedContent,
  QuestionsCancelledContent,
  UserCancelledQuestionsContent,
} from '../types.ts';

// The system records of the direct-talk batch (kb/plans/coordinator/coordinator-interactions.md「数据变动」
// 四种新的 system.event) as the Router reads them: the words are @vibench/prompts'. entryText (batch.ts)
// uses the same wording as reads of the entry.

type DirectRecordContent =
  | { event: 'taken_over'; worker: string }
  | QuestionsCancelledContent
  | UserCancelledQuestionsContent
  | HandedBackContent
  | InterruptRequestedContent
  | WorkerArchivedContent
  | WorkerReactivatedContent;

/** A direct-talk record's text; null: the entry is none of them. */
export function directRecordText(entry: EntryRow): string | null {
  if (entry.kind !== 'system.event') return null;
  const content = entry.content as unknown as DirectRecordContent;
  switch (content.event) {
    case 'user_cancelled_questions':
      return userCancelledQuestionsText(content);
    case 'questions_cancelled':
      return questionsCancelledText(content);
    case 'worker_reactivated':
      return workerReactivatedText(content);
    case 'worker_archived':
      return workerArchivedText(content.worker, entry.links.slice(1));
    case 'taken_over':
    case 'handed_back':
      return handedBackText(content);
    case 'interrupt_requested':
      return interruptRequestedText(content);
    default:
      return null;
  }
}
