import { ChevronRight, Settings, SlidersHorizontal, X } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { useEffect, useState } from 'react';
import { useClosedByJump } from '../cmd-bar/page-shell.ts';
import { HoverTip } from './HoverTip.tsx';
import type { MobileWork } from './use-mobile-work.ts';

export const VIEW_SETTINGS_KEY = 'vibench.coordinator.view.v1';
const defaults = { calls: true, times: false, thought: true, tools: false, debug: false };

const GROUPS = [
  [
    'Thread',
    [
      ['calls', '显示调用细节', 'Coordinator 和 Worker 每次调用工具的记录。关掉后收成一行，点那一行能展开'],
      ['times', '总是显示时间', '不用把鼠标移上去也能看到每条的时间'],
    ],
  ],
  [
    'Worker 列表',
    [
      ['thought', '显示思考', '本轮会话中 Worker 最新说的一句话，不含模型内部推理'],
      ['tools', '显示工具调用', '工作中的 Worker 最近调用的工具、操作对象和用时'],
    ],
  ],
  ['开发者', [['debug', 'Debug 模式', '查看会话原文和工具输入、返回。内容可能含私密信息']]],
] as const;

/**
 * How this browser shows every Coordinator: the Thread's calls (the head's button sets it too), whether its times
 * show without the mouse, and the Worker list.
 */
export function useViewSettings() {
  const read = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(VIEW_SETTINGS_KEY) ?? 'null');
      return {
        debug: saved?.debug === true,
        calls: typeof saved?.calls === 'boolean' ? saved.calls : defaults.calls,
        times: typeof saved?.times === 'boolean' ? saved.times : defaults.times,
        thought: typeof saved?.thought === 'boolean' ? saved.thought : defaults.thought,
        tools: typeof saved?.tools === 'boolean' ? saved.tools : defaults.tools,
      };
    } catch {
      return defaults;
    }
  };
  const [display, setDisplay] = useState<typeof defaults>(read);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === VIEW_SETTINGS_KEY || event.key === null) setDisplay(read());
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  const [temporary, setTemporary] = useState(false);
  const change = (next: typeof defaults) => {
    setDisplay(next);
    try {
      localStorage.setItem(VIEW_SETTINGS_KEY, JSON.stringify(next));
      setTemporary(false);
    } catch {
      setTemporary(true);
      // With site storage disabled, keep the choice on the current page.
    }
  };
  return { display, change, temporary };
}

export function ViewSettings({
  temporary,
  display,
  change,
  mobile,
  narrow,
}: ReturnType<typeof useViewSettings> & {
  mobile?: MobileWork;
  /** At the foot of a rail: its icon alone. */
  narrow?: boolean;
}) {
  const [desktopOpen, setDesktopOpen] = useState(false);
  useClosedByJump(() => setDesktopOpen(false), !mobile && desktopOpen);
  const open = mobile ? mobile.layer === 'settings' : desktopOpen;
  const toggle = (next: boolean) => {
    if (!mobile) setDesktopOpen(next);
    else if (next) mobile.open('settings');
    else mobile.close();
  };
  return (
    <Dialog.Root open={open} onOpenChange={toggle}>
      {narrow ? (
        <HoverTip tip="界面设置" side="right" align="center" named>
          <Dialog.Trigger className="wr-ic" aria-label="界面设置">
            <SlidersHorizontal size={17} />
          </Dialog.Trigger>
        </HoverTip>
      ) : (
        <Dialog.Trigger className="view-settings">
          <Settings size={16} /> 界面设置 <ChevronRight size={15} className="ml-auto" />
        </Dialog.Trigger>
      )}
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/35" />
        <Dialog.Content
          tabIndex={-1}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus({ preventScroll: true });
          }}
          className="fixed inset-x-0 bottom-0 z-50 mx-auto max-h-full w-full max-w-[400px] overflow-y-auto rounded-t-2xl bg-white px-5 pb-safe text-neutral-900 shadow-xl outline-none md:inset-y-0 md:my-auto md:h-fit md:rounded-2xl dark:bg-neutral-800 dark:text-neutral-100"
        >
          <header className="flex items-center justify-between border-b border-panel-edge py-3">
            <Dialog.Title className="text-base font-semibold">Coordinator 界面设置</Dialog.Title>
            <Dialog.Close
              aria-label="关闭界面设置"
              className="grid size-9 place-items-center rounded-lg hover:bg-secondary"
            >
              <X size={18} />
            </Dialog.Close>
          </header>
          {GROUPS.map(([group, choices]) => (
            <fieldset key={group} className="mt-4">
              <legend className="mb-1 text-sm font-semibold">{group}</legend>
              {choices.map(([key, label, hint]) => (
                <label
                  key={key}
                  className="-mx-2 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-neutral-100 dark:hover:bg-neutral-700"
                >
                  <input
                    type="checkbox"
                    aria-label={label}
                    className="size-4 flex-none accent-blue-600"
                    checked={display[key]}
                    onChange={(event) => change({ ...display, [key]: event.target.checked })}
                  />
                  <span className="text-sm">
                    {label}
                    <span className="mt-0.5 block text-xs text-muted-foreground">{hint}</span>
                  </span>
                </label>
              ))}
            </fieldset>
          ))}
          <Dialog.Description className="mt-3 border-t border-panel-edge py-4 text-xs leading-5 text-muted-foreground">
            {temporary ? '浏览器禁止保存设置，仅本页生效。' : '设置保存在此浏览器，所有 Coordinator 共用。'}
          </Dialog.Description>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
