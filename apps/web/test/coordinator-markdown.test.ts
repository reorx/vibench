import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GoQuestion, Inline, Rich } from '../src/features/coordinator/parts.tsx';
import Markdown from '../src/components/Markdown.tsx';
import { rehypeLastWords } from '../src/lib/coordinator-markdown.ts';
import { idle, worker } from '../src/storybook/coordinator/build.ts';

// The Router's reply and a Worker's are markdown as the agent wrote it, tables included; the Worker
// names and short IDs written in them stay references.

const workers = [worker('export-core', idle('2026-12-03T08:00:00.000Z'))];
const drawn = (text: string) => renderToStaticMarkup(createElement(Rich, { text, workers }));
const words = (html: string) => html.replace(/<[^>]*>/g, '');

function expectWorkerRef(html: string) {
  const button = html.match(/<button type="button" class="wref"[^>]*>(.*?)<\/button>/s);
  expect(words(button?.[1] ?? '')).toBe('export-core');
}

describe('Rich：回复按 markdown 画', () => {
  const table = [
    '四个任务已建好：',
    '',
    '| 任务 | 内容 | 依赖 |',
    '|---|---|---|',
    '| T1 | 交给 export-core | 无 |',
    '| T2 | CLI `tinyhost pull` | T1 |',
  ].join('\n');

  it('表格画成表格，格子里的短 ID 和 Worker 名字照样是引用', () => {
    const html = drawn(table);
    expect(html).toContain('<table>');
    expect(html).toMatch(/<th>任务<\/th>/);
    expect(html).not.toContain('|---');
    expect(html).toMatch(/<td><span class="ref">T1<\/span><\/td>/);
    expectWorkerRef(html);
    expect(html).toContain('<code>tinyhost pull</code>');
  });

  it('有人接着时，Q 的短 ID 能点过去', () => {
    const html = renderToStaticMarkup(
      createElement(GoQuestion.Provider, { value: () => {} }, createElement(Rich, { text: '见 Q2 和 T2', workers })),
    );
    expect(html).toMatch(/<button type="button" class="ref">Q2<\/button>/);
    expect(html).toMatch(/<span class="ref">T2<\/span>/);
  });

  it('行内代码恰好是 Worker 名字时也是引用，已归档的一样；多一个字都不算', () => {
    expectWorkerRef(drawn('`export-core` 在做'));
    expect(drawn('`export-core` 在做')).not.toContain('<code>');
    const gone = [worker('export-core', null, { status: 'archived' })];
    expectWorkerRef(renderToStaticMarkup(createElement(Rich, { text: '**`export-core`**', workers: gone })));
    for (const code of ['export-core.ts', 'git log export-core', 'export', 'T1'])
      expect(drawn(`\`${code}\``)).toContain(`<code>${code}</code>`);
  });

  describe('单独一行的加粗是小标题，排版按它留间距', () => {
    const leads = (text: string) =>
      [...drawn(text).matchAll(/<p class="lead">(.*?)<\/p>/gs)].map((found) => words(found[1]!));

    it('后面是列表、段落、表格都算，带冒号的也算，里面的短 ID 照样是引用', () => {
      expect(leads('做完了。\n\n**改了什么**\n- 一\n- 二')).toEqual(['改了什么']);
      expect(leads('**没试过的**：\n\n真机。')).toEqual(['没试过的：']);
      expect(leads('**没试过的：**\n\n| 甲 |\n|---|\n| 乙 |')).toEqual(['没试过的：']);
      expect(drawn('**T1 的结果**\n- 一')).toContain('<p class="lead"><strong><span class="ref">T1</span>');
    });

    it('下一行紧接着就是正文时，小标题和正文分成两段，字不少', () => {
      const html = drawn('**没验证**\n真机上的键盘。\n第二行。');
      expect(html).toContain('<p class="lead"><strong>没验证</strong></p>');
      expect(html).toContain('<p>真机上的键盘。\n第二行。</p>');
      expect(leads('**没验证**：\n真机。')).toEqual(['没验证：']);
    });

    it('句子开头的加粗、最后一行的加粗、列表里的加粗都不是', () => {
      expect(leads('**原因**：没人接。\n\n后面。')).toEqual([]);
      expect(leads('**甲** **乙**\n\n后面。')).toEqual([]);
      expect(leads('做完了。\n\n**暂时不需要你做什么。**')).toEqual([]);
      expect(leads('- **甲**\n\n  后面\n\n完。')).toEqual([]);
    });
  });

  it('一段的最后两个字连着标点不拆开，字不变；最后是别的东西、是代码时不动', () => {
    const html = (text: string) =>
      renderToStaticMarkup(createElement(Markdown, { text, rehypePlugins: [rehypeLastWords] }));
    const kept = (text: string) =>
      [...html(text).matchAll(/<span class="last-words">(.*?)<\/span>/gs)].map((found) => found[1]!);
    expect(kept('改完了，等你看。\n\n- 第一条\n- 第二条说明（见上）。\n  - 里面的')).toEqual([
      '你看。', '一条', '见上）。', '面的',
    ]);
    expect(words(html('改完了，等你看。'))).toBe('改完了，等你看。');
    expect(kept('等 `export-core`')).toEqual([]);
    expect(kept('done with it.\n\n好。\n\n```\n代码不动\n```')).toEqual([]);
  });

  it('Inline 的一行里也一样', () => {
    const html = renderToStaticMarkup(createElement(Inline, { text: '`export-core` 跑 `pnpm test`', workers }));
    expectWorkerRef(html);
    expect(html).toContain('<code>pnpm test</code>');
  });

  it('代码块里的名字、短 ID 原样', () => {
    const html = drawn('```\nT1 export-core\n```\n\n```\nexport-core\n```');
    expect(html).not.toContain('wref');
    expect(html).not.toContain('class="ref"');
    expect(words(html)).toContain('T1 export-core');
  });

  it('标题、有序列表、加粗；段内的换行留着', () => {
    const html = drawn('## 结果\n\n1. **一**\n2. 二\n\n第一行\n第二行');
    expect(html).toContain('<h2>结果</h2>');
    expect(html).toContain('<ol>');
    expect(html).toContain('<strong>一</strong>');
    expect(html).toContain('第一行\n第二行');
  });

  it('不替回复里的图片发请求，只写它的说明', () => {
    const html = drawn('![构建图](https://example.com/a.png)');
    expect(html).not.toContain('<img');
    expect(words(html)).toContain('构建图');
  });

  it('正文里的字一个不少（固定种子的随机拼接）', () => {
    const pieces = ['export-core', 'T1', 'Q22', ' ', '中文', '，', 'docs/export-core.md', 'T12x', '(', ')'];
    let seed = 7;
    const next = () => (seed = (seed * 48271) % 2147483647);
    for (let round = 0; round < 200; round += 1) {
      const text = `前${Array.from({ length: 8 }, () => pieces[next() % pieces.length]).join('')}后`;
      expect(words(drawn(text)), `seed 7 round ${round}`).toBe(text);
    }
  });
});
