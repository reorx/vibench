// How a model is written wherever one is named: [agent/]model[:effort]. A slash says whose the model is, the colon stands
// before the effort. Up to 1.6.1 the effort stood after a slash too. That is not read any more: the update turns what is
// written into colons once, and going back turns it into slashes (kb/plans/2026-12-25-pi-support/notation.md).

const EFFORTS = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/** Read again it names this very choice. */
export function modelText({
  agent,
  model,
  effort,
}: {
  agent: string;
  model: string | null;
  effort: string | null;
}): string {
  return [agent, model].filter(Boolean).join('/') + (effort ? ':' + effort : '');
}

/** The last `from` becomes `to`, when an effort follows it and a model stands before it. */
function turn(entry: string, from: '/' | ':', to: '/' | ':'): string {
  const at = entry.lastIndexOf(from);
  const [model, word] = [entry.slice(0, Math.max(at, 0)), entry.slice(at + 1)];
  // codex/high was the model "high" of Codex, not Codex with an effort.
  const none = !model || /^(?:claude|codex|agy)$/i.test(model) || /^pi\//i.test(entry);
  return none || !EFFORTS.has(word.toLowerCase()) ? entry : model + to + word;
}

/** opus/high → opus:high: only the slash before an effort. pi/… stays. */
export function toColon(entry: string): string {
  return turn(entry, '/', ':');
}

/**
 * How an entry refused for the slash before its effort is to be written, one of Pi's too: those the update leaves, the
 * versions with a slash never read them. Pi has off as well.
 */
export function withColon(entry: string): string {
  if (!/^pi\//i.test(entry)) return toColon(entry);
  const at = entry.lastIndexOf('/');
  const word = entry.slice(at + 1).toLowerCase();
  // pi/high names a model "high".
  return at > 2 && (EFFORTS.has(word) || word === 'off') ? entry.slice(0, at) + ':' + entry.slice(at + 1) : entry;
}

/** The provider an entry of Pi's names: anthropic in pi/anthropic/opus. Without one, any that has the model. */
export function writtenProvider(entry: string): string | undefined {
  return /^pi\/([^/:]+)\/./i.exec(entry)?.[1];
}

/** The way back, for a version from before the colon: only the colon before an effort. pi/… stays: that version does not know it. */
export function toSlash(entry: string): string {
  return turn(entry, ':', '/');
}
