import type { Meta, StoryObj } from '@storybook/react-vite';
import { expect, waitFor, within } from 'storybook/test';
import { AppLayout } from '@/app/AppLayout.tsx';
import { tellUpdate } from '@/storybook/fake-server/update.ts';
import { server } from '@/storybook/runtime.ts';
import { OTHER_ENDS, UPDATE_SCENES, type UpdateScene } from '@/storybook/scenes/update.ts';
import { arrange, fits, place, says } from '@/storybook/update-page.ts';

// The update of Vibench at each of its states, on the page that shows it, on a desktop and on a phone
// (kb/plans/2026-12-23-in-app-update/pages.md; what each shows is in storybook/scenes/update.ts). Going through it, from
// the download to the page's own reload, is in test/update-pages.test.tsx.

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
const phone = (scene: UpdateScene) => on('phone', scene);
const S = UPDATE_SCENES;

export const NewVersion: Story = { name: '有新版：首页的卡片', ...desktop(S.newVersion) };
export const NewVersionPhone: Story = { name: '手机：有新版：首页的卡片', ...phone(S.newVersion) };

export const NewElsewhere: Story = { name: '有新版：别的页面只有菜单按钮上的小点', ...desktop(S.newElsewhere) };
export const NewElsewherePhone: Story = { name: '手机：有新版：别的页面只有菜单按钮上的小点', ...phone(S.newElsewhere) };

export const NewAtWork: Story = { name: '有新版：Coordinator 工作页的小点在回首页的按钮上', ...desktop(S.newAtWork) };
export const NewAtWorkPhone: Story = { name: '手机：有新版：Coordinator 工作页的小点在回首页的按钮上', ...phone(S.newAtWork) };

export const AfterThree: Story = { name: '有新版：一次更新三版', ...desktop(S.afterThree) };
export const AfterThreePhone: Story = { name: '手机：有新版：一次更新三版', ...phone(S.afterThree) };

export const AfterEight: Story = { name: '有新版：一次更新八版，更早的收起', ...desktop(S.afterEight) };
export const AfterEightPhone: Story = { name: '手机：有新版：一次更新八版，更早的收起', ...phone(S.afterEight) };

export const WaitsForLinux: Story = { name: '新版已发布，正在等 Linux 设备的程序', ...desktop(S.waitsForLinux) };
export const WaitsForLinuxPhone: Story = { name: '手机：新版已发布，正在等 Linux 设备的程序', ...phone(S.waitsForLinux) };

export const WithoutLinux: Story = { name: '有新版：等满一天，还没有 Linux 设备的程序', ...desktop(S.withoutLinux) };
export const WithoutLinuxPhone: Story = { name: '手机：有新版：等满一天，还没有 Linux 设备的程序', ...phone(S.withoutLinux) };

export const NotFromHere: Story = { name: '有新版，但要先更新到中间的版本', ...desktop(S.notFromHere) };
export const NotFromHerePhone: Story = { name: '手机：有新版，但要先更新到中间的版本', ...phone(S.notFromHere) };

export const Downloading: Story = { name: '正在下载：首页的卡片', ...desktop(S.downloading) };
export const DownloadingPhone: Story = { name: '手机：正在下载：首页的卡片', ...phone(S.downloading) };

export const DownloadingAtWork: Story = { name: '正在下载：别的页面是带字的提示', ...desktop(S.downloadingAtWork) };
export const DownloadingAtWorkPhone: Story = { name: '手机：正在下载：别的页面是带字的提示', ...phone(S.downloadingAtWork) };

export const CheckingPackage: Story = { name: '下载完正在检查安装包', ...desktop(S.checkingPackage) };
export const CheckingPackagePhone: Story = { name: '手机：下载完正在检查安装包', ...phone(S.checkingPackage) };

export const FromTerminal: Story = { name: '在终端开始的下载，网页上不能取消', ...desktop(S.fromTerminal) };
export const FromTerminalPhone: Story = { name: '手机：在终端开始的下载，网页上不能取消', ...phone(S.fromTerminal) };

