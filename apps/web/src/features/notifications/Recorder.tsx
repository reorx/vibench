import { CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import { Mic, MicOff, Play, Square } from 'lucide-react';
import { type ReactNode, useEffect, useReducer, useState, useSyncExternalStore } from 'react';
import { useSaveRecording } from '@/app/queries.ts';
import {
  RECORDING_PARTS,
  type Recording,
  type RecordingFault,
  type RecordingState,
  startRecording,
} from '@/app/recorder.ts';
import { microphone, soundPlayer } from '@/app/runtime.ts';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';
import { OutcomeUnknownError } from '@/lib/api/client.ts';
import type { CustomSoundView, NotificationPreferences } from '@/lib/api/types.ts';
import { nextSoundName, soundNameFits } from '@/lib/notification-settings.ts';
import type { Take } from '@/lib/sound-edit.ts';
import { Act } from './DeviceCard.tsx';
import { WaveGlyph } from './SoundGlyph.tsx';
import { useListening } from './use-listening.ts';

/** With a decimal: 0.6 秒. */
export const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;

export interface RecorderProps {
  /** The account's sounds, for the name this one gets. */
  sounds: readonly CustomSoundView[];
  /** 保存; for a type, which has it from then on, 保存并用上. */
  saveLabel: string;
  /** It is saved, the last of the sounds in these. Also after the recorder has left the page. */
  onSaved: (preferences: NotificationPreferences) => void;
  /** Given up. */
  onCancel: () => void;
}

/**
 * Recording a sound where it stands (kb/plans/2026-12-25-notification-sound/custom-sounds.md, 录音): begins at once,
 * stops by itself after five seconds, and is heard before it is saved. Taken off the page, it lets go of the
 * microphone and of what was recorded.
 */
export function Recorder({ sounds, saveLabel, onSaved, onCancel }: RecorderProps) {
  const { state, stop, again } = useRecording();
  const [name, setName] = useState(() => nextSoundName(sounds));
  const save = useSaveRecording(onSaved);
  useUnsavedEdit('edit', state.phase === 'on' || state.phase === 'making' || state.phase === 'done');
  const cancel = (
    <Act quiet onClick={onCancel}>
      取消
    </Act>
  );
  const retry = () => {
    save.reset();
    again();
  };
  return (
    <div className="nt-rec" aria-live="polite">
      {state.phase === 'ask' && (
        <>
          <Says icon={<Mic aria-hidden size={17} />} head="在浏览器的提示里允许使用麦克风">
            允许以后马上开始录，最长 5 秒。
          </Says>
          <div className="nt-acts">{cancel}</div>
        </>
      )}
      {(state.phase === 'opening' || state.phase === 'on' || state.phase === 'making') && (
        <>
          <Live state={state} />
          <div className="nt-acts">
            <button type="button" className="nt-b go" disabled={state.phase !== 'on'} onClick={stop}>
              <Square aria-hidden size={11} fill="currentColor" />
              停止
            </button>
            {cancel}
          </div>
        </>
      )}
      {state.phase === 'done' && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (save.isPending) return;
            save.mutate({ name: soundNameFits(name) ? name : nextSoundName(sounds), take: state.take });
          }}
        >
          <Taken take={state.take} />
          <label className="nt-field">
            名字
            <input maxLength={CUSTOM_SOUND_LIMITS.nameMax} value={name} onChange={({ target }) => setName(target.value)} />
          </label>
          {save.error && (
            <p className="nt-warn" role="alert">
              {save.error instanceof OutcomeUnknownError
                ? `不知道有没有存上。录好的还在，「我的提示音」里没有它的话，可以再点「${saveLabel}」。`
                : `没有保存：${save.error.message}。录好的还在，可以再点「${saveLabel}」。`}
            </p>
          )}
          <div className="nt-acts">
            <button type="submit" className="nt-b go" disabled={save.isPending}>
              {save.isPending ? '保存中…' : saveLabel}
            </button>
            <Act disabled={save.isPending} onClick={retry}>
              重录
            </Act>
            {cancel}
          </div>
        </form>
      )}
      {state.phase === 'fail' && (
        <>
          <Says icon={<MicOff aria-hidden size={17} />} tone="amber" head={FAULTS[state.fault].head}>
            {FAULTS[state.fault].text}
          </Says>
          <div className="nt-acts">
            {state.fault === 'silent' ? (
              <>
                <Act go onClick={retry}>
                  再录一次
                </Act>
                {cancel}
              </>
            ) : (
              <Act onClick={onCancel}>知道了</Act>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const FAULTS: Record<RecordingFault, { head: string; text: string }> = {
  denied: {
    head: '这个浏览器没有被允许使用麦克风',
    text: '到浏览器的网站设置里允许，然后再点「录一段」。',
  },
  none: { head: '没有找到麦克风', text: '接上一个，或者在别的设备上录，录好的这里也能用。' },
  insecure: {
    head: '用这个地址打开时不能录音',
    text: '换成 HTTPS 的地址，或者在别的设备上录，录好的这里也能用。',
  },
  unsupported: { head: '在这台设备上不能录音', text: '在别的设备上录好的这里也能用。' },
  silent: { head: '没有录到声音', text: '离麦克风近一点，再录一次。' },
};

/** Records from when it is on the page; `again` begins anew. */
function useRecording(): { state: RecordingState; stop: () => void; again: () => void } {
  const [recording, setRecording] = useState<Recording>();
  const [attempt, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    // Not into the recording.
    soundPlayer.stop();
    const mine = startRecording(microphone);
    setRecording(mine);
    return mine.cancel;
  }, [attempt]);
  const state = useSyncExternalStore(recording?.watch ?? unwatched, () => recording?.state ?? OPENING);
  return { state, stop: () => recording?.stop(), again };
}
const unwatched = () => () => undefined;
const OPENING: RecordingState = { phase: 'opening' };

function Says({ icon, tone, head, children }: { icon: ReactNode; tone?: 'amber'; head: string; children: ReactNode }) {
  return (
    <div className="nt-asking">
      <span className={`nt-face ${tone ?? ''}`}>{icon}</span>
      <div>
        <h3>{head}</h3>
        <p>{children}</p>
      </div>
    </div>
  );
}

/** How loud it was so far, growing from the left, and how long. */
function Live({ state }: { state: Extract<RecordingState, { phase: 'opening' | 'on' | 'making' }> }) {
  const { ms, levels } = state.phase === 'opening' ? { ms: 0, levels: [] } : state;
  return (
    // Told once, not with every bar.
    <div className="nt-live" aria-live="off">
      <div className="nt-bars" aria-hidden>
        {Array.from({ length: RECORDING_PARTS }, (_, i) => (
          <i key={i} style={i < levels.length ? { height: `${Math.round(4 + 44 * levels[i]!)}px` } : undefined} />
        ))}
      </div>
      <p>
        <span className={`nt-lamp ${state.phase === 'on' ? 'on' : ''}`} />
        <b>{seconds(ms)}</b>
        <span>最长 5 秒，到了自己停</span>
      </p>
    </div>
  );
}

function Taken({ take }: { take: Take }) {
  const listening = useListening();
  const playing = listening.at !== null;
  return (
    <>
      <div className={`nt-took ${playing ? 'playing' : ''}`} style={listening.style}>
        <button
          type="button"
          className="nt-i play"
          aria-label={playing ? '停止' : '试听'}
          onClick={() => (playing ? listening.stop() : listening.play(take, 'take'))}
        >
          {playing ? <Square aria-hidden size={13} /> : <Play aria-hidden size={16} />}
        </button>
        <WaveGlyph samples={take.samples} w={270} h={48} step={5} />
      </div>
      <p className="fine">
        {seconds(take.ms)}
        {take.cutMs > 250 && `，前后没声音的 ${seconds(take.cutMs)}已经去掉`}。听到的就是保存下来的。
      </p>
    </>
  );
}
