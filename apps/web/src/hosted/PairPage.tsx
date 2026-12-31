import { ArrowLeft, KeyRound, RefreshCw, RotateCw } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import { CautionBox, FaultBox } from '@/components/signals.tsx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Wordmark } from '@/components/wordmark.tsx';
import { ApiError } from '@/lib/api/client.ts';
import { CHANGE_FAILED, CHANGED_IN_VAIN, CHANGING_PAGE, upgradeNotice } from '@/lib/connection/version-notice.ts';
import { CopyUpgrade } from './CopyUpgrade.tsx';
import { CLIENT_VERSIONS } from '@/lib/connection/versions.ts';
import { formatClock } from '@/lib/format.ts';
import type { ShellDevice } from '@/lib/hosted-shell.ts';
import type { PairingControl, PairingNotice, PairingState } from '@/lib/pairing/flow.ts';
import { pairingUnavailableText } from '@/lib/pairing/host-status.ts';
import { checkPasskeyName, guessDeviceName, LINK_PROBLEMS } from '@/lib/passkey.ts';
import { connectionView, LONG_OFFLINE_MS } from '@/lib/tunnel/connection-notice.ts';
import { BuildLine } from './shell-parts.tsx';
import { ShellFeedback } from './ShellFeedback.tsx';

/**
 * Pairing this device with the Mac a link names (kb/plans/2026-10-29-hosted-pwa-relay/index.md PRD 功能 2
 * 第 5、6 步 and its 其他情况; lib/pairing/flow.ts): the Mac is connected to and its identity checked
 * before anything else; only then its name shows, with a name for this device and 添加通行密钥并连接
 * (one system verification), or 已有通行密钥，直接登录. Each way it can go wrong is said apart.
 * 返回 gives the link up and goes back to 连接你的 Mac.
 */
export function PairPage({
  flow,
  device,
  onBack,
  onReload = () => window.location.reload(),
}: {
  flow: PairingControl;
  device: Pick<ShellDevice, 'userAgent' | 'maxTouchPoints'>;
  onBack: () => void;
  onReload?: () => void;
}) {
  const state = useSyncExternalStore(flow.watch, () => flow.state);
  const back = (
    <Button type="button" variant="ghost" className="mt-4 w-full" onClick={onBack}>
      <ArrowLeft />
      返回
    </Button>
  );
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-10">
        <Wordmark />
      </div>
      <Step state={state} flow={flow} device={device} back={back} onReload={onReload} />
      <ShellFeedback step={() => flow.state} />
      <BuildLine className="mt-12 font-mono text-xs text-muted-foreground" />
    </main>
  );
}

