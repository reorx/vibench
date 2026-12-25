import { useMutation } from '@tanstack/react-query';
import { Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, sync } from '@/app/runtime.ts';
import { ApiFault } from '@/components/panel.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import type { PushSubscriptionView } from '@/lib/api/types.ts';
import { momentLabel } from '@/lib/format.ts';
import { checkPasskeyName } from '@/lib/passkey.ts';
import { Ask } from './Ask.tsx';
import { Act } from './DeviceCard.tsx';
import { NameField } from './NameField.tsx';
import type { DeviceNotices } from './use-device-notices.ts';

/** 接收通知的设备: every device of the account a push goes to, this one first, each to rename or remove. */
export function ReceivingDevices({ settings, own }: Pick<DeviceNotices, 'settings' | 'own'>) {
  const listed = settings.data?.subscriptions;
  const rows = listed?.toSorted((a, b) => Number(b === own) - Number(a === own));
  return (
    <section aria-label="接收通知的设备">
      <div className="stg-title">
        <h2>接收通知的设备</h2>
        <span>页面关着时推送到这些设备</span>
      </div>
      <ReadNotice query={settings} name="接收通知的设备" />
      {rows?.length === 0 && <p className="nt-none">还没有设备接收通知。</p>}
      {rows && rows.length > 0 && (
        <ul className="nt-list">
          {rows.map((device) => (
            <DeviceRow key={device.id} device={device} here={device === own} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DeviceRow({ device, here }: { device: PushSubscriptionView; here: boolean }) {
  const [naming, setNaming] = useState(false);
  const rename = useMutation({
    mutationFn: (name: string) => api.renamePushSubscription(device.id, name),
    retry: false,
    onSuccess: (saved) => sync.storePushSubscription(saved),
  });
  // The new name while it is saved; the old one again if it was refused.
  const name = rename.isPending ? rename.variables : device.name;
  return (
    <li data-push-device-id={device.id}>
      <div>
        {naming ? (
          <NameField
            name={device.name}
            label="设备的名字"
            max={60}
            fits={(next) => checkPasskeyName(next).ok}
            onEnd={(next) => {
              setNaming(false);
              if (next !== undefined) rename.mutate(next);
            }}
          />
        ) : (
          <b>{name}</b>
        )}
        {here && <small className="nt-tag">这台</small>}
        <Delivery device={device} here={here} />
        {rename.error && (
          <div className="nt-fault">
            <ApiFault error={rename.error} title="名字没有改成" />
          </div>
        )}
      </div>
      <HoverTip tip="改名" named>
        <button
          type="button"
          className="nt-i"
          aria-label={`改名 ${device.name}`}
          disabled={rename.isPending}
          onClick={() => {
            rename.reset();
            setNaming(true);
          }}
        >
          <Pencil aria-hidden size={14} />
        </button>
      </HoverTip>
      {!here && <Remove device={device} />}
    </li>
  );
}

/** Whether pushes get there: gone at the push service, stopped by the host, failed the last time, or well. */
function Delivery({ device, here }: { device: PushSubscriptionView; here: boolean }) {
  const { name, goneAt, requiresReenable, lastSuccessAt, lastFailureAt, lastFailure } = device;
  if (requiresReenable) {
    const again = here ? '在上面重新开启。' : `要在 ${name} 上重新开启。`;
    return (
      <>
        <p className="red">
          <i className="dot" />
          {goneAt ? '已失效' : '已停发'}
        </p>
        <p>
          {goneAt ? `${momentLabel(goneAt)}，推送服务说它不存在了。` : '主机换过中转身份或托管网址。'}
          {again}
        </p>
      </>
    );
  }
  if (lastFailureAt && (!lastSuccessAt || Date.parse(lastFailureAt) > Date.parse(lastSuccessAt)))
    return (
      <>
        <p className="red">
          <i className="dot" />
          最近送达失败 · {momentLabel(lastFailureAt)}
        </p>
        {lastFailure && <p>{lastFailure}</p>}
      </>
    );
  return (
    <p>
      <i className="dot ok" />
      正常 · {lastSuccessAt ? `最近送达 ${momentLabel(lastSuccessAt)}` : '还没送达过'}
    </p>
  );
}

function Remove({ device }: { device: PushSubscriptionView }) {
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.removePushSubscription(device.id),
    retry: false,
    onSuccess: () => sync.dropPushSubscription(device.id),
  });
  const change = (next: boolean) => {
    if (remove.isPending) return;
    if (next) remove.reset();
    setOpen(next);
  };
  return (
    <Ask
      question={`移除「${device.name}」？移除后它不再收到通知，要再收，得在那台设备上重新开启。`}
      label="移除设备"
      tip="移除"
      open={open}
      onOpenChange={change}
      trigger={
        <button type="button" className="nt-i" aria-label={`移除 ${device.name}`}>
          <Trash2 aria-hidden size={15} />
        </button>
      }
      fault={
        remove.error && (
          <div className="nt-fault">
            <ApiFault error={remove.error} title="没有移除" />
          </div>
        )
      }
    >
      <Act disabled={remove.isPending} onClick={() => change(false)}>
        取消
      </Act>
      <Act go disabled={remove.isPending} onClick={() => remove.mutate()}>
        {remove.isPending ? '移除中…' : '移除'}
      </Act>
    </Ask>
  );
}
