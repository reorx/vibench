import { useNow } from '@/features/workbench/use-now.ts';
import type { SessionRetry } from '@/lib/api/types.ts';
import { formatSpan } from '@/lib/format.ts';
import { retryWords } from '@/lib/retrying.ts';

/**
 * 「连不上 ChatGPT，正在重连 · 3 分钟」, in place of 「处理中」, 「工作中」 or the step a Worker is on. It keeps its own
 * time: a `now` handed down would draw the Thread's block anew every 30 seconds (apps/web/AGENTS.md). Where the
 * line stands in a status that is read aloud, the minutes going by are not.
 */
export function RetryLine({ retry, agent }: { retry: SessionRetry; agent: string | undefined }) {
  const now = useNow();
  return (
    <span>
      <span className="amber">{retryWords(retry, agent).long}</span>
      <span aria-live="off"> · {formatSpan(now - Date.parse(retry.since))}</span>
    </span>
  );
}