function Step({
  state,
  flow,
  device,
  back,
  onReload,
}: {
  state: PairingState;
  flow: PairingControl;
  device: Pick<ShellDevice, 'userAgent' | 'maxTouchPoints'>;
  back: ReactNode;
  onReload: () => void;
}) {
  switch (state.step) {
    case 'connecting':
      return (
        <Said title="正在连接你的 Mac…" body="经中转连接配对链接里的 Mac，核对它的身份和版本。">
          {back}
        </Said>
      );
    case 'waiting':
      return <Waiting state={state} flow={flow} back={back} onReload={onReload} />;
    case 'identity_failed':
      return (
        <Said
          title="无法验证这台 Mac 的身份"
          body="连上的一方拿不出配对链接里的那把公钥：链接可能不是这台 Mac 现在的，也可能有人在冒充它。这台设备什么都没有保存。回到 Mac 上重新生成配对链接再试。"
          tone="danger"
        >
          {back}
        </Said>
      );
    case 'version':
      return <Version state={state} flow={flow} back={back} />;
    case 'ready':
      return <Ready state={state} flow={flow} device={device} back={back} />;
    case 'host_unavailable':
      return (
        <Said title="这台 Mac 现在不能配对新设备" body={`${pairingUnavailableText(state.reason)}。`} tone="danger">
          {back}
        </Said>
      );
    case 'failed':
      return (
        <section>
          <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">没能读出这条配对链接</h1>
          <ErrorBox error={state.error} className="mt-4" />
          <Button type="button" variant="secondary" size="lg" className="mt-6 w-full" onClick={() => void flow.retry()}>
            <RotateCw />
            再试一次
          </Button>
          {back}
        </section>
      );
    case 'already_paired':
      return (
        <Said
          title={`这台设备已经配对了${spaced(state.hostName ?? '一台 Mac')}`}
          body="一个网页同一时间只连一台 Mac，配对链接不会替换它。要换成链接里的那台，先在菜单里断开当前的主机，再打开新的配对链接。这条链接没有用掉。"
        >
          <Button type="button" size="lg" className="mt-6 w-full" onClick={onReload}>
            继续使用{spaced(state.hostName ?? '当前的主机')}
          </Button>
        </Said>
      );
    case 'storage_failed':
      return (
        <Said
          title="读不到这台设备的本地存储"
          body="浏览器没有让这个网页使用本地存储（例如无痕浏览，或存储空间已满）。配对资料只能存在这台设备上，读不到就不能配对。"
          tone="danger"
        >
          <Button type="button" size="lg" className="mt-6 w-full" onClick={onReload}>
            <RefreshCw />
            刷新页面
          </Button>
        </Said>
      );
    case 'saving':
      return <Said title="正在保存配对…" body="已经登录，正在把配对资料存在这台设备上。" />;
    case 'save_failed':
      return (
        <Said
          title="配对没能保存在这台设备上"
          body="已经登录了 Mac，但浏览器没有让网页把配对资料存下来（例如无痕浏览，或存储空间已满）。没有存下来就还没有配对，下次打开也不会自动连接。"
          tone="danger"
        >
          <Button type="button" size="lg" className="mt-6 w-full" onClick={() => void flow.retry()}>
            <RotateCw />
            再试一次
          </Button>
          {back}
        </Said>
      );
    case 'taken':
      return (
        <Said
          title={`这台设备刚刚配对了${spaced(state.hostName ?? '另一台 Mac')}`}
          body="在另一个标签页里完成的。一个网页同一时间只连一台 Mac，这里的配对没有保存。"
        >
          <Button type="button" size="lg" className="mt-6 w-full" onClick={onReload}>
            打开{spaced(state.hostName ?? 'Vibench')}
          </Button>
        </Said>
      );
    case 'paired':
      return <Said title={`已连接${spaced(state.pairing.hostName ?? '你的 Mac')}`} body="正在打开…" />;
  }
}

/**
 * Not through to the Mac for now, as the connection says it; it tries again by itself. Away a long
 * while, the link may be for a Mac that joined the relay again since (a new host ID the relay does
 * not tell from one offline): then only a new link helps.
 */
function Waiting({
  state,
  flow,
  back,
  onReload,
}: {
  state: Extract<PairingState, { step: 'waiting' }>;
  flow: PairingControl;
  back: ReactNode;
  onReload: () => void;
}) {
  const now = useTicking();
  const view = connectionView({ ...state.connection, connectedOnce: false }, now);
  const notice = view.place === 'page' ? view.notice : undefined;
  if (!notice)
    return (
      <Said title="正在连接你的 Mac…" body="经中转连接配对链接里的 Mac。">
        {back}
      </Said>
    );
  const longOffline = state.connection.status === 'host_offline' && now - state.connection.since >= LONG_OFFLINE_MS;
  const body = longOffline
    ? '已经连不上好一阵了。Mac 关机、睡眠或断网的话，它回来后会自动连上。如果它在生成这条链接之后重新加入过中转、或者被移出了中转，这条链接就用不了了：回到 Mac 上点「连接新设备」生成新的链接。'
    : notice.body;
  return (
    <Said title={notice.title} body={body}>
      {notice.retry && (
        <p role="status" className="mt-3 font-mono text-[0.8125rem] text-muted-foreground">
          {notice.retry}
        </p>
      )}
      {notice.action?.kind === 'reload' ? (
        <Button type="button" size="lg" variant="secondary" className="mt-6 w-full" onClick={onReload}>
          <RefreshCw />
          {notice.action.label}
        </Button>
      ) : (
        <Button type="button" size="lg" variant="secondary" className="mt-6 w-full" onClick={() => void flow.retry()}>
          <RotateCw />
          现在重试
        </Button>
      )}
      {back}
    </Said>
  );
}

