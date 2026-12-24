import { useMutation } from '@tanstack/react-query';
import { CornerDownLeft, Pencil } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { api, sync } from '@/app/runtime.ts';
import { useUnsavedEdit } from '@/app/use-unsaved-edit.ts';
import { ApiFault, Plate } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SessionVerification } from '@/features/submissions/SessionVerification.tsx';
import { SessionReview } from '@/features/submissions/SessionReview.tsx';
import { SessionConfiguration } from '@/features/session/SessionConfiguration.tsx';
import type { Issue, Session } from '@/lib/api/types.ts';
import { useSessionRemoval } from './use-session-removal.tsx';
import { formatFull, formatWhen } from '@/lib/format.ts';
import { checkSessionTitle } from '@/lib/forms.ts';
import { useNow } from './use-now.ts';
import { SessionSummary, useReportAgain } from './SessionSummary.tsx';
import { titleClearedHint } from '@/lib/session-card.ts';
import { useSessionTitle } from './use-session-title.ts';

/**
 * The top of the session pane, for the one session it shows: which it is (`#2 execution`, the name
 * as given, in mono), whether it is the issue's main session (当前) or an older one (较早的会话,
 * with 回到主会话), what it does (its title, changed in place), the summary it wrote (M2), a Code
 * Review session's report and a verification session's verdict with their files (M3, follow-up plan),
 * when it began, its agent, model and
 * effort, where it runs, and what the server appended to the agent's instructions. It stays while the register below scrolls; notes and the summary opened in it
 * scroll within it.
 */
export function SessionHeader({
  issue,
  onDeleted,
  session,
  number,
  main,
  onMain,
  collapse,
  summary = true,
}: {
  issue: Issue;
  onDeleted: () => void;
  session: Session;
  /** Its place among the issue's sessions, from 1. */
  number: number;
  /** It is the issue's main session, the newest. */
  main: boolean;
  /** Shows the main session instead. */
  onMain: () => void;
  /** The pane's own fold, at the right of the first line. */
  collapse?: ReactNode;
  /**
   * Shows the summary the session wrote; a phone's session page does not, and has 重新回报 in the
   * report instead (kb/docs/web/workbench.md).
   */
  summary?: boolean;
}) {
  const now = useNow();
  const removal = useSessionRemoval(issue, session, number, onDeleted, !summary);
  const again = useReportAgain(session, true);
  return (
    <header
      aria-label="会话概况"
      data-shown-as={main ? 'main' : 'older'}
      className="max-h-[45%] shrink-0 overflow-y-auto border-b border-panel-edge pt-1.5 pr-1.5 pl-4"
    >
      <div className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="flex min-w-0 items-baseline gap-1.5 font-mono text-sm">
          <span className="tabular opacity-80">#{number}</span>{' '}
          <span className="font-bold break-all">{session.name}</span>
        </h2>
        <Plate tone={main ? 'ink' : 'faint'}>{main ? '当前' : '较早的会话'}</Plate>
        {!main && (
          <Button size="sm" variant="secondary" onClick={onMain}>
            <CornerDownLeft />
            回到主会话
          </Button>
        )}
        <span className="flex-1" />
        {!summary && again.button}
        {removal.trigger}
        {collapse}
      </div>
      <div className="pr-2.5">
        {removal.feedback}
        <SessionTitle key={session.id} session={session} />
        {!summary && again.fault}
        {/* Its own key: the title beside it is keyed by the session's id already. */}
        {summary && <SessionSummary key={`summary:${session.id}`} session={session} />}
        <SessionReview key={`review:${session.id}`} session={session} />
        <SessionVerification key={`verification:${session.id}`} issue={issue} session={session} />
        <SessionConfiguration
          session={session}
          lead={
            <>
              <span className="text-muted-foreground">开始于 </span>
              <time
                dateTime={session.createdAt}
                title={formatFull(session.createdAt)}
                className="font-mono text-xs tabular"
              >
                {formatWhen(session.createdAt, new Date(now))}
              </time>
              <span className="text-muted-foreground"> · </span>
            </>
          }
        />
      </div>
    </header>
  );
}

/**
 * What the session does, as the session card says it: its title, else its Goal, else the first line
 * of its first message that is not blank (sessionTitle). Pressed, it becomes a field holding the title
 * (empty when there is none): Enter saves it as written, Escape lets it go. Cleared, the session has no
 * title again and goes by its Goal or first message, as the hint under the field says. The session
 * list and its card follow, the server pushing the session to every page.
 */
function SessionTitle({ session }: { session: Session }) {
  const { title, known } = useSessionTitle(session);
  const described = useId();
  // What is being written; undefined while the title is only shown.
  const [draft, setDraft] = useState<string>();
  useUnsavedEdit('edit', draft !== undefined && draft !== (session.title ?? ''));
  const save = useMutation({
    mutationFn: (text: string) => api.updateSessionTitle(session.id, text),
    onSuccess: (updated) => {
      sync.storeSession(updated);
      setDraft(undefined);
    },
  });

  if (draft === undefined) {
    return (
      <button
        type="button"
        aria-label="修改 title"
        aria-describedby={described}
        onClick={() => {
          save.reset();
          setDraft(session.title ?? '');
        }}
        className="-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-sm px-1.5 py-1 text-left transition-colors duration-150 outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring"
      >
        {title !== undefined ? (
          <span id={described} data-title className="min-w-0 flex-1 truncate text-[0.9375rem] leading-snug font-bold">
            {title}
          </span>
        ) : known ? (
          <span
            id={described}
            data-title
            className="min-w-0 flex-1 text-[0.9375rem] leading-snug text-muted-foreground"
          >
            没有标题
          </span>
        ) : (
          <span aria-label="读取中" className="h-5 w-2/3 animate-pulse rounded-sm bg-muted" />
        )}
        <Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    );
  }

  const check = checkSessionTitle(draft);
  const submit = () => {
    if (!check.ok || save.isPending) return;
    // Nothing changed: nothing to send.
    if (draft === (session.title ?? '')) setDraft(undefined);
    else save.mutate(draft);
  };
  return (
    <form
      aria-label="修改 title"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="space-y-1.5 py-1"
    >
      <div className="flex items-center gap-2">
        <Input
          autoFocus
          aria-label="会话的 title"
          placeholder="一句话说明这条会话做什么"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            setDraft(undefined);
          }}
          disabled={save.isPending}
          aria-invalid={!check.ok || undefined}
          className="min-w-0 flex-1"
        />
        <Button type="submit" disabled={!check.ok || save.isPending}>
          {save.isPending ? '保存中…' : '保存'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setDraft(undefined)} disabled={save.isPending}>
          取消
        </Button>
      </div>
      <p className="px-1 text-[0.8125rem] leading-relaxed text-muted-foreground">
        {check.hint ?? titleClearedHint(session)}
      </p>
      {save.isError && <ApiFault error={save.error} title="title 没有改成" />}
    </form>
  );
}
