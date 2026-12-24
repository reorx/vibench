// README and CHANGELOG are read on GitHub, where a link to a file that is not public leads nowhere.
import { posix } from 'node:path';

const OWN = /^https:\/\/github\.com\/reorx\/vibench\/(?:blob|tree|raw)\/(?:master|HEAD)\//;
const targets = [
  /\]\(\s*<?([^)\s>]+)/g, // [text](target "title")
  /^\s{0,3}\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm, // [text]: target
  /\s(?:src|href)="([^"]+)"/g,
];

/** The links of `file` to a place in the repository that is not among its `paths`. */
export function brokenLinks(file: string, text: string, paths: string[]): string[] {
  const there = new Set(paths);
  const known = (path: string) => there.has(path) || paths.some((each) => each.startsWith(path + '/'));
  const body = text.replace(/^```.*?^```/gms, '').replace(/`[^`\n]*`/g, '');
  const found = targets.flatMap((pattern) => [...body.matchAll(pattern)].map((hit) => hit[1]));
  return [...new Set(found)].filter((target) => {
    const own = OWN.test(target);
    if (!own && /^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(target)) return false;
    const path = decodeURI(target.replace(OWN, '').replace(/[?#].*$/, ''));
    const from = own || path.startsWith('/') ? '.' : posix.dirname(file);
    const place = posix.join(from, path).replace(/\/$/, '');
    return place !== '.' && !known(place);
  });
}
