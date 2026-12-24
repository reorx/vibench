import { useSyncExternalStore } from 'react';
import { ShellUpdateNotice } from '@/hosted/ShellUpdateNotice.tsx';
import { useUpdateScope } from '@/features/update/update-scope.ts';
import { versionNotice } from '@/lib/connection/version-notice.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { hosted, version, versionControl } from './runtime.ts';

/**
 * 新版本已就绪 on the hosted app's pages (hosted/ShellUpdateNotice.tsx), in TopBanners under the version
 * notice. Not while the version notice is up: it is about the same reload, and its own 刷新 opens the
 * new build too; nor while the update of the Mac has something to say. Nothing on the Mac's own page.
 */
export function ShellUpdateBanner() {
  const view = useSyncExternalStore(versionControl.watch, () => versionControl.view);
  const updates = hosted.shell;
  const { strip } = useUpdateScope().view;
  if (!updates || strip || versionNotice(view, version.client, WEB_BUILD.build)) return null;
  return <ShellUpdateNotice updates={updates} />;
}
