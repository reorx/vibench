import {
  type BuiltinSoundId,
  CUSTOM_SOUND_LIMITS,
  DEFAULT_SOUNDS,
  defaultNotificationSettings,
} from '@vibench/connection/notification-sounds';
import { Check, ChevronDown, Play, Square, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type ReactElement, type ReactNode, type RefObject, useEffect, useRef, useState } from 'react';
import { useNotificationSettings, useSaveNotificationSettings } from '@/app/queries.ts';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import type { CustomSoundView, NoticeEventSettings, NotificationPreferences } from '@/lib/api/types.ts';
import { BUILTIN_SOUNDS, builtinSound } from '@/lib/notice-sound.ts';
import {
  choiceOf,
  isDefaultSettings,
  NOTICE_TYPES,
  type NoticeSound,
  resolveSound,
  soundId,
  withEvent,
} from '@/lib/notification-settings.ts';
import { Ask } from './Ask.tsx';
import { Act } from './DeviceCard.tsx';
import { SOUNDS_FULL } from './MySounds.tsx';
import { Recorder, type RecorderProps, seconds } from './Recorder.tsx';
import { SoundGlyph } from './SoundGlyph.tsx';
import { useAlertPrefs } from './use-device-notices.ts';
import { type Listening, useListening } from './use-listening.ts';

type NoticeType = (typeof NOTICE_TYPES)[number];

/**
 * 通知类型 (kb/plans/2026-12-25-notification-sound/notice-types.md): a row for each type of a Coordinator's notices, on
 * or off and with what sound, the same on all the account's devices. Every change holds at once.
 */
export function NoticeTypes() {
  const settings = useNotificationSettings();
  const { sound } = useAlertPrefs();
  return (
    <section aria-label="通知类型">
      <div className="stg-title">
        <h2>通知类型</h2>
        <span>所有设备都一样</span>
      </div>
      {!sound && <p className="nt-hush">这台设备的提示音关着，通知来了不会响。试听照样能听。</p>}
      {/* Once read they are pushed and read again on reconnecting; a change that is not saved says so in its row. */}
      {settings.data ? (
        <Types account={settings.data} />
      ) : (
        <ReadNotice query={settings} name="通知类型" />
      )}
    </section>
  );
}

function Types({ account }: { account: NotificationPreferences }) {
  const listening = useListening();
  return (
    <>
      <ul className="nt-types">
        {NOTICE_TYPES.map((type) => (
          <TypeRow key={type.event} type={type} account={account} listening={listening} />
        ))}
      </ul>
      <Restore account={account} />
    </>
  );
}

interface RowProps {
  type: NoticeType;
  account: NotificationPreferences;
  listening: Listening;
}

