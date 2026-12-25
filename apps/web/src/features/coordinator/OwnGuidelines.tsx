import { type KeyboardEvent, type Ref, useImperativeHandle, useRef, useState } from 'react';
import { useUnsavedEdit } from '../../app/use-unsaved-edit.ts';
import type { CoordinatorGuidelinesInput } from '../../lib/api/types.ts';
import {
  draftAfter,
  draftDirty,
  draftInput,
  draftPlace,
  draftProblem,
  type GuidelineDraft,
  guidelinesChanged,
  guidelinesFailure,
  guidelinesFull,
  newGuideline,
  openGuideline,
  removalInput,
} from '../../lib/own-guidelines.ts';
import { Line } from './preference.tsx';

const NAME = '只在这个 Coordinator 的 Guidelines';

/** Asked before the menu closes: true keeps it open, for the words being written. */
export type HoldsWords = () => boolean;

/**
 * The guidelines this Coordinator has of its own, before those of its file: a line each, added, changed and removed
 * here one at a time (lib/own-guidelines.ts). `save` rejects with why not; without it, after an End, they are read only.
 */
export function OwnGuidelines({
  lines: held,
  save,
  holds,
}: {
  lines: readonly string[];
  save?: (input: CoordinatorGuidelinesInput) => Promise<unknown>;
  holds?: Ref<HoldsWords>;
}) {
  const [draft, setDraft] = useState<GuidelineDraft | null>(null);
  // The list just saved, until the page has it: the old one would show for a moment.
  const [saved, setSaved] = useState<{ lines: readonly string[]; over: readonly string[] } | null>(null);
  const lines = saved?.over === held ? saved.lines : held;
  const [busy, setBusy] = useState<'save' | 'remove' | null>(null);
  const [failed, setFailed] = useState<{ doing: 'save' | 'remove'; error: unknown } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const add = useRef<HTMLButtonElement>(null);
  const dirty = draftDirty(draft);
  useUnsavedEdit('edit', dirty);
  const keepWords = () => {
    if (!dirty) return false;
    setNote('先保存或取消正在写的这一条');
    area.current?.focus();
    return true;
  };
  useImperativeHandle(holds, () => keepWords);

  const quiet = () => {
    setFailed(null);
    setNote(null);
  };
  const begin = (next: GuidelineDraft) => {
    if (busy || keepWords()) return;
    quiet();
    setDraft(next);
  };
  const addOne = () => {
    const full = guidelinesFull(lines);
    if (!full || dirty) begin(newGuideline(lines));
    else {
      quiet();
      setDraft(null);
      setNote(full);
    }
  };
  // The focus stays in the menu, whose Esc closes it.
  const close = () => {
    setDraft(null);
    quiet();
    add.current?.focus();
  };
  const send = (doing: 'save' | 'remove', input: CoordinatorGuidelinesInput, done: () => void) => {
    setBusy(doing);
    quiet();
    save!(input)
      .then(
        () => {
          setSaved({ lines: input.lines, over: held });
          done();
        },
        (error: unknown) => {
          setFailed({ doing, error });
          if (doing === 'save' && guidelinesChanged(error)) setDraft((now) => now && { ...now, was: null });
        },
      )
      .finally(() => setBusy(null));
  };
  const submit = () => {
    if (!draft || busy || !draft.text.trim() || draftProblem(lines, draft)) return;
    if (dirty) send('save', draftInput(lines, draft), close);
    else close();
  };
  const remove = (n: number) => {
    if (busy) return;
    const input = removalInput(lines, n);
    send('remove', input, () => {
      setDraft((now) => draftAfter(now, input));
      if (!draft) add.current?.focus();
    });
  };

  if (!save && !lines.length) return null;
  const place = draft && draftPlace(lines, draft);
  const editor = draft && save && (
    <Editor
      key="draft"
      n={place ?? lines.length + 1}
      isNew={!draft.line}
      text={draft.text}
      problem={draftProblem(lines, draft)}
      saving={busy === 'save'}
      area={area}
      onText={(text) => {
        setDraft({ ...draft, text });
        setNote(null);
      }}
      onSave={submit}
      onCancel={close}
    />
  );
  return (
    <section aria-label={NAME}>
      <Line
        acts={
          save && (
            <button ref={add} type="button" className="pf-link" onClick={addOne}>
              加一条
            </button>
          )
        }
      >
        {NAME}
      </Line>
      {(lines.length > 0 || editor) && (
        <>
          <ol className="og-list">
            {lines.map((text, index) => {
              const n = index + 1;
              if (editor && n === place) return editor;
              return (
                <li key={n}>
                  <span className="og-n">{n}.</span>
                  {save ? (
                    <button
                      type="button"
                      className="og-text"
                      aria-label={`改第 ${n} 条：${text}`}
                      onClick={() => begin(openGuideline(lines, n))}
                    >
                      {text}
                    </button>
                  ) : (
                    <span className="og-text">{text}</span>
                  )}
                  {save && (
                    <button
                      type="button"
                      className="pf-link"
                      aria-label={`去掉第 ${n} 条`}
                      aria-disabled={busy !== null}
                      onClick={() => remove(n)}
                    >
                      去掉
                    </button>
                  )}
                </li>
              );
            })}
            {place === null && editor}
          </ol>
          {save && (
            <p className="pf-say pf-hint">
              跟 Coordinator 说一句，也能加、改、去掉。和配置文件里的冲突时，以这里为准。
            </p>
          )}
        </>
      )}
      {failed && (
        <p className="pf-say red" role="alert">
          {guidelinesFailure(failed.error, failed.doing, !!draft?.line && place === null)}
        </p>
      )}
      {note && (
        <p className="pf-say" role="status">
          {note}
        </p>
      )}
    </section>
  );
}

function Editor({
  n,
  isNew,
  text,
  problem,
  saving,
  area,
  onText,
  onSave,
  onCancel,
}: {
  n: number;
  isNew: boolean;
  text: string;
  problem: string | null;
  saving: boolean;
  area: Ref<HTMLTextAreaElement>;
  onText: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const onKeyDown = (event: KeyboardEvent) => {
    // The input method's own keys: its Esc drops what it composes and closes nothing here.
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!saving) onCancel();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) onSave();
    }
  };
  return (
    <li>
      <span className="og-n">{n}.</span>
      <div className="og-edit">
        <textarea
          ref={area}
          autoFocus
          rows={1}
          enterKeyHint="done"
          aria-label={isNew ? '新的一条' : `第 ${n} 条`}
          placeholder="例如：界面改动先给我看截图"
          value={text}
          readOnly={saving}
          onFocus={(event) => event.currentTarget.setSelectionRange(text.length, text.length)}
          onChange={(event) => onText(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="og-acts">
          {problem && (
            <span className="red" role="alert">
              {problem}
            </span>
          )}
          <button type="button" className="pf-link" disabled={saving} onClick={onCancel}>
            取消
          </button>
          <button
            type="button"
            className="pf-link og-save"
            disabled={saving || !text.trim() || problem !== null}
            onClick={onSave}
          >
            {saving ? '正在保存…' : '保存'}
          </button>
        </div>
      </div>
    </li>
  );
}
