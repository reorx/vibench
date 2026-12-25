import { ChevronDown, CornerDownLeft, Flag, Paperclip, Pencil, Play, X } from 'lucide-react';
import { type MouseEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useDeckIssue, useDeletedProject } from '@/app/queries.ts';
import { DEAD_LINK_ATTRIBUTE } from '@/components/DeadLink.tsx';
import { DescriptionProse } from '@/features/attachments/IssueAttachments.tsx';
import { FileChip } from '@/features/files/FileChip.tsx';
import { FileDialog, opensInViewer } from '@/features/files/FileViewer.tsx';
import { DeletedProjectNotice } from '@/features/projects/DeletedProjectNotice.tsx';
import type { DeckCoordinatorRef, DeckIssueDetail, DeckIssueResponse, FileRef } from '@/lib/api/types.ts';
import { attachmentRef } from '@/lib/attachments.ts';
import { beginEdit } from '@/lib/deck-issue-edit.ts';
import {
  type CommentTarget,
  closure,
  closurePage,
  coordinatorStatus,
  drawerEscape,
  executionNote,
  hasExecution,
  issueTag,
  planLabel,
  stateName,
} from '@/lib/deck-issues.ts';
import { formatFull } from '@/lib/format.ts';
import { deckCoordinatorLink } from './coordinator-link.ts';
import { IssueWriteNotice, MoreIssues, useIssueAction } from './IssueAction.tsx';
import { IssueDependencies } from './IssueDependencies.tsx';
import { IssueEditor, type EditField, useIssueEdit } from './IssueEditor.tsx';
import { CommentBox, IssueAuthor, IssueHistory } from './IssueHistory.tsx';
import { ReadNotice } from './ReadNotice.tsx';
import type { IssueDrawerProps, ScopeProps, VisitIssue } from './sections.ts';
import './issue-drawer.css';

export function useIssueHistory(id: string | null, comment?: CommentTarget) {
  const query = useDeckIssue(id);
  const { fetchNextPage } = query;
  const before = closurePage(query, comment);
  useEffect(() => {
    if (before !== null) void fetchNextPage({ cancelRefetch: false });
  }, [before, fetchNextPage]);
  return query;
}

