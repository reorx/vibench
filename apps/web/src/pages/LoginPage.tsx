import { FeedbackButton } from '@/app/FeedbackButton.tsx';
import { loginChanged } from '@/app/feedback-session.ts';
import { useMutation } from '@tanstack/react-query';
import { KeyRound, Link2Off, LockOpen } from 'lucide-react';
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useAuthMethods } from '@/app/queries.ts';
import { api, hosted, queryClient, sync, webauthn } from '@/app/runtime.ts';
import { ShellUpdateBanner } from '@/app/ShellUpdateBanner.tsx';
import { TopBanners } from '@/app/TopBanners.tsx';
import { VersionBanner } from '@/app/VersionBanner.tsx';
import { ConnectionSignals } from '@/app/ConnectionSignals.tsx';
import { logoutNoticeOf } from '@/app/use-logout.ts';
import { ApiFault, CautionBox, FaultBox, Lamp, RowsSkeleton } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Wordmark } from '@/components/wordmark.tsx';
import { DisconnectSheet } from '@/features/account/DisconnectSheet.tsx';
import { UpdateScope } from '@/features/update/UpdateScope.tsx';
import { UpdateStrip } from '@/features/update/UpdateStrip.tsx';
import { useThroughRestart } from '@/features/update/use-through-restart.ts';
import { ApiError, OutcomeUnknownError } from '@/lib/api/client.ts';
import type { User } from '@/lib/api/types.ts';
import { formatWait, nextPathFrom } from '@/lib/auth-redirect.ts';
import { forgetUnknownPasskey, passkeyFailure, passkeySiteMismatch } from '@/lib/passkey.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import type { ConnectionState } from '@/lib/tunnel/connection.ts';
import { loginWait } from '@/lib/tunnel/connection-notice.ts';

/**
 * The login page. The entrance decides how (GET /api/auth/methods): here on the Mac, the user name
 * and password only (decision 41: the local entrance takes no passkey login), or how to set them up
 * while this Mac has no account; in the hosted page's
 * tunnel, a passkey only. Either way it goes on to where the user was going (`?next=`, a
 * notification's link included), else the home page. Come from 退出登录 on the hosted page, it first
 * says what the host did not hear (use-logout.ts; security review 5). While the hosted page's
 * connection cannot take a request (the Mac offline), the methods cannot be read: it says when
 * logging in can happen instead of a fault, and reads them again once the connection is back.
 */
export function LoginPage() {
  const methods = useAuthMethods();
  const loggedOut = logoutNoticeOf(useLocation().state);
  const connection = useConnectionState();
  const wait = refused(methods.error) && connection ? loginWait(connection) : undefined;
  useConnectionBack(connection, () => {
    if (methods.isError) void methods.refetch();
  });
  const waiting = useThroughRestart({
    failed: methods.isError,
    read: async () => (await methods.refetch()).isError,
  });
  return (
    <LoginFrame>
      {loggedOut && (
        <CautionBox className="mb-6">
          <p role="status" className="font-semibold">
            {loggedOut.title}
          </p>
          <p>{loggedOut.body}</p>
        </CautionBox>
      )}
      {methods.isPending || waiting ? (
        <RowsSkeleton rows={2} />
      ) : wait ? (
        <WaitLine text={wait} then="连上之后这里会出现登录按钮，不用刷新。" />
      ) : methods.error ? (
        methods.isFetching ? (
          <RowsSkeleton rows={2} />
        ) : (
          <ApiFault error={methods.error} title="读不到登录方式">
            <Button variant="secondary" onClick={() => void methods.refetch()}>
              再试一次
            </Button>
          </ApiFault>
        )
      ) : methods.data.ingress === 'local' ? (
        methods.data.accountMissing ? (
          <AccountMissing checking={methods.isFetching} recheck={() => void methods.refetch({ cancelRefetch: false })} />
        ) : (
          <PasswordLogin />
        )
      ) : methods.data.passkey ? (
        <PasskeyLogin />
      ) : (
        <FaultBox title="这台 Mac 没有设置托管网页的地址（VIBENCH_WEB_ORIGIN），这里不能用通行密钥登录" />
      )}
    </LoginFrame>
  );
}

