import { RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Wordmark } from '@/components/wordmark.tsx';
import { BuildLine } from './shell-parts.tsx';
import { ShellFeedback } from './ShellFeedback.tsx';

/**
 * The hosted page could not read this device's IndexedDB (private browsing, storage full or
 * refused): the pairing and the login live only there, so nothing can connect. Said apart from
 * not being paired, which it may not be. `unfinished`: 断开这台主机 could still not clear the pairing
 * (lib/tunnel/disconnect.ts), which the page then does not use.
 */
export function StorageFault({ unfinished = false }: { unfinished?: boolean }) {
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-10">
        <Wordmark />
      </div>
      {unfinished ? (
        <>
          <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">断开没有完成</h1>
          <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">
            上次断开主机时，浏览器没让清掉这台设备上的配对资料，这次还是清不掉（例如存储出了问题）。在清掉之前，这个网页不会用它连接。
          </p>
        </>
      ) : (
        <>
          <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">读不到这台设备上的配对资料</h1>
          <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">
            浏览器没有让这个网页使用本地存储（例如无痕浏览，或存储空间已满）。配对资料和登录只存在这台设备上，读不到就连不上
            Mac。
          </p>
        </>
      )}
      <Button type="button" size="lg" className="mt-6 w-full" onClick={() => window.location.reload()}>
        <RefreshCw />
        {unfinished ? '刷新页面再试一次' : '刷新页面'}
      </Button>
      <ShellFeedback page={unfinished ? 'disconnect_failed' : 'storage_failed'} />
      <BuildLine className="mt-12 font-mono text-xs text-muted-foreground" />
    </main>
  );
}
