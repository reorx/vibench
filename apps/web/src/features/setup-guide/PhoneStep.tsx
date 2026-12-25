import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { usePasskeys, usePushSettings, useRelayStatus, useSetupDecision } from '@/app/queries.ts';
import { api, hosted, sync } from '@/app/runtime.ts';
import { QrCode } from '@/components/qr-code.tsx';
import type { PasskeyLink } from '@/lib/api/types.ts';
import { linkMaker, pairingReasonOf, pairingUnavailableText } from '@/lib/pairing/host-status.ts';
import { PasskeyVerificationDeclined, withPasskeyVerification } from '@/lib/passkey-verification.ts';
import { stepStatus } from '@/lib/setup-guide.ts';
import { RelayJoin } from '../account/RelayJoin.tsx';
import { usePasskeyVerification } from '../account/PasskeyVerifySheet.tsx';
import { usePhone } from '../coordinator/CoordinatorFrame.tsx';
import { Ic } from '../coordinator/parts.tsx';
import { useTick } from '../devices/device-parts.tsx';
import { Btn, Group, LinkButton, StepPage, useGuide } from './parts.tsx';

const TITLE = '在手机上看进展、做决定';

/** 第 4 步: one phone linked is all it takes; without an invitation code the user goes on without it. */
export function PhoneStep() {
  const { guide, go } = useGuide();
  const decide = useSetupDecision();
  const relay = useRelayStatus();
  const status = stepStatus(guide, 'phone');
  const skip = () => {
    if (status !== 'todo') return go('project');
    decide.mutate({ action: 'skip', step: 'phone' }, { onSuccess: () => go('project') });
  };
  const skipping = (why: string) => ({
    red: decide.isError,
    why: decide.isError ? `没有记下来：${decide.error.message}` : why,
    acts: (
      <Btn disabled={decide.isPending} onClick={skip}>
        {status === 'skipped' ? '继续' : '先跳过'}
      </Btn>
    ),
  });
  const maker = relay.isPending ? undefined : linkMaker(relay.data);
  if (status !== 'done' && maker?.kind === 'unavailable')
    return maker.reason === 'relay_unjoined' ? (
      <NotJoined foot={skipping('稍后可在本机「账号 → 连接新设备」继续。')} />
    ) : (
      <StepPage title={TITLE} lede={`${maker.text}。`} foot={skipping('以后从账号页的「连接新设备」也能连。')} />
    );
  return (
    <StepPage
      title={TITLE}
      lede={
        maker?.kind === 'available' && maker.note
          ? maker.note
          : 'Coordinator 有事问你时，手机会收到通知，点开就能回答。'
      }
      foot={
        status === 'done'
          ? {
              why: '通知可以以后再开。',
              acts: (
                <Btn kind="go" onClick={() => go('project')}>
                  继续
                </Btn>
              ),
            }
          : skipping('以后从账号页的「连接新设备」也能连。')
      }
    >
      {relay.isPending ? null : <Pair linked={status === 'done'} />}
    </StepPage>
  );
}

function NotJoined({ foot }: { foot: React.ComponentProps<typeof StepPage>['foot'] }) {
  return (
    <StepPage title={TITLE} lede="手机经中转连接这台 Mac，内容全程加密。跳过这一步也能使用全部本机功能。" foot={foot}>
      <Group name="先让这台 Mac 加入中转">
        <RelayJoin guide />
      </Group>
    </StepPage>
  );
}

