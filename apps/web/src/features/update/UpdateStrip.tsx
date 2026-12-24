import { X } from 'lucide-react';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import type { StripView } from '@/lib/update-view.ts';
import { Act, More, Pieces, StateIcon } from './parts.tsx';
import { useUpdateScope } from './update-scope.ts';

/**
 * The line across the top of every page: the question whether to restart, the restart, how it ended. One height in every
 * state, so that the page under it stays where it is. On a phone it has no buttons: it opens the panel, which has them.
 * It comes by itself and takes no focus.
 */
export function UpdateStrip() {
  const { view } = useUpdateScope();
  const phone = usePhone();
  if (!view.strip) return null;
  return phone ? <PhoneStrip strip={view.strip} /> : <WideStrip strip={view.strip} />;
}

function WideStrip({ strip }: { strip: StripView }) {
  const { tone, icon, title, detail, buttons, shut } = strip;
  return (
    <section className="u u-strip" aria-label="更新" data-tone={tone}>
      <StateIcon name={icon} />
      <span className="t">
        <b role="status">{title}</b>
        <span>
          <Pieces pieces={detail} />
        </span>
      </span>
      <span className="acts">
        {buttons.map((button) => (
          <Act key={button.label} button={button} />
        ))}
        {shut && <Shut />}
      </span>
    </section>
  );
}

function PhoneStrip({ strip }: { strip: StripView }) {
  const { act } = useUpdateScope();
  const { tone, icon, phone, panel, shut, title, phoneTitle = title } = strip;
  // One that failed is put away in the panel, after it was read.
  const closes = shut && tone === 'good';
  const line = (
    <>
      <StateIcon name={icon} />
      <span className="t">
        <b role="status">{phoneTitle}</b>
        <span>{phone}</span>
      </span>
    </>
  );
  return (
    <section className="u u-strip phone" aria-label="更新" data-tone={tone}>
      {panel ? (
        <button type="button" className="line" aria-haspopup="dialog" onClick={() => act({ do: 'open' })}>
          {line}
          {!closes && (
            <span className="more">
              <More />
            </span>
          )}
        </button>
      ) : (
        <span className="line">{line}</span>
      )}
      {closes && <Shut />}
    </section>
  );
}

function Shut() {
  const { act } = useUpdateScope();
  return (
    <button type="button" className="u-x" aria-label="收起" onClick={() => act({ do: 'shut' })}>
      <X aria-hidden className="u-i" />
    </button>
  );
}
