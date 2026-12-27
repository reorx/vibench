// The JSON of the server's HTTP API and push channel, as a client reads it: the one TypeScript
// definition the server's output mapping and the web share. kb/docs/server-api.md describes the
// rules around it.
//
// - Types only. Nothing here checks a value at runtime, and nothing depends on the server, the
//   database or React.
// - Value sets that may grow are Open: a client meets values added after it was built. Their known
//   values are exported as closed types for the server, which sends only those.
// - The web only talks to a server of its own API_VERSION (@vibench/connection/version), so a field
//   the server always sends is required, also when servers before it did not send it. Only a type
//   that just /agent/v1 answers with, which the command line reads without that check, keeps such a
//   field optional, and says so.
// - The server may send more than is listed (bookkeeping on items such as `continuation` or
//   `answerDelivery`); a client does not rely on it.
//
// The dispatcher's protocol is another boundary, in @vibench/protocol.

export type { UsagePageRequest } from './usage.ts';
export type * from './page-perf.ts';
export type * from './context.ts';
export type * from './common.ts';
export type * from './herdr.ts';
export type * from './monitor.ts';
export type * from './issues.ts';
export type * from './sessions.ts';
export type * from './requests.ts';
export type * from './items.ts';
export type * from './attachments.ts';
export type * from './verification.ts';
export type * from './submissions.ts';
export type * from './stream.ts';
export type * from './activities.ts';
export type * from './workbench.ts';
export type * from './worktrees.ts';
export type * from './prompts.ts';
export type * from './agent.ts';
export type * from './follow-ups.ts';
export type * from './claude-runtime.ts';
export type * from './claude-api.ts';
export type * from './agent-directory.ts';
export type * from './appearance.ts';
export type * from './folders.ts';

export type * from './auth.ts';
export type * from './cli-clients.ts';

export type * from './push.ts';
export type * from './notifications.ts';

export type * from './version.ts';
export type * from './agent-presets.ts';
export type * from './coordinators.ts';
export type * from './work-report.ts';
export type * from './deck.ts';
export type * from './projects.ts';
export type * from './setup-guide.ts';
export type * from './permissions.ts';
export type * from './storage.ts';
