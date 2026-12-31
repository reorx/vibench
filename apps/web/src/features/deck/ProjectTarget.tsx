import { Box, Check, ChevronDown, Search } from 'lucide-react';
import { Popover } from 'radix-ui';
import { type KeyboardEvent, type RefObject, useId, useLayoutEffect, useRef, useState } from 'react';
import { mac } from '@/app/shortcuts.tsx';
import { useWords } from '@/components/use-words.ts';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import type { DeckProjectRow } from '@/lib/api/types.ts';
import { CHOICES_MAX, projectChoices } from '@/lib/project-choices.ts';
import { composing, stepOf } from '@/lib/shortcuts.ts';

/**
 * The project a Coordinator is begun in, and the menu to choose another: a search over all of them, the ten most
 * likely under it (lib/project-choices.ts). Without the mouse: Enter opens it with the cursor in the search, Enter
 * again chooses, and the focus is back on this button. A phone lists them all without the search, as its keyboard
 * would cover the list.
 */
export function ProjectTarget({
  projects,
  projectId,
  onChoose,
}: {
  projects?: DeckProjectRow[];
  projectId: string | null;
  /** `begins`: chosen with ⌘↵. */
  onChoose: (id: string, begins: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const project = projects?.find((p) => p.id === projectId);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        ref={trigger}
        type="button"
        disabled={!projects?.length}
        className="dk-target"
        title={project?.name}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') setOpen(true);
          // Still held down from choosing: not to open it again.
          else if (event.key !== 'Enter' || !event.repeat) return;
          event.preventDefault();
        }}
      >
        <Box size={14} aria-hidden />
        <span>{project?.name ?? (projectId && projects ? '重新选项目' : '选项目')}</span>
        <ChevronDown size={12} aria-hidden />
      </Popover.Trigger>
      <Popover.Content
        align="start"
        sideOffset={6}
        collisionPadding={10}
        className="dk-target-menu"
        aria-label="开在哪个项目里"
        onEscapeKeyDown={(event) => {
          if (composing(event)) event.preventDefault();
        }}
      >
        <Choices
          projects={projects ?? []}
          projectId={projectId}
          trigger={trigger}
          close={() => setOpen(false)}
          onChoose={onChoose}
        />
      </Popover.Content>
    </Popover.Root>
  );
}

function Choices({
  projects,
  projectId,
  trigger,
  close,
  onChoose,
}: {
  projects: DeckProjectRow[];
  projectId: string | null;
  trigger: RefObject<HTMLButtonElement | null>;
  close: () => void;
  onChoose: (id: string, begins: boolean) => void;
}) {
  const phone = usePhone();
  const { text, words, input } = useWords();
  const { rows, total } = projectChoices(projects, {
    text: words,
    chosen: projectId,
    max: phone ? Infinity : CHOICES_MAX,
  });
  // Other words: from the top again. On a phone none is marked until the arrows or a mouse are at one: it would look chosen.
  const [picked, setPicked] = useState({ words: '', id: '' });
  const pickedAt = picked.words === words ? rows.findIndex((row) => row.id === picked.id) : -1;
  const at = Math.max(phone ? -1 : 0, pickedAt);
  const pick = (id: string) => setPicked({ words, id });

  const list = useRef<HTMLDivElement>(null);
  const stepped = useRef(false);
  useLayoutEffect(() => {
    // Not for the pointer, nor as the menu opens: it is not in its place yet.
    if (stepped.current) list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    stepped.current = false;
  }, [at]);

  const choose = (id: string, begins = false) => {
    close();
    onChoose(id, begins);
  };
  const press = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    if (event.key === 'Tab') {
      // On to what is beside the button, as from a <select>. The menu would keep the focus going round in it.
      event.stopPropagation();
      trigger.current?.focus();
      close();
      return;
    }
    const by = stepOf(event.nativeEvent, mac);
    const to = rows[by ? Math.max(0, Math.min(rows.length - 1, at + by)) : at];
    if (by) {
      stepped.current = true;
      if (to) pick(to.id);
    } else if (event.key === 'Enter') {
      // Held down from opening it, it chooses nothing.
      if (to && !event.repeat) choose(to.id, event.metaKey);
    } else return;
    event.preventDefault();
  };

  const id = useId();
  return (
    <div className="dk-target-in" onKeyDown={press}>
      {phone ? (
        <p>开在哪个项目里</p>
      ) : (
        <label>
          <Search size={15} aria-hidden />
          <input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={id}
            aria-activedescendant={rows.length ? `${id}-${at}` : undefined}
            aria-label="搜索项目的名称或路径"
            placeholder="开在哪个项目里？输入名称或路径"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            value={text}
            {...input}
          />
        </label>
      )}
      <div ref={list} id={id} role="listbox" aria-label="项目">
        {rows.map((p, i) => (
          <div
            key={p.id}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === at}
            // The focus stays in the search.
            onMouseDown={(event) => event.preventDefault()}
            onMouseMove={() => i !== at && pick(p.id)}
            onClick={() => choose(p.id)}
          >
            <span>{p.name}</span>
            <small>
              {p.deviceName} · {p.path}
            </small>
            {p.id === projectId ? <Check size={14} aria-label="现在选的" /> : <i aria-hidden />}
          </div>
        ))}
      </div>
      {rows.length === 0 && <p role="status">没有名称或路径里有「{words.trim()}」的项目</p>}
      {!phone && rows.length > 0 && (
        <footer>
          <span>
            {total > rows.length &&
              (words.trim()
                ? `找到 ${total} 个，先列 ${rows.length} 个`
                : `最近用过的 ${rows.length} 个，共 ${total} 个`)}
          </span>
          <span aria-hidden>↑↓ 选择　↵ 选定　Esc 收起</span>
        </footer>
      )}
    </div>
  );
}
