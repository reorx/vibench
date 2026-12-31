import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import type { CoordinatorFlag } from '@/lib/api/types.ts';
import type { FlagAction, FlagReport, FlagReports } from '@/lib/coordinator-flag-reports.ts';
import { NOTE_HINT, NOTE_HINT_SHORT, reportedLine, shelfHint, flagWaits } from '@/lib/coordinator-flags.ts';
import { Words } from './DetailDialog.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { useStable } from './stable.ts';
import './annotations.css';
import './review.css';

// 「已处理」 on a Flag (kb/docs/coordinator/ui/02-work.md「报告 Flag 已处理」): at the bottom of its details, and on the
// phone's card with a sheet for the note. It sends a message; what becomes of the Flag is the Coordinator's to say.

/** The reports of the Coordinator shown. */
export interface FlagReporting extends Pick<FlagReports, 'subscribe'> {
  get: (n: number) => FlagReport;
  write: (n: number, note: string) => void;
  send: (n: number, action?: FlagAction) => Promise<boolean>;
  shelf: (n: number) => number | undefined;
}

/** Null where nothing can be reported: the Coordinator has ended. */
export const Reporting = createContext<FlagReporting | null>(null);

/** The note on a Flag, and sending it. `onSent`: it went, and what it was sent from is still there. */
function useReport({ n }: CoordinatorFlag, reporting: FlagReporting, onSent: (action: FlagAction) => void) {
  const report = useSyncExternalStore(reporting.subscribe, () => reporting.get(n));
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  const sent = useStable(onSent);
  const act = (action: FlagAction) =>
    void reporting.send(n, action).then((went) => {
      if (went && shown.current && typeof action !== 'number') sent(action);
    });
  return { report, act, send: () => act('report'), write: (note: string) => reporting.write(n, note) };
}

type Report = ReturnType<typeof useReport>;

function Note({
  report: { note, sending },
  write,
  send,
  hint,
  rows,
  className,
}: Report & { hint: string; rows: number; className?: string }) {
  return (
    <textarea
      aria-label="附言"
      rows={rows}
      placeholder={hint}
      value={note}
      // Not disabled: the keyboard stays where it is, should it not go.
      readOnly={sending}
      className={className}
      onChange={(event) => write(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        send();
      }}
    />
  );
}

/** That it was reported, and the way to the message. */
function ReportedLine({
  reported,
  today,
  onMessage,
}: {
  reported: NonNullable<CoordinatorFlag['reported']>;
  today: Date;
  onMessage: (entry: number) => void;
}) {
  return (
    <>
      <span>{reportedLine(reported, today)}</span>
      <button
        type="button"
        className="text-blue-600 underline-offset-[3px] hover:underline dark:text-blue-300"
        onClick={() => onMessage(reported.entry)}
      >
        看这条消息
      </button>
    </>
  );
}

const SECONDARY =
  'h-9 flex-none rounded-[9px] border border-neutral-300 px-3 font-medium hover:bg-neutral-100 disabled:opacity-60 dark:border-neutral-600 dark:hover:bg-neutral-800';

const SOLID =
  'rounded-[9px] bg-neutral-900 font-medium whitespace-nowrap text-white outline-offset-2 hover:opacity-90 focus-visible:outline-2 focus-visible:outline-blue-600 aria-disabled:cursor-default aria-disabled:bg-neutral-200 aria-disabled:text-neutral-500 aria-disabled:opacity-100 dark:bg-neutral-100 dark:text-neutral-900 dark:aria-disabled:bg-neutral-700 dark:aria-disabled:text-neutral-400';

