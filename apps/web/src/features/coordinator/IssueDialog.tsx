import { ArrowLeft } from 'lucide-react';
import { type RefObject, useCallback, useRef, useState } from 'react';
import { useDeletedProject, useIssueRefs } from '@/app/queries.ts';
import { IssueContent, useIssueHistory } from '@/features/deck/IssueDrawer.tsx';
import { MoreIssues } from '@/features/deck/IssueAction.tsx';
import { CommentBox, IssueHistory } from '@/features/deck/IssueHistory.tsx';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { DeletedProjectNotice } from '@/features/projects/DeletedProjectNotice.tsx';
import type { VisitIssue } from '@/features/deck/sections.ts';
import type { FileRef } from '@/lib/api/types.ts';
import { findIssueComment, stateName } from '@/lib/deck-issues.ts';
import { DetailDialog } from './DetailDialog.tsx';
import type { IssueNavigation } from './use-mobile-work.ts';
import './issue-dialog.css';

interface IssueDialogProps {
  routerInput: RefObject<HTMLTextAreaElement | null>;
  n: number;
  projectId: string;
  navigation: IssueNavigation;
  opener: HTMLElement | null;
  comment?: { worker: string | null; text: string };
  view: (issueId: string, files: FileRef[], index: number) => void;
  mention?: (n: number) => void;
}

export function IssueDialog({
  routerInput,
  n,
  projectId,
  navigation,
  opener,
  comment,
  view,
  mention,
}: IssueDialogProps) {
  const [path, setPath] = useState<number[]>([]);
  const previous = path.at(-1);
  const [scrolled, setScrolled] = useState(false);
  const menu = useRef<(() => void) | null>(null);
  const toComposer = useRef(false);
  const deleted = useDeletedProject(projectId) !== undefined;
  const list = useIssueRefs(projectId);
  const id = list.data?.find((row) => row.number === n)?.id;
  const wanted = comment && { ...comment, coordinatorId: navigation.coordinatorId };
  const query = useIssueHistory(id ?? null, wanted);
  const data = query.data;
  const issue = data?.issue;
  const target = data && wanted && findIssueComment(data.activities, wanted);

  const visit: VisitIssue = ({ number }) => {
    setPath([...path, n]);
    navigation.show(number);
  };

  // The portal can mount after its parent. Position on attachment, including a later page with the comment.
  const scroll = useCallback(
    (box: HTMLDivElement | null) => {
      if (!box) return;
      const hit = target && box.querySelector<HTMLElement>('[data-target]');
      if (hit) hit.scrollIntoView({ block: 'center' });
      else box.scrollTop = 0;
      setScrolled(box.scrollTop > 56);
    },
    [n, target],
  );

  function focus() {
    if (!toComposer.current) return opener?.focus({ preventScroll: true });
    const input = routerInput.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  return (
    <DetailDialog
      issue
      title={'Issue #' + n}
      opener={opener}
      close={navigation.close}
      restoreFocus={focus}
      onEscape={(event) => {
        if (!menu.current) return;
        event.preventDefault();
        menu.current();
      }}
      back={
        previous && (
          <button
            type="button"
            className="issue-back"
            aria-label={'返回 #' + previous}
            onClick={() => {
              setPath(path.slice(0, -1));
              navigation.show(previous);
            }}
          >
            <ArrowLeft size={15} />#{previous}
          </button>
        )
      }
      status={
        issue && (
          <>
            <span className="issue-state" data-state={issue.state}>
              {stateName(issue.state)}
            </span>
            {issue.planned && issue.state === 'open' && <span className="issue-planned">准备做</span>}
            <span className="issue-crumb">{scrolled && issue.title}</span>
          </>
        )
      }
    >
      <DeletedProjectNotice projectId={projectId} />
      <div
        ref={scroll}
        className="dk issue-scroll"
        key={n}
        onScroll={(event) => {
          const title = event.currentTarget.querySelector('.dk-issue-title');
          setScrolled(
            !!title && title.getBoundingClientRect().bottom <= event.currentTarget.getBoundingClientRect().top,
          );
        }}
      >
        {!id ? (
          list.data ? (
            <p role="status">找不到 Issue #{n}</p>
          ) : (
            <ReadNotice query={list} name="项目的 Issue" />
          )
        ) : null}
        {id && !data && <ReadNotice query={query} name="Issue 详情" />}
        {data && (
          <div className="issue-grid">
            <IssueContent
              data={data}
              scope={projectId}
              onVisit={visit}
              dialog={{
                menu,
                view,
                mention:
                  mention &&
                  (() => {
                    toComposer.current = true;
                    mention(n);
                    navigation.closeToWork();
                  }),
              }}
            />
            <div className="issue-events">
              <h3>动态</h3>
              <ReadNotice query={query} name={query.isFetchNextPageError ? '更早的 Issue 动态' : 'Issue 详情'} />
              <MoreIssues query={query} earlier />
              <IssueHistory
                activities={data.activities}
                scope={projectId}
                target={target}
                coordinatorId={navigation.coordinatorId}
                onVisit={visit}
                onWorker={navigation.visit}
              />
            </div>
          </div>
        )}
      </div>
      {issue && !deleted && (
        <footer className="dk issue-foot">
          <div>
            <CommentBox key={issue.id} id={issue.id} />
          </div>
        </footer>
      )}
    </DetailDialog>
  );
}
