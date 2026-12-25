import { ChevronDown, List, Paperclip, SlidersHorizontal, X } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { useNavigate } from 'react-router';
import { useDeckDraft, useDeckIssue, useStartPreference } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import { attachmentDraft } from '@/features/attachments/use-attachment-draft.ts';
import { useComposerFiles } from '@/features/coordinator/composer-files.tsx';
import type { DeckProjectRow } from '@/lib/api/types.ts';
import { MESSAGE_PLACE } from '@/lib/attachments.ts';
import {
  chooseProject,
  composerKey,
  composerProject,
  composerUploads,
  expiredFile,
  handOver,
  inProgress,
  openIn,
  restoreComposer,
  startDraft,
  submitComposer,
  tagIssue,
  TAGGED_NOTE,
  type StartDraft,
} from '@/lib/deck-composer.ts';
import { changedItems, optionsLabel } from '@/lib/start-preference.ts';
import { deckCoordinatorLink } from './coordinator-link.ts';
import { ReadNotice } from './ReadNotice.tsx';
import type { StartComposerProps } from './sections.ts';
import { StartOptions, useStartDirectory } from './StartOptions.tsx';
import './start-composer.css';

function ProjectTarget({
  projects,
  projectId,
  onChoose,
}: {
  projects?: DeckProjectRow[];
  projectId: string | null;
  onChoose: (id: string) => void;
}) {
  const project = projects?.find((p) => p.id === projectId);
  return (
    <Drop.Root>
      <Drop.Trigger type="button" disabled={!projects?.length} className="dk-target" title={project?.name}>
        <List size={15} aria-hidden />
        <span>{project?.name ?? (projectId && projects ? '重新选 Project' : '选 Project')}</span>
        <ChevronDown size={12} aria-hidden />
      </Drop.Trigger>
      <Drop.Content align="start" sideOffset={6} collisionPadding={10} className="dk-target-menu">
        <Drop.Label>开在哪个 Project 里</Drop.Label>
        {projects?.map((p) => (
          <Drop.Item key={p.id} textValue={p.name} data-selected={p.id === projectId} onSelect={() => onChoose(p.id)}>
            <span>{p.name}</span>
            <small>
              {p.deviceName} · {p.path}
            </small>
          </Drop.Item>
        ))}
      </Drop.Content>
    </Drop.Root>
  );
}

function WorkingHint({ tag }: { tag: StartDraft['tags'][number] }) {
  const query = useDeckIssue(tag.id);
  const hint = query.data && inProgress(query.data.issue);
  return (
    <>
      {(query.error || query.isPaused) && <ReadNotice query={query} name={'#' + tag.number + ' 的在做状态'} />}
      {hint && (
        <p className="dk-start-hint" role="status">
          {hint}
        </p>
      )}
    </>
  );
}

export function StartComposer(props: StartComposerProps) {
  const identity = JSON.stringify([sync.deck.identity, 'composer', props.scope]);
  return <Composer key={identity} {...props} identity={identity} />;
}

