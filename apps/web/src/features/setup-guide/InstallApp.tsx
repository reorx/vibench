import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { appInstall, hosted } from '@/app/runtime.ts';
import { installAddress, installDevice, installWay, isEdge, thisDevice } from '@/lib/app-install.ts';
import { Ic } from '../coordinator/parts.tsx';
import { useNotNotified } from '../notifications/use-device-notices.ts';
import { Btn, Cmd } from './parts.tsx';
import { useInstallFacts } from './use-app-install.ts';

// Installing the page as an App on the device it is open on (kb/plans/2026-12-25-install-app/index.md「上半页」): the last
// step of 设置向导 and the connection page both show it. Which way this browser has is lib/app-install.ts's.

/**
 * `device`: the Mac's name. `path`: this page's address, to open in another browser. `guide`: it is the guide's step,
 * where `done` is the Server's word that the App is installed on the Mac: then this page need not know by itself.
 */
export function InstallApp({
  device,
  path,
  guide,
}: {
  device: string;
  path: string;
  guide?: { done: boolean };
}) {
  const facts = useInstallFacts();
  const here = thisDevice(facts);
  const kind = installDevice(facts);
  const mac = kind === 'mac';
  const title = `装到${here}`;
  // Another browser, and an App with a storage of its own, know nothing of this page's login or pairing.
  const again = hosted.connection ? '再配对一次' : '再登录一次';
  const back = guide ? '，回到这一步再装' : '再装';
  switch (guide?.done ? 'installed' : installWay(facts)) {
    case 'installed':
      return (
        <Block
          on
          title={
            <>
              <Ic name="check" />
              App 已经安装好了
            </>
          }
          art={mac && <AppWindow />}
        >
          {mac ? (
            <>
              <p>
                以后从程序坞打开，或者按 <b>⌘ 空格</b> 搜 Vibench。
              </p>
              <p>
                想让图标一直留在程序坞：右键点它，选<b>「选项 → 在程序坞中保留」</b>。
              </p>
            </>
          ) : (
            <p>{kind === 'other' ? '以后从系统的应用列表里打开它。' : '以后从主屏幕打开它。'}</p>
          )}
          <NoticeLine here={here} />
        </Block>
      );
    case 'button':
      return (
        <Block title={title} art={mac && <AppWindow />}>
          <p>浏览器会弹出一个框，再点一次「安装」就好。</p>
          <div className="go-row">
            <Btn kind="go" disabled={facts.prompt !== 'ready'} onClick={install}>
              安装
            </Btn>
            <small>随时能卸载</small>
          </div>
        </Block>
      );
    case 'safari':
      return (
        <Block title={title} art={<SafariMenu />}>
          <ol>
            <li>点屏幕顶上的「文件」菜单，选「添加到程序坞…」</li>
            <li>在弹出的框里点「添加」</li>
            <li>从程序坞打开它。可能要{again}</li>
          </ol>
          {guide && !hosted.connection && <p>打开以后，这里会自己变成「App 已经安装好了」。</p>}
        </Block>
      );
    case 'menu':
      return (
        <Block title={title} art={kind !== 'android' && !isEdge(facts.userAgent) && <ChromeMenu />}>
          {mac ? (
            <p>
              之前装过的话，直接从程序坞打开它就行，或者按 <b>⌘ 空格</b> 搜 Vibench。
            </p>
          ) : (
            <p>之前装过的话，直接从{kind === 'android' ? '主屏幕' : '系统的应用列表里'}打开它就行。</p>
          )}
          {kind === 'android' ? (
            <p>
              还没装过：点浏览器的 <b>⋮</b>，选<b>「添加到主屏幕」</b>。
            </p>
          ) : isEdge(facts.userAgent) ? (
            <p>
              还没装过：点 Edge 右上角的 <b>…</b>，选<b>「更多工具 → 应用程序 → 将此站点安装为应用」</b>。
            </p>
          ) : (
            <p>
              还没装过：点 Chrome 右上角的 <b>⋮</b>，选<b>「投放、保存和分享 → 安装“Vibench”…」</b>。
            </p>
          )}
        </Block>
      );
    case 'home_screen':
      return (
        <Block title={title}>
          <ol>
            <li>点 Safari 的分享按钮，选「添加到主屏幕」</li>
            <li>从主屏幕打开 Vibench，可能要{again}</li>
          </ol>
          <p>{here.replace('这台 ', '')} 只给主屏幕上的网页发通知。</p>
        </Block>
      );
    case 'insecure':
      return (
        <Block title="用这个地址打开时装不了">
          <p>
            浏览器只让加密的地址和本机地址安装 App，你现在用的是局域网 IP。在「{device}」上用 Chrome 打开下面这个地址{back}。
          </p>
          <Cmd text={installAddress(facts.origin, path, 'insecure')} />
        </Block>
      );
    case 'unsupported':
      return (
        <Block title="这个浏览器装不了">
          <p>
            用 Chrome 或 Edge 打开下面这个地址{back}。{hosted.connection && '那边要再配对一次。'}
          </p>
          <Cmd text={installAddress(facts.origin, path, 'unsupported')} />
        </Block>
      );
  }
}

/** Only while this device is not notified yet, and could be. */
function NoticeLine({ here }: { here: string }) {
  const paths = useInterfacePaths();
  if (!useNotNotified()) return null;
  return (
    <p>
      有事等你时想收到系统通知，
      <Link className="sg-link" to={paths.notifications()}>
        {/\w$/.test(here) ? `打开${here} 的通知` : `打开${here}的通知`}
      </Link>
      。
    </p>
  );
}

function install(): void {
  appInstall.install().catch((error: unknown) => console.warn('could not open the install dialog', error));
}

function Block({ title, on, art, children }: { title: ReactNode; on?: boolean; art?: ReactNode; children: ReactNode }) {
  return (
    <div className={`sg-app${on ? ' on' : ''}`}>
      <div>
        <h3>{title}</h3>
        {children}
      </div>
      {art && <figure aria-hidden="true">{art}</figure>}
    </div>
  );
}

// ---- The pictures: a corner of a Mac's screen ----

function AppWindow() {
  return (
    <div className="sg-desk">
      <div className="win">
        <header>
          <i />
          <i />
          <i />
          <span>Vibench</span>
        </header>
        <div>
          <span>
            <b className="k" />
            <b />
            <b className="s" />
            <b />
          </span>
          <span>
            <b className="k" />
            <b />
            <b />
            <b className="s" />
          </span>
          <span>
            <b className="k" />
            <b className="s" />
          </span>
        </div>
      </div>
      <div className="sg-dock">
        <i />
        <i />
        <i className="us" />
        <i />
        <i />
      </div>
    </div>
  );
}

function SafariMenu() {
  return (
    <div className="sg-desk">
      <div className="bar">
        <b>Safari浏览器</b>
        <span className="open">文件</span>
        <span>编辑</span>
        <span>显示</span>
      </div>
      <div className="mnu">
        <span>新建窗口</span>
        <span>新建标签页</span>
        <hr />
        <span className="hit">添加到程序坞…</span>
        <hr />
        <span>打印…</span>
      </div>
    </div>
  );
}

function ChromeMenu() {
  return (
    <div className="sg-desk">
      <div className="tabbar">
        <span className="omni">
          <span>vibench.localhost</span>
        </span>
        <span className="kebab ring">⋮</span>
      </div>
      <div className="mnu right">
        <span>打印…</span>
        <span className="hit">投放、保存和分享　›</span>
        <span>更多工具　›</span>
      </div>
    </div>
  );
}
