import { CalendarDays, CalendarOff, X } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { useEffect, useId, useReducer, useRef } from 'react';
import { useSaveStartSettings } from '@/app/queries.ts';
import type { StartSettings } from '@/lib/api/types.ts';
import { dateName } from '@/lib/coordinator-name.ts';
import { shownName, toggleDateName, type StartDraft } from '@/lib/deck-composer.ts';

function useLocalDay() {
  const [revision, refresh] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const midnight = new Date();
    midnight.setHours(24, 0, 0, 0);
    const timer = setTimeout(refresh, midnight.getTime() - Date.now());
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [revision]);
  return Date.now();
}

export function StartName({
  draft,
  settings,
  edit,
  focusMessage,
}: {
  draft: StartDraft;
  settings?: StartSettings;
  edit: (patch: Partial<StartDraft>) => void;
  focusMessage: () => void;
}) {
  const now = useLocalDay();
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const save = useSaveStartSettings();
  const value = settings ? shownName(draft, settings, now) : '';
  const hint = draft.tags.length === 1 ? `不填就用 #${draft.tags[0]!.number} 的标题` : '不填就由 Coordinator 起';
  const Icon = settings?.dateName === false ? CalendarOff : CalendarDays;
  return (
    <>
      <div className="dk-start-name">
        <label htmlFor={id}>名称</label>
        {/* Drawn after the name, but before it in the page: Tab from the name is for the words under it. */}
        <Drop.Root>
          <Drop.Trigger type="button" disabled={!settings} aria-label="要不要自动填日期" title="要不要自动填日期">
            <Icon size={16} aria-hidden />
          </Drop.Trigger>
          <Drop.Content
            align="end"
            sideOffset={6}
            collisionPadding={10}
            className="dk-name-menu"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              focusMessage();
            }}
          >
            <Drop.CheckboxItem
              checked={settings?.dateName}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(enabled) => {
                const next = toggleDateName(draft, enabled);
                if (next !== draft) edit({ name: next.name });
                save.mutate({ dateName: enabled });
              }}
            >
              自动填上今天的日期
              <i aria-hidden />
            </Drop.CheckboxItem>
            <p>
              {settings?.dateName
                ? `同一个项目里当天再开，会叫 ${dateName(now)}-1。\n关掉后，从下次新开起不再填日期。`
                : '打开后，新开时先填好当天的日期。'}
            </p>
          </Drop.Content>
        </Drop.Root>
        {value && (
          <button
            type="button"
            aria-label="清空名称"
            title="清空名称"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              edit({ name: '' });
              input.current?.focus();
            }}
          >
            <X size={14} aria-hidden />
          </button>
        )}
        <input
          ref={input}
          id={id}
          autoComplete="off"
          spellCheck={false}
          // Not `disabled`: the dialog puts the cursor here as it opens, which can be before they are read.
          readOnly={!settings}
          placeholder={settings ? hint : ''}
          value={value}
          onChange={(event) => edit({ name: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            focusMessage();
          }}
        />
      </div>
      {save.error && (
        <p className="dk-start-hint red" role="alert">
          自动填日期的设置没有保存，请重新选择。
        </p>
      )}
    </>
  );
}
