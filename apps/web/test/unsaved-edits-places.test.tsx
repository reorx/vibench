import { composeStory } from '@storybook/react-vite';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { waitFor, within } from 'storybook/test';
import { paths, v1 } from '@/app/paths.ts';
import { useDialogPrompt } from '@/features/prompt-text/dialog-prompt.tsx';
import updates from '@/features/update/Update.stories.tsx';
import workbench from '@/pages/WorkbenchPage.stories.tsx';
import { device } from '@/storybook/fixtures.ts';
import { unsavedEdits } from '@/storybook/runtime.ts';
import { coordinatorWorld } from '@/storybook/scenes/coordinators.ts';

// Whatever a reload does not bring back says so while it is changed (kb/plans/2026-12-23-in-app-update/pages.md
// 「网页上有没保存的内容时」): an update asks for it to be saved, and never reloads the page under it. Each place is
// changed once, and let go.

const LONG = { timeout: 4000 };
const body = () => within(document.body);
const field = (name: string) => body().findByRole<HTMLInputElement>('textbox', { name }, LONG);
const holds = (kind: 'prompt' | 'edit' | undefined) => waitFor(() => expect(unsavedEdits.current).toBe(kind), LONG);
const open = async (url: string, world = coordinatorWorld()) => {
  await page.viewport(1280, 800);
  await composeStory({ parameters: { url, world } }, updates).run();
  expect(unsavedEdits.current).toBeUndefined();
};
const press = async (name: string | RegExp) => userEvent.click(await body().findByRole('button', { name }, LONG));

let root: Root | undefined;
afterEach(() => {
  root?.unmount();
  root = undefined;
});

/** Opened alone it holds nothing; changed it does; Escape or the button lets it go. */
async function changes(name: string, kind: 'prompt' | 'edit', letGo: () => Promise<unknown>) {
  const input = await field(name);
  expect(unsavedEdits.current).toBeUndefined();
  await userEvent.click(input);
  await userEvent.keyboard('改');
  await holds(kind);
  await letGo();
  await holds(undefined);
}
const escape = () => userEvent.keyboard('{Escape}');

test('Coordinator 改名', async () => {
  await open(paths.coordinator('c-search'));
  await press(/^Issue 全文搜索/);
  await press('改名');
  await changes('名字', 'edit', escape);
});

test('通行密钥改名', async () => {
  const passkey = {
    id: 'pk_1',
    name: 'Atlas 的指纹',
    createdAt: '2026-12-01T00:00:00.000Z',
    lastUsedAt: null,
    usable: true,
  };
  await open(paths.account(), coordinatorWorld({ passkeys: [passkey] as never }));
  await press(/^修改名字/);
  await changes('通行密钥的名字', 'edit', escape);
});

test('设备的 SSH 地址', async () => {
  // Nothing is saved yet: emptied again, it is as it was.
  const mac = device({ id: 'dev_local', name: 'Atlas', masterOf: ['p-vibench'] });
  await open(paths.device('dev_local'), coordinatorWorld({ devices: [mac] }));
  await changes('SSH 地址', 'edit', () => userEvent.keyboard('{Backspace}'));
});

test('旧版的会话标题', async () => {
  await page.viewport(1440, 900);
  await composeStory({ parameters: workbench.parameters }, workbench).run();
  await press('修改 title');
  await changes('会话的 title', 'edit', escape);
});

test('提示词页', async () => {
  await open(v1.prompt('merge'));
  await userEvent.click(await field('内容'));
  await userEvent.keyboard('改');
  await holds('prompt');
  // The page has another editor with its own button, which has nothing to undo.
  const undo = await body().findAllByRole<HTMLButtonElement>('button', { name: '撤销修改' }, LONG);
  await userEvent.click(undo.find((button) => !button.disabled)!);
  await holds(undefined);
});

test('合并、Rebase 弹层里只为这一次改的提示词', async () => {
  const preview = { text: '合并 vibench-1', segments: [{ text: '合并 vibench-1' }] as never };
  function Dialog() {
    const prompt = useDialogPrompt(preview, '没有改动');
    return (
      <>
        <button type="button" onClick={() => prompt.setDraft({ text: '合并 vibench-1，不要推送', tags: [] })}>
          改一下
        </button>
        <button type="button" onClick={prompt.reset}>
          还原
        </button>
      </>
    );
  }
  const host = document.createElement('div');
  document.body.replaceChildren(host);
  root = createRoot(host);
  root.render(<Dialog />);
  await press('改一下');
  await holds('prompt');
  await press('还原');
  await holds(undefined);
  // Closed with a change in it.
  await press('改一下');
  await holds('prompt');
  root.unmount();
  root = undefined;
  await holds(undefined);
});
