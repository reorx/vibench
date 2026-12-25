import { keepPreviousData, useMutation, useQueries, useQuery } from '@tanstack/react-query';
import {
  AppWindow,
  ChevronDown,
  Download,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  History,
  House,
  type LucideIcon,
  Monitor,
  Search,
  X,
} from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useDevices, useProjectList, useSetupGuide } from '@/app/queries.ts';
import { api, queryClient, sync } from '@/app/runtime.ts';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { FolderEntry, FolderPlace, RecentFolder } from '@/lib/api/types.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import {
  type ArrowKey,
  atPlace,
  atRecent,
  deviceChoices,
  firstView,
  folderFailure,
  folderName,
  isPath,
  jumpTo,
  lastName,
  matchesFolder,
  matchesRecent,
  moveBy,
  parentOf,
  pickIn,
  type PickerPurpose,
  type PickerView,
  placeName,
  RECENT,
  selectedIn,
  startDevice,
  up,
  verdict,
  wantsHidden,
} from '@/lib/folder-picker.ts';
import { projectFailure, shortPath } from '@/lib/project-management.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { AskingMac, Column, Failed, Leaf, NewFolder, RecentColumn } from './FolderColumns.tsx';
import { folderCheck, folderList, keepDevice, lastDevice, useFolderDialog, useFolderPlaces, useSettled } from './use-folders.ts';
import '@/features/coordinator/coordinator.css';
import '@/features/deck/deck.css';
import '@/features/projects/projects.css';
import './folder-picker.css';

const ICONS: Record<FolderPlace['kind'], LucideIcon> = {
  parent: Folder,
  home: House,
  desktop: Monitor,
  documents: FileText,
  downloads: Download,
  volume: HardDrive,
};
const ARROWS: readonly string[] = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'] satisfies ArrowKey[];
/** A path that is typed is looked for once the typing stops; a pasted one at once (useSettled). */
const TYPING_MS = 350;
/** With an arrow key held down the device is not asked about each folder it passes. */
const PASSING_MS = 120;

export interface FolderPickerProps {
  purpose: PickerPurpose;
  /** The one device its folders can be on; without it the user chooses. */
  deviceId?: string;
  /** Nothing is said of the device: in 设置向导 there is only this Mac. */
  silentDevice?: boolean;
  onClose: () => void;
  /** Added or brought back, moved, or `open`: it was a Project already. The window is closed by the caller. */
  onDone: (projectId: string, how: 'done' | 'open') => void;
}

/** Chooses a folder on a device: the one window to add a Project, and to say where one is now. */
export function FolderPicker(props: FolderPickerProps) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && props.onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="pm-shade" />
        <Window {...props} />
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** What the user has done in the window, on this device. */
interface State {
  /** null: where the window begins. */
  view: PickerView | null;
  text: string;
  /** The column the text narrows. */
  filtered: number | null;
  naming: boolean;
  /** The system's own window, while it is open. */
  native: string | null;
}
const FRESH: State = { view: null, text: '', filtered: null, naming: false, native: null };

