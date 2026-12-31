import { Plus, X } from 'lucide-react';
import { type KeyboardEvent, type PointerEvent, useRef, useState } from 'react';
import { useSaveAutopilotDay } from '@/app/queries.ts';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import type { AutopilotLevel, AutopilotSettings, DayPart } from '@/lib/api/types.ts';
import {
  addRest,
  addWork,
  clockOf,
  type DaySpan,
  daySpans,
  levelName,
  listedSpans,
  minutesOf,
  moveStart,
  nearestStart,
  removeRest,
  setRest,
  startChoices,
  STEP,
  wallMinutes,
} from '@/lib/autopilot.ts';
import { autopilotSaveFailure } from '@/lib/coordinator-error.ts';
import { LevelSlider } from './LevelSlider.tsx';

const DAY = 1440;
const SCALE = [0, 6, 12, 18, 24];
const percent = (minutes: number) => `${(minutes / DAY) * 100}%`;

const restWords = (rest: AutopilotLevel) => (rest === 'off' ? '不自动开' : `自动开到「${levelName(rest)}」`);

type Change = (day: DayPart[]) => void;

/** 工作时段: the day every Coordinator follows. Saved as it is changed, all of it at once. */
export function WorkHours({ settings, now }: { settings: AutopilotSettings; now: Date }) {
  const save = useSaveAutopilotDay();
  const { day } = settings;
  const change: Change = (next) => {
    if (JSON.stringify(next) !== JSON.stringify(day)) save.mutate(next);
  };
  const working = day.some(({ rest }) => rest === null);
  const rested = working ? addRest(day) : null;
  return (
    <section aria-label="工作时段">
      <div className="stg-title">
        <h2>工作时段</h2>
        <span>每天一样，按这台 Mac 的时间</span>
      </div>
      <DayBar day={day} wall={wallMinutes(now, settings.timeZone)} onChange={change} />
      <ul className="au-parts">
        {listedSpans(day).map((span) => (
          <Part key={span.from} span={span} day={day} onChange={change} />
        ))}
      </ul>
      <button
        type="button"
        className="nt-b quiet au-add"
        disabled={working && !rested}
        onClick={() => change(working ? rested! : addWork(day))}
      >
        <Plus size={14} aria-hidden />
        {working ? '加一段休息' : '加一段工作'}
      </button>
      {save.error ? (
        <p className="nt-warn" role="alert">
          {autopilotSaveFailure(save.error)}
        </p>
      ) : null}
      <p className="fine">Coordinator 只在工作时段里定期检查 Flag 和等你看的文件。「还在等你」也只在工作时段提醒。</p>
    </section>
  );
}

