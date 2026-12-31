import type { PairingOffer } from '@vibench/http';
import { Link2, Share } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { CautionBox } from '@/components/signals.tsx';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Wordmark } from '@/components/wordmark.tsx';
import { asksForHomeScreen, type ShellDevice } from '@/lib/hosted-shell.ts';
import { type OfferBuild, type OfferProblem, offerProblemText, parseOffer } from '@/lib/pairing/offer.ts';
import { WEB_BUILD } from '@/lib/web-build.ts';
import { BuildLine } from './shell-parts.tsx';
import { ShellFeedback } from './ShellFeedback.tsx';

/**
 * The hosted page before it is paired with a Mac (kb/plans/2026-10-29-hosted-pwa-relay/index.md PRD 功能 2):
 * 连接你的 Mac, and on an iPhone's browser, add it to the home screen first. 通过链接配对 opens a field
 * for the link the Mac gave (pasted, on an iPhone often from the Mac's clipboard); it is read here
 * (lib/pairing/offer.ts) and only a well formed one goes on to pairing. There is no password field.
 * `problem`: what was wrong with the link the page was opened with. `fromNotice`: the page was opened
 * by a click on a notification of a host this device was disconnected from (its entry is gone from
 * the address already); it says so, and nothing of that host is opened.
 */
export function ConnectPage({
  device,
  onOffer,
  problem,
  fromNotice = false,
  build = WEB_BUILD,
}: {
  device: ShellDevice;
  onOffer: (offer: PairingOffer) => void;
  problem?: OfferProblem;
  fromNotice?: boolean;
  build?: OfferBuild;
}) {
  const [pasting, setPasting] = useState(problem !== undefined);
  return (
    <main className="mx-auto flex min-h-[calc(100dvh-var(--win-h))] w-full max-w-sm flex-col justify-center px-5 py-10">
      <div className="mb-10">
        <Wordmark />
      </div>
      <h1 className="text-[1.0625rem] font-bold tracking-[0.01em]">连接你的 Mac</h1>
      <p className="mt-2 text-[0.9375rem] leading-relaxed text-muted-foreground">
        Vibench 和它管理的 Claude Code、Codex 都运行在你自己的 Mac 上。用 Mac
        给出的配对链接连上它，就能在这台设备上看进展、做决定、启动任务。
      </p>
      {fromNotice && (
        <CautionBox className="mt-5">
          <p className="font-semibold">这条通知来自之前的主机</p>
          <p>这台设备已经和它断开，所以没有打开通知说的内容。配对之后，到「通知」页开启就能收到新主机的。</p>
        </CautionBox>
      )}
      {asksForHomeScreen(device) && <HomeScreenFirst />}
      {pasting ? (
        <PasteLink build={build} opened={problem} onOffer={onOffer} onCancel={() => setPasting(false)} />
      ) : (
        <div className="mt-6 space-y-2.5">
          <Button
            type="button"
            size="lg"
            className="w-full"
            aria-describedby="pairing-note"
            onClick={() => setPasting(true)}
          >
            <Link2 />
            通过链接配对
          </Button>
          <p id="pairing-note" className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            在 Mac 上打开 Vibench 的账号页，点「连接新设备」得到配对链接，复制后粘贴到这里。
          </p>
        </div>
      )}
      {!pasting && <ShellFeedback page="unpaired" />}
      <BuildLine className="mt-12 font-mono text-xs text-muted-foreground" />
    </main>
  );
}

/** The field the link is pasted into. Only the page's memory holds it: nothing is stored or sent. */
function PasteLink({
  build,
  opened,
  onOffer,
  onCancel,
}: {
  build: OfferBuild;
  opened: OfferProblem | undefined;
  onOffer: (offer: PairingOffer) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<OfferProblem | undefined>(opened);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const result = parseOffer(text, build);
    if (result.ok) onOffer(result.offer);
    else setProblem(result.problem);
  };
  return (
    <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
      {opened && problem === opened && text === '' && (
        <CautionBox>
          <p role="alert" className="font-semibold">
            打开的链接用不了：{offerProblemText(opened)}
          </p>
          <p>把 Mac 上「连接新设备」给出的配对链接完整地复制过来，粘贴到下面。</p>
        </CautionBox>
      )}
      <div className="space-y-2">
        <Label htmlFor="pairing-link">配对链接</Label>
        <Textarea
          id="pairing-link"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setProblem(undefined);
          }}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://app.vibench.dev/#offer=…"
          className="min-h-24 font-mono text-[0.8125rem] break-all"
          aria-invalid={problem !== undefined && text !== '' ? true : undefined}
          aria-describedby="pairing-link-note"
        />
        <p id="pairing-link-note" className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          {problem !== undefined && text !== ''
            ? offerProblemText(problem)
            : '链接 15 分钟内有效，只能用一次。它只在这个页面里读，不会存下来。'}
        </p>
      </div>
      <div className="grid grid-cols-[1fr_1.4fr] gap-2">
        <Button type="button" variant="secondary" size="lg" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="lg" disabled={text.trim() === ''}>
          连接
        </Button>
      </div>
      <ShellFeedback page={problem ? 'link' : 'unpaired'} />
    </form>
  );
}

/** On an iPhone or iPad's browser: the home screen app keeps its own storage, and only it gets notifications. */
function HomeScreenFirst() {
  return (
    <section
      aria-label="先添加到主屏幕"
      className="mt-6 rounded-lg border border-panel-edge bg-card p-4 text-sm leading-relaxed"
    >
      <p className="flex items-center gap-2 font-bold">
        <Share className="size-4 shrink-0" aria-hidden="true" />
        先添加到主屏幕
      </p>
      <p className="mt-1.5">点分享按钮，选「添加到主屏幕」，再从主屏幕打开 Vibench，在那里配对。</p>
      <p className="mt-1.5 text-[0.8125rem] text-muted-foreground">
        iPhone 上浏览器和主屏幕 App 的存储是分开的，在这里配对的不会带到 App 里；只有主屏幕 App 能收到通知。
      </p>
    </section>
  );
}
