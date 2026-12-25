import { Bell, BellOff, BellRing, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { alertPrefs } from '@/app/runtime.ts';
import { ApiFault, FaultBox } from '@/components/panel.tsx';
import { ApiError } from '@/lib/api/client.ts';
import { momentLabel } from '@/lib/format.ts';
import type { DeviceState, QuietMark } from '@/lib/page-alerts.ts';
import { PasskeyVerificationDeclined } from '@/lib/passkey-verification.ts';
import { guessDeviceName } from '@/lib/passkey.ts';
import { PushReplaceError, PushServiceError } from '@/lib/push-support.ts';
import { DeviceSound } from './DeviceSound.tsx';
import type { DeviceNotices } from './use-device-notices.ts';

/** 这台设备 on the notifications page: whether it is notified and what to do about it, and its sound. */
export function DeviceCard({ device }: { device: DeviceNotices }) {
  const { env, prefs } = device;
  const kind = guessDeviceName(env.userAgent, env.maxTouchPoints);
  return (
    <section aria-label="这台设备">
      <div className="stg-title">
        <h2>这台设备</h2>
        <span>只管这一台</span>
      </div>
      <div className="nt-card">
        <DeviceNotice device={device} kind={kind} />
        <DeviceSound kind={kind} prefs={prefs} />
      </div>
      {device.verification.sheet}
    </section>
  );
}

const FACES: Record<DeviceState, { Icon: LucideIcon; tone?: 'amber' | 'red'; head: string }> = {
  on: { Icon: BellRing, head: '会收到通知' },
  off: { Icon: Bell, head: '还没开系统通知' },
  no_push: { Icon: Bell, tone: 'amber', head: '页面关着时收不到通知' },
  denied: { Icon: BellOff, tone: 'amber', head: '浏览器拒绝了通知' },
  gone: { Icon: BellOff, tone: 'red', head: '这台设备的通知失效了' },
  insecure: { Icon: BellOff, head: '用这个地址开不了通知' },
  ios_browser: { Icon: BellOff, head: '在这里收不到通知' },
  unsupported: { Icon: BellOff, head: '这个浏览器收不到通知' },
};

function DeviceNotice({ device, kind }: { device: DeviceNotices; kind: string }) {
  const { state, enable, test, close, own, settings, env, prefs } = device;
  if (state === undefined) return <div className="nt-state nt-wait" aria-busy="true" />;
  const { Icon, tone, head } = FACES[state];
  const busy = enable.isPending || close.isPending || test.isPending;
  const failed = enable.data?.kind === 'no_push' ? enable.data.error : undefined;
  const on = (words: string, go: boolean) => (
    <Act go={go} disabled={busy || !settings.data} onClick={device.turnOn}>
      {enable.isPending ? '开启中…' : words}
    </Act>
  );
  const off = (
    <Act quiet disabled={busy} onClick={() => close.mutate(own?.id)}>
      {close.isPending ? '关闭中…' : '在这台设备上关闭'}
    </Act>
  );
  const acts: Partial<Record<DeviceState, ReactNode>> = {
    on: (
      <>
        <Act disabled={busy || !own} onClick={() => own && test.mutate(own.id)}>
          {test.isPending ? '发送中…' : '发一条测试通知'}
        </Act>
        {off}
      </>
    ),
    off: (
      <>
        {on('开启系统通知', true)}
        <Dismiss kind="off" quiet={prefs.quiet} />
      </>
    ),
    no_push: (
      <>
        {on(failed === undefined ? '开启推送' : '再试一次', false)}
        {off}
      </>
    ),
    denied: !prefs.quiet.includes('denied') && <Dismiss kind="denied" quiet={prefs.quiet} />,
    gone: (
      <>
        {on('重新开启', true)}
        {off}
      </>
    ),
  };
  return (
    <div className="nt-state" data-state={state}>
      <span className={`nt-face ${tone ?? ''}`}>
        <Icon aria-hidden size={17} />
      </span>
      <div>
        <h3>{head}</h3>
        <p>{words(device, state, kind, failed)}</p>
        {acts[state] && <div className="nt-acts">{acts[state]}</div>}
        {state === 'off' && env.permission === 'default' && (
          <p className="fine">系统会先问你是否允许 Vibench 发通知。</p>
        )}
        {state === 'off' && enable.data?.kind === 'refused' && (
          <p className="fine" role="status">
            没有得到允许，通知没有开启。再点一次，系统会重新询问。
          </p>
        )}
        {state === 'on' && test.isSuccess && (
          <p className="fine" role="status">
            测试通知已发出，等系统弹出来。
          </p>
        )}
        <Faults device={device} failed={state === 'on' ? undefined : failed} />
      </div>
    </div>
  );
}

/** Under the heading: whether it is notified, then what to do about it. */
function words({ own, prefs }: DeviceNotices, state: DeviceState, kind: string, failed: unknown): string {
  const handheld = kind === 'iPhone' || kind === 'iPad' || kind === 'Android';
  switch (state) {
    case 'on':
      return handheld ? '页面在前台时直接弹出，切走或锁屏以后靠推送。' : '页面开着时直接弹出，关掉以后靠推送。';
    case 'off':
      return prefs.sound
        ? '现在只有提示音，不弹通知；页面关着时什么都收不到。'
        : '现在不弹通知，提示音也关着；页面关着时什么都收不到。';
    case 'no_push':
      if (failed instanceof PushServiceError)
        return '页面开着时会弹。关掉以后要靠推送，但这个浏览器现在连不上推送服务。';
      if (failed instanceof PasskeyVerificationDeclined)
        return '页面开着时会弹。关掉以后要靠推送，还差一次通行密钥验证。';
      return '页面开着时会弹。关掉以后要靠推送，这台设备还没有开启。';
    case 'denied':
      return kind === 'iPhone' || kind === 'iPad'
        ? `到 ${kind} 的「设置 › 通知 › Vibench」里允许，再回到这里。提示音不受影响。`
        : '点地址栏左边的图标，把「通知」改成允许，再回到这里。提示音不受影响。';
    case 'gone':
      return own?.goneAt
        ? `${momentLabel(own.goneAt)}，推送服务说它不存在了。页面关着时收不到，重新开启就好。`
        : '主机换过中转身份或托管网址，不再发给它了。页面关着时收不到，重新开启就好。';
    case 'insecure':
      return '这个地址不是 HTTPS，浏览器不让开通知。换成 HTTPS 的地址，或者用托管网页。页面开着时提示音照样会响。';
    case 'ios_browser':
      return `在 ${kind} 上，先点 Safari 的分享按钮，选「添加到主屏幕」，从主屏幕打开后再来这里开启。`;
    case 'unsupported':
      return '页面开着时提示音照样会响。';
  }
}

/** What did not work: turning it on, a test, turning it off here, and what a disconnect left. */
function Faults({ device, failed }: { device: DeviceNotices; failed: unknown }) {
  const { test, close, cleanup, enable, browserKept, found } = device;
  return (
    <>
      {enable.error && <OtherFault error={enable.error} title="没有开启" />}
      {failed instanceof PushReplaceError && (
        <p className="nt-warn">
          这个浏览器里还留着之前那台主机的通知订阅，取消不了，所以没有开启新的。可以在浏览器的网站设置里删掉这个网站的通知权限，再回到这里开启。
        </p>
      )}
      {failed !== undefined &&
        !(failed instanceof PushReplaceError) &&
        !(failed instanceof PushServiceError) &&
        !(failed instanceof PasskeyVerificationDeclined) && <OtherFault error={failed} title="推送没有开启" />}
      {test.error && <OtherFault error={test.error} title="测试通知没有送达" />}
      {close.error && <OtherFault error={close.error} title="没有从 Server 移除" />}
      {browserKept && (
        <p className="nt-warn">
          {close.isError
            ? '这个浏览器的订阅没能取消，浏览器和 Server 都还留着它。'
            : '这个浏览器的订阅没能取消。Server 已经不再发给它，下次打开这一页时会再试。'}
        </p>
      )}
      {found === 'cleanup_failed' && (
        <div className="nt-warn">
          <p>
            断开之前那台主机时，这个浏览器没能取消它的通知订阅。它发来的通知只会说「来自之前的主机」，不带内容；清掉之后才能开启这台主机的通知。
          </p>
          <div className="nt-acts">
            <Act disabled={cleanup.isPending} onClick={() => cleanup.mutate()}>
              {cleanup.isPending ? '取消中…' : '再试一次'}
            </Act>
          </div>
          {cleanup.isError && (
            <p role="alert">还是没能取消。可以在浏览器的网站设置里删掉这个网站的通知权限，再回到这里。</p>
          )}
        </div>
      )}
    </>
  );
}

function OtherFault({ error, title }: { error: unknown; title: string }) {
  return (
    <div className="nt-fault">
      {error instanceof ApiError ? (
        <ApiFault error={error} title={title} />
      ) : (
        <FaultBox title={title} detail={error instanceof Error ? error.message : String(error)} />
      )}
    </div>
  );
}

/** The mark beside the menu goes away for this case, on this device. */
function Dismiss({ kind, quiet }: { kind: QuietMark; quiet: readonly QuietMark[] }) {
  if (quiet.includes(kind)) return null;
  return (
    <Act quiet onClick={() => alertPrefs.set({ quiet: [...quiet, kind] })}>
      不再提醒我开
    </Act>
  );
}

export function Act({
  go,
  quiet,
  disabled,
  onClick,
  children,
}: {
  /** The one the page is for. */
  go?: boolean;
  quiet?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className={`nt-b${go ? ' go' : quiet ? ' quiet' : ''}`} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}
