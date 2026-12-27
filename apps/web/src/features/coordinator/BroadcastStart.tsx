import { useState } from 'react';
import { keptText, useHandedOverDraft, useReloadDraft } from '@/app/use-reload-draft.ts';
import { CommandPanel, type CommandSend, type PanelPlace, useCommandPanel } from './CommandPanel.tsx';
import './broadcast.css';

export function BroadcastStart({ send, ...place }: PanelPlace & { send: CommandSend }) {
  const panel = useCommandPanel('broadcast_model', place);
  const key = 'broadcast:' + place.cards.coordinatorId;
  const [text, setText] = useState(useHandedOverDraft(key, keptText) ?? '');
  useReloadDraft(key, text || undefined);
  const submit = async () => {
    if (!text.trim()) return;
    if (await panel.send((open) => send(panel.command.command + ' ' + text, open))) setText('');
  };
  return (
    <CommandPanel panel={panel} title={panel.command.label} first="textarea">
      <div className="bm-form">
        <p>
          确认后，所有开着的 Coordinator（包括这里）都会换会话。整份全局配置的副本会替换各处的设置、角色和权限。已有
          Worker 保持原样，全局和项目文件都不改。
        </p>
        <label>
          想怎么调整模型？
          <textarea
            rows={3}
            value={text}
            onChange={(event) => setText(event.target.value)}
            readOnly={panel.sending}
            placeholder="例如让 Coordinator、plan 临时都用 astra:high"
          />
        </label>
        <p>要保留备选型号，请一起写上。要恢复，请写「恢复到现在的全局配置」。</p>
        {panel.failure && (
          <p className="cmd-err" role="alert">
            {panel.failure}
          </p>
        )}
        <div className="bm-actions">
          <span>发送后先看具体影响，等你确认才广播。</span>
          <button
            type="button"
            className="bm-primary"
            disabled={panel.sending || !text.trim()}
            onClick={() => void submit()}
          >
            {panel.sending ? '发送中…' : '发送要求'}
          </button>
        </div>
      </div>
    </CommandPanel>
  );
}
