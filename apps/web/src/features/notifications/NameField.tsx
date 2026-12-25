import { useRef, useState } from 'react';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';

/** A name edited where it stands. Enter or leaving it saves, Escape lets it go; one that does not fit stays as it was. */
export function NameField({
  name,
  label,
  max,
  fits,
  onEnd,
}: {
  name: string;
  /** Whose name it is. */
  label: string;
  max: number;
  fits: (name: string) => boolean;
  /** With the new name, if there is one. */
  onEnd: (name: string | undefined) => void;
}) {
  const [draft, setDraft] = useState(name);
  // Enter, Escape and leaving the field each end the editing once.
  const ended = useRef(false);
  useUnsavedEdit('edit', draft !== name);
  const end = (save: boolean) => {
    if (ended.current) return;
    ended.current = true;
    onEnd(save && draft !== name && fits(draft) ? draft : undefined);
  };
  return (
    <input
      autoFocus
      className="nt-name"
      aria-label={label}
      maxLength={max}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        end(event.key === 'Enter');
      }}
      onBlur={() => end(true)}
    />
  );
}
