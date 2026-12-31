import { describe, expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import {
  emptyBroadcast,
  fillStart,
  mentionCandidates,
  mentionedAtStart,
  mentionQuery,
  mentionWorker,
  slashCandidates,
} from '../src/lib/coordinator-mention.ts';

// The candidates of the Router's input (web.md P8): only an `@` at the very start, with the caret in
// that stretch, asks for them. Whom the words go to is the Server's to say.

describe('mentionQuery：开头的 @ 那一段，光标在里面时取到的字', () => {
  it('开头是 @、光标在这一段里：给出整段去掉 @', () => {
    expect(mentionQuery('@', 1)).toBe('');
    expect(mentionQuery('@se', 3)).toBe('se');
    expect(mentionQuery('@search-api 先停一下', 3)).toBe('search-api');
    expect(mentionQuery('@search-api 先停一下', 11)).toBe('search-api');
    expect(mentionQuery('@se\n下一行', 2)).toBe('se');
  });

  it('光标在 @ 前面、在这一段之后，或者 @ 不在开头：没有', () => {
    expect(mentionQuery('@se', 0)).toBeNull();
    expect(mentionQuery('@search-api 先停一下', 12)).toBeNull();
    expect(mentionQuery('先看 @se', 6)).toBeNull();
    expect(mentionQuery(' @se', 4)).toBeNull();
    expect(mentionQuery('', 0)).toBeNull();
  });

  it('任意文字和光标：只在光标落在开头的 @ 那一段里时有结果，结果就是那一段去掉 @', () => {
    const char = fc.constantFrom('@', 'a', 'b', '-', ' ', '\n', '\t', '中', '　');
    const draw = fc
      .array(char, { maxLength: 12 })
      .map((chars) => chars.join(''))
      .chain((text) => fc.record({ text: fc.constant(text), caret: fc.integer({ min: 0, max: text.length }) }));
    fc.assert(
      fc.property(draw, ({ text, caret }) => {
        const found = /\s/u.exec(text);
        const end = found ? found.index : text.length;
        const inside = text.startsWith('@') && caret >= 1 && caret <= end;
        expect(mentionQuery(text, caret)).toBe(inside ? text.slice(1, end) : null);
      }),
    );
  });
});

describe('fillStart：选中的名字换掉开头那一段', () => {
  it('换成 @名字 加一个空格，光标在空格后面；后面已经有空白就不再加', () => {
    expect(fillStart('@se', '@search-api')).toEqual({ text: '@search-api ', caret: 12 });
    expect(fillStart('@se 先停一下', '@search-api')).toEqual({ text: '@search-api 先停一下', caret: 12 });
    expect(fillStart('@\n第二行', '@b')).toEqual({ text: '@b\n第二行', caret: 3 });
  });
});

describe('mentionWorker：从 Thread 点名保留草稿', () => {
  const mention = (text: string) => mentionWorker(text, 'guide', [{ name: 'guide' }, { name: 'old' }]);

  it('只替换开头已有的 Worker 名字，其余内容逐字保留', () => {
    expect(mention('')).toBe('@guide ');
    expect(mention('帮我看下 5xx 日志')).toBe('@guide 帮我看下 5xx 日志');
    expect(mention('@old\n  第二行 ')).toBe('@guide\n  第二行 ');
    expect(mention('@old')).toBe('@guide ');
    expect(mention('@old：看这里')).toBe('@guide @old：看这里');
  });

  it('任意草稿重复点名不变，正文始终保留', () => {
    fc.assert(
      fc.property(fc.string(), fc.constantFrom('', '@old ', '@guide\t', '@other ', '  '), (body, prefix) => {
        const text = prefix + body;
        const sent = mention(text);
        expect(mention(sent)).toBe(sent);
        expect(sent).toBe(
          /^@(guide|old)(?=\s|$)/u.test(text)
            ? text.replace(/^@\S+$/u, '@guide ').replace(/^@old/u, '@guide')
            : '@guide ' + text,
        );
      }),
    );
  });
});

describe('mentionCandidates：名字以这几个字开头的 active Worker', () => {
  const workers = [
    { name: 'search-api', role: 'execute', status: 'active' },
    { name: 'search-index', role: null, status: 'active' },
    { name: 'search-old', role: 'execute', status: 'archived' },
    { name: 'helper', role: 'advisor', status: 'active' },
  ];

  it('按原来的顺序，归档的不列', () => {
    expect(mentionCandidates(workers, 'search')).toEqual([
      { name: 'search-api', role: 'execute' },
      { name: 'search-index', role: null },
    ]);
    expect(mentionCandidates(workers, '')).toHaveLength(3);
    expect(mentionCandidates(workers, 'x')).toEqual([]);
  });
});

describe('slashCandidates：开头的 / 列出 /recap、/overview，打完整了就收起', () => {
  const names = (text: string, caret = text.length) => slashCandidates(text, caret).map(({ name }) => name);

  it('开头是 /、光标在这一段里、还没打完整：列出来，带一句说明', () => {
    expect(slashCandidates('/', 1)).toEqual([
      { name: '/recap', about: '总结你上次发消息之后的事。后面可以写从什么时候开始' },
      { name: '/overview', about: '看所有工作现在各到哪了、在等谁。后面可以写侧重看什么' },
      { name: '/btw', about: '顺便问一句，不打断 Coordinator。后面写要问的问题' },
      { name: '/broadcast_model', about: '调整所有开着的 Coordinator 的模型。后面写改动要求，确认后才广播' },
    ]);
    expect(names('/broad')).toEqual(['/broadcast_model']);
    expect(names('/rec')).toEqual(['/recap']);
    expect(names('/re 从昨天', 2)).toEqual(['/recap']);
    expect(names('/ov')).toEqual(['/overview']);
  });

  it('只列给出的几个：还没说过话时没有 /recap', () => {
    expect(names('/')).toEqual(['/recap', '/overview', '/btw', '/broadcast_model']);
    expect(slashCandidates('/', 1, new Set(['overview'])).map(({ name }) => name)).toEqual(['/overview']);
    expect(slashCandidates('/', 1, new Set())).toEqual([]);
  });

  it('打完整了、打成别的、不在最开头、光标不在这一段里：不列', () => {
    expect(names('/recap')).toEqual([]);
    expect(names('/recap 1 小时前到现在', 3)).toEqual([]);
    expect(names('/recapxx')).toEqual([]);
    expect(names('/x')).toEqual([]);
    expect(names('先 /rec')).toEqual([]);
    expect(names(' /rec')).toEqual([]);
    expect(names('/rec', 0)).toEqual([]);
    expect(names('/re 从昨天', 6)).toEqual([]);
    expect(names('')).toEqual([]);
    expect(names('/Rec')).toEqual([]);
  });

  it('只有裸命令和空白要求拦截，补全保留原文', () => {
    fc.assert(
      fc.property(fc.string(), (suffix) => {
        const text = '/broadcast_model ' + suffix;
        expect(emptyBroadcast(text)).toBe(!suffix.trim());
        expect(emptyBroadcast(' ' + text)).toBe(false);
        expect(fillStart('/bro ' + suffix, '/broadcast_model')).toEqual({ text, caret: 17 });
      }),
      { seed: 4312 },
    );
    expect(emptyBroadcast('/broadcast_model')).toBe(true);
    expect(emptyBroadcast('/broadcast_models')).toBe(false);
  });

  it('选中后换成 /recap 加一个空格，后面已经写的留着', () => {
    expect(fillStart('/re', '/recap')).toEqual({ text: '/recap ', caret: 7 });
    expect(fillStart('/re 从昨天', '/recap')).toEqual({ text: '/recap 从昨天', caret: 7 });
  });
});

it('开头的 @名字：和真实的 Coordinator 读得一样', async () => {
  const modulePath = new URL('../../../packages/coordinator/src/control/address.ts', import.meta.url).pathname;
  const { mentionedName } = await import(modulePath);
  const text = fc
    .tuple(
      fc.constantFrom('@', '@@', ' @', ''),
      fc.oneof(
        fc.constantFrom('search-api', 'a1', 'user', 'router', 'Search', 'x-', '9a', 'a'.repeat(33), 'b2b', '名字', ''),
        fc.string({ maxLength: 6 }),
      ),
      fc.constantFrom('', ' ', '\n', '：', ' 看看', ',', '\u00a0x'),
    )
    .map((parts) => parts.join(''));
  fc.assert(
    fc.property(text, (words) => {
      expect(mentionedAtStart(words)).toBe(mentionedName(words));
    }),
  );
});