export function IssueDrawer({ id, scope, onTag, onOpen, onClose }: IssueDrawerProps) {
  const query = useIssueHistory(id);
  const { data } = query;
  const deleted = useDeletedProject(data?.issue.projectId) !== undefined;
  const visit: VisitIssue = (issue) => onOpen(issue.id);
  const sheet = useRef<HTMLElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.dataset.issueRow === id) opener.current = active;
    sheet.current?.focus({ preventScroll: true });
  }, [id]);

  // A disabled or removed action button can leave focus on the document body.
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (!drawerEscape(e) || sheet.current?.closest('[inert]')) return;
      if (e.target !== document.body && !sheet.current?.contains(e.target as Node) && e.target !== opener.current)
        return;
      e.preventDefault();
      close();
    }
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  });

  function close() {
    const root = sheet.current?.closest('.dk');
    const previous = opener.current;
    onClose();
    // W2 may be moving the left panel out of inert in the same commit.
    requestAnimationFrame(() => {
      if (!root?.isConnected || root.querySelector('.dk-issue-sheet')) return;
      const row = previous?.isConnected
        ? previous
        : root.querySelector<HTMLElement>('[data-issue-row="' + CSS.escape(id) + '"]');
      const target = row ?? root.querySelector<HTMLElement>('.dk-issues');
      const rail = root.querySelector<HTMLElement>('.dk-left .dk-rail');
      (target?.closest('[inert]') ? rail : target)?.focus({ preventScroll: true });
    });
  }

  return (
    <div className="dk-issue-overlay">
      <button tabIndex={-1} aria-label="返回中栏" className="dk-issue-veil" onClick={close} />
      <section ref={sheet} className="dk-issue-sheet" role="dialog" aria-label="Issue 详情" tabIndex={-1}>
        <header className="dk-head">
          <strong>Issue</strong>
          {data && (
            <span className="dk-issue-meta">
              /　{data.issue.projectName} #{data.issue.number} · {issueStatus(data.issue)}
              {data.issue.planned && ' · 准备做'}
            </span>
          )}
          <button aria-label="关闭抽屉" title="关闭抽屉，保留未保存的输入" onClick={close}>
            <X size={18} />
          </button>
        </header>
        <DeletedProjectNotice projectId={data?.issue.projectId} />
        <div className="dk-scroll" key={id}>
          <div className="dk-issue-body">
            <ReadNotice query={query} name={query.isFetchNextPageError ? '更早的 Issue 动态' : 'Issue 详情'} />
            {data && (
              <>
                <IssueContent data={data} scope={scope} onTag={onTag} onVisit={visit} />
                <h3 className="dk-h">动态</h3>
                <MoreIssues query={query} earlier />
                <IssueHistory activities={data.activities} scope={scope} onVisit={visit} />
                {!deleted && <CommentBox id={id} />}
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}

function issueStatus(issue: DeckIssueDetail) {
  const tag = issueTag(issue);
  return tag ? (tag.openCoordinators.length ? '在做' : '没开工') : stateName(issue.state);
}

interface DialogActions {
  mention?: () => void;
  view: (issueId: string, files: FileRef[], index: number) => void;
  menu: RefObject<(() => void) | null>;
}
type ContentProps = ScopeProps & { data: DeckIssueResponse; onVisit: VisitIssue } & (
    | { onTag: IssueDrawerProps['onTag']; dialog?: never }
    | { dialog: DialogActions; onTag?: never }
  );
export function IssueContent({ data, scope, onTag, onVisit, dialog }: ContentProps) {
  const { issue, activities } = data;
  // Of a deleted Project: read only.
  const deleted = useDeletedProject(issue.projectId) !== undefined;
  const { edit, slot } = useIssueEdit(issue.id);
  const [first, setFirst] = useState<EditField | null>(null);
  const action = useIssueAction(issue);
  const files = useIssueFiles(issue, dialog?.view);
  const tag = issueTag(issue);
  const active = tag?.openCoordinators ?? [];
  const closed = closure(issue, activities);
  function start(field: EditField) {
    setFirst(field);
    slot.set(beginEdit(issue));
  }
  return (
    <>
      <div className="dk-issue-words">
        {deleted ? (
          <>
            <h2 className="dk-issue-title">{issue.title}</h2>
            {issue.description.trim() && (
              <div className="dk-issue-description" data-read-only>
                <DescriptionProse
                  issueId={issue.id}
                  text={issue.description}
                  attachments={issue.attachments}
                  onOpen={files.open}
                />
              </div>
            )}
            {issue.attachments.length > 0 && (
              <div className="dk-issue-files">
                <IssueFiles issue={issue} onOpen={files.open} />
              </div>
            )}
            {files.viewer}
          </>
        ) : edit ? (
          <IssueEditor issue={issue} draft={edit} slot={slot} first={first} busy={action.busy} />
        ) : (
          <>
            <button className="dk-issue-title" aria-label="编辑标题" onClick={() => start('title')}>
              {issue.title}
            </button>
            <Description issue={issue} onOpen={files.open} onEdit={() => start('description')} />
            {issue.attachments.length > 0 && (
              <div className="dk-issue-files">
                <IssueFiles issue={issue} onOpen={files.open} />
              </div>
            )}
            {files.viewer}
            <div className="dk-issue-buttons dk-issue-toolbar">
              <button onClick={() => start('attachments')}>
                <Paperclip size={15} />
                添加附件
              </button>
              <button onClick={() => start('title')}>
                <Pencil size={14} />
                编辑
              </button>
            </div>
          </>
        )}
        {!deleted && <IssueDependencies issue={issue} slot={slot} busy={action.busy} onVisit={onVisit} />}
      </div>
      <aside className="dk-issue-side" aria-label="操作和信息">
        <div className="dk-issue-buttons" hidden={deleted}>
          {dialog?.mention && (
            <button
              className="dk-issue-primary"
              title="关掉弹窗，把编号写进给 Coordinator 的输入框"
              onClick={dialog.mention}
            >
              <CornerDownLeft size={14} />
              在输入框里提到 #{issue.number}
            </button>
          )}
          {tag ? (
            <>
              {onTag && (
                <button onClick={() => onTag(tag)}>
                  <Play size={14} />
                  开工
                </button>
              )}
              <button disabled={action.busy} onClick={() => action.change('planned')}>
                <Flag size={14} fill={issue.planned ? 'currentColor' : 'none'} />
                {planLabel(issue.planned)}
              </button>
              <CloseChoices issue={issue} action={action} dialog={dialog} />
            </>
          ) : (
            <button disabled={action.busy} onClick={() => action.change('open')}>
              重新打开
            </button>
          )}
        </div>
        <IssueWriteNotice action={action} />
        {!tag && (
          <p className="dk-issue-note">
            {closed && (
              <>
                <IssueAuthor by={closed.by} scope={scope} /> 将 Issue 标为「{stateName(issue.state)}」
              </>
            )}
            {!closed && <>Issue 已标为「{stateName(issue.state)}」</>}
            {issue.endedAt && ' · ' + formatFull(issue.endedAt)}。{executionNote(issue.execution, false)}
          </p>
        )}
        {!dialog && active.length > 0 && <Working coordinators={active} scope={scope} />}
        <dl className="dk-issue-info">
          <dt>来源</dt>
          <dd>
            {issue.creator?.type === 'user' ? '你记的' : <IssueAuthor by={issue.creator} scope={scope} />}
            {dialog && <time>{formatFull(issue.createdAt)}</time>}
          </dd>
          {dialog && active.length > 0 && (
            <>
              <dt>在做</dt>
              <dd>
                <Working coordinators={active} scope={scope} />
              </dd>
            </>
          )}
          {hasExecution(issue.execution) && (
            <>
              <dt>执行</dt>
              <dd>会话和排队在 Signal Box 里看</dd>
            </>
          )}
        </dl>
      </aside>
    </>
  );
}

/**
 * The description as it reads; a click on it edits what was written. The button lies under the words, not
 * around them: a link in them is followed, an attachment opens, and they can be selected (the next click only
 * lets go of them).
 */
function Description({ issue, onOpen, onEdit }: { issue: DeckIssueDetail; onOpen: OpenFile; onEdit: () => void }) {
  if (!issue.description.trim())
    return (
      <button className="dk-issue-description" aria-label="编辑描述" onClick={onEdit}>
        <span className="dk-issue-none">没有描述，点这里写</span>
      </button>
    );
  function click(e: MouseEvent<HTMLElement>) {
    const hit = e.target as Element;
    // What a dead link says is drawn outside of this, and its clicks still arrive here.
    if (!e.currentTarget.contains(hit) || hit.closest(`a, [data-attachment], [${DEAD_LINK_ATTRIBUTE}]`)) return;
    // A press of the key has no `detail`; a drag over the words ends in a click too.
    const selection = getSelection();
    if (e.detail > 0 && selection && !selection.isCollapsed && e.currentTarget.contains(selection.anchorNode)) return;
    onEdit();
  }
  return (
    <div className="dk-issue-description" onClick={click}>
      <button className="dk-issue-rewrite" aria-label="编辑描述" />
      <DescriptionProse
        issueId={issue.id}
        text={issue.description}
        attachments={issue.attachments}
        onOpen={onOpen}
      />
    </div>
  );
}

function Working({ coordinators, scope }: ScopeProps & { coordinators: DeckCoordinatorRef[] }) {
  return (
    <div className="dk-issue-working">
      在做（开工时记下的，不保证它此刻还在碰这个 Issue）
      {coordinators.map((c) => {
        const { icon, text } = coordinatorStatus(c);
        return (
          <Link key={c.id} {...deckCoordinatorLink(c.id, scope)}>
            <span aria-hidden className={'si si-' + icon} />
            <span>{c.title ?? '新的 Coordinator'}</span>
            <span data-status={icon}>{text}</span>
          </Link>
        );
      })}
    </div>
  );
}

function CloseChoices({
  issue,
  action,
  dialog,
}: {
  dialog?: DialogActions;
  issue: DeckIssueDetail;
  action: ReturnType<typeof useIssueAction>;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  // Radix handles Escape in capture phase before the menu gets a keydown.
  const menu = dialog?.menu;
  useLayoutEffect(() => {
    if (!open || !menu) return;
    menu.current = () => {
      setOpen(false);
      toggle.current?.focus();
    };
    return () => {
      menu.current = null;
    };
  }, [open, menu]);

  function select(state: 'done' | 'dropped') {
    setOpen(false);
    toggle.current?.focus();
    action.change(state);
  }
  return (
    <div
      ref={root}
      className="dk-issue-close"
      onKeyDown={(e) => {
        if (open && drawerEscape(e.nativeEvent)) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          toggle.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={toggle}
        disabled={action.busy}
        aria-expanded={open}
        onClick={(e) => {
          e.currentTarget.focus({ preventScroll: true });
          setOpen(!open);
        }}
      >
        关掉 Issue
        <ChevronDown size={13} />
      </button>
      {open && (
        <div role="group" aria-label="关掉 Issue" className="dk-issue-choices">
          <p>{executionNote(issue.execution, true)}</p>
          <button disabled={action.busy} aria-label="做完了" onClick={() => select('done')}>
            做完了<small>标成 done</small>
          </button>
          <button disabled={action.busy} aria-label="不做了" onClick={() => select('dropped')}>
            不做了<small>标成 dropped，误建的也这样关</small>
          </button>
        </div>
      )}
    </div>
  );
}

type OpenFile = (file: FileRef) => void;

/** Opens an attachment among the others: in the viewer of the page (`view`), or in one here (`viewer`). */
function useIssueFiles(issue: DeckIssueDetail, view?: DialogActions['view']) {
  const [opened, setOpened] = useState<string>();
  const viewable = issue.attachments.map(attachmentRef).filter(opensInViewer);
  const at = (id: string | undefined) => viewable.findIndex((file) => file.id === id);
  const index = at(opened);
  const open: OpenFile = ({ id }) => (view ? view(issue.id, viewable, at(id)) : setOpened(id));
  const viewer = index >= 0 && (
    <FileDialog
      issueId={issue.id}
      files={viewable}
      index={index}
      onIndex={(i) => setOpened(viewable[i]?.id)}
      onClose={() => setOpened(undefined)}
    />
  );
  return { open, viewer };
}

function IssueFiles({ issue, onOpen }: { issue: DeckIssueDetail; onOpen: OpenFile }) {
  return issue.attachments.map(attachmentRef).map((file) => (
    <FileChip
      key={file.id}
      issueId={issue.id}
      file={file}
      className="dk-issue-file"
      label={'查看附件 ' + file.name}
      onOpen={onOpen}
    >
      <Paperclip size={14} />
      <span>{file.name}</span>
    </FileChip>
  ));
}