function TypeRow({ type: { event, name, when }, account, listening }: RowProps) {
  const { settings, sounds } = account;
  const { events } = settings;
  const { notify, sound } = events[event];
  const save = useSaveNotificationSettings();
  const [choosing, setChoosing] = useState(false);
  const change = (patch: Partial<NoticeEventSettings>) => save.mutate(withEvent(settings, event, patch));
  // Turning either of them off does not stop the reminder of it.
  const apart = event === 'question_reminder' && notify && !(events.question.notify && events.review.notify);
  const chosen = resolveSound(sound, event, sounds);
  const here = `type:${event}`;
  const failed = save.error && <NotSaved error={save.error} />;
  return (
    <li className={notify ? undefined : 'is-off'}>
      <label>
        <input type="checkbox" checked={notify} onChange={({ target }) => change({ notify: target.checked })} />
        <span>
          <b>{name}</b>
          <small>
            {when}
            {apart && '。这一类要单独关'}
          </small>
        </span>
      </label>
      <div className={`nt-snd ${listening.at === here ? 'playing' : ''}`} style={listening.style}>
        <HoverTip tip="试听" named>
          <button
            type="button"
            className="hear"
            aria-label={`试听「${name}」的提示音`}
            disabled={!notify || chosen === null}
            onClick={() => {
              if (listening.at === here) listening.stop();
              else if (chosen !== null) listening.play(chosen, here);
            }}
          >
            {listening.at === here ? <Square aria-hidden size={11} /> : <Play aria-hidden size={13} />}
          </button>
        </HoverTip>
        <ChooseSound
          type={name}
          open={choosing}
          onOpenChange={(open) => {
            if (!open) listening.stop();
            setChoosing(open);
          }}
          trigger={
            <button
              type="button"
              className="which"
              aria-label={`「${name}」的提示音：${soundName(chosen)}`}
              disabled={!notify}
            >
              <SoundGlyph sound={chosen} />
              <span className="cut">{soundName(chosen)}</span>
              <ChevronDown aria-hidden size={12} />
            </button>
          }
          usual={DEFAULT_SOUNDS[event]}
          chosen={chosen}
          sounds={sounds}
          onChoose={(next) => {
            change({ sound: choiceOf(next) });
            if (next === null) listening.stop();
            else listening.play(next, `pick:${soundId(next)}`);
          }}
          onRecorded={(saved) =>
            save.mutate(withEvent(saved.settings, event, { sound: choiceOf(saved.sounds.at(-1)!) }))
          }
          listening={listening}
          failed={failed}
        />
      </div>
      {!choosing && failed}
    </li>
  );
}

function soundName(sound: NoticeSound | null): string {
  if (sound === null) return '没有声音';
  return typeof sound === 'string' ? builtinSound(sound).name : sound.name;
}

function NotSaved({ error }: { error: Error }) {
  return (
    <p className="nt-warn" role="alert">
      没有保存：{error.message}
    </p>
  );
}

/**
 * The panel with the sounds to choose from: beside the row, on a phone from the bottom. It stays until it is closed.
 * A new one is recorded in it, in place of the list; closed meanwhile, the recording is dropped.
 */
function ChooseSound({
  type,
  open,
  onOpenChange: tellOpen,
  onRecorded,
  trigger,
  ...list
}: {
  /** The name of the type. */
  type: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRecorded: RecorderProps['onSaved'];
  trigger: ReactElement;
} & SoundListProps) {
  const phone = usePhone();
  const [recording, setRecording] = useState(false);
  const onOpenChange = (next: boolean) => {
    setRecording(false);
    tellOpen(next);
  };
  const forType = `录一段给「${type}」`;
  const title = recording ? forType : `「${type}」的提示音`;
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  const chosen = useRef<HTMLButtonElement>(null);
  // Within the page, whose colours it takes.
  const container = button?.closest<HTMLElement>('.crd');
  const showChosen = (event: Event) => {
    event.preventDefault();
    chosen.current?.focus();
  };
  const close = !recording && (
    <button type="button" className="nt-i" aria-label="关闭" onClick={() => onOpenChange(false)}>
      <X aria-hidden size={16} />
    </button>
  );
  const content = recording ? (
    <Recorder
      sounds={list.sounds}
      saveLabel="保存并用上"
      onSaved={(preferences) => {
        setRecording(false);
        onRecorded(preferences);
      }}
      onCancel={() => setRecording(false)}
    />
  ) : (
    <SoundList
      {...list}
      chosenRef={chosen}
      recordLabel={forType}
      onRecord={() => {
        list.listening.stop();
        setRecording(true);
      }}
    />
  );
  if (phone)
    return (
      <Dialog.Root open={open} onOpenChange={onOpenChange}>
        <Dialog.Trigger ref={setButton} asChild>
          {trigger}
        </Dialog.Trigger>
        <Dialog.Portal container={container}>
          <Dialog.Overlay className="nt-shade" />
          <Dialog.Content className="nt-pick from-below" aria-describedby={undefined} onOpenAutoFocus={showChosen}>
            <div className="nt-pick-h">
              <Dialog.Title>{title}</Dialog.Title>
              {close}
            </div>
            {content}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger ref={setButton} asChild>
        {trigger}
      </PopoverTrigger>
      <PopoverContent
        container={container}
        align="end"
        sideOffset={7}
        alignOffset={-1}
        collisionPadding={8}
        className="nt-pick"
        aria-label={title}
        onOpenAutoFocus={showChosen}
      >
        <div className="nt-pick-h">
          <h2>{title}</h2>
          {close}
        </div>
        {content}
      </PopoverContent>
    </Popover>
  );
}