/** The day from 00:00 to 24:00; the lines between its parts can be dragged, the red one is now. */
function DayBar({ day, wall, onChange }: { day: DayPart[]; wall: number; onChange: Change }) {
  const bar = useRef<HTMLDivElement>(null);
  /** The part whose beginning is dragged, and where to. */
  const [held, setHeld] = useState<{ from: string; to: string } | null>(null);
  const shown = held ? moveStart(day, held.from, minutesOf(held.to)) : day;
  // The one over midnight stands at both ends.
  const pieces = daySpans(shown).flatMap(({ start, to, rest }) =>
    to > DAY
      ? [
          { start, to: DAY, rest },
          { start: 0, to: to - DAY, rest },
        ]
      : [{ start, to, rest }],
  );
  const under = (event: PointerEvent, from: string) => {
    const box = bar.current!.getBoundingClientRect();
    const at = ((event.clientX - box.left) / box.width) * DAY;
    return nearestStart(day, from, Math.max(0, Math.min(DAY - STEP, at)));
  };
  const onKeyDown = (event: KeyboardEvent, from: string) => {
    const step = { ArrowLeft: -STEP, ArrowRight: STEP }[event.key];
    if (!step) return;
    event.preventDefault();
    onChange(moveStart(day, from, minutesOf(from) + step));
  };
  return (
    <div className="au-day">
      <div className="au-bar" ref={bar}>
        <div className="au-pieces" aria-hidden="true">
          {pieces.map(({ start, to, rest }) => (
            <span
              key={start}
              className="au-piece"
              data-rest={rest ?? 'work'}
              style={{ left: percent(start), width: percent(to - start) }}
            >
              <Name words={rest === null ? '工作' : rest === 'off' ? '休息' : levelName(rest)} />
            </span>
          ))}
        </div>
        <i className="au-clock" style={{ left: percent(wall) }} aria-hidden="true" />
        {day.length < 2
          ? null
          : day.map(({ from }, index) => {
              const at = held?.from === from ? held.to : from;
              return (
                <div
                  // By its place, so that it keeps the focus while the keys move it.
                  key={index}
                  className={`au-grip${held?.from === from ? ' drag' : ''}`}
                  style={{ left: percent(minutesOf(at)) }}
                  role="slider"
                  tabIndex={0}
                  aria-label={`${day[index]!.rest === null ? '工作' : '休息'}开始的时间`}
                  aria-valuemin={0}
                  aria-valuemax={DAY - STEP}
                  aria-valuenow={minutesOf(at)}
                  aria-valuetext={at}
                  onKeyDown={(event) => onKeyDown(event, from)}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture(event.pointerId);
                    setHeld({ from, to: from });
                  }}
                  onPointerMove={(event) => held && setHeld({ from, to: under(event, from) })}
                  onPointerUp={(event) => {
                    if (!held) return;
                    setHeld(null);
                    onChange(moveStart(day, from, minutesOf(under(event, from))));
                  }}
                  onPointerCancel={() => setHeld(null)}
                >
                  <b aria-hidden="true">{at}</b>
                </div>
              );
            })}
      </div>
      <div className="au-scale" aria-hidden="true">
        {SCALE.map((hour) => (
          <span key={hour} style={{ left: percent(hour * 60) }}>
            {`${String(hour).padStart(2, '0')}:00`}
          </span>
        ))}
      </div>
    </div>
  );
}

const Name = ({ words }: { words: string }) => <span className={words.length > 2 ? 'long' : undefined}>{words}</span>;

function Part({ span, day, onChange }: { span: DaySpan; day: DayPart[]; onChange: Change }) {
  const { from, rest } = span;
  const until = clockOf(span.to);
  const [preview, setPreview] = useState<AutopilotLevel | null>(null);
  const name = rest === null ? '工作' : '休息';
  return (
    <li data-kind={rest === null ? 'work' : 'rest'}>
      <span className="au-time">
        {day.length === 1 ? (
          <span>全天</span>
        ) : (
          <>
            <Start day={day} from={from} label={`${name}从几点开始`} onChange={onChange} />
            <i>到</i>
            <Start day={day} from={until} label={`${name}到几点结束`} onChange={onChange} />
          </>
        )}
      </span>
      <b>{name}</b>
      {rest === null ? (
        <span className="au-auto">
          <small>autopilot 不自动开，要用时在对话里开</small>
        </span>
      ) : (
        <span className="au-auto">
          <LevelSlider
            small
            level={rest}
            label={`${from} 到 ${until} 休息时自动开到哪一档`}
            onPreview={setPreview}
            onPick={(level) => onChange(setRest(day, from, level))}
          />
          <em>{restWords(preview ?? rest)}</em>
          <HoverTip tip="删掉这段休息" named>
            <button
              type="button"
              className="nt-i"
              aria-label={`删掉 ${from} 到 ${until} 这段休息`}
              onClick={() => onChange(removeRest(day, from))}
            >
              <X size={15} aria-hidden />
            </button>
          </HoverTip>
        </span>
      )}
    </li>
  );
}

/** When the part that begins at `from` begins; also the end of the one before it. */
function Start({ day, from, label, onChange }: { day: DayPart[]; from: string; label: string; onChange: Change }) {
  return (
    <select
      aria-label={label}
      value={from}
      onChange={(event) => onChange(moveStart(day, from, minutesOf(event.target.value)))}
    >
      {startChoices(day, from).map((minutes) => (
        <option key={minutes}>{clockOf(minutes)}</option>
      ))}
    </select>
  );
}