/** The bottom of an open Flag's details. As high once it is reported, so that nothing above it moves. */
export function FlagFoot({
  flag,
  reporting,
  phone,
  today,
  onSent,
  onMessage,
}: {
  flag: CoordinatorFlag;
  reporting: FlagReporting;
  phone: boolean;
  today: Date;
  onSent: (action: FlagAction) => void;
  onMessage: (entry: number) => void;
}) {
  const at = useReport(flag, reporting, onSent);
  const { sending, failure } = at.report;
  if (flag.reported && !sending)
    return (
      <p
        className={`flex ${phone ? 'min-h-[102px]' : 'min-h-[84px]'} flex-wrap items-center gap-x-3 px-5 py-2 text-sm text-neutral-600 dark:text-neutral-300`}
      >
        <ReportedLine reported={flag.reported} today={today} onMessage={onMessage} />
      </p>
    );
  return (
    <div className="px-5 py-3 text-sm">
      {failure && (
        <p role="alert" className="mb-2 text-[13px] text-red-700 [overflow-wrap:anywhere] dark:text-red-400">
          {failure}
        </p>
      )}
      <div className="flex items-end gap-2.5">
        <Note
          {...at}
          hint={NOTE_HINT_SHORT}
          rows={1}
          // 16px on the phone: iOS zooms the page into a field with smaller letters.
          className="field-sizing-content block max-h-34 min-h-9 min-w-0 flex-1 resize-none rounded-[9px] border border-neutral-300 bg-white px-[11px] py-[7px] leading-5 outline-none placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-neutral-500 focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 max-md:text-base max-md:leading-5 dark:border-neutral-600 dark:bg-neutral-900 dark:placeholder:text-neutral-400"
        />
        {flag.shelved ? (
          <button type="button" disabled={sending} className={SECONDARY} onClick={() => at.act(flag.shelved!.entry)}>
            {sending && typeof at.report.action === 'number' ? '正在取消' : '取消搁置'}
          </button>
        ) : flagWaits(flag) ? (
          <button type="button" disabled={sending} className={SECONDARY} onClick={() => at.act('shelve')}>
            {sending && at.report.action === 'shelve' ? '正在搁置' : '搁置'}
          </button>
        ) : null}
        <button type="button" aria-disabled={sending} className={`h-9 flex-none px-3 ${SOLID}`} onClick={at.send}>
          {sending && !at.report.action ? '正在发送' : '已处理'}
        </button>
      </div>
      <p className={`mt-1.5 text-xs leading-[18px] text-muted-foreground ${phone ? 'min-h-9' : 'min-h-[18px]'}`}>
        {shelfHint(flag, today)}
      </p>
    </div>
  );
}

/** The bottom of the phone's card. The note is written on a sheet: here it would stand right over the input. */
export function FlagCardFoot({
  flag,
  today,
  open,
  onOpen,
  onClose,
  onSent,
  onMessage,
}: {
  flag: CoordinatorFlag;
  today: Date;
  /** The sheet is. */
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSent: (action: FlagAction) => void;
  onMessage: (entry: number) => void;
}) {
  const reporting = useContext(Reporting);
  if (!reporting) return null;
  return (
    <div className="mob-flag-foot">
      <CardFoot key={flag.n} {...{ flag, reporting, today, open, onOpen, onClose, onSent, onMessage }} />
    </div>
  );
}

function CardFoot({
  flag,
  reporting,
  today,
  open,
  onOpen,
  onClose,
  onSent,
  onMessage,
}: Parameters<typeof FlagCardFoot>[0] & { reporting: FlagReporting }) {
  const at = useReport(flag, reporting, onSent);
  const { sending, failure } = at.report;
  const reported = sending ? null : flag.reported;
  return (
    <>
      {reported ? (
        <p>
          <ReportedLine reported={reported} today={today} onMessage={onMessage} />
        </p>
      ) : (
        <>
          {failure && !open && <p role="alert">{failure}</p>}
          <div className="flex gap-2">
            {flagWaits(flag) && (
              <button
                type="button"
                disabled={sending}
                className="mob-flag-done secondary"
                onClick={() => at.act('quick')}
              >
                {sending && at.report.action === 'quick' ? '正在搁置' : '搁置'}
              </button>
            )}
            <button type="button" disabled={sending} className="mob-flag-done" onClick={onOpen}>
              已处理
            </button>
          </div>
        </>
      )}
      <PhoneSheet
        title={`F${flag.n} 已处理`}
        open={open && !reported}
        onClose={onClose}
        foot={
          <>
            {failure && (
              <p role="alert" className="text-sm text-red-700 [overflow-wrap:anywhere] dark:text-red-400">
                {failure}
              </p>
            )}
            <button
              type="button"
              aria-disabled={sending}
              className={`h-11 w-full text-base ${SOLID}`}
              onClick={at.send}
            >
              {sending ? '正在发送' : '发给 Coordinator'}
            </button>
          </>
        }
      >
        <p className="mb-3 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          <Words text={flag.title} />
        </p>
        <Note {...at} hint={NOTE_HINT} rows={3} className="field-sizing-content max-h-50" />
      </PhoneSheet>
    </>
  );
}
