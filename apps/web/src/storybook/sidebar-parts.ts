import { fireEvent, userEvent, waitFor, within } from 'storybook/test';
import { SIDEBAR_KEY } from '@/lib/sidebar-list.ts';

const LONG = { timeout: 4000 };

/** 「待处理」 open, as this browser remembers it: before the page is drawn. */
export const openWaits = (): void => localStorage.setItem(SIDEBAR_KEY, JSON.stringify({ tab: 'waits' }));

/** The name of the row's link begins with the Coordinator's own, and a group's with its. */
const named = (name: string) => new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

/** The sidebar by its parts, for the stories' checks. */
export function sidebarParts(canvasElement: HTMLElement) {
  // By its class: under a dialog nothing of the page has a role.
  const root = () => canvasElement.querySelector<HTMLElement>('.sb')!;
  const side = () => within(root());
  const drawn = () =>
    waitFor(() => {
      if (!root()) throw new Error('侧栏还没出来');
      return side();
    }, LONG);
  const words = (selector: string) => [...root().querySelectorAll(selector)].map((each) => each.textContent!.trim());
  const more = async (title: string) => (await drawn()).findByRole('button', { name: `「${title}」的操作` }, LONG);
  const row = async (title: string) => (await drawn()).findByRole('link', { name: named(title) }, LONG);
  return {
    root,
    list: () => root().querySelector<HTMLElement>('.sb-list')!,
    tab: (name: 'coordinators' | 'waits') => root().querySelector<HTMLElement>('#sb-tab-' + name)!,
    /** The names of the groups, and of the Coordinators, as they stand. */
    groups: () => [...root().querySelectorAll('.sb-list section')].map((each) => each.ariaLabel),
    rows: () => words('.sb-r .nm'),
    /** What each thing that waits asks. */
    asks: () => words('.sb-td .sb-ask'),
    group: (name: string) => side().getByRole('region', { name }),
    fold: (name: RegExp) => side().getByRole('button', { name }),
    /** One of the two buttons beside the tabs, by what holds now. */
    mode: (name: RegExp) => side().getByRole('button', { name }),
    row,
    wait: async (words: string) => (await drawn()).findByRole('link', { name: new RegExp(words) }, LONG),
    /** The links that say they are what the right side shows. */
    lit: () => [...root().querySelectorAll('.sb-list [aria-current=page]')],
    more,
    choose: async (title: string, item: string) => {
      // ⋯ takes the mouse once that is really over the row; the right button asks for the same menu.
      fireEvent.contextMenu(await row(title));
      await userEvent.click(await side().findByRole('menuitem', { name: item }));
    },
    /** By hand: a script cannot begin the browser's own drag. */
    drag: async (from: Element, to: Element, half: 'above' | 'below') => {
      const dataTransfer = new DataTransfer();
      const send = (node: Element, type: string) => {
        // Measured each time: the rows may still glide to their places.
        const { top, bottom, left } = to.getBoundingClientRect();
        const where = { clientX: left + 8, clientY: half === 'above' ? top + 2 : bottom - 2 };
        node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, ...where }));
      };
      send(from, 'dragstart');
      await waitFor(() => {
        if (!canvasElement.querySelector('.dragged')) throw new Error('还没拖起来');
      });
      send(to, 'dragover');
      send(to, 'drop');
      send(from, 'dragend');
      await waitFor(() => {
        if (canvasElement.querySelector('.dragged')) throw new Error('还没放下');
      });
    },
  };
}
