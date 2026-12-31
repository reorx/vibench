// The address of what is shown (after #, so that the service has one page), and what is read from the service.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Progress } from '../src/run/runner.ts';

// ---- addresses ----

export type Query = Record<string, string | undefined>;

export function href(path: readonly string[], query: Query = {}): string {
  const q = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) if (value) q.set(name, value);
  const tail = q.size ? `?${q}` : '';
  return `#/${path.map(encodeURIComponent).join('/')}${tail}`;
}

export interface Route {
  hash: string;
  path: string[];
  query: URLSearchParams;
}

function parse(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?');
  return { hash, path: path.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(query) };
}

/** Where each address was left, to come back to the same place. */
const positions = new Map<string, number>();
let wanted: number | null = null;
let last = location.hash;
const moved = new Set<() => void>();

addEventListener('hashchange', () => {
  positions.set(last, scrollY);
  last = location.hash;
  moved.forEach((tell) => tell());
});
// The back and forward buttons come back to where the page was left.
addEventListener('popstate', () => (wanted = positions.get(location.hash) ?? 0));

/** Goes back to an address as it was left. */
export const restoreNext = (to: string) => (wanted = positions.get(to) ?? 0);

/** Changes the address without a new entry to go back to, keeping the place unless told otherwise. */
export function replace(to: string, top = false): void {
  history.replaceState(null, '', to);
  last = location.hash;
  if (top) wanted = 0;
  else wanted = scrollY;
  moved.forEach((tell) => tell());
}

const subscribe = (tell: () => void) => {
  moved.add(tell);
  return () => void moved.delete(tell);
};

export function useRoute(): Route {
  return parse(useSyncExternalStore(subscribe, () => location.hash));
}

/** Once what an address shows is there, puts the page where it should be. */
export function useScroll(hash: string, ready: boolean): void {
  useLayoutEffect(() => {
    if (!ready) return;
    scrollTo(0, wanted ?? 0);
    wanted = null;
  }, [hash, ready]);
}

// ---- reading ----

const read = new Map<string, unknown>();
let version = 0;
const changed = new Set<() => void>();

/** After a write, everything is read again. */
export function forget(): void {
  read.clear();
  version++;
  changed.forEach((tell) => tell());
}

const subscribeData = (tell: () => void) => {
  changed.add(tell);
  return () => void changed.delete(tell);
};

async function ask(url: string): Promise<unknown> {
  const response = await fetch(url);
  const body = await response.json();
  if (!response.ok) throw new Error((body as { error?: string }).error ?? response.statusText);
  return body;
}

export interface Loaded<T> {
  data?: T;
  error?: string;
}

export function useData<T>(url: string | null): Loaded<T> {
  const now = useSyncExternalStore(subscribeData, () => version);
  const [state, setState] = useState<{ url: string | null; error?: string; count: number }>({ url: null, count: 0 });
  // What this address last gave: shown while it is read again, so that a change elsewhere does not blank the page.
  const last = useRef<{ url: string; data: unknown } | null>(null);
  useEffect(() => {
    if (url === null || read.has(url)) return;
    let stale = false;
    ask(url).then(
      (data) => {
        if (stale) return;
        read.set(url, data);
        setState((s) => ({ url, count: s.count + 1 }));
      },
      (error: Error) => !stale && setState((s) => ({ url, error: error.message, count: s.count + 1 })),
    );
    return () => void (stale = true);
  }, [url, now]);
  if (url === null) return {};
  if (read.has(url)) last.current = { url, data: read.get(url) };
  const data = last.current?.url === url ? (last.current.data as T) : undefined;
  return { data, error: state.url === url ? state.error : undefined };
}

/** A request that changes something or asks the service to think; a refusal is thrown with its words. */
export async function post<T>(url: string, body: unknown): Promise<T> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? response.statusText);
  return answer;
}

/** Has the service work something out, changing nothing: again whenever what is asked changes. null: not now. */
export function useAsked<T>(url: string, body: object | null): Loaded<T> {
  const asked = body && JSON.stringify(body);
  const now = useSyncExternalStore(subscribeData, () => version);
  const [state, setState] = useState<Loaded<T> & { asked?: string }>({});
  useEffect(() => {
    if (asked === null) return;
    let stale = false;
    // Not for every letter of a text being pasted or typed.
    const timer = setTimeout(() => {
      post<T>(url, JSON.parse(asked)).then(
        (data) => !stale && setState({ asked, data }),
        (error: Error) => !stale && setState({ asked, error: error.message }),
      );
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [url, asked, now]);
  return asked !== null && state.asked === asked ? state : {};
}

/** A write after which what was read no longer holds. */
export async function send<T = unknown>(url: string, body: unknown): Promise<T> {
  const answer = await post<T>(url, body);
  forget();
  return answer;
}

// ---- runs under way ----

let progress: readonly Progress[] = [];
let stream: EventSource | null = null;
let seen: string | null = null;
const told = new Set<() => void>();

/** What of the runs changes what the page has read: a run starting or ending, and each answer of a trial. */
const signature = (runs: readonly Progress[]) =>
  runs
    .map((p) => `${p.run} ${p.status}${p.purpose === 'try' ? ` ${p.done + p.unjudged} ${p.errors}` : ''}`)
    .join('\n');

function listen() {
  stream = new EventSource('/api/progress');
  stream.onmessage = (event) => {
    progress = JSON.parse(event.data as string) as Progress[];
    const now = signature(progress);
    if (seen !== null && now !== seen) forget();
    seen = now;
    told.forEach((tell) => tell());
  };
}

/** Every run the service took up, the newest first, as it is now. */
export function useProgress(): readonly Progress[] {
  return useSyncExternalStore(
    (tell) => {
      if (!stream) listen();
      told.add(tell);
      return () => void told.delete(tell);
    },
    () => progress,
  );
}
