import { expect, fireEvent, waitFor, within } from 'storybook/test';

const LONG = { timeout: 4000 };
const named = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

/** The main pages of a phone by their parts, for the stories' checks (features/sidebar/PhoneShell.tsx). */
export function phoneParts() {
  const page = () => within(document.body);
  const list = () => document.querySelector<HTMLElement>('.ph-list')!;
  const words = (selector: string) => [...list().querySelectorAll(selector)].map((each) => each.textContent!.trim());
  const row = (title: string) => page().findByRole('link', { name: named(title) }, LONG);
  return {
    page,
    list,
    tab: (name: 'Coordinators' | '待处理') => page().findByRole('tab', { name: new RegExp(name) }, LONG),
    groups: () => [...list().querySelectorAll('section')].map((each) => each.ariaLabel),
    rows: () => words('.sb-r .nm'),
    asks: () => words('.sb-td .sb-ask'),
    row,
    wait: (asks: string) => page().findByRole('link', { name: new RegExp(asks) }, LONG),
    /** A finger down on the row that stays there; what `lift` returns is it let go, and the click that comes with it. */
    press: async (title: string) => {
      const node = await row(title);
      const { left, top } = node.getBoundingClientRect();
      const at = { clientX: left + 60, clientY: top + 20, isPrimary: true, button: 0, pointerType: 'touch' };
      fireEvent.pointerDown(node, at);
      return {
        move: (by: number) => fireEvent.pointerMove(node, { ...at, clientY: at.clientY + by }),
        lift: () => {
          fireEvent.pointerUp(node, at);
          fireEvent.click(node, at);
        },
      };
    },
    /**
     * A project's name held until it can be dragged. By hand: a script cannot begin the browser's own drag. `over`
     * moves the finger to a part of the page, so far below its top. For a project give its section: its name and
     * rows may still glide, the section stands where it will be.
     */
    lift: async (name: string) => {
      const from = [...list().querySelectorAll('section')].find((each) => each.ariaLabel === name)!.firstElementChild!;
      const dataTransfer = new DataTransfer();
      const send = (node: Element, type: string, clientY: number) =>
        node.dispatchEvent(
          new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: 80, clientY }),
        );
      const { top } = from.getBoundingClientRect();
      send(from, 'dragstart', top + 20);
      await waitFor(() => expect(from).toHaveClass('dragged'));
      // As the browser goes on telling of the finger, until the page takes it.
      await waitFor(() => expect(send(from, 'dragover', top + 20)).toBe(false));
      let last = { on: from as Element, below: 20 };
      const at = () => last.on.getBoundingClientRect().top + last.below;
      return {
        over: (on: Element, below: number) => {
          last = { on, below };
          send(on, 'dragover', at());
        },
        drop: async () => {
          send(last.on, 'drop', at());
          send(from, 'dragend', at());
          await waitFor(() => expect(list().querySelector('.dragged')).toBeNull());
        },
        /** The browser gave it up: an end without a drop. */
        cancel: async () => {
          send(from, 'dragend', at());
          await waitFor(() => expect(list().querySelector('.dragged')).toBeNull());
        },
      };
    },
    /** Nothing is wider than the screen. */
    fits: () => {
      for (const element of document.querySelectorAll('.ph, .ph-list, .ph-tabs button, .ph-sheet, .dk-page, .pm-body'))
        expect(element.scrollWidth, element.className).toBeLessThanOrEqual(element.clientWidth + 1);
    },
    gone: (query: () => Element | null) => waitFor(() => expect(query()).toBeNull(), LONG),
  };
}
