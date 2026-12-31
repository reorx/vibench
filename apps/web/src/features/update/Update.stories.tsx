import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { AppLayout } from '@/app/AppLayout.tsx';
import { paths } from '@/app/paths.ts';
import { tellUpdate } from '@/storybook/fake-server/update.ts';
import { server } from '@/storybook/runtime.ts';
import { ENDS, HOME, UPDATE_SCENES, type UpdateScene } from '@/storybook/scenes/update.ts';
import { arrange, fits, place, says } from '@/storybook/update-page.ts';

// The update of Vibench in each shape a page gives it (kb/plans/2026-12-23-in-app-update/pages.md; what each shows is in
// storybook/scenes/update.ts), 11 at most (kb/docs/storybook.md). What every state says is in test/update-view.test.ts;
// going through it, from the download to the page's own reload, in test/update-pages.test.tsx.

const meta = {
  title: '页面/更新 Vibench',
  id: 'page-update',
  component: AppLayout,
} satisfies Meta<typeof AppLayout>;

export default meta;
type Story = StoryObj<typeof meta>;

const on = (screen: 'desktop' | 'phone', scene: UpdateScene): Story => ({
  globals: { viewport: { value: screen, isRotated: false } },
  parameters: { url: scene.url, world: scene.world },
  beforeEach: () => arrange(scene),
  play: async () => {
    await scene.then?.();
    await says(scene.shows);
  },
});
const desktop = (scene: UpdateScene) => on('desktop', scene);
/** The card is on the home page, which has an address of its own on a phone. */
const phone = (scene: UpdateScene) => on('phone', scene.url === HOME ? { ...scene, url: paths.phoneHome() } : scene);
const S = UPDATE_SCENES;

export const NewVersion: Story = { name: '有新版：首页的卡片', ...desktop(S.newVersion) };
export const NewVersionPhone: Story = { name: '手机：有新版：首页的卡片', ...phone(S.newVersion) };

export const NotFromHerePhone: Story = { name: '手机：有新版，但要先更新到中间的版本', ...phone(S.notFromHere) };

export const Ask: Story = { name: '下载好了，问要不要重启', ...desktop(S.ask) };
export const AskPhone: Story = { name: '手机：下载好了，问要不要重启', ...phone(S.ask) };

export const Waiting: Story = { name: '等重启：首页的卡片和提示', ...desktop(S.waiting) };
export const WaitingAtWork: Story = { name: '等重启：Coordinator 工作页', ...desktop(S.waitingAtWork) };
export const WaitingAtWorkPhone: Story = { name: '手机：等重启：Coordinator 工作页', ...phone(S.waitingAtWork) };

/** The longest title of a phone. */
export const ReloadUnsavedPhone: Story = {
  name: '手机：要刷新，有没保存的提示词，保存不了了',
  ...phone(S.reloadUnsavedOtherApi),
};

/** Every way not to go through, one after another: the title, and what can be done now. */
const ends = (screen: 'desktop' | 'phone'): Story => ({
  ...on(screen, S.ask),
  play: async () => {
    for (const [update, title, ...buttons] of ENDS) {
      tellUpdate(server, { current: '1.3.1', ready: null, blocked: null, ...update });
      await waitFor(() => expect(place.strip()?.querySelector('b')).toHaveTextContent(title));
      fits(screen === 'phone');
      if (screen === 'desktop')
        expect(
          within(place.strip()!)
            .queryAllByRole('button')
            .map((each) => each.textContent)
            .filter(Boolean),
        ).toEqual(buttons);
    }
  },
});
export const Ends: Story = { name: '没成功：每一种原因，挨个出现', ...ends('desktop') };
export const EndsPhone: Story = { name: '手机：没成功：每一种原因，挨个出现', ...ends('phone') };
