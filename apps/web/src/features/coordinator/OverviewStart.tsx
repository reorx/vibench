import { useEffect, useRef } from 'react';
import { CommandPanel, type PanelPlace, useCommandPanel } from './CommandPanel.tsx';

// What asks for an Overview, in its window: one button (kb/plans/2026-12-25-recap-overview-panel/index.md).

export interface OverviewSending {
  /** One is asked for already: waiting, being written, or on its way. */
  busy: boolean;
  /** Sends `/overview`; as CommandSend resolves. */
  ask: (open?: () => boolean) => Promise<string | null>;
}

export function OverviewStart({ overview, ...place }: PanelPlace & { overview: OverviewSending }) {
  const panel = useCommandPanel('overview', place);
  // Disabled while it was sent, the button lost the focus: back to it, to press again.
  const start = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (panel.failure) start.current?.focus({ preventScroll: true });
  }, [panel.failure]);
  return (
    <CommandPanel panel={panel} title={panel.command.about} first=".cp-go:enabled">
      <button
        ref={start}
        type="button"
        className="cp-go"
        disabled={overview.busy || panel.sending}
        onClick={() => void panel.send(overview.ask)}
        onKeyDown={(event) => {
          // The Enter still held from opening this with the keyboard.
          if (event.key === 'Enter' && event.repeat) event.preventDefault();
        }}
      >
        {overview.busy ? '已经要了一张，写好了会出现在消息里' : '开始进行 Overview'}
      </button>
      {panel.failure ? (
        <p className="cmd-err" role="alert">
          {panel.failure}
        </p>
      ) : null}
    </CommandPanel>
  );
}
