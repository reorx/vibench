import { stripPageMetas } from './artifact-page.ts';

// Follow isPageFragment through leading comments, including the short forms. Avoid a literal comment
// opener in the script itself and avoid backtracking over long sequences of comments without a doctype.
function afterDoctype(page: string): number {
  let at = page.startsWith('\uFEFF') ? 1 : 0;
  for (;;) {
    at += /^[\t\n\f\r ]*/.exec(page.slice(at))![0].length;
    if (!/^<\x21--/.test(page.slice(at))) break;
    const end = page.indexOf('-->', at + 2);
    if (end < 0) return 0;
    at = end + 3;
  }
  const declaration = /^<!doctype\b[^>]*>/i.exec(page.slice(at));
  return declaration ? at + declaration[0].length : 0;
}

/** Before the page's own scripts, without putting it in quirks mode. A copied frame may already have it. */
export function insertMarks(page: string, script: string): string {
  const start = afterDoctype(page);
  if (page.startsWith(script, start)) return page;
  return page.slice(0, start) + script + stripPageMetas(page.slice(start));
}