/** The hosted page's connection state, as it changes; undefined on the Mac's own page. */
function useConnectionState(): ConnectionState | undefined {
  const connection = hosted.connection;
  return useSyncExternalStore(connection?.watch ?? noWatch, () => connection?.state);
}

const noWatch = () => () => undefined;

/** The connection is up: connected, logged in or waiting for a login. */
function canTakeRequests(state: ConnectionState): boolean {
  return state.status === 'connected' || state.status === 'auth_required';
}

/** Calls `back` when the hosted page's connection can take requests again after it could not. */
function useConnectionBack(state: ConnectionState | undefined, back: () => void): void {
  const up = state ? canTakeRequests(state) : undefined;
  const before = useRef(up);
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => {
    const was = before.current;
    before.current = up;
    if (up && was === false) latest.current();
  }, [up]);
}

/** A request the hosted page's connection could not take (lib/tunnel/connection.ts's refusalError): not sent. */
function refused(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'network_error';
}

/** When logging in can happen, in place of a fault; the connection's notice keeps quiet meanwhile (index.css). */
function WaitLine({ text, then }: { text: string; then: string }) {
  return (
    <p role="status" data-login-wait className="text-[0.9375rem] leading-relaxed text-muted-foreground">
      {text}。{then}
    </p>
  );
}

/** The narrow column with the wordmark. */
function LoginFrame({ children }: { children: ReactNode }) {
  return (
    <ConnectionSignals>
      <UpdateScope reads={false}>
        <TopBanners>
          <UpdateStrip />
          <VersionBanner />
          <ShellUpdateBanner />
        </TopBanners>
      </UpdateScope>
      <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
        <div className="mb-10">
          <Wordmark />
          <p className="mt-4 text-[0.9375rem] leading-relaxed text-muted-foreground">
            管理你 Mac mini 上的 Claude Code 和 Codex：看进展、发消息、启动任务。
          </p>
        </div>
        {children}
        <FeedbackButton page="login" className="mt-3 text-muted-foreground" />
      </main>
    </ConnectionSignals>
  );
}

/**
 * Logged in: who it is goes into the cache, and the page goes on to where the user was going. A login that ran
 * out left what it read, and this one may be another account's: it goes first, as logging out has it
 * (use-logout.ts).
 */
function useLoggedIn() {
  const navigate = useNavigate();
  const location = useLocation();
  return (user: User) => {
    loginChanged();
    sync.coordinators.forget();
    queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.authMethods[0] });
    queryClient.setQueryData(queryKeys.me, user);
    void navigate(nextPathFrom(location.search), { replace: true });
  };
}

/**
 * In the hosted page's tunnel: the system's passkey sheet, no password to guess. Without a passkey
 * for this Mac (deleted on the account page, or gone from the device) the way back is pairing again:
 * 断开这台主机, then a new link. Every Mac shares one web origin, so the sheet also lists the others'
 * passkeys: one of those is refused (passkey_other_host) and left alone, and the user picks again.
 */
