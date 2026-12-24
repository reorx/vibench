import { useMutation } from '@tanstack/react-query';
import { cn } from 'cn';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { api, queryClient, sync } from '@/app/runtime.ts';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';
import { ApiFault, CautionBox, Lamp, Plate } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NotVerified, usePasskeyVerification } from '@/features/account/PasskeyVerifySheet.tsx';
import type { Device, DeviceAccess, DeviceDetail } from '@/lib/api/types.ts';
import { sshTargetPrefill, sshTargetProblem } from '@/lib/devices.ts';
import { formatWhen } from '@/lib/format.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { PasskeyVerificationDeclined, withPasskeyVerification } from '@/lib/passkey-verification.ts';
import { Section } from './device-parts.tsx';

// A device as a master (its SSH address, remote login, the sub-devices it lets in) and as a
// sub-device (its access to every other master), PRD 主设备与子设备互通.

export function MasterPanel({ device }: { device: DeviceDetail }) {
  const remoteLogin = device.checks.find((check) => check.id === 'remote_login');
  return (
    <Section title="作为主设备">
      <div className="space-y-4 rounded-lg border border-panel-edge bg-card p-4">
        <SshTargetForm device={device} />
        {remoteLogin && (
          <p className="text-[0.8125rem] leading-relaxed">
            <span className="font-bold">远程登录：</span>
            {remoteLogin.status === 'pass'
              ? '已开启'
              : remoteLogin.status === 'na'
                ? '暂不需要（还没有其他设备）'
                : '没有开启，子设备无法从这台设备取代码'}
            {remoteLogin.status !== 'pass' && remoteLogin.status !== 'na' && remoteLogin.fix && (
              <span className="block text-muted-foreground">{remoteLogin.fix}</span>
            )}
          </p>
        )}
        <SubDevices device={device} />
      </div>
    </Section>
  );
}

function SshTargetForm({ device }: { device: DeviceDetail }) {
  // What the user typed; until then the saved address, or the server's suggestion when there is none.
  const [draft, setDraft] = useState<string>();
  const value = draft ?? sshTargetPrefill(device);
  const [touched, setTouched] = useState(false);
  const save = useMutation({
    mutationFn: (sshTarget: string | null) => api.setSshTarget(device.id, sshTarget),
    retry: false,
    onSuccess: (saved) => {
      sync.storeDevice(saved);
      setDraft(undefined);
      setTouched(false);
    },
  });
  const problem = sshTargetProblem(value);
  const unchanged = value === device.sshTarget;
  useUnsavedEdit('edit', value !== sshTargetPrefill(device));

  function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    if (problem || unchanged || save.isPending) return;
    save.mutate(value);
  }

  return (
    <form onSubmit={submit} className="space-y-1.5" noValidate>
      <div className="flex items-baseline justify-between gap-2">
        <Label htmlFor="ssh-target">SSH 地址</Label>
        <span className="text-xs text-muted-foreground">
          {device.sshTarget ? (
            <>
              现在：<span className="font-mono">{device.sshTarget}</span>
            </>
          ) : device.sshTargetSuggestion ? (
            '还没有填写，下面是建议值'
          ) : (
            '还没有填写'
          )}
        </span>
      </div>
      <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
        子设备通过这个地址连这台设备取代码，格式 user@host[:port]，不支持 IPv6 地址。
      </p>
      <div className="flex gap-2">
        <Input
          id="ssh-target"
          value={value}
          onChange={(event) => {
            setDraft(event.target.value);
            save.reset();
          }}
          aria-invalid={touched && problem !== null}
          aria-describedby="ssh-target-hint"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          className="min-w-0 flex-1 font-mono"
        />
        <Button type="submit" size="lg" disabled={save.isPending || unchanged}>
          {save.isPending ? '保存中…' : '保存'}
        </Button>
      </div>
      <p id="ssh-target-hint" className={cn('text-[0.8125rem]', touched && problem ? 'text-danger-ink' : 'sr-only')}>
        {touched && problem}
      </p>
      {device.sshTarget && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2.5"
          disabled={save.isPending}
          onClick={() => save.mutate(null)}
        >
          清除地址
        </Button>
      )}
      {save.error && <ApiFault error={save.error} title="没有保存 SSH 地址" />}
    </form>
  );
}