function Composer({
  ref,
  projects,
  confirmedProject,
  scope,
  onCreated,
  initialProjectId,
  onStarted,
  identity,
}: StartComposerProps & { identity: string }) {
  const navigate = useNavigate();
  const [current, slot] = useDeckDraft<StartDraft>('composer', scope, {
    key: identity,
    keep: handOver,
    restore: restoreComposer,
  });
  const field = useRef<HTMLTextAreaElement>(null);
  const input = useRef<HTMLInputElement>(null);

  // Nothing is kept until the user writes or chooses something, so this is what an untouched composer shows.
  const start = initialProjectId ?? scope;
  // Once each time it opens, after a reload's draft is back: a project chosen here since is the user's.
  const placed = useRef(false);
  useLayoutEffect(() => {
    if (placed.current || initialProjectId === undefined) return;
    placed.current = true;
    const held = slot.get();
    if (held) slot.set(openIn(held, initialProjectId));
  }, [slot, initialProjectId]);

  const draft = current ?? startDraft(start);
  const { projectId, tags, text, expanded, pending, unknown } = draft;
  const target = { scope, initialProjectId, projects: scope === null ? projects : undefined, confirmedProject };
  const project = composerProject(projectId, target);
  const status = useStartDirectory(expanded || draft.provider === 'api' ? project : undefined);
  const preference = useStartPreference(project?.id, expanded);
  const changed = changedItems(draft, preference.data);
  const read = () => slot.get() ?? startDraft(start);
  const edit = (patch: Partial<StartDraft>) => {
    const latest = read();
    if (!latest.pending) slot.set({ ...latest, error: undefined, ...patch });
  };
  const attachments = attachmentDraft(draft.attachments, composerUploads(slot, start), MESSAGE_PLACE);
  const files = useComposerFiles(field, draft, (text) => edit({ text }), attachments);
  // W2 closes the drawer / side overlay in the same event. Wait until this input is no longer inert.
  const focusSoon = () => requestAnimationFrame(() => field.current?.focus());
  useImperativeHandle(ref, () => ({
    focus: focusSoon,
    addIssue(issue) {
      const latest = read();
      if (latest.pending) return;
      slot.set(
        scope !== null && scope !== issue.projectId
          ? { ...latest, error: '只能添加当前 Project 的 Issue。' }
          : tagIssue(latest, issue),
      );
      focusSoon();
    },
  }));

  const submit = async (action: 'start' | 'note') => {
    const here = field.current;
    const result = await submitComposer(slot, action, { ...target, apiBlock: status.apiBlock }, sync.deck);
    if (!result || !here || field.current !== here || slot.get()) return;
    files.sent();
    files.lastSelection.current = null;
    if (result.kind === 'note') {
      onCreated?.(result.id);
      return;
    }
    // A drawer or side panel may now have the user's attention even on the same route.
    if (here.closest('[inert]')) return;
    if (onStarted) {
      onStarted(result.id);
      return;
    }
    const { to, state } = deckCoordinatorLink(result.id, scope);
    void navigate(to, { state });
  };
  const placeholder = tags.length
    ? '补一句话，或者直接回车开工'
    : scope !== null || project
      ? '写一句话，回车开一个 Coordinator'
      : '写一句话，回车开一个 Coordinator（先选 Project）';
  const expired = expiredFile(draft);
  const locked =
    (scope === null ? !projects : !project) ||
    !!unknown ||
    !!expired ||
    attachments.uploading ||
    attachments.failed ||
    files.asking;
  const apiBlock = draft.provider === 'api' && status.apiBlock;
  return (
    <section aria-label={onCreated ? '开工与记事' : '开工'} className="dk-start">
      <fieldset disabled={!!pending} className="dk-start-box">
        {tags.length > 0 && (
          <div className="dk-start-tags">
            {tags.map((tag) => (
              <span key={tag.id} className="dk-start-tag">
                <span>#{tag.number}</span>
                <span title={tag.title}>{tag.title}</span>
                <button
                  type="button"
                  aria-label={'拿掉 #' + tag.number}
                  onClick={() => edit({ tags: tags.filter((t) => t.id !== tag.id) })}
                >
                  <X size={12} aria-hidden />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={field}
          rows={2}
          value={text}
          placeholder={placeholder}
          aria-label={onCreated ? '写一句话开工，或者记成 Issue' : '写一句话开工'}
          onChange={(event) => {
            edit({ text: event.target.value });
            files.remember();
          }}
          onSelect={files.remember}
          onBlur={files.remember}
          onKeyDown={(event) => {
            const action = composerKey(event.nativeEvent);
            if (!action) {
              if (
                event.key === 'Enter' &&
                event.repeat &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                event.nativeEvent.keyCode !== 229
              )
                event.preventDefault();
              return;
            }
            event.preventDefault();
            if (locked || (action === 'start' ? apiBlock : !onCreated || tags.length)) return;
            void submit(action);
          }}
          {...files.fieldProps}
        />
        {files.ask}
        {files.strip}
        <div className="dk-start-tools">
          {scope === null && (
            <ProjectTarget
              projects={projects}
              projectId={projectId}
              onChoose={(id) => {
                placed.current = true;
                slot.set(chooseProject(read(), id));
              }}
            />
          )}
          <button
            type="button"
            aria-label="加附件"
            title="加附件，也可以拖进输入框或粘贴"
            onClick={() => input.current?.click()}
          >
            <Paperclip size={16} aria-hidden />
          </button>
          <input
            type="file"
            ref={input}
            hidden
            multiple
            aria-label="选择附件"
            onChange={(event) => {
              const added = Array.from(event.target.files ?? []);
              event.target.value = '';
              if (added.length) files.add(added);
            }}
          />
          <button type="button" aria-expanded={expanded} onClick={() => edit({ expanded: !expanded })}>
            <SlidersHorizontal size={15} aria-hidden />
            选项
            {changed.length > 0 && <b>· {optionsLabel(changed)}</b>}
          </button>
          <span className="dk-start-space" />
          {onCreated && (
            <button
              type="button"
              aria-keyshortcuts="Meta+Enter"
              disabled={locked || !!tags.length}
              title={tags.length ? TAGGED_NOTE : '第一行是标题，其余是描述。记下之后留在这一页。'}
              onClick={() => void submit('note')}
            >
              记成 Issue<kbd aria-hidden>⌘↵</kbd>
            </button>
          )}
          <button
            type="button"
            aria-keyshortcuts="Enter"
            className="dk-start-go"
            disabled={locked || !!apiBlock}
            onClick={() => void submit('start')}
          >
            开工<kbd aria-hidden>↵</kbd>
          </button>
        </div>
        {expanded && <StartOptions key={projectId} draft={draft} edit={edit} status={status} read={preference} changed={changed} />}
      </fieldset>
      {tags.map((tag) => (
        <WorkingHint key={tag.id} tag={tag} />
      ))}
      {!!tags.length && onCreated && <p className="dk-start-hint">{TAGGED_NOTE}</p>}
      {pending && (
        <p className="dk-start-hint" role="status">
          {pending === 'start' ? '正在开工…' : '正在记成 Issue…'}
        </p>
      )}
      {unknown && (
        <p className="dk-start-hint red" role="alert">
          提交结果未知，原稿还在。请先核对{unknown === 'start' ? ' Coordinator 列表' : onCreated ? '左栏的 Issue 列表' : '首页左栏的 Issue 列表'}
          ，避免重复提交。
          <button type="button" onClick={() => edit({ unknown: undefined })}>
            已核对，继续编辑
          </button>
        </p>
      )}
      {(expired || draft.error || (!expanded && apiBlock)) && (
        <p className="dk-start-hint red" role="alert">
          {expired || draft.error || apiBlock}
        </p>
      )}
    </section>
  );
}
