import { ERRORS } from '@vibench/connection/page-marks';

// The errors of the scripts of a web page shown in the viewer, as the page tells of them (packages/connection
// page/errors.ts). The page is an Agent's and can say anything, as often as it likes: only so many are taken, and their
// words are text and nothing else.

export interface PageErrors {
  /** All the page said, also what was put away: said again it is not news. */
  heard: readonly string[];
  shown: readonly string[];
}

export const NO_ERRORS: PageErrors = { heard: [], shown: [] };

export function withError(was: PageErrors, text: string): PageErrors {
  if (was.heard.length >= ERRORS || was.heard.includes(text)) return was;
  return { heard: [...was.heard, text], shown: [...was.shown, text] };
}

export const putAway = ({ heard }: PageErrors): PageErrors => ({ heard, shown: [] });

/** Safari says only this of whatever a script threw in the sandbox, and every browser of a script from another site. */
export const isSilent = (text: string): boolean => /^Script error\.?$/.test(text);

export const errorWords = (text: string): string =>
  isSilent(text) ? '浏览器没有给出报错内容。如果是在 Safari 或 iPhone 上看，换电脑上的 Chrome 打开就能看到' : text;
