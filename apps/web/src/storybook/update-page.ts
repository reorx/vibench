import { expect, userEvent, waitFor, within } from 'storybook/test';
import { UPDATE_MARKS_KEY } from '@/lib/update-marks.ts';
import { unsavedEdits, updateMarks } from './runtime.ts';
import { PUT_OFF, type Shows, type UpdateScene } from './scenes/update.ts';

// What a page says of an update of Vibench, read off the page for the stories and the browser tests of it.

const LONG = { timeout: 4000 };
const body = () => within(document.body);
const words = (element: Element | null | undefined) => element?.textContent?.trim();

export const place = {
  strip: () => document.querySelector<HTMLElement>('.u-strip'),
  chip: () => document.querySelector<HTMLElement>('.u-chip'),
  card: () => document.querySelector<HTMLElement>('.u-card'),
  dot: () => document.querySelector<HTMLElement>('[data-slot="update-dot"]'),
  panel: () => document.querySelector<HTMLElement>('.u-panel'),
};

/** The marks and what is not saved of a scene; for a story's beforeEach, after the page was reset. */
export function arrange({ putOff, unsaved }: UpdateScene): (() => void) | undefined {
  if (putOff) {
    localStorage.setItem(UPDATE_MARKS_KEY, JSON.stringify({ asked: PUT_OFF }));
    updateMarks.reset();
  }
  return unsaved && unsavedEdits.hold(unsaved);
}

export async function openMenu(): Promise<HTMLElement> {
  await userEvent.click(await body().findByRole('button', { name: '导航与账号' }, LONG));
  return body().findByRole('menu', undefined, LONG);
}

const menuRow = (menu: HTMLElement) => menu.querySelector<HTMLElement>('.u-row');
/** 「Vibench 1.3.1 检查更新」: the line, and the small words at its end. */
const rowWords = (row: HTMLElement | null) =>
  row
    ? [...row.childNodes]
        .map((node) => node.textContent)
        .filter(Boolean)
        .join(' ')
    : undefined;

/** Nothing is past an edge of the window, and the line across the top has its one height. */
export function fits(phone: boolean): void {
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  for (const [name, find] of Object.entries(place)) {
    const box = find()?.getBoundingClientRect();
    if (!box) continue;
    expect(box.left, name).toBeGreaterThanOrEqual(0);
    expect(box.right, name).toBeLessThanOrEqual(window.innerWidth);
    if (name === 'strip') expect(box.height).toBe(phone ? 60 : 56);
  }
  const strip = place.strip();
  if (strip) {
    const title = strip.querySelector('b')!;
    expect(title.scrollWidth, title.textContent).toBeLessThanOrEqual(title.clientWidth);
  }
}

/** Whether what the page says is this scene's, in each place: no more, and only one of them asks. */
export async function says({ strip, chip, card, dot, panel, row }: Shows): Promise<void> {
  const phone = window.innerWidth < 768;
  await waitFor(() => {
    expect({
      strip: words(place.strip()?.querySelector('.t > b')),
      detail: words(place.strip()?.querySelector('.t > span')),
      card: words(place.card()?.querySelector('b')),
      chip: place.chip()?.getAttribute('aria-label') ?? undefined,
      dot: place.dot() !== null,
    }).toEqual({ strip: (phone && strip?.[3]) || strip?.[0], detail: strip?.[phone ? 2 : 1], card, chip: chip?.[0], dot: dot === true });
  }, LONG);
  const shown = place.chip();
  if (chip && shown) {
    const narrow = phone || shown.closest('.crumbs') !== null;
    expect(shown.innerText.trim()).toBe(chip[narrow ? 1 : 0]);
  }
  fits(phone);
  if (row !== undefined) {
    const menu = await openMenu();
    await waitFor(() => expect(rowWords(menuRow(menu))).toBe(row), LONG);
    fits(phone);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(body().queryByRole('menu')).toBeNull());
  }
  if (panel && (await openPanel(phone))) {
    const [title, ...buttons] = panel;
    const dialog = await body().findByRole('dialog', { name: title }, LONG);
    // Enter pressed on the way in presses none of its buttons.
    expect(document.activeElement).toBe(dialog);
    const drawn = within(dialog)
      .getAllByRole('button')
      .filter((button) => button.checkVisibility())
      .map(words)
      .filter(Boolean);
    // Looking again is an extra beside a new version, and the phone leaves it out there.
    const extra = phone && title.endsWith('可以更新') ? '检查更新' : undefined;
    expect(drawn).toEqual(buttons.filter((label) => label !== extra));
    fits(phone);
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(place.panel()).toBeNull());
  }
}

/** By the line, else the chip, else the menu. False where the page has no way to it: a desktop's line has its buttons. */
async function openPanel(phone: boolean): Promise<boolean> {
  const strip = place.strip();
  if (strip) {
    const more = [...strip.querySelectorAll('button')].find((button) =>
      phone ? button.matches('.line') : ['详细信息', '更新了什么'].includes(words(button) ?? ''),
    );
    if (more) await userEvent.click(more);
    return more !== undefined;
  }
  const chip = place.chip();
  if (chip) {
    await userEvent.click(chip);
    return true;
  }
  const menu = await openMenu();
  await waitFor(() => expect(menuRow(menu)).not.toBeNull(), LONG);
  await userEvent.click(menuRow(menu)!);
  return true;
}