function SubDevices({ device }: { device: DeviceDetail }) {
  const here = useInterfacePaths();
  const subs = device.access.subDevices;
  const [confirming, setConfirming] = useState<string>();
  const revoke = useMutation({
    mutationFn: (subId: string) => api.revokeAccess(subId, device.id),
    retry: false,
    onSettled: () => {
      setConfirming(undefined);
      void queryClient.invalidateQueries({ queryKey: queryKeys.device(device.id), exact: true });
    },
  });
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-bold text-muted-foreground">已授权的子设备</h3>
      {subs.length === 0 ? (
        <p className="text-[0.8125rem] text-muted-foreground">还没有。在子设备的详情页对这台设备点「授权访问」。</p>
      ) : (
        <ul className="divide-y divide-rule rounded-md border border-rule">
          {subs.map((sub) => (
            <li key={sub.deviceId} className="space-y-2 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <Link
                  to={here.device(sub.deviceId)}
                  className="min-w-0 flex-1 truncate font-bold underline decoration-input underline-offset-4"
                >
                  {sub.name}
                </Link>
                {sub.state === 'revoking' ? (
                  <Plate tone="faint">撤销中</Plate>
                ) : confirming === sub.deviceId ? null : (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={revoke.isPending}
                    onClick={() => setConfirming(sub.deviceId)}
                  >
                    撤销
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {sub.state === 'revoking' ? (
                  '这台设备上线后撤销'
                ) : (
                  <>
                    授权于{' '}
                    <time className="font-mono tabular" dateTime={sub.authorizedAt}>
                      {formatWhen(sub.authorizedAt)}
                    </time>
                  </>
                )}
              </p>
              {confirming === sub.deviceId && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[0.8125rem]">撤销后 {sub.name} 不能再从这台设备取代码。</span>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming(undefined)}>
                    先不
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={revoke.isPending}
                    onClick={() => revoke.mutate(sub.deviceId)}
                  >
                    {revoke.isPending ? '撤销中…' : '确认撤销'}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {revoke.error && <ApiFault error={revoke.error} title="没有撤销授权" />}
    </div>
  );
}

type MasterAccess = DeviceAccess['masters'][number];

/** For each other master: authorized or not, connected or not, and the button to change it. */
export function SubPanel({ device, devices }: { device: DeviceDetail; devices: Device[] | undefined }) {
  if (device.access.masters.length === 0) return null;
  return (
    <Section title="作为子设备">
      <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
        授权后，这台设备可以读取主设备上的项目仓库、只读拷贝项目里的文件，并把 vibench/
        开头的分支推回主设备，不能做别的事。授权需要两台设备都在线。
      </p>
      <ul className="overflow-hidden rounded-lg border border-panel-edge bg-card">
        {device.access.masters.map((master) => (
          <MasterRow key={master.deviceId} device={device} master={master} devices={devices} />
        ))}
      </ul>
    </Section>
  );
}

function MasterRow({
  device,
  master,
  devices,
}: {
  device: DeviceDetail;
  master: MasterAccess;
  devices: Device[] | undefined;
}) {
  const here = useInterfacePaths();
  const masterDevice = devices?.find((held) => held.id === master.deviceId);
  // Installs this device's SSH key on the master: a passkey login proves its user first (security review B-O1).
  const verification = usePasskeyVerification('授权访问');
  const authorize = useMutation({
    mutationFn: () => withPasskeyVerification(() => api.authorizeAccess(device.id, master.deviceId), verification.confirm),
    retry: false,
    onSuccess: (detail) => sync.storeDeviceDetail(detail),
  });
  const revoke = useMutation({
    mutationFn: () => api.revokeAccess(device.id, master.deviceId),
    retry: false,
    onSettled: () => void queryClient.invalidateQueries({ queryKey: queryKeys.device(device.id), exact: true }),
  });
  // Why 授权访问 cannot be pressed now, said instead of the press failing.
  const blocked = !device.online
    ? '这台设备离线，上线后才能授权。'
    : masterDevice && !masterDevice.online
      ? `${master.name} 离线，上线后才能授权。`
      : masterDevice && !masterDevice.sshTarget
        ? `${master.name} 还没有填写 SSH 地址，先在它的详情页填写。`
        : null;

  return (
    <li data-master={master.deviceId} className="space-y-2 border-b border-rule px-3 py-3 last:border-b-0">
      <div className="flex items-center gap-2">
        <AccessLamp master={master} />
        <Link
          to={here.device(master.deviceId)}
          className="min-w-0 flex-1 truncate font-bold underline decoration-input underline-offset-4"
        >
          {master.name}
        </Link>
        <AccessPlate master={master} />
      </div>
      <AccessState master={master} />
      {master.state === 'unauthorized' && (
        <>
          <Button
            type="button"
            size="sm"
            disabled={blocked !== null || authorize.isPending}
            onClick={() => authorize.mutate()}
          >
            {authorize.isPending ? '授权中…' : '授权访问'}
          </Button>
          {blocked && <p className="text-[0.8125rem] text-muted-foreground">{blocked}</p>}
        </>
      )}
      {master.state !== 'unauthorized' && (
        <Button type="button" variant="secondary" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
          {revoke.isPending ? '撤销中…' : master.state === 'revoking' ? '再次撤销' : '撤销授权'}
        </Button>
      )}
      {authorize.error instanceof PasskeyVerificationDeclined ? (
        <NotVerified what="没有授权" />
      ) : (
        authorize.error && <ApiFault error={authorize.error} title="没有授权" />
      )}
      {verification.sheet}
      {revoke.error && <ApiFault error={revoke.error} title="没有撤销授权" />}
      {authorize.isSuccess && master.state === 'authorized' && master.connection === 'failed' && (
        <CautionBox>已授权，但这台设备连不上 {master.name}：看上面的原因，处理后点「重新检查」。</CautionBox>
      )}
    </li>
  );
}

/** Connected is a device state, so it has a lamp: green connected, red a failed connection, unlit otherwise. */
function AccessLamp({ master }: { master: MasterAccess }) {
  if (master.state === 'authorized' && master.connection === 'connected')
    return <Lamp tone="done" size="sm" label="已连通" />;
  if (master.state === 'authorized' && master.connection === 'failed')
    return <Lamp tone="fault" size="sm" label="连接失败" />;
  return <Lamp tone="off" size="sm" label="未连通" />;
}

function AccessPlate({ master }: { master: MasterAccess }) {
  if (master.state === 'unauthorized') return <Plate tone="faint">未授权</Plate>;
  if (master.state === 'revoking') return <Plate tone="faint">撤销中</Plate>;
  return <Plate>已授权</Plate>;
}

function AccessState({ master }: { master: MasterAccess }) {
  if (master.state === 'unauthorized') return null;
  const when = master.checkedAt && (
    <>
      {' · '}
      <time className="font-mono text-xs tabular" dateTime={master.checkedAt}>
        {formatWhen(master.checkedAt)}
      </time>
      {master.stale ? '（旧结果）' : ''}
    </>
  );
  if (master.state === 'revoking') {
    return <p className="text-[0.8125rem] text-muted-foreground">已停止授权，等 {master.name} 上线后撤销。</p>;
  }
  return (
    <div className="space-y-1 text-[0.8125rem]">
      <p className={cn(master.connection === 'failed' && 'font-semibold text-danger-ink')}>
        {master.connection === 'connected' ? '已连通' : master.connection === 'failed' ? '连接失败' : '还没测过连接'}
        <span className="font-normal text-muted-foreground">{when}</span>
      </p>
      {master.detail && (
        <pre className="max-h-40 overflow-auto rounded-sm bg-secondary p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere">
          {master.detail}
        </pre>
      )}
    </div>
  );
}
