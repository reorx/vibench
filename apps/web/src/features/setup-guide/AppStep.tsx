import { useNavigate } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useSetupDecision } from '@/app/queries.ts';
import { hosted } from '@/app/runtime.ts';
import { installWay } from '@/lib/app-install.ts';
import { appFoot, stepStatus } from '@/lib/setup-guide.ts';
import { closeStrip } from './done-strip.ts';
import { InstallApp } from './InstallApp.tsx';
import { OtherDevices } from './OtherDevices.tsx';
import { Btn, LinkButton, StepPage, useDeviceWords, useGuide } from './parts.tsx';
import { useInstallFacts } from './use-app-install.ts';

/** 第 7 步: the page as an App here, and app.vibench.dev for everywhere else. Leaving it ends the guide. */
export function AppStep() {
  const { guide, go } = useGuide();
  const navigate = useNavigate();
  const decide = useSetupDecision();
  const device = useDeviceWords();
  const facts = useInstallFacts();
  const status = stepStatus(guide, 'app');
  const local = !hosted.connection;
  // The step is about the Mac: a hosted page is told apart, it may be open on another device.
  const done = local && status === 'done';
  const installed = done || installWay(facts) === 'installed';
  const { label, next } = appFoot(guide.steps, installed);
  const leave = () => {
    if (next) return go(next);
    // What it says is read by now: the first Coordinator's page would say 设置完成 once more.
    if (guide.firstCoordinatorId) closeStrip(guide.firstCoordinatorId);
    void navigate(paths.home());
  };
  const press = () => {
    if (status !== 'todo') return leave();
    decide.mutate(local && installed ? { action: 'app_installed' } : { action: 'skip', step: 'app' }, {
      onSuccess: leave,
    });
  };
  return (
    <StepPage
      title="安装 App"
      lede="它会有自己的窗口和图标，不用再从一堆标签页里找。内容和这个网页完全一样。"
      foot={{
        red: decide.isError,
        why: decide.isError
          ? `没有记下来：${decide.error.message}`
          : !installed && '以后从菜单的「连接方式」也能装。',
        acts: (
          <Btn kind={installed ? 'go' : ''} disabled={decide.isPending} onClick={press}>
            {label}
          </Btn>
        ),
      }}
    >
      <InstallApp device={device} path={paths.welcome('app')} guide={{ done }} />
      <OtherDevices device={device} join={<LinkButton onClick={() => go('phone')}>去第 4 步加入</LinkButton>} />
    </StepPage>
  );
}