interface SoundListProps {
  /** The type's default. */
  usual: BuiltinSoundId;
  chosen: NoticeSound | null;
  /** The ones the user recorded. */
  sounds: CustomSoundView[];
  onChoose: (sound: NoticeSound | null) => void;
  listening: Listening;
  failed: ReactNode;
}

/** Each press sets the sound and plays it, so several can be compared one after another. */
function SoundList({
  usual,
  chosen,
  sounds,
  onChoose,
  listening,
  failed,
  chosenRef,
  recordLabel,
  onRecord,
}: SoundListProps & { chosenRef: RefObject<HTMLButtonElement | null>; recordLabel: string; onRecord: () => void }) {
  const idOf = (sound: NoticeSound | null) => (sound === null ? 'none' : soundId(sound));
  const now = idOf(chosen);
  // Back from recording one, or one chosen on another device: in sight.
  useEffect(() => {
    // Chrome answers with a promise, which is no clean-up.
    void chosenRef.current?.scrollIntoView({ block: 'nearest' });
  }, [chosenRef, now]);
  const row = (sound: NoticeSound | null, heard: string) => (
    <button
      key={idOf(sound)}
      ref={idOf(sound) === now ? chosenRef : undefined}
      type="button"
      className={`nt-opt ${listening.at === `pick:${idOf(sound)}` ? 'playing' : ''}`}
      style={listening.style}
      role="option"
      aria-selected={idOf(sound) === now}
      onClick={() => onChoose(sound)}
    >
      <SoundGlyph sound={sound} />
      <span>
        <b>{soundName(sound)}</b>
        <small>{heard}</small>
      </span>
      <Check aria-hidden size={15} className="ck" />
    </button>
  );
  const full = sounds.length >= CUSTOM_SOUND_LIMITS.count;
  return (
    <>
      <div className="nt-opts" role="listbox" aria-label="提示音">
        {BUILTIN_SOUNDS.map(({ id, heard }) => row(id, id === usual ? `${heard} · 默认` : heard))}
        {row(null, '照样弹通知，只是不响')}
        {sounds.length > 0 && (
          <div role="group" aria-label="我的提示音">
            <p className="nt-group">我的提示音</p>
            {sounds.map((sound) => row(sound, seconds(sound.durationMs)))}
          </div>
        )}
      </div>
      {failed}
      <div className="nt-pick-f">
        <button type="button" className="nt-b is-rec" disabled={full} onClick={onRecord}>
          <i aria-hidden />
          {recordLabel}
        </button>
        {full && <span>{SOUNDS_FULL}</span>}
      </div>
    </>
  );
}

/** Back to how it was before anything was changed; not there while it is. */
function Restore({ account }: { account: NotificationPreferences }) {
  const [asking, setAsking] = useState(false);
  const save = useSaveNotificationSettings();
  return (
    <div className="nt-foot">
      {!isDefaultSettings(account) && (
        <Ask
          question={`六类都打开，提示音换回默认的？${account.sounds.length > 0 ? '自己录的会留着。' : ''}`}
          label="恢复默认"
          align="start"
          open={asking}
          onOpenChange={setAsking}
          trigger={
            <button type="button" className="nt-link">
              恢复默认
            </button>
          }
        >
          <Act onClick={() => setAsking(false)}>取消</Act>
          <Act
            go
            onClick={() => {
              setAsking(false);
              save.mutate(defaultNotificationSettings());
            }}
          >
            恢复默认
          </Act>
        </Ask>
      )}
      {save.error && <NotSaved error={save.error} />}
    </div>
  );
}
