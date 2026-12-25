import { type FormEvent, type KeyboardEvent, useId, useState } from 'react';
import { type RecapChoices, recapStarts, recapText } from '../../lib/coordinator-recap.ts';
import type { ThreadEntry } from '../../lib/coordinator-thread.ts';
import { CommandPanel, type CommandSend, type PanelPlace, useCommandPanel } from './CommandPanel.tsx';
import { submits } from './parts.tsx';

// What asks for a Recap, in its window (ui/02-work.md「Recap」): choose or write where it starts, see the very words
// that go, send them as the user's own message.

export interface RecapSending {
  choices: RecapChoices;
  send: CommandSend;
}

interface Props extends PanelPlace {
  recap: RecapSending;
  now: Date;
  entries: readonly ThreadEntry[];
}

const TITLE = '要看从什么时候开始的事？';

export function RecapStart({ recap, now, entries, ...place }: Props) {
  // Held out here, not in the form: it is gone while the window shows the history.
  const [picked, setPicked] = useState('last');
  const [written, setWritten] = useState('');
  // What goes: the words in the field, unless a row was chosen after them.
  const [byField, setByField] = useState(false);
  const panel = useCommandPanel('recap', place, () => {
    setPicked('last');
    setByField(written.trim() !== '');
  });
  const send = async (text: string) => {
    if (!(await panel.send((open) => recap.send(text, open)))) return;
    setWritten('');
    setByField(false);
  };
  return (
    <CommandPanel panel={panel} title={TITLE} first="input:checked, textarea">
      <StartForm
        recap={recap}
        now={now}
        entries={entries}
        phone={!!place.mobile}
        picked={picked}
        written={written}
        byField={byField}
        failure={panel.failure}
        sending={panel.sending}
        onPick={(key) => {
          setPicked(key);
          setByField(false);
        }}
        onWrite={(text) => {
          setWritten(text);
          setByField(text.trim() !== '');
        }}
        onSend={(text) => void send(text)}
      />
    </CommandPanel>
  );
}

function StartForm({
  recap,
  now,
  entries,
  phone,
  picked,
  written,
  byField,
  failure,
  sending,
  onPick,
  onWrite,
  onSend,
}: {
  recap: RecapSending;
  now: Date;
  entries: readonly ThreadEntry[];
  phone: boolean;
  picked: string;
  written: string;
  byField: boolean;
  failure: string | null;
  sending: boolean;
  onPick: (key: string) => void;
  onWrite: (text: string) => void;
  onSend: (text: string) => void;
}) {
  const name = useId();
  const starts = recapStarts(recap.choices, now, (seq) => entries.find((entry) => entry.seq === seq));
  // A row can go away as newer messages come: the first one then.
  const start = starts.find(({ key }) => key === picked) ?? starts[0];
  if (!start) return null;
  const text = recapText(start, byField ? written : '');
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    onSend(text);
  };
  return (
    <form
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        // The Enter still held from opening this with the keyboard.
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
      }}
    >
      <div role="radiogroup" aria-label={TITLE}>
        {starts.map(({ key, label, quote, note }) => {
          const on = !byField && key === start.key;
          return (
            <label key={key} className={`rc-opt${on ? ' on' : ''}`}>
              <input type="radio" name={name} value={key} checked={on} onChange={() => onPick(key)} />
              <span>
                <span className="o-t">{label}</span>
                {quote ? <span className="o-q">{quote}</span> : null}
                {note ? <span className="o-n">{note}</span> : null}
              </span>
            </label>
          );
        })}
      </div>
      <textarea
        className={`pop-in${byField ? ' on' : ''}`}
        aria-label="自己写从什么时候开始"
        placeholder={phone ? '都不是？写下从什么时候开始' : '都不是？写下从什么时候、从哪件事开始'}
        rows={1}
        value={written}
        onChange={(event) => onWrite(event.target.value)}
        onFocus={() => onWrite(written)}
        onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
          if (submits(event)) event.currentTarget.form?.requestSubmit();
        }}
      />
      {failure ? (
        <p className="cmd-err" role="alert">
          {failure}
        </p>
      ) : null}
      <div className="pop-f">
        <span>
          会以你的名义发出 <code>{text}</code>
        </span>
        <button type="submit" className="send-b" disabled={sending}>
          发出
        </button>
      </div>
    </form>
  );
}
