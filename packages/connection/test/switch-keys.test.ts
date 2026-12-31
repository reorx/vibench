import { expect, it } from 'vitest';
import { onApple, switchOf } from '../src/switch-keys.ts';

type Press = Parameters<typeof switchOf>[0];
const press = (key: string, code: string, parts: Partial<Press> = {}): Press => ({
  ...{ key, code, keyCode: 0, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false },
  ...parts,
});
const tab = (parts: Partial<Press>) => press('Tab', 'Tab', parts);
const e = (parts: Partial<Press>) => press('e', 'KeyE', parts);
const [ctrlKey, metaKey, shiftKey] = [true, true, true];

it('Ctrl+Tab 在哪个系统都认，按住的是 Ctrl；加 Shift 往上', () => {
  for (const mac of [true, false]) {
    expect(switchOf(tab({ ctrlKey }), mac)).toEqual({ by: 1, hold: 'Control' });
    expect(switchOf(tab({ ctrlKey, shiftKey }), mac)).toEqual({ by: -1, hold: 'Control' });
    expect(switchOf(tab({}), mac)).toBeNull();
    expect(switchOf(tab({ metaKey }), mac)).toBeNull();
  }
});

it('Mac 上是 ⌘E，别处是 Ctrl+E；换了输入法打出别的字也认', () => {
  expect(switchOf(e({ metaKey }), true)).toEqual({ by: 1, hold: 'Meta' });
  expect(switchOf(press('´', 'KeyE', { metaKey, shiftKey }), true)).toEqual({ by: -1, hold: 'Meta' });
  expect(switchOf(e({ ctrlKey }), true)).toBeNull();
  expect(switchOf(e({ ctrlKey }), false)).toEqual({ by: 1, hold: 'Control' });
  expect(switchOf(e({ metaKey }), false)).toBeNull();
  expect(switchOf(e({}), true)).toBeNull();
});

it('输入法拼字中、多按了别的修饰键都不认', () => {
  for (const extra of [{ isComposing: true }, { keyCode: 229 }, { altKey: true }]) {
    expect(switchOf(tab({ ctrlKey, ...extra }), true)).toBeNull();
    expect(switchOf(e({ metaKey, ...extra }), true)).toBeNull();
  }
  for (const mac of [true, false]) {
    expect(switchOf(tab({ ctrlKey, metaKey }), mac)).toBeNull();
    expect(switchOf(e({ ctrlKey, metaKey }), mac)).toBeNull();
  }
});

it('Mac 和带键盘的 iPad 用 ⌘', () => {
  expect(['MacIntel', 'iPad'].map(onApple)).toEqual([true, true]);
  expect(['Win32', 'Linux x86_64'].map(onApple)).toEqual([false, false]);
});
