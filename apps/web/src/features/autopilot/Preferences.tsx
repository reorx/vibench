import { Pencil } from 'lucide-react';
import { useState } from 'react';
import Markdown from '@/components/Markdown.tsx';
import type { AutopilotSettings } from '@/lib/api/types.ts';
import { formatWhen } from '@/lib/format.ts';
import { Beginning } from './Beginning.tsx';
import { PreferencesWindow } from './PreferencesWindow.tsx';
import { useWriter } from './use-writer.ts';

/**
 * 你的判断偏好: what the user wrote for the deputy, one text in Markdown. The page shows how it begins; all of it is read
 * and written in a window.
 */
export function Preferences({ settings, now }: { settings: AutopilotSettings; now: Date }) {
  const [writing, setWriting] = useState(false);
  const { preferences, preferencesBy } = settings;
  const writer = useWriter(preferencesBy?.coordinatorId ?? null);
  const written = preferences.trim() !== '';
  return (
    <section aria-label="你的判断偏好">
      <div className="stg-title">
        <h2>你的判断偏好</h2>
        <button type="button" className="nt-b au-write" onClick={() => setWriting(true)}>
          <Pencil size={13} aria-hidden />
          {written ? '编辑' : '写一份'}
        </button>
      </div>
      <p className="au-lead">deputy 替你答题、看方案时照着它判断。怎么写都行。写明「留给我」的事，哪一档都等你。</p>
      {written ? (
        <>
          <Beginning className="md" of={preferences}>
            <Markdown text={preferences} />
          </Beginning>
          <p className="fine">
            共 {preferences.trimEnd().split('\n').length} 行
            {preferencesBy &&
              ` · ${formatWhen(preferencesBy.at, now).replace(/\d$/, '$& ')}由${preferencesBy.by === 'user' ? '你' : writer}改过`}
          </p>
        </>
      ) : (
        <p className="nt-none">还没有写。deputy 只看这个 Coordinator 里你说过的话和已有的 Decision。</p>
      )}
      <p className="fine">也可以对任何一个 Coordinator 说「把今天这几个决定总结给 deputy」，它会写进这里。</p>
      {writing ? <PreferencesWindow settings={settings} onClose={() => setWriting(false)} /> : null}
    </section>
  );
}