export const Ask: Story = { name: '下载好了，问要不要重启', ...desktop(S.ask) };
export const AskPhone: Story = { name: '手机：下载好了，问要不要重启', ...phone(S.ask) };

export const AskIdle: Story = { name: '问要不要重启：没有会话在工作', ...desktop(S.askIdle) };
export const AskIdlePhone: Story = { name: '手机：问要不要重启：没有会话在工作', ...phone(S.askIdle) };

export const AskByHand: Story = { name: '问要不要重启：主机关了自动恢复', ...desktop(S.askByHand) };
export const AskByHandPhone: Story = { name: '手机：问要不要重启：主机关了自动恢复', ...phone(S.askByHand) };

export const AskUnsaved: Story = { name: '问要不要重启：有没保存的提示词', ...desktop(S.askUnsaved) };
export const AskUnsavedPhone: Story = { name: '手机：问要不要重启：有没保存的提示词', ...phone(S.askUnsaved) };

export const Waiting: Story = { name: '等重启：首页的卡片和提示', ...desktop(S.waiting) };
export const WaitingPhone: Story = { name: '手机：等重启：首页的卡片和提示', ...phone(S.waiting) };

export const WaitingAtWork: Story = { name: '等重启：Coordinator 工作页', ...desktop(S.waitingAtWork) };
export const WaitingAtWorkPhone: Story = { name: '手机：等重启：Coordinator 工作页', ...phone(S.waitingAtWork) };

export const NewerOut: Story = { name: '等重启时又出了一版', ...desktop(S.newerOut) };
export const NewerOutPhone: Story = { name: '手机：等重启时又出了一版', ...phone(S.newerOut) };

export const NewerComing: Story = { name: '等重启时正在下载更新的一版', ...desktop(S.newerComing) };
export const NewerComingPhone: Story = { name: '手机：等重启时正在下载更新的一版', ...phone(S.newerComing) };

export const Checks: Story = { name: '重启前的检查', ...desktop(S.checks) };
export const ChecksPhone: Story = { name: '手机：重启前的检查', ...phone(S.checks) };

export const ChecksUnsaved: Story = { name: '重启前的检查：有没保存的提示词', ...desktop(S.checksUnsaved) };
export const ChecksUnsavedPhone: Story = { name: '手机：重启前的检查：有没保存的提示词', ...phone(S.checksUnsaved) };

export const Restarting: Story = { name: '正在重启', ...desktop(S.restarting) };
export const RestartingPhone: Story = { name: '手机：正在重启', ...phone(S.restarting) };

export const RestartingLong: Story = { name: '重启超过 30 秒', ...desktop(S.restartingLong) };
export const RestartingLongPhone: Story = { name: '手机：重启超过 30 秒', ...phone(S.restartingLong) };

export const OpenedMeanwhile: Story = { name: '重启到一半打开网页', ...desktop(S.openedMeanwhile) };
export const OpenedMeanwhilePhone: Story = { name: '手机：重启到一半打开网页', ...phone(S.openedMeanwhile) };

export const Reverting: Story = { name: '正在换回', ...desktop(S.reverting) };
export const RevertingPhone: Story = { name: '手机：正在换回', ...phone(S.reverting) };

export const Rollback: Story = { name: '终端里换回旧版本', ...desktop(S.rollback) };
export const RollbackPhone: Story = { name: '手机：终端里换回旧版本', ...phone(S.rollback) };

export const Done: Story = { name: '更新成功', ...desktop(S.done) };
export const DonePhone: Story = { name: '手机：更新成功', ...phone(S.done) };

export const DoneOwn: Story = { name: '更新成功：自己打包的版本，没有更新说明', ...desktop(S.doneOwn) };
export const DoneOwnPhone: Story = { name: '手机：更新成功：自己打包的版本，没有更新说明', ...phone(S.doneOwn) };