/** The code on the left; on the right what the phone does, one after the other. */
function Pair({ linked }: { linked: boolean }) {
  const phone = usePhone();
  const passkeys = usePasskeys();
  const push = usePushSettings();
  const newest = passkeys.data?.filter(({ usable }) => usable).at(-1);
  const receivers = push.data?.subscriptions.filter(
    ({ deliveryScope, requiresReenable }) => deliveryScope !== 'local' && !requiresReenable,
  );
  const notified = linked ? receivers?.at(-1) : undefined;
  const test = useMutation({
    mutationFn: (id: string) => api.testPushSubscription(id),
    retry: false,
    onSuccess: (subscription) => sync.storePushSubscription(subscription),
  });
  return (
    <div className={`sg-pair${phone ? ' one' : ''}`}>
      {!phone && <Code linked={linked} />}
      <div>
        <Row
          state={linked ? 'done' : 'now'}
          name={linked ? `${newest?.name ?? '手机'} 已连上` : '用 iPhone 的相机扫这个码'}
        >
          {linked
            ? '通行密钥已登记，以后用面容 ID 登录。'
            : phone
              ? '二维码在电脑上：在这台 Mac 的浏览器里打开设置向导的这一步，用手机扫。'
              : '在手机上打开网页，按提示登记一把通行密钥。以后用面容 ID 登录，不用记密码。'}
        </Row>
        <Row
          state={notified ? 'done' : linked ? 'now' : 'later'}
          name={notified ? '通知已打开' : '加到主屏幕，打开通知'}
        >
          {notified
            ? `${notified.name} 会收到通知。`
            : linked && (
                <>
                  在 Safari 的分享菜单里点「添加到主屏幕」，再从主屏幕打开它，
                  {phone ? (
                    <>
                      在
                      <Link className="sg-link" to={paths.notifications()}>
                        「通知」页
                      </Link>
                      打开通知
                    </>
                  ) : (
                    '在菜单的「通知」里打开通知'
                  )}
                  。iPhone 只给主屏幕上的网页发通知。
                </>
              )}
        </Row>
        <Row
          state={test.isSuccess ? 'done' : notified ? 'now' : 'later'}
          name="收一条测试通知"
          act={
            linked && (
              <Btn disabled={!notified || test.isPending} onClick={() => notified && test.mutate(notified.id)}>
                {test.isPending ? '正在发…' : test.isSuccess ? '再发一条' : '发一条'}
              </Btn>
            )
          }
        >
          {test.isError
            ? `没有发出去：${test.error.message}`
            : test.isSuccess
              ? '已经发出，看看手机收到没有。'
              : linked && !notified
                ? '手机上打开通知以后再发。'
                : null}
        </Row>
      </div>
    </div>
  );
}

function Row({
  state,
  name,
  act,
  children,
}: {
  state: 'now' | 'done' | 'later';
  name: string;
  act?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`sg-row${state === 'later' ? ' later' : ''}`} role="group" aria-label={name} data-state={state}>
      <span className={`mark ${state === 'done' ? 'on' : state === 'now' ? 'wait' : ''}`}>
        {state === 'done' ? (
          <Ic name="check" />
        ) : state === 'now' ? (
          <span className="si si-waiting_user" />
        ) : (
          <span className="sg-ring" />
        )}
      </span>
      <div className="name">{name}</div>
      <div className="act">{act}</div>
      {children && <p className="wide">{children}</p>}
    </div>
  );
}

/**
 * The pairing link as a QR code. On the Mac's own page it is made as the step opens; where a passkey would be
 * asked for first (the hosted page), only on a press. A new one puts the one before out of use.
 */
function Code({ linked }: { linked: boolean }) {
  const now = useTick(1000);
  const [link, setLink] = useState<PasskeyLink>();
  const verification = usePasskeyVerification('生成配对链接');
  const create = useMutation({
    mutationFn: () => withPasskeyVerification(api.createPasskeyLink, verification.confirm),
    retry: false,
    onSuccess: setLink,
  });
  const { mutate } = create;
  const alone = !hosted.connection && !linked;
  useEffect(() => {
    if (alone) mutate();
    // Once, as the step opens: being linked later does not ask for another.
  }, []);
  const expired = !!link && Date.parse(link.expiresAt) <= now;
  const refused = pairingReasonOf(create.error);
  const again = (words: string) => (
    <LinkButton disabled={create.isPending} onClick={() => mutate()}>
      {words}
    </LinkButton>
  );
  const caption = () => {
    if (create.isPending) return '正在生成二维码…';
    if (create.isError) {
      const why =
        create.error instanceof PasskeyVerificationDeclined
          ? '没有验证通行密钥，所以没有生成。'
          : refused
            ? `${pairingUnavailableText(refused)}。`
            : `没有生成：${create.error.message}。`;
      return (
        <span role="alert">
          {why}
          {again('再试一次')}
        </span>
      );
    }
    if (!link) return again(linked ? '连另一台手机' : '生成二维码');
    if (linked) return <>二维码已经用过。{again('连另一台手机')}</>;
    if (expired) return <>过期了，{again('换一个')}</>;
    return <>15 分钟内有效，只能用一次。{again('换一个')}</>;
  };
  return (
    <figure>
      <div className={`sg-qr${link ? '' : ' empty'}${linked || expired ? ' used' : ''}`}>
        {link ? <QrCode text={link.url} label="配对链接的二维码" className="code" /> : linked ? '已连上' : null}
      </div>
      <figcaption>{caption()}</figcaption>
      {verification.sheet}
    </figure>
  );
}
