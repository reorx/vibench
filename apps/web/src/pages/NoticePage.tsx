import { BellOff } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { paths } from '@/app/paths.ts';
import { hosted } from '@/app/runtime.ts';
import { useHomePath } from '@/components/app-header.tsx';
import { Page, TopBar } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { noticeRoute } from '@/lib/notice-intent.ts';

/**
 * Where a click on a notification lands (/notification?host=…&version=…&issue=…;
 * kb/plans/2026-10-29-hosted-pwa-relay/hosted-push.md「SW、点击与多标签」). It is inside the app's layout, so the
 * hosted page's tunnel, the versions and the login have let it in by the time it decides: the
 * entry is only an intent, checked here against the host the page is paired with now. A notice of
 * this host and version goes on to its page; one of another host says so and opens nothing of the
 * host of now (an Issue there may have the same ID); anything else goes to the home page.
 */
export function NoticePage() {
  const { search } = useLocation();
  const home = useHomePath();
  const connection = hosted.connection;
  const hostName = useSyncExternalStore(connection?.watch ?? noWatch, () => connection?.state.hostName ?? null);
  const route = noticeRoute(search, connection ? connection.hostId : 'local');
  if (route.kind === 'go') return <Navigate to={route.to} replace />;
  return (
    <>
      <TopBar crumbs={[{ label: '通知' }]} />
      <Page>
        <div className="space-y-3">
          <h1 className="flex items-center gap-2 text-[1.0625rem] font-bold tracking-[0.01em]">
            <BellOff aria-hidden className="size-4 text-muted-foreground" />
            这条通知来自之前的主机
          </h1>
          <p className="text-[0.9375rem] leading-relaxed text-muted-foreground">
            {connection
              ? `这台设备现在连接的是${hostName ? `「${hostName}」` : '另一台主机'}。通知是之前连接的主机发的，它说的内容不在这里，所以没有打开。`
              : '这条通知不是在这个网址开启的，它说的内容没有在这里打开。'}
          </p>
          <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            要收现在这台主机的通知，到「通知」页开启。
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button asChild>
              <Link to={home}>回到首页</Link>
            </Button>
            <Button asChild variant="secondary">
              <Link to={paths.notifications()}>去「通知」页</Link>
            </Button>
          </div>
        </div>
      </Page>
    </>
  );
}

function noWatch(): () => void {
  return () => undefined;
}