function PasskeyLogin() {
  const [disconnecting, setDisconnecting] = useState(false);
  const loggedIn = useLoggedIn();
  const supported = webauthn.supported();
  const connection = useConnectionState();
  const login = useMutation({
    mutationFn: async () => {
      const options = await api.passkeyLoginOptions();
      const response = await webauthn.authenticate(options);
      return api.passkeyLogin(response).catch(async (error: unknown) => {
        // One of this Mac's own passkeys it no longer has (deleted on the account page): the system may
        // hide it from now on, checked against the pinned host ID. Best effort; browsers without the signal ignore it.
        const hostId = hosted.connection?.hostId;
        if (hostId) await forgetUnknownPasskey(webauthn, hostId, error, options, response);
        // The tunnel may now be bound to a login this page never got: logging in again needs a new one.
        if (error instanceof OutcomeUnknownError)
          void hosted.connection?.resume({ handshake: true }).catch(() => undefined);
        throw error;
      });
    },
    onSuccess: loggedIn,
  });

  const error = login.error;
  const failure = error ? passkeyFailure(error) : undefined;
  const siteMismatch = hosted.connection && passkeySiteMismatch(error);
  const hostName = hosted.connection?.state.hostName ?? '这台 Mac';
  // Pressed while the Mac was offline: said as when it can log in, and gone once the connection is back.
  const wait = refused(error) && connection ? loginWait(connection) : undefined;
  useConnectionBack(connection, () => {
    if (refused(login.error)) login.reset();
  });
  return (
    <div className="space-y-5">
      <div className="space-y-2.5">
        <Button
          type="button"
          size="lg"
          className="w-full"
          disabled={!supported || login.isPending}
          onClick={() => login.mutate()}
        >
          <KeyRound />
          {login.isPending ? '验证中…' : '用通行密钥登录'}
        </Button>
        {siteMismatch ? (
          <CautionBox>
            <div role="alert">
              <p className="font-semibold">这台 Mac 用的是另一个登录站点</p>
              <p>
                原来的通行密钥在这里不能用。请点「断开这台主机」，再到 Mac 的账号页点「连接新设备」，用新链接重新配对。
              </p>
            </div>
          </CautionBox>
        ) : (
          <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            这台设备上没有能用的通行密钥（例如在 Mac 上删掉了）？断开这台主机，再用 Mac
            账号页「连接新设备」生成的配对链接重新配对。
          </p>
        )}
        {hosted.connection && (
          <Button type="button" variant="secondary" size="lg" className="w-full" onClick={() => setDisconnecting(true)}>
            <Link2Off />
            断开这台主机
          </Button>
        )}
      </div>
      {disconnecting && <DisconnectSheet onClose={() => setDisconnecting(false)} />}
      {!supported || failure === 'unsupported' ? (
        <CautionBox>这个浏览器不支持通行密钥</CautionBox>
      ) : wait ? (
        <WaitLine text={wait} then="连上之后再点一次「用通行密钥登录」。" />
      ) : error instanceof ApiError && error.code === 'passkey_unknown' ? (
        <p role="alert" className="flex items-start gap-2 text-sm leading-relaxed font-semibold text-danger-ink">
          <Lamp tone="fault" size="sm" className="mt-1.5" />
          {error.message}
        </p>
      ) : error instanceof ApiError && error.code === 'passkey_other_host' ? (
        <CautionBox>
          <p role="alert" className="font-semibold">
            这把通行密钥是别的 Mac 的
          </p>
          <p>
            {`系统把所有 Mac 的通行密钥列在一起。再点一次「用通行密钥登录」，换一把${inText(hostName)}的。名字相同的有两把时，其中一把是${inText(hostName)}重新加入中转之前添加的，已经不能用。`}
          </p>
        </CautionBox>
      ) : error instanceof OutcomeUnknownError ? (
        <CautionBox>
          <p role="alert" className="font-semibold">
            连接断了，再试一次
          </p>
          <p>请求途中和 Mac 的连接断了，会自动重新连上。再点一次「用通行密钥登录」。</p>
        </CautionBox>
      ) : error && failure !== 'cancelled' && !siteMismatch ? (
        <ApiFault error={error} />
      ) : null}
    </div>
  );
}

/** A host's name inside Chinese text: a space on the side where it meets the Chinese with a Latin letter or digit. */
function inText(name: string): string {
  return `${/^[A-Za-z0-9]/.test(name) ? ' ' : ''}${name}${/[A-Za-z0-9]$/.test(name) ? ' ' : ''}`;
}

/**
 * Here on a Mac without an account: no form, since no name or password can be right. The account is
 * made in the terminal, so it looks again when the user comes back from there, and on the button.
 */
