import { ERROR_LIMIT, ERRORS } from '../src/page-marks.ts';

// The errors nothing in the page took care of, for the viewer to show: without it only the browser's console has them, and
// to the user a button just does nothing. Each is told once, in the browser's words, those of the frames within too.

const known = new Set<string>();
/** Whoever is around the page listens to it only once it said ready: until then they are kept. */
let tell: ((text: string) => void) | null = null;

export function toldError(words: string): void {
  const text = words.slice(0, ERROR_LIMIT);
  if (!text.trim() || known.has(text) || known.size >= ERRORS) return;
  known.add(text);
  tell?.(text);
}

export function tellErrors(to: (text: string) => void): void {
  tell = to;
  known.forEach(to);
}

/** What was thrown need not be an Error, nor one of this window's. */
function wordsOf(reason: unknown): string {
  if (typeof reason !== 'object' || reason === null || !('message' in reason)) return `(in promise) ${String(reason)}`;
  const { name, message } = reason as Error;
  return name ? `${name}: ${message}` : String(message);
}

/** Before any script of the page. */
export function hearErrors(): void {
  // Once every listener of the page had it: what the page takes care of by itself is no error to tell of.
  const heard = (event: Event, words: string) => setTimeout(() => event.defaultPrevented || toldError(words));
  window.addEventListener('error', (event) => {
    // An observer that goes on in the next frame: browsers report it like an error, and nothing is wrong.
    if (!(event instanceof ErrorEvent) || event.message.startsWith('ResizeObserver loop')) return;
    heard(event, event.message.replace(/^Uncaught /, ''));
  });
  window.addEventListener('unhandledrejection', (event) => heard(event, wordsOf(event.reason)));
}
