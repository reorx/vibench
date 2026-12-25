import { type CSSProperties, useMemo } from 'react';
import { useRecordedSound } from '@/app/queries.ts';
import { builtinSound, type SoundStroke, soundGlyph } from '@/lib/notice-sound.ts';
import type { NoticeSound } from '@/lib/notification-settings.ts';
import { waveGlyph } from '@/lib/sound-edit.ts';

const [W, H] = [44, 20];

/** A sound drawn; null: no sound. A recorded one is blank, in its place, until it is here. */
export function SoundGlyph({ sound, w = W, h = H }: { sound: NoticeSound | null; w?: number; h?: number }) {
  if (sound === null) return <span className="nt-glyph none" />;
  if (typeof sound !== 'string') return <RecordedGlyph id={sound.id} w={w} h={h} />;
  return <Drawing strokes={soundGlyph(builtinSound(sound), w, h)} w={w} h={h} />;
}

function RecordedGlyph({ id, w, h }: { id: string; w: number; h: number }) {
  const { data } = useRecordedSound(id);
  return <WaveGlyph samples={data?.samples} w={w} h={h} />;
}

/** What was recorded, as upright strokes `step` apart. Where it is narrower than `w` the strokes stand closer. */
export function WaveGlyph({ samples, w, h, step }: { samples?: Float32Array; w: number; h: number; step?: number }) {
  const strokes = useMemo(() => (samples ? waveGlyph(samples, w, h, step) : []), [samples, w, h, step]);
  return <Drawing strokes={strokes} w={w} h={h} />;
}

/** Drawn twice, the second time in blue and as far as it has been heard (`.playing`). */
function Drawing({ strokes, w, h }: { strokes: SoundStroke[]; w: number; h: number }) {
  const lines = strokes.map(({ d, width }) => <path key={d} d={d} strokeWidth={width} />);
  return (
    <span className="nt-glyph" style={{ '--w': `${w}px`, '--h': `${h}px` } as CSSProperties} aria-hidden>
      {['under', 'over'].map((which) => (
        <svg
          key={which}
          className={which}
          viewBox={`0 0 ${w} ${h}`}
          preserveAspectRatio="none"
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
        >
          {lines}
        </svg>
      ))}
    </span>
  );
}