/** The Mac has other versions: the page that goes with it is on its way and goes on with this link, or why not. */
function Version({
  state,
  flow,
  back,
}: {
  state: Extract<PairingState, { step: 'version' }>;
  flow: PairingControl;
  back: ReactNode;
}) {
  const notice = versionText(state);
  return (
    <Said title={notice.title} body={notice.body} tone={notice.changing ? undefined : 'danger'}>
      {!notice.changing && (
        <details>
          <summary>详细信息</summary>
          <p className="mt-3 font-mono text-[0.8125rem] text-muted-foreground">
            网页 API {CLIENT_VERSIONS.apiVersion} · 隧道 {CLIENT_VERSIONS.tunnelVersion}；Mac API{' '}
            {state.host.apiVersion} · 隧道 {state.host.tunnelVersion}
          </p>
        </details>
      )}
      {notice.copy && <CopyUpgrade />}
      {notice.again && (
        <Button type="button" size="lg" className="mt-6 w-full" onClick={() => void flow.retry()}>
          <RotateCw />
          {notice.again}
        </Button>
      )}
      {back}
    </Said>
  );
}

function versionText({ direction, outcome }: Extract<PairingState, { step: 'version' }>): {
  title: string;
  body: string;
  changing?: boolean;
  copy?: object;
  again?: string;
} {
  switch (outcome) {
    case 'switching':
    case 'reloading':
      return {
        title: CHANGING_PAGE,
        body: '这台 Mac 上的 Vibench 和这个网页版本不同。换好后自动刷新并接着配对，不用重新扫码。',
        changing: true,
      };
    case 'switch_failed':
      return {
        title: CHANGE_FAILED,
        body: '网络断了，或者这台设备的存储空间不够。配对链接没有用掉，联网后再试。一直不行，就完全退出浏览器，再打开一次配对链接。',
        again: '再试一次',
      };
    case 'reloaded_before':
      return {
        title: CHANGED_IN_VAIN,
        body: '已经为 Mac 的这个版本刷新过一次。配对链接没有用掉，可以再试。',
        again: '再试一次',
      };
    case 'drafts_unsaved':
    case 'mark_unsaved':
      return { title: '网页需要刷新一次', body: '刷新后接着配对，不用重新扫码。', again: '刷新' };
    default: {
      const notice = upgradeNotice(direction, { pairing: true, noPage: outcome === 'no_page' });
      return { ...notice, again: outcome === undefined || notice.copy ? undefined : '再试一次' };
    }
  }
}

/** The Mac checked: its name, this device's, and the two ways to log in. */
function Ready({
  state,
  flow,
  device,
  back,
}: {
  state: Extract<PairingState, { step: 'ready' }>;
  flow: PairingControl;
  device: Pick<ShellDevice, 'userAgent' | 'maxTouchPoints'>;
  back: ReactNode;
}) {
  const [name, setName] = useState(() => guessDeviceName(device.userAgent, device.maxTouchPoints));
  const check = checkPasskeyName(name);
  const { link, notice, pending, canRegister } = state;
  const register = (event: FormEvent) => {
    event.preventDefault();
    if (check.ok && !pending && canRegister) void flow.register(name);
  };
  // Logging in is the way forward when adding cannot be (the link, or an add of unknown outcome) or this device has one.
  const loginFirst = !canRegister || notice?.kind === 'exists';
  const loginButton = (
    <Button
      type="button"
      size="lg"
      variant={loginFirst ? 'default' : 'secondary'}
      className="w-full"
      disabled={pending !== undefined}
      onClick={() => void flow.login()}
    >
      <KeyRound />
      {pending === 'login' ? '登录中…' : '已有通行密钥，直接登录'}
    </Button>
  );
  return (
    <section>
      <h1 className="text-[1.0625rem] leading-snug font-bold tracking-[0.01em]">
        {link.kind === 'valid' ? `连接${spaced(link.host.name)}` : '连接你的 Mac'}
      </h1>
      {link.kind === 'problem' && (
        <CautionBox className="mt-4">
          <p role="alert" className="font-semibold">
            {LINK_PROBLEMS[link.code]}
          </p>
          <p>
            回到 Mac 上 Vibench 的账号页，点「连接新设备」重新生成。这台设备以前连过这台
            Mac（例如清过网站数据）的话，可以直接用已有的通行密钥登录。
          </p>
        </CautionBox>
      )}
      {link.kind === 'valid' && canRegister && (
        <form onSubmit={register} className="mt-2 space-y-5" noValidate>
          <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            已核对这台 Mac 的身份。添加一把通行密钥，以后用系统的解锁方式（iPhone 上是 Face ID）就能登录。这条配对链接在{' '}
            <span className="font-mono tabular">{formatClock(link.expiresAt)}</span> 前有效，只能用一次。
          </p>
          <div className="space-y-2">
            <Label htmlFor="device-name">这台设备的名字</Label>
            <Input
              id="device-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="off"
              aria-invalid={!check.ok && check.reason ? true : undefined}
              aria-describedby="device-name-note"
            />
            <p id="device-name-note" className="text-[0.8125rem] text-muted-foreground">
              {!check.ok && check.reason ? check.reason : '在 Mac 的账号页里用它认出这台设备，以后可以改。'}
            </p>
          </div>
          <Button type="submit" size="lg" className="w-full" disabled={!check.ok || pending !== undefined}>
            {pending === 'register' ? '验证中…' : '添加通行密钥并连接'}
          </Button>
        </form>
      )}
      {notice && (
        <Notice
          notice={notice}
          canRegister={canRegister}
          hostName={link.kind === 'valid' ? link.host.name : '这台 Mac'}
        />
      )}
      <div className="mt-4 space-y-2.5">{loginButton}</div>
      {back}
    </section>
  );
}

