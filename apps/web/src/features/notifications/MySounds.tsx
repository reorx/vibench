import { useMutation } from '@tanstack/react-query';
import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import { Pencil, Play, Square, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNotificationSettings } from '@/app/queries.ts';
import { api, sync } from '@/app/runtime.ts';
import { ApiFault } from '@/components/panel.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import type { CustomSoundView, NotificationSettings } from '@/lib/api/types.ts';
import { soundNameFits, typesWith } from '@/lib/notification-settings.ts';
import { Ask } from './Ask.tsx';
import { Act } from './DeviceCard.tsx';
import { NameField } from './NameField.tsx';
import { Recorder, seconds } from './Recorder.tsx';
import { SoundGlyph } from './SoundGlyph.tsx';
import { type Listening, useListening } from './use-listening.ts';

export const SOUNDS_FULL = `最多 ${CUSTOM_SOUND_LIMITS.count} 个，先删掉一个`;

/** 我的提示音 (kb/plans/2026-12-25-notification-sound/custom-sounds.md): what the user recorded, on the Mac. */
export function MySounds() {
  // While it cannot be read, 通知类型 above says so.
  const { data } = useNotificationSettings();
  return data ? <Sounds sounds={data.sounds} settings={data.settings} /> : null;
}

function Sounds({ sounds, settings }: { sounds: CustomSoundView[]; settings: NotificationSettings }) {
  const listening = useListening();
  const [recording, setRecording] = useState(false);
  const full = sounds.length >= CUSTOM_SOUND_LIMITS.count;
  return (
    <section aria-label="我的提示音">
      {/* As high as its button, so that nothing moves when recording takes the button away. */}
      <div className="stg-title with-rec">
        <h2>我的提示音</h2>
        {full && <span>{SOUNDS_FULL}</span>}
        {!recording && (
          <button type="button" className="nt-b is-rec" disabled={full} onClick={() => setRecording(true)}>
            <i aria-hidden />
            录一段
          </button>
        )}
      </div>
      <p className="fine nt-scope">存在你的 Mac 上，这个账号的所有设备都能用。</p>
      {recording && (
        <Recorder
          sounds={sounds}
          saveLabel="保存"
          onSaved={() => setRecording(false)}
          onCancel={() => setRecording(false)}
        />
      )}
      {sounds.length === 0 && !recording && (
        <p className="nt-none dashed">录一段最长 5 秒的声音，比如说一句“有问题”，就能选它当提示音。</p>
      )}
      {sounds.length > 0 && (
        <ul className="nt-list">
          {sounds.map((sound) => (
            <SoundRow key={sound.id} sound={sound} usedBy={typesWith(settings, sound)} listening={listening} />
          ))}
        </ul>
      )}
    </section>
  );
}

const quoted = (names: string[]) => names.map((name) => `「${name}」`).join('');

interface RowProps {
  sound: CustomSoundView;
  /** The names of the types that have it. */
  usedBy: string[];
  listening: Listening;
}

function SoundRow({ sound, usedBy, listening }: RowProps) {
  const [naming, setNaming] = useState(false);
  const rename = useMutation({
    mutationFn: (name: string) => api.renameNotificationSound(sound.id, name),
    retry: false,
    onSuccess: (preferences) => sync.storeNotificationPreferences(preferences),
  });
  // The new name while it is saved; the old one again if it was refused.
  const name = rename.isPending ? rename.variables : sound.name;
  const here = `mine:${sound.id}`;
  const playing = listening.at === here;
  return (
    <li className={`nt-own ${playing ? 'playing' : ''}`} style={listening.style}>
      <button
        type="button"
        className="nt-i play"
        aria-label={`${playing ? '停止' : '试听'}「${name}」`}
        onClick={() => (playing ? listening.stop() : listening.play(sound, here))}
      >
        {playing ? <Square aria-hidden size={12} /> : <Play aria-hidden size={14} />}
      </button>
      <SoundGlyph sound={sound} w={74} h={26} />
      <div>
        {naming ? (
          <NameField
            name={sound.name}
            label="提示音的名字"
            max={CUSTOM_SOUND_LIMITS.nameMax}
            fits={soundNameFits}
            onEnd={(next) => {
              setNaming(false);
              if (next !== undefined) rename.mutate(next);
            }}
          />
        ) : (
          <b>{name}</b>
        )}
        <p>
          {seconds(sound.durationMs)} · {usedBy.length > 0 ? `用在${quoted(usedBy)}` : '还没用上，在上面选它'}
        </p>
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
          aria-label={`改名「${name}」`}
          disabled={rename.isPending}
          onClick={() => {
            rename.reset();
            setNaming(true);
          }}
        >
          <Pencil aria-hidden size={14} />
        </button>
      </HoverTip>
      <Delete sound={sound} usedBy={usedBy} />
    </li>
  );
}

function Delete({ sound, usedBy }: Pick<RowProps, 'sound' | 'usedBy'>) {
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: () => api.removeNotificationSound(sound.id),
    retry: false,
    onSuccess: (preferences) => sync.storeNotificationPreferences(preferences),
  });
  const change = (next: boolean) => {
    if (remove.isPending) return;
    if (next) remove.reset();
    setOpen(next);
  };
  const inUse = usedBy.length > 0 && `${quoted(usedBy)}正在用它，删除后改回默认的提示音。`;
  return (
    <Ask
      question={`删除「${sound.name}」？${inUse || ''}`}
      label="删除提示音"
      tip="删除"
      open={open}
      onOpenChange={change}
      trigger={
        <button type="button" className="nt-i" aria-label={`删除「${sound.name}」`}>
          <Trash2 aria-hidden size={15} />
        </button>
      }
      fault={
        remove.error && (
          <div className="nt-fault">
            <ApiFault error={remove.error} title="没有删除" />
          </div>
        )
      }
    >
      <Act disabled={remove.isPending} onClick={() => change(false)}>
        取消
      </Act>
      <Act go disabled={remove.isPending} onClick={() => remove.mutate()}>
        {remove.isPending ? '删除中…' : '删除'}
      </Act>
    </Ask>
  );
}
