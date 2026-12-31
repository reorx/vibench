import { Check, ChevronDown, Lock } from 'lucide-react';
import { cn } from 'cn';
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useProject, useProjects } from '@/app/queries.ts';
import { dock } from '@/app/runtime.ts';
import { visibleArea } from '@/components/visible-area.ts';
import { activityWhen } from '@/lib/home.ts';
import { projectOrder, unsavedProjects } from '@/lib/quick-issue.ts';

// The project a new issue is made in, on the right of the title line of the quick sheet, the pinned
// window and the new issue page (kb/docs/web/workbench.md「从顶栏新建」). Drawn here rather than a
// <select> or Radix's Select: a phone's keyboard stays up while it is opened and a project chosen,
// the focus left in the field being written in; and each row has room for its time and its marks.

/** Keeps the focus where it is: a tap or a click on the picker does not take it from the field. */
const keepFocus = (event: PointerEvent | MouseEvent) => event.preventDefault();

/** The height of a row, and how many show before the list scrolls: five and a half, the last cut to say there are more. */
const ROW = 46;
const ROWS_SHOWN = 5.5;

/**
 * 项目 [shop-api ▾]. Opened, the projects in the order of their latest new issue, each with when;
 * the chosen pressed in and ticked, the page's project (`current`) marked 当前 where it stands, a
 * project holding a written, unsaved new issue (other than `entryId`) marked 有没存的. One project:
 * its name, nothing to open. Before the projects are read: `value`'s name, not to be opened.
 */