function Window({ purpose, deviceId: fixed, silentDevice = false, onClose, onDone }: FolderPickerProps) {
  const phone = usePhone();
  const devices = useDevices();
  const guide = useSetupGuide();
  const host = guide.data?.device?.id;
  const [chosen, setChosen] = useState<string | null>(null);
  // Once: a device that connects or goes while the window is open does not take the user somewhere else.
  if (!fixed && chosen === null && devices.data?.length && !guide.isPending)
    setChosen(startDevice(devices.data, { last: lastDevice(), host }));
  const deviceId = fixed ?? chosen;
  const device = devices.data?.find(({ id }) => id === deviceId);
  const deviceName = device?.name ?? '设备';
  const [state, setState] = useState(FRESH);
  const change = (parts: Partial<State>) => setState((now) => ({ ...now, ...parts }));
  const { text, filtered, naming, native } = state;

  const places = useFolderPlaces(deviceId, device?.online);
  const known = places.data?.places ?? [];
  const deleted = useProjectList().data?.deleted;

  // A path in the field is gone to; the view follows from it until the user does something else.
  const path = isPath(text) ? text.trim() : null;
  const askedPath = useSettled(path, TYPING_MS);
  const asked = useQuery({ ...folderCheck(deviceId, askedPath), placeholderData: keepPreviousData });
  const jump = path !== null && asked.data?.got && places.data ? jumpTo(asked.data.got, known) : null;
  const seeking = path !== null && (askedPath !== path || asked.isPlaceholderData || !asked.data?.got);
  const wrong = path !== null && askedPath === path && asked.error ? folderFailure(asked.error, deviceName, { path }) : null;

  const view = jump ?? state.view ?? (places.data ? firstView(purpose, places.data) : null);
  const open = view?.open ?? [];
  // Of a path inside a repository: what is picked is the repository, what it says is why.
  const target = (jump ? askedPath : view?.picked) ?? null;
  const settledTarget = useSettled(target, PASSING_MS);
  const calm = settledTarget === target;
  const checked = useQuery(folderCheck(deviceId, calm ? target : null));
  const result = (!seeking && calm && checked.data?.got) || null;

  const lists = useQueries({
    queries: open.map((at, index) => {
      const hidden = wantsHidden(view!, index, index === filtered ? text : '');
      return folderList(deviceId!, at, hidden, calm || index < open.length - 1);
    }),
  });
  const shownIn = (index: number): FolderEntry[] | undefined => {
    const folders = lists[index]?.data?.got?.folders;
    return index === filtered ? folders?.filter((folder) => matchesFolder(folder, text, known)) : folders;
  };
  const atRecents = view?.place === RECENT;
  const recent = (places.data?.recent ?? []).filter((folder) => filtered === null || matchesRecent(folder, text));

  const act = (next: PickerView, parts: Partial<State> = {}) => {
    save.reset();
    change({ view: next, text: '', filtered: null, naming: false, ...parts });
  };

  // ---- the system's own window ----
  const primary = useRef<HTMLButtonElement>(null);
  const focusPrimary = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const closeDialog = (id: string) => void api.closeFolderDialog(deviceId!, id).catch(() => undefined);
  const openDialog = useMutation({
    mutationFn: () => {
      const projectId = purpose.kind === 'move' ? purpose.project.id : undefined;
      return api.openFolderDialog(deviceId!, { ...(projectId && { projectId }), ...(open.length > 0 && { start: open.at(-1) }) });
    },
    onSuccess: ({ id }) => (alive.current ? change({ native: id, naming: false }) : closeDialog(id)),
    retry: false,
  });
  // Whatever ends the waiting closes it: 不用了, this window, or the page itself.
  useEffect(() => (native === null ? undefined : () => closeDialog(native)), [native]);
  const dialog = useFolderDialog(deviceId, native);
  const answer = dialog.data;
  const lost = dialog.error instanceof ApiError && dialog.error.status === 404;
  useEffect(() => {
    if (native === null || (!lost && (!answer || answer.state === 'open'))) return;
    if (answer?.state === 'chosen' && answer.path) {
      focusPrimary.current = true;
      change({ native: null, text: answer.path, filtered: null });
    } else change({ native: null });
  }, [native, answer, lost]);
  const dialogFault = openDialog.error
    ? errorWords(openDialog.error)
    : answer?.state === 'failed' && (answer.error?.message ?? '原因不明');

  // ---- a new folder ----
  const make = useMutation({
    mutationFn: (name: string) => api.createFolder(deviceId!, { parent: open.at(-1)!, name }),
    onSuccess: ({ path: made }) => {
      act(pickIn(view!, open.length - 1, { path: made, git: false }));
      void queryClient.invalidateQueries({ queryKey: queryKeys.folders(deviceId!) });
    },
    retry: false,
  });

  // ---- the button ----
  const { title, words, bad, label, act: does } = verdict(purpose, result, deleted);
  const save = useMutation({
    mutationFn: async (root: string) => {
      if (purpose.kind === 'move') return (await sync.deck.moveProject(purpose.project.id, root)).id;
      const { id } = await sync.deck.addProject({ path: root, deviceId: deviceId! });
      if (!fixed) keepDevice(deviceId!);
      return id;
    },
    // What it said of the folder may be why.
    onError: () => void queryClient.invalidateQueries({ queryKey: queryKeys.folders(deviceId!) }),
    retry: false,
  });
  const waitingFor =
    (path !== null && asked.data?.asking) || lists.at(-1)?.data?.asking || (calm && checked.data?.asking) || null;
  const blocked = native !== null || waitingFor !== null || wrong !== null || !device?.online;
  const ready = !blocked && result !== null && does !== null && !save.isPending;
  const take = () => {
    if (!ready) return;
    if (does === 'open') onDone(result.project!.id, 'open');
    else save.mutate(result.root, { onSuccess: (id) => onDone(id, 'done') });
  };
  const checking = !blocked && target !== null && result === null && !checked.error;
  useEffect(() => {
    if (!ready || !focusPrimary.current) return;
    focusPrimary.current = false;
    primary.current?.focus();
  }, [ready]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const at = event.target as HTMLElement;
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!view || native !== null || at.closest('select, .fp-new')) return;
    if (event.key === 'Enter') {
      if (at.closest('button:not([role=option])')) return;
      event.preventDefault();
      return take();
    }
    if (!ARROWS.includes(event.key)) return;
    const sideways = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
    // Within what is written there.
    if (sideways && at instanceof HTMLInputElement && at.value !== '') return;
    event.preventDefault();
    const rows = (index: number) => (atRecents ? recent.map((each) => ({ ...each, git: null })) : (shownIn(index) ?? []));
    const next = moveBy(view, event.key as ArrowKey, rows, filtered);
    if (next) act(next, sideways || path !== null ? {} : { text, filtered });
  };

  const column = useRef<HTMLDivElement>(null);
  const leaf = !phone && result && !(result.root === open.at(-1)) ? <Leaf check={result} /> : null;
  // The last one is what the user looks at.
  useEffect(() => {
    const element = column.current;
    if (element) element.scrollLeft = element.scrollWidth;
  }, [open.length, leaf === null]);

  const moving = purpose.kind === 'move';
  const heading = moving ? `「${purpose.project.name}」现在在哪个文件夹` : phone ? '添加 Project' : '添加 Project：选一个文件夹';

  const middle = (): ReactNode => {
    if (!device) {
      if (devices.error) return <Failed words={errorWords(devices.error)} onRetry={() => void devices.refetch()} />;
      return devices.data?.length === 0 && <Failed words="还没有电脑连上 Vibench，连上以后才能选文件夹。" />;
    }
    if (!device.online) return <Failed words={`${deviceName} 离线，等它上线才能选文件夹。`} />;
    if (native !== null)
      return (
        <div className="fp-ask fp-top" role="status">
          <div className="fp-spin" />
          <p>系统选择器已经打开。</p>
          <p>在那里选好以后，这里会自己接着走。</p>
          <button type="button" className="pm-button" onClick={() => change({ native: null })}>
            不用了，在这里选
          </button>
        </div>
      );
    if (places.error && !places.data)
      return <Failed words={folderFailure(places.error, deviceName)} onRetry={() => void places.refetch()} />;
    if (path !== null && asked.data?.asking) return <AskingMac device={deviceName} places={asked.data.asking} />;
    if (wrong) return <Failed words={wrong} />;
    if (!view) return null;
    if (atRecents)
      return (
        <>
          <RecentColumn
            shown={recent}
            picked={view.picked}
            now={new Date()}
            onPick={(folder: RecentFolder) => act(pickIn(view, 0, { ...folder, git: null }))}
          />
          {leaf}
        </>
      );
    return (
      <>
        {open.map((at, index) => {
          const last = index === open.length - 1;
          if (phone && !last) return null;
          const query = lists[index]!;
          if (query.data?.asking) return <AskingMac key={at} device={deviceName} places={query.data.asking} />;
          const nameOf = (folder: string) => folderName({ name: lastName(folder), path: folder }, known);
          return (
            <Column
              key={at}
              label={nameOf(at)}
              query={query}
              shown={shownIn(index)}
              places={known}
              selected={selectedIn(view, index)}
              picked={view.picked}
              filtered={index === filtered}
              device={deviceName}
              onPick={(folder) => act(pickIn(view, index, folder))}
              up={phone && index > 0 ? { name: nameOf(parentOf(at)), go: () => act(up(view)) } : undefined}
              naming={
                last &&
                naming && (
                  <NewFolder
                    busy={make.isPending}
                    error={make.error && folderFailure(make.error, deviceName)}
                    onMake={(name) => make.mutate(name)}
                    onChange={() => make.reset()}
                  />
                )
              }
            />
          );
        })}
        {leaf}
      </>
    );
  };

  const foot = () => {
    if (blocked) return { title: null, words: atRecents && waitingFor ? askingWords(deviceName, waitingFor) : '', bad: false };
    if (save.error) return { title, words: projectFailure(moving ? '换文件夹' : '添加', save.error), bad: true };
    if (target !== null && calm && checked.error) return { title: shortPath(target), words: folderFailure(checked.error, deviceName), bad: true };
    if (dialogFault) return { title, words: `系统选择器没有打开：${dialogFault}`, bad: true };
    return checking ? { title: shortPath(view?.picked ?? target!), words: '', bad: false } : { title, words, bad };
  };
  const said = foot();

  return (
    <Dialog.Content
      className="crd dk fp"
      aria-describedby={undefined}
      onKeyDown={onKeyDown}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        const window = event.currentTarget as HTMLElement;
        // On a phone the keyboard would cover half of it.
        (phone ? window : (window.querySelector<HTMLElement>('.fp-find input') ?? window)).focus();
      }}
      onEscapeKeyDown={(event) => {
        if (!naming && native === null) return;
        event.preventDefault();
        change({ naming: false, native: null });
      }}
    >
      <header>
        <Dialog.Title>{heading}</Dialog.Title>
        {!silentDevice && device && (
          <DeviceField
            fixed={fixed !== undefined}
            deviceId={device.id}
            host={phone ? undefined : host}
            onChange={(id) => {
              save.reset();
              setChosen(id);
              setState(FRESH);
            }}
          />
        )}
        <label className="pm-find fp-find">
          <Search aria-hidden size={15} />
          <input
            aria-label="筛选，或粘贴路径"
            placeholder="筛选，或粘贴路径"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            value={text}
            disabled={native !== null}
            onChange={({ target: { value } }) => {
              save.reset();
              const narrows = value.trim() !== '' && !isPath(value);
              change({ view, text: value, filtered: narrows ? (filtered ?? Math.max(0, open.length - 1)) : null });
            }}
          />
        </label>
        <Dialog.Close className="pm-icon" aria-label="关上" title="关上">
          <X aria-hidden size={18} />
        </Dialog.Close>
      </header>
      <div className="fp-body">
        <nav className="fp-places" aria-label="位置">
          {!moving && (places.data?.recent.length ?? 0) > 0 && (
            <Place icon={History} current={atRecents} disabled={native !== null} onGo={() => act(atRecent)}>
              最近用过
            </Place>
          )}
          {known.length > 0 && <h3>文件夹</h3>}
          {known.map((place) => (
            <Place
              key={place.path}
              icon={ICONS[place.kind]}
              current={view?.place === place.path}
              disabled={native !== null}
              title={place.path}
              onGo={() => act(atPlace(place.path))}
            >
              {placeName(place)}
            </Place>
          ))}
          {places.data?.systemDialog && !phone && (
            <button
              type="button"
              className="pm-button fp-native"
              title="改用这台电脑自带的窗口来选文件夹"
              disabled={native !== null || openDialog.isPending}
              onClick={() => openDialog.mutate()}
            >
              <AppWindow aria-hidden size={15} />
              系统选择器
            </button>
          )}
        </nav>
        <div className="fp-columns" ref={column}>
          {middle()}
        </div>
      </div>
      <footer>
        {!phone && !moving && !blocked && view && !atRecents && (
          <button type="button" className="pm-button quiet" onClick={() => change({ view, text: '', filtered: null, naming: true })}>
            <FolderPlus aria-hidden size={16} />
            新建文件夹
          </button>
        )}
        <div className="fp-said" aria-live="polite">
          {said.title && <b title={result?.root}>{said.title}</b>}
          <span data-bad={said.bad || undefined}>{said.words}</span>
        </div>
        {!phone && (
          <Dialog.Close className="pm-button">取消</Dialog.Close>
        )}
        <button ref={primary} type="button" className="pm-button go" disabled={!ready} aria-busy={checking} onClick={take}>
          {save.isPending ? (moving ? '正在换…' : '正在添加…') : label}
        </button>
      </footer>
    </Dialog.Content>
  );
}

