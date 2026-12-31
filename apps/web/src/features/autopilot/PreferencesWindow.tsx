import { useSaveDeputyPreferences } from '@/app/queries.ts';
import type { AutopilotSettings } from '@/lib/api/types.ts';
import { TextWindow } from './TextWindow.tsx';
import { useWriter } from './use-writer.ts';

/** All of the user's own preferences. */
export function PreferencesWindow({ settings, onClose }: { settings: AutopilotSettings; onClose: () => void }) {
  const writer = useWriter(settings.preferencesBy?.coordinatorId ?? null);
  return (
    <TextWindow
      title="你的判断偏好"
      label="判断偏好"
      placeholder="比如：什么情况下推荐的选项多半不合你的意，什么情况不算；哪些事要留给你。"
      held={settings.preferences}
      save={useSaveDeputyPreferences()}
      conflict="deputy_preferences_changed"
      by={settings.preferencesBy?.by === 'user' ? '你在别处' : writer}
      note={() => '支持 Markdown，保存后对所有 Coordinator 生效'}
      onClose={onClose}
    />
  );
}
