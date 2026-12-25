import { ChevronLeft, ChevronRight, Folder, FolderGit2, FolderPlus } from 'lucide-react';
import { type ReactNode, useEffect, useRef } from 'react';
import type { FolderCheckResponse, FolderEntry, FolderPlace, RecentFolder } from '@/lib/api/types.ts';
import { folderFailure, folderName, gitWords, lastName, recentFacts } from '@/lib/folder-picker.ts';
import { shortPath } from '@/lib/project-management.ts';

// The middle of the window: the columns as the Finder has them, and what stands there instead of one.

/** `last`: the folder picked, not one opened on the way to it. */
function Row({
  picked,
  last = false,
  git,
  onPick,
  children,
}: {
  picked: boolean;
  last?: boolean;
  git: boolean | null;
  onPick: () => void;
  children: ReactNode;
}) {
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (last) row.current?.scrollIntoView({ block: 'nearest' });
  }, [last]);
  const Icon = git ? FolderGit2 : Folder;
  return (
    <button
      ref={row}
      type="button"
      role="option"
      // The arrow keys go through them, from anywhere in the window.
      tabIndex={-1}
      aria-selected={picked}
      data-last={last || undefined}
      data-git={git || undefined}
      className="fp-row"
      onClick={onPick}
    >
      <Icon aria-hidden size={16} />
      {children}
    </button>
  );
}

export function Column({
  label,
  query,
  shown,
  places,
  selected,
  picked,
  filtered,
  device,
  onPick,
  up,
  naming,
}: {
  label: string;
  query: { data?: { got?: { truncated: boolean } }; error: unknown; refetch: () => unknown };
  /** Those that match; undefined until they are read. */
  shown: FolderEntry[] | undefined;
  places: readonly FolderPlace[];
  selected: string | null;
  picked: string | null;
  filtered: boolean;
  device: string;
  onPick: (folder: FolderEntry) => void;
  /** On a phone: the column before this one. */
  up?: { name: string; go: () => void };
  naming?: ReactNode;
}) {
  return (
    <div className="fp-column" role="listbox" aria-label={label} aria-busy={shown === undefined && !query.error}>
      {up && (
        <button type="button" className="fp-row" onClick={up.go}>
          <ChevronLeft aria-hidden size={16} />
          <span>{up.name}</span>
        </button>
      )}
      {naming}
      {shown?.map((folder) => (
        <Row
          key={folder.path}
          git={folder.git}
          picked={folder.path === selected}
          last={folder.path === picked}
          onPick={() => onPick(folder)}
        >
          <span className="fp-cut">{folderName(folder, places)}</span>
          {folder.project && <small>{folder.project.deleted ? '删除过' : '已添加'}</small>}
          {!folder.git && <ChevronRight aria-hidden size={14} className="fp-into" />}
        </Row>
      ))}
      {shown?.length === 0 && !naming && (
        <p className="fp-none">{filtered ? '没有对得上的文件夹。' : '里面没有别的文件夹了。'}</p>
      )}
      {query.data?.got?.truncated && (
        <p className="fp-none">只列了前 {shown && !filtered ? shown.length : 2000} 个，别的粘贴路径就能打开。</p>
      )}
      {query.error ? (
        <Failed words={folderFailure(query.error, device)} onRetry={() => void query.refetch()} />
      ) : (
        shown === undefined && <p className="fp-none fp-late">正在读…</p>
      )}
    </div>
  );
}

export function RecentColumn({
  shown,
  picked,
  now,
  onPick,
}: {
  shown: RecentFolder[];
  picked: string | null;
  now: Date;
  onPick: (folder: RecentFolder) => void;
}) {
  return (
    <div className="fp-column fp-recent" role="listbox" aria-label="最近用过的文件夹">
      {shown.map((folder) => (
        <Row
          key={folder.path}
          git={null}
          picked={folder.path === picked}
          last={folder.path === picked}
          onPick={() => onPick(folder)}
        >
          <span className="fp-two">
            <span className="fp-cut">{lastName(folder.path)}</span>
            <span className="fp-sub fp-cut">{shortPath(folder.path)}</span>
          </span>
          <small>{recentFacts(folder, now)}</small>
        </Row>
      ))}
      {shown.length === 0 && <p className="fp-none">没有对得上的文件夹。</p>}
    </div>
  );
}

/** The folder picked, where nothing is opened for it. */
export function Leaf({ check: { root, git, branch } }: { check: FolderCheckResponse }) {
  const Icon = git ? FolderGit2 : Folder;
  return (
    <div className="fp-leaf">
      <Icon aria-hidden size={44} strokeWidth={1.1} />
      <b>{lastName(root)}</b>
      <p>{git ? gitWords(branch) : '普通文件夹，不是 git 仓库'}</p>
    </div>
  );
}

export function AskingMac({ device, places }: { device: string; places: string }) {
  return (
    <div className="fp-ask" role="status">
      <div className="fp-spin" />
      <p>
        {device} 正在弹框问：要不要让 Vibench 读{places}。
      </p>
      <p>去那台 Mac 上点「允许」，这里会自己接着显示。</p>
    </div>
  );
}

export function Failed({ words, onRetry }: { words: string; onRetry?: () => void }) {
  return (
    <div className="fp-ask" role="alert">
      <p>{words}</p>
      {onRetry && (
        <button type="button" className="pm-button" onClick={onRetry}>
          再试
        </button>
      )}
    </div>
  );
}

/** At the top of the column it will be in. Enter makes it. */
export function NewFolder({
  busy,
  error,
  onMake,
  onChange,
}: {
  busy: boolean;
  error: string | null;
  onMake: (name: string) => void;
  onChange: () => void;
}) {
  return (
    <form
      className="fp-new"
      onSubmit={(event) => {
        event.preventDefault();
        const name = new FormData(event.currentTarget).get('name') as string;
        if (name.trim() && !busy) onMake(name);
      }}
    >
      <FolderPlus aria-hidden size={16} />
      <input
        autoFocus
        name="name"
        aria-label="新文件夹的名字"
        placeholder="新文件夹的名字"
        autoComplete="off"
        spellCheck={false}
        onChange={onChange}
      />
      <button type="submit" className="pm-button" disabled={busy}>
        新建
      </button>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
