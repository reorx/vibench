import { useRef, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { api, hosted, sync } from '@/app/runtime.ts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RECOVERY_URL, SUPPORT_ADDRESS, invalidCode, joinFailure, validRelayCode } from '@/lib/pairing/relay-join.ts';

/** Keep the code out of drafts, mutation variables, retries and browser form submissions. */
export function RelayJoin({ guide = false }: { guide?: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ReturnType<typeof joinFailure>>();
  if (hosted.connection) return <p>请在这台 Mac 的本机网页上加入中转。</p>;

  async function check() {
    setBusy(true);
    try {
      sync.storeRelayStatus(await api.relayStatus());
    } catch {
      // Keep the uncertain result. Only a manual submission can try again.
    } finally {
      setBusy(false);
    }
  }

  async function join() {
    if (busy || !field.current) return;
    const code = field.current.value.trim();
    field.current.value = '';
    if (!validRelayCode(code)) return setFailure(invalidCode);
    setBusy(true);
    setFailure(undefined);
    try {
      sync.storeRelayStatus(await api.relayJoin({ code }));
    } catch (error) {
      const problem = joinFailure(error);
      setFailure(problem);
      if (problem.check) await check();
    } finally {
      setBusy(false);
    }
  }

  if (failure?.check && !failure.retry)
    return (
      <div className="mt-3 space-y-3 text-sm leading-relaxed" role="status">
        <p>{failure.text}</p>
        <p>{busy ? '正在检查本机状态…' : `仍无法加入，请联系 ${SUPPORT_ADDRESS} 核对，不要发送准入码。`}</p>
        <Button type="button" variant="outline" disabled={busy} onClick={check}>
          检查本机状态
        </Button>
      </div>
    );

  return (
    <div className="mt-4 space-y-3 text-sm leading-relaxed">
      <p>一枚准入码只限一台 Mac 使用。这台 Mac 重装后可以用原码重新加入。请勿转发，别人拿到后可能先用掉。</p>
      <div className={guide ? 'sg-field' : ''}>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            ref={field}
            type="password"
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            aria-label="粘贴准入码"
            placeholder="粘贴准入码"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) void join();
            }}
          />
          <Button type="button" size="lg" className={guide ? 'sg-btn go' : ''} disabled={busy} onClick={join}>
            {busy ? '正在加入…' : '加入中转'}
          </Button>
        </div>
      </div>
      {failure && (
        <p role="alert" className="text-destructive">
          {failure.text}
        </p>
      )}
      {failure?.recover && (
        <a
          className="inline-flex items-center gap-1 underline underline-offset-4"
          href={RECOVERY_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          获取准入码 <ExternalLink size={14} aria-hidden />
        </a>
      )}
      <a
        className="inline-flex items-center gap-1 underline underline-offset-4"
        href="https://vibench.dev/survey"
        target="_blank"
        rel="noopener noreferrer"
      >
        没有准入码？填写调查获取 <ExternalLink size={14} aria-hidden />
      </a>
      <p className="text-muted-foreground">提交后请查收邮件，回到这里粘贴准入码。没收到可在调查页点「获取准入码」。</p>
    </div>
  );
}