function Notice({ notice, canRegister, hostName }: { notice: PairingNotice; canRegister: boolean; hostName: string }) {
  switch (notice.kind) {
    case 'cancelled':
      // Closed in the system's sheet: nothing went wrong, the buttons are there to try again.
      return null;
    case 'exists':
      return (
        <CautionBox className="mt-4">
          <p role="alert" className="font-semibold">
            这台设备已经有这台 Mac 的通行密钥了
          </p>
          <p>不用再添加，直接用它登录。</p>
        </CautionBox>
      );
    case 'unknown':
      return (
        <CautionBox className="mt-4">
          <p role="alert" className="font-semibold">
            结果未确认
          </p>
          <p>
            添加通行密钥时连接断了，不知道加上没有，所以不会再添加一次。先用这台设备上的通行密钥登录试试；登录不了，再回到
            Mac 上生成新的配对链接。
          </p>
        </CautionBox>
      );
    case 'no_passkey':
      return (
        <FaultBox className="mt-4" title="这台设备上没有这台 Mac 能用的通行密钥">
          <p className="w-full text-sm font-normal">
            {canRegister ? '用上面的按钮添加一把。' : '回到 Mac 上生成新的配对链接，重新添加。'}
          </p>
        </FaultBox>
      );
    case 'other_host':
      // Every Mac shares one web origin: the system lists their passkeys together. Nothing is forgotten.
      return (
        <CautionBox className="mt-4">
          <p role="alert" className="font-semibold">
            这把通行密钥是别的 Mac 的
          </p>
          <p>
            {`系统把所有 Mac 的通行密钥列在一起。再点「已有通行密钥，直接登录」，换一把${inText(hostName)}的${canRegister ? '；没有的话用上面的按钮添加一把' : ''}。`}
          </p>
        </CautionBox>
      );
    case 'dropped':
      return (
        <CautionBox className="mt-4">
          <p role="alert" className="font-semibold">
            连接断了，再试一次
          </p>
          <p>请求途中和 Mac 的连接断了，会自动重新连上。再点一次就好，配对链接不会因此用掉。</p>
        </CautionBox>
      );
    case 'unsupported':
      return <CautionBox className="mt-4">这个浏览器不支持通行密钥</CautionBox>;
    case 'error':
      return <ErrorBox error={notice.error} className="mt-4" />;
  }
}

/** A failure as it came: the error's own words and code (src/components/panel.tsx's ApiFault, without the runtime). */
function ErrorBox({ error, className }: { error: unknown; className?: string }) {
  const known = error instanceof ApiError ? error : undefined;
  return (
    <FaultBox
      className={className}
      title={known?.message ?? '出错了'}
      code={known?.code}
      detail={known ? known.detail : String(error)}
    />
  );
}

/** A page of the flow: what is happening, and what can be done. */
function Said({ title, body, tone, children }: { title: string; body: string; tone?: 'danger'; children?: ReactNode }) {
  return (
    <section aria-labelledby="pairing-title" data-tone={tone}>
      <h1 id="pairing-title" className="text-[1.0625rem] leading-snug font-bold tracking-[0.01em]">
        {title}
      </h1>
      <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">{body}</p>
      {children}
    </section>
  );
}

/** A host's name inside Chinese text: a space where it meets the Chinese with a Latin letter or digit. */
function spaced(name: string): string {
  return `${/^[A-Za-z0-9]/.test(name) ? ' ' : ''}${name}`;
}

/** The same on both sides, for a name in the middle of a sentence. */
function inText(name: string): string {
  return `${spaced(name)}${/[A-Za-z0-9]$/.test(name) ? ' ' : ''}`;
}

/** The time now, again every second, for the retry countdown. */
function useTicking(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