export const DoneBack: Story = { name: '换回旧版本成功', ...desktop(S.doneBack) };
export const DoneBackPhone: Story = { name: '手机：换回旧版本成功', ...phone(S.doneBack) };

export const ReloadOnce: Story = { name: '更新时没在看，还要刷新一次', ...desktop(S.reloadOnce) };
export const ReloadOncePhone: Story = { name: '手机：更新时没在看，还要刷新一次', ...phone(S.reloadOnce) };

export const ReloadOtherApi: Story = { name: '更新时没在看，接口版本也变了', ...desktop(S.reloadOtherApi) };
export const ReloadOtherApiPhone: Story = { name: '手机：更新时没在看，接口版本也变了', ...phone(S.reloadOtherApi) };

export const ReloadUnsaved: Story = { name: '要刷新，有没保存的提示词，还能保存', ...desktop(S.reloadUnsaved) };
export const ReloadUnsavedPhone: Story = { name: '手机：要刷新，有没保存的提示词，还能保存', ...phone(S.reloadUnsaved) };

export const ReloadUnsavedOtherApi: Story = { name: '要刷新，有没保存的提示词，保存不了了', ...desktop(S.reloadUnsavedOtherApi) };
export const ReloadUnsavedOtherApiPhone: Story = { name: '手机：要刷新，有没保存的提示词，保存不了了', ...phone(S.reloadUnsavedOtherApi) };

export const ReloadDrafts: Story = { name: '要刷新，没发出的内容存不下', ...desktop(S.reloadDrafts) };
export const ReloadDraftsPhone: Story = { name: '手机：要刷新，没发出的内容存不下', ...phone(S.reloadDrafts) };

export const NotDownloaded: Story = { name: '没有下载完', ...desktop(S.notDownloaded) };
export const NotDownloadedPhone: Story = { name: '手机：没有下载完', ...phone(S.notDownloaded) };

export const Reverted: Story = { name: '新版本起不来，换回来了', ...desktop(S.reverted) };
export const RevertedPhone: Story = { name: '手机：新版本起不来，换回来了', ...phone(S.reverted) };

export const Stuck: Story = { name: '换不回去，要人处理', ...desktop(S.stuck) };
export const StuckPhone: Story = { name: '手机：换不回去，要人处理', ...phone(S.stuck) };

export const Lost: Story = { name: '更新后一直没有连上', ...desktop(S.lost) };
export const LostPhone: Story = { name: '手机：更新后一直没有连上', ...phone(S.lost) };

export const UpToDate: Story = { name: '已经是最新版本', ...desktop(S.upToDate) };
export const UpToDatePhone: Story = { name: '手机：已经是最新版本', ...phone(S.upToDate) };

export const NotLooked: Story = { name: '没查到有没有新版本', ...desktop(S.notLooked) };
export const NotLookedPhone: Story = { name: '手机：没查到有没有新版本', ...phone(S.notLooked) };

export const OwnBuild: Story = { name: '自己打包的安装只有版本号', ...desktop(S.ownBuild) };
export const OwnBuildPhone: Story = { name: '手机：自己打包的安装只有版本号', ...phone(S.ownBuild) };

/** The rest of the ways not to go through, one after another: the title, and what can be done now. */
const ends = (screen: 'desktop' | 'phone'): Story => ({
  ...on(screen, S.reverted),
  play: async () => {
    for (const [update, title, button] of OTHER_ENDS) {
      tellUpdate(server, { ready: null, ...update });
      await waitFor(() => expect(place.strip()?.querySelector('b')).toHaveTextContent(title));
      fits(screen === 'phone');
      if (screen === 'desktop')
        expect(
          within(place.strip()!)
            .getAllByRole('button')
            .map((each) => each.textContent)
            .filter(Boolean),
        ).toEqual(['详细信息', ...(button ? [button] : [])]);
    }
  },
});
export const OtherEnds: Story = { name: '没成功：其余的原因，挨个出现', ...ends('desktop') };
export const OtherEndsPhone: Story = { name: '手机：没成功：其余的原因，挨个出现', ...ends('phone') };
