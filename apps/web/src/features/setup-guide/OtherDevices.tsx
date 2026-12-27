import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { useRelayStatus } from '@/app/queries.ts';
import { hosted } from '@/app/runtime.ts';
import { CopyBtn, Group } from './parts.tsx';
import { useInstallFacts } from './use-app-install.ts';

// app.vibench.dev and how it gets back to this Mac (kb/plans/2026-12-25-install-app/index.md「下半页」): the last step of
// 设置向导 and the connection page both show it.

const SITE = 'app.vibench.dev';
const DOCS = 'https://vibench.dev/docs/remote-access';

/** `join`: where this Mac joins the relay, from the page it is on. */
export function OtherDevices({ device, join }: { device: string; join: ReactNode }) {
  const paths = useInterfacePaths();
  const relay = useRelayStatus();
  const { origin } = useInstallFacts();
  const joined = relay.data?.membership === 'joined';
  return (
    <Group name="在手机或另一台电脑上用">
      <div className="sg-site">
        <code className="select-all">{SITE}</code>
        <CopyBtn text={`https://${SITE}`} />
      </div>
      <p>
        {origin === `https://${SITE}` && '你现在打开的就是它。'}
        Vibench 官方部署的网页，手机和别的电脑上随时能打开，那边不用安装 Vibench。
      </p>
      <p>
        从那边连到「{device}」，要经中转，或者用 Tailscale 直连。怎么选、怎么配，见
        <a className="sg-link" href={DOCS} target="_blank" rel="noopener noreferrer">
          远程访问文档 ↗
        </a>
        。
      </p>
      {!relay.isPending && (
        <div className="sg-ways">
          <div>
            <h4>经中转 {joined && <small className="on">「{device}」已加入</small>}</h4>
            {joined ? (
              <p>
                两边能上网就行。在
                <Link className="sg-link" to={paths.account()}>
                  账号页
                </Link>
                点「连接新设备」，把链接发到那台设备上打开，配对一次。
              </p>
            ) : (
              <p>
                两边能上网就行。先用准入码让「{device}」加入中转，再和那台设备配对一次。{!hosted.connection && join}
              </p>
            )}
          </div>
          <div>
            <h4>
              用 Tailscale 直连 <small>更快</small>
            </h4>
            <p>
              两边要在同一个 Tailscale 网络里。{joined ? '配对以后' : '同样先加入中转、配对一次'}，再在「{device}」上运行{' '}
              <code>~/.vibench/bin/vibench direct on</code>。
            </p>
          </div>
        </div>
      )}
    </Group>
  );
}