export function ProjectPicker({
  value,
  onChange,
  current,
  entryId,
  size = 'default',
  disabled = false,
}: {
  value: string;
  onChange: (projectId: string) => void;
  current?: string;
  entryId?: string;
  size?: 'sm' | 'default';
  disabled?: boolean;
}) {
  const projects = useProjects().data;
  const name = useProject(value).data?.name ?? projects?.find((project) => project.id === value)?.name;
  const entries = useSyncExternalStore(dock.watch, () => dock.get().entries);
  const [open, setOpen] = useState(false);
  // Opened from the keyboard, the focus is in the list and a row is the active one.
  const [active, setActive] = useState<string>();
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  const [more, setMore] = useState(false);
  const id = useId();
  const ordered = projectOrder(projects ?? []);
  const unsaved = unsavedProjects(entries, entryId);
  const label = <span className="shrink-0 text-[0.8125rem] text-muted-foreground">项目</span>;

  const close = (refocus = false) => {
    setOpen(false);
    setActive(undefined);
    if (refocus) trigger.current?.focus();
  };
  const choose = (projectId: string, refocus: boolean) => {
    close(refocus);
    if (projectId !== value) onChange(projectId);
  };

  // Closed by a tap or a click anywhere else, and by Esc before the sheet or the window would take it.
  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (!wrapper.current?.contains(event.target as Node)) close();
    };
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close(list.current?.contains(document.activeElement) ?? false);
    };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', escape, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', escape, true);
    };
  }, [open]);

  // Opened: as tall as there is room above the keyboard, at most five and a half rows; measured again
  // while open when the viewport changes (the keyboard comes or goes, the phone is turned).
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!open || !box) return;
    const measure = () => {
      const room = visibleArea().bottom - box.getBoundingClientRect().top - 12;
      setHeight(Math.max(ROW * 2.5, Math.min(ROW * ROWS_SHOWN, room)));
    };
    measure();
    const viewport = window.visualViewport ?? window;
    viewport.addEventListener('resize', measure);
    return () => viewport.removeEventListener('resize', measure);
  }, [open]);

  // The chosen row in view, and whether rows are hidden below.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!open || !box) return;
    const chosen = box.querySelector<HTMLElement>('[aria-selected="true"]');
    if (chosen) {
      const top = chosen.offsetTop - box.offsetTop;
      if (top < box.scrollTop || top + chosen.offsetHeight > box.scrollTop + box.clientHeight)
        box.scrollTop = top - (box.clientHeight - chosen.offsetHeight) / 2;
    }
    setMore(box.scrollTop + box.clientHeight < box.scrollHeight - 1);
  }, [open, height]);

  useLayoutEffect(() => {
    if (!active) return;
    document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, id]);

  if (projects && projects.length <= 1)
    return (
      <span className="flex min-w-0 items-center gap-2">
        {label}
        <span
          aria-label={`项目：${name ?? ''}`}
          className={cn('min-w-0 truncate font-semibold', size === 'sm' ? 'text-sm' : 'text-[0.9375rem]')}
        >
          {name}
        </span>
      </span>
    );

  const openFromKeyboard = () => {
    setOpen(true);
    setActive(value);
    requestAnimationFrame(() => list.current?.focus());
  };
  const triggerKeys = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (open || !['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    openFromKeyboard();
  };
  const listKeys = (event: KeyboardEvent<HTMLDivElement>) => {
    const ids = ordered.map((project) => project.id);
    const at = ids.indexOf(active ?? value);
    const move = (to: number) => {
      event.preventDefault();
      setActive(ids[Math.max(0, Math.min(ids.length - 1, to))]);
    };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(ids.length - 1);
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (active) choose(active, true);
    } else if (event.key === 'Tab') close();
  };

  const created = ordered.filter((project) => project.lastIssueCreatedAt !== null);
  const fresh = ordered.filter((project) => project.lastIssueCreatedAt === null);
  const now = new Date();
  const row = (project: (typeof ordered)[number]) => {
    const selected = project.id === value;
    return (
      <div
        key={project.id}
        id={`${id}-${project.id}`}
        role="option"
        aria-selected={selected}
        onPointerDown={keepFocus}
        onMouseDown={keepFocus}
        onClick={() => choose(project.id, false)}
        className={cn(
          'grid cursor-pointer grid-cols-[1.125rem_minmax(0,1fr)_auto] items-center gap-2 rounded-[3px] pr-2.5 pl-2 text-[0.9375rem] font-semibold',
          size === 'sm' ? 'min-h-10' : 'min-h-11.5',
          selected ? 'pressed-in' : 'hover:bg-accent',
          active === project.id && 'ring-2 ring-ring ring-inset',
        )}
      >
        {selected ? <Check aria-hidden className="size-4" /> : <span />}
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{project.name}</span>
          {project.id === current && (
            <span className="inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-[0.6875rem] font-semibold text-muted-foreground ring-1 ring-input ring-inset">
              当前
            </span>
          )}
          {unsaved.has(project.id) && (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-muted-foreground">
              <span aria-hidden className="size-2 rounded-[1px] bg-hand" />
              有没存的
            </span>
          )}
        </span>
        <span className="font-mono text-xs text-muted-foreground tabular">
          {project.lastIssueCreatedAt && (
            <time dateTime={project.lastIssueCreatedAt}>{activityWhen(project.lastIssueCreatedAt, now)}</time>
          )}
        </span>
      </div>
    );
  };

  return (
    <div ref={wrapper} className="relative flex min-w-0 items-center gap-2">
      {label}
      <button
        ref={trigger}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? `${id}-list` : undefined}
        aria-label={`项目：${name ?? '…'}`}
        disabled={disabled || !projects}
        onPointerDown={keepFocus}
        onMouseDown={keepFocus}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={triggerKeys}
        className={cn(
          'inline-flex min-w-0 items-center gap-1.5 rounded-[3px] border border-input bg-secondary pr-2 pl-2.5 font-semibold whitespace-nowrap shadow-[inset_0_-2px_0_oklch(0_0_0/0.08)] outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60',
          size === 'sm' ? 'h-7.5 max-w-44 text-sm' : 'h-9 max-w-52 text-[0.9375rem]',
          open && 'pressed-in border-foreground',
        )}
      >
        <span className="min-w-0 truncate">{name ?? '…'}</span>
        <ChevronDown aria-hidden className={cn('size-4 shrink-0 text-muted-foreground', open && 'rotate-180')} />
      </button>
      {open && (
        <div
          className={cn(
            'absolute top-full right-0 z-30 mt-1 flex flex-col rounded-[4px] border border-input bg-card p-1 text-card-foreground',
            size === 'sm' ? 'w-80' : 'w-[min(22rem,calc(100vw-1.5rem))]',
          )}
        >
          <p aria-hidden className="px-2 pt-1 pb-1.5 text-xs font-bold tracking-[0.02em] text-muted-foreground">
            按最近新建 Issue 排序
          </p>
          <div
            ref={(node) => {
              list.current = node;
              scroller.current = node;
            }}
            id={`${id}-list`}
            role="listbox"
            tabIndex={-1}
            aria-label="项目，按最近新建 Issue 排序"
            aria-activedescendant={active ? `${id}-${active}` : undefined}
            onKeyDown={listKeys}
            onScroll={(event) => {
              const box = event.currentTarget;
              setMore(box.scrollTop + box.clientHeight < box.scrollHeight - 1);
            }}
            style={{ maxHeight: height }}
            className={cn(
              'overflow-y-auto overscroll-contain outline-none',
              more && '[mask-image:linear-gradient(180deg,#000_82%,transparent)]',
            )}
          >
            {created.length > 0 && (
              <div role="group" aria-label="新建过 Issue">
                {created.map(row)}
              </div>
            )}
            {fresh.length > 0 && (
              <div role="group" aria-label="还没建过 Issue">
                <p
                  aria-hidden
                  className="border-t border-rule px-2 pt-2.5 pb-1 text-xs font-semibold text-muted-foreground first:border-t-0"
                >
                  还没建过 Issue
                </p>
                {fresh.map(row)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * A draft's project where a new issue's picker is: its name behind a lock, not to be opened. A draft
 * stays in the project it was made in.
 */
export function ProjectLabel({ projectId }: { projectId: string }) {
  const name = useProject(projectId).data?.name;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-[0.8125rem] text-muted-foreground">项目</span>
      <span
        aria-label={`项目：${name ?? '…'}，草稿建好后不能换项目`}
        className="inline-flex h-9 min-w-0 items-center gap-1.5 rounded-[3px] border border-dashed border-input px-2.5 text-[0.9375rem] font-semibold text-muted-foreground"
      >
        <Lock aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{name ?? '…'}</span>
      </span>
    </span>
  );
}
