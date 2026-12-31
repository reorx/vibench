import { useRef, useState } from 'react';
import { keptText, useHandedOverDraft, useReloadDraft } from '@/app/use-reload-draft.ts';
import type { CoordinatorDetail, CoordinatorModelChoice } from '../../lib/api/types.ts';
import { askedAgain } from '../../lib/coordinator-btw.ts';
import { localId } from '../../lib/local-id.ts';
import { useDeviceDirectory } from '../session/AgentSelector.tsx';
import { CommandPanel, type CommandSend, type PanelPlace, useCommandPanel } from './CommandPanel.tsx';
import { WorkerModelPicker } from './Models.tsx';
import { submits } from './parts.tsx';
import './broadcast.css';
import './btw.css';

/** A question that got no answer, put into the window again; a new token each time. */
export interface AskAgain {
  text: string;
  token: number;
}

/**
 * The window of `/btw` (kb/plans/2026-12-30-btw/index.md「两个入口」): the question, and the model it is answered by.
 * The question stays while the window is closed; another model holds for one question only.
 */
export function BtwStart({
  send,
  meta,
  again,
  ...place
}: PanelPlace & {
  send: CommandSend;
  meta?: Pick<CoordinatorDetail['meta'], 'deviceId' | 'defaults'>;
  again: AskAgain | null;
}) {
  const [model, setModel] = useState<CoordinatorModelChoice>();
  const panel = useCommandPanel('btw', place, () => setModel(undefined));
  const key = 'btw:' + place.cards.coordinatorId;
  const [text, setText] = useState(useHandedOverDraft(key, keptText) ?? '');
  useReloadDraft(key, text || undefined);
  const [taken, setTaken] = useState(again?.token);
  if (again && again.token !== taken) {
    setTaken(again.token);
    setText(askedAgain(text, again.text));
  }
  const directory = useDeviceDirectory(panel.open ? meta?.deviceId : undefined);
  const usual = meta?.defaults.default;
  // The same question pressed again after an answer that was lost is the same one to the host.
  const named = useRef({ of: '', sendId: '' });
  const ready = text.trim() !== '' && !panel.sending;
  const submit = async () => {
    if (!ready) return;
    const of = JSON.stringify([text, model]);
    if (named.current.of !== of) named.current = { of, sendId: localId() };
    const { sendId } = named.current;
    const words = `${panel.command.command} ${text}`;
    if (!(await panel.send((open) => send(words, open, { sendId, ...(model && { model }) })))) return;
    named.current = { of: '', sendId: '' };
    setText('');
  };
  return (
    <CommandPanel panel={panel} title={panel.command.label} first="textarea">
      <div className="bm-form btw-form">
        <p>新开一个 Worker 来回答，Coordinator 接着做手上的事。答完后，问答会留在消息里。</p>
        <textarea
          rows={2}
          aria-label="要问的问题"
          placeholder="例如：这个配置是怎么实现的？"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onFocus={(event) => event.currentTarget.setSelectionRange(text.length, text.length)}
          onKeyDown={(event) => submits(event) && void submit()}
          readOnly={panel.sending}
        />
        {panel.failure && (
          <p className="cmd-err" role="alert">
            {panel.failure}
          </p>
        )}
        <div className="btw-foot">
          {usual && (
            <span className="btw-model">
              <WorkerModelPicker
                directory={directory}
                disabled={panel.sending}
                usual={usual}
                value={model}
                onChoose={setModel}
              />
              {model ? (
                <span>
                  只用于这个问题
                  <button type="button" className="lnk" disabled={panel.sending} onClick={() => setModel(undefined)}>
                    用回默认
                  </button>
                </span>
              ) : (
                <span>Worker 的默认模型</span>
              )}
            </span>
          )}
          <button type="button" className="btw-go" disabled={!ready} onClick={() => void submit()}>
            {panel.sending ? '发送中…' : '提问'}
          </button>
        </div>
      </div>
    </CommandPanel>
  );
}
