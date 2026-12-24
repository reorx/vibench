import { Pencil } from 'lucide-react';
import { useRef, useState } from 'react';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';
import { Input } from '@/components/ui/input';
import { checkPasskeyName } from '@/lib/passkey.ts';

/**
 * The name of a passkey, a command-line client or a device that gets notifications, pressed to change it in place: Enter
 * or leaving the field saves it as written, Escape lets it go. Left blank it goes back to what it was,
 * with nothing sent; over 60 characters it says so (the server's rule for both, checkPasskeyName).
 */
export function EditableName({
  name,
  fieldLabel,
  saving,
  onSave,
}: {
  name: string;
  /** What the field is called for a screen reader: 通行密钥的名字, 命令行客户端的名字, 设备的名字. */
  fieldLabel: string;
  saving: boolean;
  onSave: (name: string) => void;
}) {
  // What is being written; undefined while the name is only shown.
  const [draft, setDraft] = useState<string>();
  // Enter, Escape and leaving the field each end the editing once.
  const ended = useRef(false);
  useUnsavedEdit('edit', draft !== undefined && draft !== name);

  if (draft === undefined) {
    return (
      <button
        type="button"
        aria-label={`修改名字：${name}`}
        disabled={saving}
        onClick={() => {
          ended.current = false;
          setDraft(name);
        }}
        className="-mx-1 flex max-w-[calc(100%+0.5rem)] min-w-0 items-center gap-1.5 rounded-sm px-1 text-left transition-colors outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-70"
      >
        <span className="min-w-0 truncate text-[0.9375rem] font-bold whitespace-pre">{name}</span>
        {saving ? (
          <span className="shrink-0 text-xs text-muted-foreground">保存中…</span>
        ) : (
          <Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )}
      </button>
    );
  }

  const check = checkPasskeyName(draft);
  const end = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    setDraft(undefined);
    if (save && check.ok && draft !== name) onSave(draft);
  };
  return (
    <div className="space-y-1">
      <Input
        autoFocus
        aria-label={fieldLabel}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            end(false);
          } else if (event.key === 'Enter') {
            event.preventDefault();
            // Too long: say so and keep the field; blank: back to the name as it was.
            if (check.ok || !check.reason) end(true);
          }
        }}
        onBlur={() => end(true)}
        aria-invalid={!check.ok && check.reason ? true : undefined}
        className="h-10"
      />
      <p className="text-xs text-muted-foreground">
        {!check.ok && check.reason ? check.reason : '回车保存，Esc 放弃。'}
      </p>
    </div>
  );
}
