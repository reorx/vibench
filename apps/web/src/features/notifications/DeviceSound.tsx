import { Volume2, VolumeX } from 'lucide-react';
import { type CSSProperties, useEffect, useRef, useSyncExternalStore } from 'react';
import { DEFAULT_SOUNDS } from '@vibench/connection/notification-sounds';
import { useNotificationSettings } from '@/app/queries.ts';
import { alertPrefs, soundPlayer } from '@/app/runtime.ts';
import { resolveSound } from '@/lib/notification-settings.ts';
import type { AlertPrefs } from '@/lib/page-alerts.ts';
import { playableOf } from './use-listening.ts';

/** 提示音 of this device: on or off, how loud, and when the browser does not let it be heard. `kind`: iPhone, Mac, … */
export function DeviceSound({ kind, prefs }: { kind: string; prefs: AlertPrefs }) {
  const { sound, volume } = prefs;
  const Icon = sound ? Volume2 : VolumeX;
  return (
    <div className="nt-state">
      <span className="nt-face">
        <Icon aria-hidden size={17} />
      </span>
      <div>
        <div className="nt-line">
          <h3>提示音</h3>
          <button
            type="button"
            className="nt-switch"
            role="switch"
            aria-checked={sound}
            aria-label="在这台设备上播放提示音"
            onClick={() => alertPrefs.set({ sound: !sound })}
          />
        </div>
        {sound ? (
          <>
            <Volume volume={volume} />
            <Heard kind={kind} />
          </>
        ) : (
          <p>通知来了不会响。</p>
        )}
      </div>
    </div>
  );
}

/** Let go of, it plays: that is also how to find out whether this device can be heard. */
function Volume({ volume }: { volume: number }) {
  const range = useRef<HTMLInputElement>(null);
  const { data } = useNotificationSettings();
  const chosen = data && resolveSound(data.settings.events.question.sound, 'question', data.sounds);
  const sound = chosen ?? DEFAULT_SOUNDS.question;
  // React's onChange comes with every step; the browser's own `change` only once it is let go of.
  useEffect(() => {
    const input = range.current!;
    const play = async () => soundPlayer.play(await playableOf(sound), Number(input.value));
    const heard = () =>
      void play().catch((error: unknown) => console.warn('could not play a recorded sound', error));
    input.addEventListener('change', heard);
    return () => input.removeEventListener('change', heard);
  }, [sound]);
  return (
    <div className="nt-volume">
      <input
        ref={range}
        type="range"
        min={5}
        max={100}
        step={5}
        value={volume}
        aria-label="音量"
        style={{ '--v': `${volume}%` } as CSSProperties}
        onChange={(event) => alertPrefs.set({ volume: Number(event.target.value) })}
      />
      <output>{volume}%</output>
    </div>
  );
}

function Heard({ kind }: { kind: string }) {
  const state = useSyncExternalStore(soundPlayer.watch, () => soundPlayer.state);
  const handheld = kind === 'iPhone' || kind === 'iPad' || kind === 'Android';
  return (
    <>
      {state === 'locked' && (
        <p className="nt-warn">这个页面打开后还没被点过，浏览器暂时不让它出声。点一下页面任何地方就可以。</p>
      )}
      {state === 'unsupported' && <p className="nt-warn">这个浏览器播放不了提示音。</p>}
      <p className="fine">
        {handheld
          ? `${kind} 上只有页面在前台时有提示音。切走或锁屏以后，只有系统自己的通知声。`
          : '页面关着时没有提示音，只有系统自己的通知声。'}
      </p>
    </>
  );
}