const askingWords = (device: string, places: string) =>
  `${device} 正在弹框问：要不要让 Vibench 读${places}。去那台 Mac 上点「允许」，这里会自己接着走。`;

function Place({
  icon: Icon,
  current,
  onGo,
  children,
  ...rest
}: {
  icon: LucideIcon;
  current: boolean;
  disabled: boolean;
  title?: string;
  onGo: () => void;
  children: ReactNode;
}) {
  return (
    <button type="button" className="fp-place" aria-current={current || undefined} onClick={onGo} {...rest}>
      <Icon aria-hidden size={15} />
      <span className="fp-cut">{children}</span>
    </button>
  );
}

/** Whose folders these are: always said, and a choice where there is one. */
function DeviceField({
  fixed,
  deviceId,
  host,
  onChange,
}: {
  fixed: boolean;
  deviceId: string;
  /** The device Vibench runs on, to say when the browser is on it too. */
  host: string | undefined;
  onChange: (id: string) => void;
}) {
  const devices = useDevices().data ?? [];
  const several = devices.length > 1;
  const online = devices.some(({ id, online }) => id === host && online);
  const here = useFolderPlaces(host ?? null, several && online).data?.systemDialog ? host! : null;
  const choices = deviceChoices(devices, several ? here : null);
  if (fixed || !several)
    return (
      <span className="fp-device">
        <span>设备</span>
        {choices.find(({ id }) => id === deviceId)?.label}
      </span>
    );
  return (
    <label className="fp-device">
      <span>设备</span>
      <select value={deviceId} onChange={(event) => onChange(event.target.value)}>
        {choices.map(({ id, label, off }) => (
          <option key={id} value={id} disabled={off}>
            {label}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden size={14} />
    </label>
  );
}
