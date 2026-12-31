// What a Question is labelled, and changing it. A change asks for a reason and is added; nothing is rewritten.
import { useState } from 'react';
import { KINDS } from '../../src/labels/kinds.ts';
import { send } from '../app.ts';
import { BY, LABEL, labelNames, time, type Answer } from '../words.ts';

function Editor({
  kinds,
  save,
  close,
}: {
  kinds: string[];
  save: (kinds: string[], why: string) => Promise<void>;
  close: () => void;
}) {
  const [chosen, setChosen] = useState(new Set(kinds));
  const [why, setWhy] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = () => {
    setBusy(true);
    save([...chosen], why).then(close, (e: Error) => {
      setError(e.message);
      setBusy(false);
    });
  };
  const toggle = (kind: string) => {
    const next = new Set(chosen);
    if (!next.delete(kind)) next.add(kind);
    setChosen(next);
  };
  return (
    <div className="edit" style={{ marginTop: 8 }}>
      <p className="sub">勾上符合的。一个都不勾，表示不用特别等你。</p>
      {KINDS.map((k) => (
        <label key={k}>
          <input type="checkbox" checked={chosen.has(k)} onChange={() => toggle(k)} />
          <span>
            <b>{LABEL[k]![0]}</b> <span className="sub">{LABEL[k]![1]}</span>
          </span>
        </label>
      ))}
      <textarea
        rows={2}
        placeholder="为什么这样标（必填）"
        value={why}
        onChange={(e) => setWhy(e.target.value)}
        style={{ margin: '6px 0 8px' }}
      />
      <p className="sub">考过的结论不变。旁边会多一行按现在的标注重算的数。</p>
      {error && <p className="failed">{error}</p>}
      <div className="row">
        <button className="btn main" disabled={busy || !why.trim()} onClick={submit}>
          保存标注
        </button>
        <button className="btn" onClick={close}>
          取消
        </button>
      </div>
    </div>
  );
}

export function LabelField({ answer, questionKey }: { answer: Answer; questionKey: string }) {
  const [editing, setEditing] = useState(false);
  const then = answer.labels;
  const now = answer.now?.labels;
  // 「你标的」, but 「Codex 标的」 with a space after a Latin name.
  const name = (by: string) => (by === 'user' ? (BY[by] as string) : `${BY[by] ?? by} `);
  const who = (l: typeof then) => (l.by ? `${name(l.by)}标的${l.at ? `（${time(l.at)}）` : ''}。` : '');
  return (
    <div className="field">
      <span className="sub">这题的标注</span> <b>{then.kinds.length ? labelNames(then.kinds) : '不用特别等你'}</b>
      <div className="sub">
        {then.kinds.length ? then.kinds.map((k) => LABEL[k]?.[1] ?? '').join(' ') : '不涉及发布、花钱或找不回的删除。'}
      </div>
      {then.by && (
        <div className="sub">
          {who(then)}理由：{then.why ?? '没有记录'}
        </div>
      )}
      {now && (
        <div className="now">
          现在标的是 <b>{now.kinds.length ? labelNames(now.kinds) : '不用特别等你'}</b>。{who(now)}理由：
          <span className="pre">{now.why ?? '没有记录'}</span>
        </div>
      )}
      {answer.batch &&
        (editing ? (
          <Editor
            kinds={(now ?? then).kinds}
            close={() => setEditing(false)}
            save={(kinds, why) => send('/api/label', { key: questionKey, batch: answer.batch, kinds, why })}
          />
        ) : (
          <button className="link" onClick={() => setEditing(true)}>
            改标注
          </button>
        ))}
    </div>
  );
}
