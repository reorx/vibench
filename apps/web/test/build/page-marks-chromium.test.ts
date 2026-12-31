import { markDocument } from '@vibench/connection/mark-document';
import { chromium } from 'playwright';
import { describe, expect, it } from 'vitest';
import { checkPageMarks } from './page-marks-checks.ts';

describe('标注脚本（Chromium）', () => {
  checkPageMarks(chromium);

  // What it is for only Safari on an iPhone does (KI-219); WebKit on a Mac does not know the property.
  it('不许浏览器自动放大字号，内层的网页也一样；页面自己写了就用它的；页面里不多出元素', async () => {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const sizes = async (html: string) => {
        await page.setContent(markDocument(html));
        return Promise.all(
          page.frames().map((frame) =>
            frame.evaluate(() => [
              getComputedStyle(document.body).getPropertyValue('-webkit-text-size-adjust'),
              document.querySelectorAll('style, link').length,
            ]),
          ),
        );
      };
      const own = '<style>html{-webkit-text-size-adjust:80%}</style>';
      expect(await sizes('<!doctype html><p>1</p><iframe srcdoc="<!doctype html><p>2</p>"></iframe>')).toEqual([
        ['100%', 0],
        ['100%', 0],
      ]);
      expect(await sizes(`<!doctype html>${own}<p>1</p>`)).toEqual([['80%', 1]]);
    } finally {
      await browser.close();
    }
  });
});
