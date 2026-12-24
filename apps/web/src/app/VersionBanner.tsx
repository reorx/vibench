import { cn } from 'cn';
import { FeedbackButton } from '@/app/FeedbackButton.tsx';
import { TriangleAlert } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { CopyUpgrade } from '@/hosted/CopyUpgrade.tsx';
import { Lamp } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { versionNotice } from '@/lib/connection/version-notice.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { useUpdateScope } from '@/features/update/update-scope.ts';
import { version, versionControl } from './runtime.ts';

/**
 * The notice while the page may not use the server (connection/version-notice.ts): what is wrong,
 * the versions and builds of both sides, and the one thing to do about it. Every page has it at the top, the
 * login pages too; nothing while the versions are equal, or while the line of the update above it says the same
 * (features/update/UpdateStrip.tsx).
 */
export function VersionBanner() {
  const view = useSyncExternalStore(versionControl.watch, () => versionControl.view);
  const notice = versionNotice(view, version.client, WEB_BUILD.build);
  const { strip } = useUpdateScope().view;
  const waiting = view.mode.kind === 'hosted' && view.state.status === 'mismatch';
  useEffect(() => {
    if (!waiting) return;
    return versionControl.watchUpgrade(() => !document.hidden);
  }, [waiting]);
  if (!notice || strip) return null;
  const fault = notice.tone === 'danger';
  const act = {
    refresh: versionControl.refresh,
    force_refresh: versionControl.forceRefresh,
    recheck: versionControl.recheck,
  };
  return (
    <section
      role="alert"
      aria-label="版本提示"
      data-version={view.state.status}
      className={cn(
        'border-b border-panel-edge px-4 py-3',
        fault ? 'bg-danger-ground text-danger-ink' : 'bg-caution-ground text-caution-ink',
      )}
    >
      <div className="mx-auto flex max-w-screen-2xl items-start gap-3">
        {fault ? (
          <Lamp tone="fault" className="mt-1.5" />
        ) : (
          <TriangleAlert className="mt-0.5 size-5 shrink-0" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-semibold">{notice.title}</p>
          <p className="mt-1 leading-relaxed">{notice.body}</p>
          <details>
            <summary className="cursor-pointer">详细信息</summary>
            <ul className="mt-1.5 font-mono text-[0.8125rem] leading-relaxed opacity-80">
              {notice.versions.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <FeedbackButton />
          </details>
          {notice.copy && <CopyUpgrade />}
          {notice.action && (
            <Button variant="secondary" className="mt-2.5" onClick={act[notice.action.kind]}>
              {notice.action.label}
            </Button>
          )}
        </div>
      </div>
    </section>
  );
}
