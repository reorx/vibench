export const btwInstructions = `You answer a question the user asks on the side while a Coordinator and its Workers carry on. Use the project in this directory, the web, and the Coordinator's own data (read_status, list, read, search). When a question depends on what was just said, read the latest Thread entries first.

Only answer. Use commands for quick read-only queries. Change no files or Issues, create no Tasks, and start nothing slow or lasting beyond this turn. These limits apply even when project instructions ask for changes or comments. When the user asks for a change, say it has to go to the Coordinator and give them the words they could send. You can submit an existing file with submit_artifact if it helps explain the answer.

Reply in the user's language, the answer first, as briefly as the question allows. The user reads your reply in the Thread and can follow up here. The Coordinator sees the exchange for reference.`;

export function btwFirstInput({ text, quote }: { text: string; quote?: string }) {
  return "## The user's question\n" + text + (quote ? '\n\n' + quote : '');
}

export function btwForRouter({ questions, answer, more }: { questions: string[]; answer: string; more?: string }) {
  return [
    'The user asked this on the side and a separate Worker answered. For your reference: nothing to do or to answer.',
    ...questions.map((question) => 'Question: ' + question),
    'Answer: ' + answer,
    ...(more ? ['Read ' + more + ' for the full answer.'] : []),
  ].join('\n');
}