function AccountMissing({ checking, recheck }: { checking: boolean; recheck: () => void }) {
  const onReturn = useEffectEvent(() => {
    if (document.visibilityState === 'visible') recheck();
  });
  useEffect(() => {
    // Both: a terminal beside the browser takes the focus and leaves the page visible.
    const listen = () => onReturn();
    window.addEventListener('focus', listen);
    document.addEventListener('visibilitychange', listen);
    return () => {
      window.removeEventListener('focus', listen);
      document.removeEventListener('visibilitychange', listen);
    };
  }, []);
  return (
    <div className="space-y-5">
      <p className="text-[0.9375rem] leading-relaxed">
        这台 Mac 还没有设置账号。在这台 Mac 的终端运行 <Command>~/.vibench/bin/vibench setup</Command>，设好用户名和密码后回到这里。
      </p>
      <Button type="button" size="lg" className="w-full" disabled={checking} onClick={recheck}>
        {checking ? '检查中…' : '重新检查'}
      </Button>
    </div>
  );
}

function Command({ children }: { children: string }) {
  return <code className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">{children}</code>;
}

/**
 * Here on the Mac: the user name and the password, and where they come from. Opened at an http:// address
 * of the network, it says that others there may see them.
 */
function PasswordLogin() {
  const loggedIn = useLoggedIn();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [lockedUntil, setLockedUntil] = useState<number | undefined>();
  const secondsLeft = useSecondsUntil(lockedUntil);
  const locked = secondsLeft > 0;

  const login = useMutation({
    mutationFn: () => api.login(username, password),
    onSuccess: loggedIn,
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'login_locked' && error.retryAfterSeconds) {
        setLockedUntil(Date.now() + error.retryAfterSeconds * 1000);
      }
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!locked) login.mutate();
  };

  const error = login.error;
  const wrongPassword = error instanceof ApiError && error.code === 'invalid_credentials';
  const lockError = error instanceof ApiError && error.code === 'login_locked';

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <div className="space-y-2">
        <Label htmlFor="username">用户名</Label>
        <Input
          id="username"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={username}
          onChange={(event) => setUsername(event.target.value)}
          aria-invalid={wrongPassword || undefined}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="password">密码</Label>
        <Input
          id="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          aria-invalid={wrongPassword || undefined}
        />
      </div>

      {locked ? (
        <CautionBox>
          登录失败次数过多，已锁定。还要等 <strong className="tabular">{formatWait(secondsLeft)}</strong>。
          已经登录的设备不受影响。
        </CautionBox>
      ) : wrongPassword ? (
        <p role="alert" className="flex items-center gap-2 text-sm font-semibold text-danger-ink">
          <Lamp tone="fault" size="sm" />
          用户名或密码不正确
        </p>
      ) : error && !lockError ? (
        <ApiFault error={error} />
      ) : null}

      <Button
        type="submit"
        size="lg"
        className="w-full"
        disabled={username === '' || password === '' || locked || login.isPending}
      >
        {login.isPending ? '登录中…' : locked ? `锁定中 · ${formatWait(secondsLeft)}` : '登录'}
      </Button>
      {!window.isSecureContext && (
        <p className="flex items-start gap-2 text-sm leading-relaxed font-semibold">
          <LockOpen aria-hidden className="mt-1 size-4 shrink-0" />
          这个连接没有加密，同一网络里的人可能看到你的密码。
        </p>
      )}
      <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
        用户名和密码是安装时在这台 Mac 的终端里设的，只对这台 Mac 有效。忘了：在终端运行 <Command>~/.vibench/bin/vibench user</Command>{' '}
        查看用户名，运行 <Command>{'~/.vibench/bin/vibench user <用户名>'}</Command> 重设密码。
      </p>
    </form>
  );
}

/** Whole seconds left until the given moment, updated every second. */
function useSecondsUntil(until: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
}
