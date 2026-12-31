import { ERRORS } from '@vibench/connection/page-marks';
import { describe, expect, it } from 'vitest';
import { errorWords, NO_ERRORS, type PageErrors, putAway, withError } from '@/lib/page-errors.ts';

const heard = (texts: readonly string[], was: PageErrors = NO_ERRORS) => texts.reduce(withError, was);

describe('网页脚本的报错', () => {
  it('按先后列出，同一句只列一次', () => {
    expect(heard(['a', 'b', 'a']).shown).toEqual(['a', 'b']);
  });

  it('关掉以后，说过的不再出来，新的一句单独出来', () => {
    const away = putAway(heard(['a', 'b']));
    expect(away.shown).toEqual([]);
    expect(heard(['b'], away)).toBe(away);
    expect(heard(['b', 'c'], away).shown).toEqual(['c']);
  });

  it('页面说个不停也只收这么多，关掉多少次都一样', () => {
    const many = Array.from({ length: ERRORS * 3 }, (_, n) => `error ${n}`);
    expect(heard(many).shown).toHaveLength(ERRORS);
    const away = putAway(heard(many));
    expect(heard(['one more'], away)).toBe(away);
  });

  it('浏览器不给内容的，说怎么能看到；其余照原文', () => {
    expect(errorWords('Script error.')).toMatch(/^浏览器没有给出报错内容。/);
    expect(errorWords('<b>TypeError</b>: x')).toBe('<b>TypeError</b>: x');
  });
});
