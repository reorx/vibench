import { Check, Copy, Share } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Wordmark } from '@/components/wordmark.tsx';
import { BuildLine } from './shell-parts.tsx';

// What the hosted page shows when it was opened with a pairing link (kb/plans/2026-10-29-hosted-pwa-relay/index.md
// PRD 功能 2「其他情况」). By then the link has already left the address bar; only this page's memory
// holds it, for copying.

/**
 * Opened in an iPhone's Safari: the home screen app keeps its own storage and only it gets
 * notifications, so the link is better pasted there. 拷贝配对链接 copies it; the link is not used yet.
 * The user may still pair here.
 */
export function SafariFirst({
  link,
  onPairHere,
  copy = (text) => navigator.clipboard.writeText(text),
}: {
  link: string;
  onPairHere: () => void;
  copy?: (text: string) => Promise<void>;
}) {
  const [copied, setCopied] = useState<'yes' | 'failed'>();
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-10">
        <Wordmark />
      </div>
      <h1 className="flex items-center gap-2 text-[1.0625rem] font-bold tracking-[0.01em]">
        <Share className="size-4.5 shrink-0" aria-hidden="true" />
        先添加到主屏幕，在 App 里配对
      </h1>
      <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">
        iPhone 上 Safari 和主屏幕 App 的存储是分开的：在 Safari 里配对的不会带到 App 里，而且只有主屏幕 App 能收到通知。
      </p>
      <ol className="mt-5 list-decimal space-y-1.5 pl-5 text-[0.9375rem] leading-relaxed">
        <li>拷贝这条配对链接。</li>
        <li>点分享按钮，选「添加到主屏幕」。</li>
        <li>从主屏幕打开 Vibench，点「通过链接配对」，粘贴。</li>
      </ol>
      <p className="mt-3 text-[0.8125rem] leading-relaxed text-muted-foreground">
        这条链接还没有用掉，在 Mac 上生成后 15 分钟内有效。请当作密码对待，只在自己的设备之间传递。
      </p>
      <Button
        type="button"
        size="lg"
        className="mt-6 w-full"
        onClick={() =>
          copy(link).then(
            () => setCopied('yes'),
            () => setCopied('failed'),
          )
        }
      >
        {copied === 'yes' ? <Check /> : <Copy />}
        {copied === 'yes' ? '已拷贝' : '拷贝配对链接'}
      </Button>
      {copied === 'failed' && (
        <p role="alert" className="mt-2 text-[0.8125rem] leading-relaxed text-danger-ink">
          没能拷贝。回到 Mac 上重新拷贝这条链接，或者仍在 Safari 里配对。
        </p>
      )}
      <Button type="button" variant="secondary" size="lg" className="mt-2.5 w-full" onClick={onPairHere}>
        仍在 Safari 里配对
      </Button>
      <BuildLine className="mt-12 font-mono text-xs text-muted-foreground" />
    </main>
  );
}

/** Opened with a link while this device is paired: a link never replaces a pairing. */
export function PairedAlready({ hostName, onContinue }: { hostName: string | null; onContinue: () => void }) {
  const host = hostName ?? '一台 Mac';
  const spaced = /^[A-Za-z0-9]/.test(host) ? ` ${host}` : host;
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-10">
        <Wordmark />
      </div>
      <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">这台设备已经配对了{spaced}</h1>
      <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">
        一个网页同一时间只连一台
        Mac，打开的配对链接不会替换它，也没有用掉。要换成链接里的那台，先在菜单里点「断开这台主机」，再打开新的配对链接。
      </p>
      <Button type="button" size="lg" className="mt-6 w-full" onClick={onContinue}>
        继续使用{hostName ? spaced : '当前的主机'}
      </Button>
      <BuildLine className="mt-12 font-mono text-xs text-muted-foreground" />
    </main>
  );
}
