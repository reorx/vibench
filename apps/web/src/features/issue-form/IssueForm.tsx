import { attachmentHold } from '@/lib/coordinator-draft.ts';
import { NotGitNotice } from '@/features/issue/NotGitNotice.tsx';
import { Link } from 'react-router';
import { matchesIssue } from '@/lib/issue-numbers.ts';
import { IssueNumber } from '@/components/issue-number.tsx';
import { cn } from 'cn';
import { useClaudeBlocked } from '@/app/claude-guard.ts';
import { useAgentDirectory } from '@/features/session/AgentSelector.tsx';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { SessionAgents, sessionAgentsProblem } from '@/features/issue/SessionAgents.tsx';
import {
  type ClipboardEvent,
  type DragEvent,
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { dock } from '@/app/runtime.ts';
import {
  createDraftHandle,
  useDraftField,
  useDraftOwner,
  type DraftHandle,
} from '@/features/form-dock/draft-handle.ts';
import { forProject, isRewritten, readIssueText, restoreFollowUpDraft, seedDraft } from '@/lib/form-dock.ts';
import { PinIssueButton, useDockSubmission } from '@/features/form-dock/PinIssueButton.tsx';
import { ProjectLabel, ProjectPicker } from './ProjectPicker.tsx';
import { v1 } from '@/app/paths.ts';
import { useAgentPresets, useFollowUpAgentSettings, useIssueChoices, useIssues, useProject } from '@/app/queries.ts';
import { api, queryClient, sync } from '@/app/runtime.ts';
import { useHandedOverDraft, useReloadDraft } from '@/app/use-reload-draft.ts';
import { type Crumb, crumbLabel, PROJECTS_CRUMB } from '@/components/app-header.tsx';
import { IssueStatusPlate } from '@/components/issue-state.tsx';
import { ApiFault, FaultBox, CautionBox, Page, TopBar, useBack } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { defaultExecution } from '@/lib/agent-picker.ts';
import type {
  AgentSelection,
  ClaudeRuntimeOverride,
  Issue,
  IssueInput,
  IssuePreviewInput,
  ProtocolError,
  StartResult,
  Workspace,
} from '@/lib/api/types.ts';
import { sameOverride } from '@/lib/claude-runtime.ts';
import { draftFollowUpForm, followUpRequestBody } from '@/lib/follow-ups.ts';
import {
  initialSetting,
  issuePreviewInput,
  lacksPlanMode,
  planModeSent,
  previewOriginNote,
} from '@/lib/initial-session.ts';
import { knownProvider, providerOf, selectionRequest } from '@/lib/claude-provider.ts';
import { checkIssue, checkRequirements } from '@/lib/forms.ts';
import { quickHint, quickSummary } from '@/lib/quick-issue.ts';
import { ApiError } from '@/lib/api/client.ts';
import { classifyPaste, insertPlaceholders, removePlaceholders } from '@/lib/attachments.ts';
import { AttachmentStrip } from '@/features/attachments/AttachmentStrip.tsx';
import { useAttachmentDraft } from '@/features/attachments/use-attachment-draft.ts';
import { startFault } from '@/lib/device-error.ts';
import { selectionIssue } from '@/lib/selection-problem.ts';
import { useIssueSubmission, useReturnedStartError } from '@/pages/use-issue-submission.ts';
import { editBlock, refreshIssueViews, saveIssueEdit } from '@/lib/issue-edit.ts';
import { displayStatus, reopenLabel } from '@/lib/workflow-state.ts';

function IssueEditNotice({ handle, issue, reset }: { handle: DraftHandle; issue: Issue; reset: () => void }) {
  const local = handle.get();
  const reason = editBlock(local, issue);
  if (!reason) return null;
  const latest = seedDraft(issue);
  const same = local.opening === latest.opening;
  const reload = () => {
    if (same) handle.set({ ...local, base: latest.base, startError: null });
    else {
      for (const file of local.attachments) if (file.url) URL.revokeObjectURL(file.url);
      handle.set(latest);
    }
    reset();
  };
  return (
    <div role="status" className="space-y-2 text-sm">
      <p>
        {reason === 'ended' ? '请先' + reopenLabel(issue) + '。'
          : reason === 'changed' ? '执行状态已变化，请从详情重新进入编辑。'
          : 'Issue 在别处改过，请先核对最新内容。'}
        未保存的内容已保留。{' '}
        <Link className="underline" target="_blank" rel="noreferrer" to={v1.issue(issue.id)}>在新标签页查看详情</Link>
      </p>
      {reason === 'conflict' && (
        <Button type="button" variant="secondary" size="sm" onClick={reload}>
          {same ? '原有字段未变，保留输入并使用新版本' : '放弃本地修改，载入最新版'}
        </Button>
      )}
    </div>
  );
}

function useEditGuard(handle: DraftHandle, issue?: Issue) {
  const form = useSyncExternalStore(handle.watch, handle.get);
  const keep = issue && !dock.owns(handle) && isRewritten(form);
  useReloadDraft('issue-form:' + issue?.id, keep ? {
    ...form,
    attachments: form.attachments.filter(item => item.saved || item.upload).map(({ file, url, ...tile }) => tile),
  } : undefined);
  return issue && editBlock(form, issue);
}

function useFollowUpDraft(handle: DraftHandle, issue?: Issue) {
  useEffect(() => {
    if (!issue) return;
    const draft = handle.get();
    const restored = restoreFollowUpDraft(draft, issue);
    if (restored !== draft) handle.set(restored);
  }, [handle, issue]);
  return useDraftField(handle, 'followUps');
}

/**
 * A started issue's settings (follow-up PRD「已启动的 Issue」, session-kinds spec A): Agents, its initial
 * session read only (it has run), the four rows of 后续会话 and its Claude runtime, and the additional
 * acceptance requirements, saved together. They hold for the sessions opened from now on: the
 * execute row is what executing a plan and adding a session start with; the sessions running,
 * retried or resumed keep what they were started with. What was sent to the agent stays as it was.
 * A row that cannot run on the device says so; it still saves, the server checks again as a session
 * starts.
 */
export function StartedSettings({
  issue,
  crumbs = [],
  handle: supplied,
  place = 'page',
}: {
  issue: Issue;
  crumbs?: Crumb[];
  handle?: DraftHandle;
  place?: 'page' | 'window';
}) {
  const [local] = useState(() => createDraftHandle(seedDraft(issue)));
  const handle = supplied ?? local;
  useDraftOwner(handle);
  const block = useEditGuard(handle, issue);
  const docked = useDockSubmission(handle, place);
  // Without a dock entry (the edit route opened from the issue's info) nothing else leaves the form.
  const back = useBack(v1.issue(issue.id));
  const outcome = docked ?? (() => back());
  const PageBody = place === 'window' ? WindowBody : Page;
  const [input, setInput] = useDraftField(handle, 'input');
  const [form, setForm] = useFollowUpDraft(handle, issue);
  const requirements = input.extraRequirements ?? '';
  const setRequirements = (value: string) => setInput((current) => ({ ...current, extraRequirements: value }));
  const [override, setOverride] = useDraftField(handle, 'override');
  const master = useProject(issue.projectId).data?.deviceId;
  // The sessions after run where the main session runs.
  const directory = useAgentDirectory(issue.projectId, master);
  const defaults = useFollowUpAgentSettings();
  // The initial session has run, its configuration read only (409 issue_not_editable): only the rows after it are sent.
  const request = {
    extraRequirements: requirements === '' ? null : requirements,
    ...followUpRequestBody(form, directory.data),
  };
  // Read the same way as the form: a row's own choice left on its model's default is no change.
  const saved = {
    extraRequirements: issue.run.extraRequirements,
    ...followUpRequestBody(draftFollowUpForm(issue.run), directory.data),
  };
  const changed = JSON.stringify(request) !== JSON.stringify(saved) || !sameOverride(override, overrideOf(issue));
  const text = checkRequirements(requirements);
  const worktree = issue.run.workspace === 'worktree';
  const caution = sessionAgentsProblem(directory.data, null, form, defaults.data, worktree, false, directory.device);
  const save = useMutation({
    mutationFn: () => saveIssueEdit(api, sync, handle, issue, { ...request, claudeRuntimeOverride: override }, false),
    onError: () => refreshIssueViews(queryClient, issue),
    onSuccess: (result) => outcome(result, false),
  });
  useEffect(() => {
    if (!save.isPending || !dock.owns(handle)) return;
    dock.busy(true);
    return () => dock.busy(false);
  }, [handle, save.isPending]);
  const status = save.isPending
    ? '保存中…'
    : changed
      ? !text.ok
        ? text.hint
        : caution
          ? `${caution}仍可保存，开会话时会再检查。`
          : '有没保存的修改。'
      : save.isSuccess
        ? '已保存，之后新开的会话按这些设置。'
        : '没有修改。';
  return (
    <>
      {place === 'page' && <TopBar crumbs={crumbs} phoneTitle />}
      <PageBody className="space-y-6 pb-8">
        <div className="flex items-center justify-between gap-3">
          <IssueStatusPlate status={displayStatus(issue)} />
          {place === 'page' && (
            <PinIssueButton projectId={issue.projectId} issueId={issue.id} handle={handle} disabled={save.isPending} />
          )}
        </div>
        <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
          这个 Issue
          已经启动过，发出去的描述就是它现在的样子。改动只影响之后新开的会话，正在运行的会话和重试沿用原来的配置。
        </p>
        <SessionAgents
          directory={directory}
          initial={{ started: issue }}
          form={form}
          onForm={setForm}
          worktree={worktree}
          override={override}
          onOverride={setOverride}
          disabled={save.isPending}
        />
        <Field label="额外验收要求（可不填）" hint={REQUIREMENTS_HINT}>
          {(fieldId) => (
            <Textarea
              id={fieldId}
              rows={4}
              value={requirements}
              onChange={(event) => setRequirements(event.target.value)}
              aria-invalid={text.invalid.length > 0 || undefined}
              disabled={save.isPending}
            />
          )}
        </Field>
      </PageBody>
      <div className="mt-auto sticky bottom-0 z-20 border-t border-panel-edge bg-background">
        <div className="pb-safe mx-auto flex w-full max-w-2xl flex-col gap-2 px-4 pt-3">
          {!save.isPending && <IssueEditNotice handle={handle} issue={issue} reset={save.reset} />}
          {!block && save.error && (
            <div className="max-h-[45dvh] overflow-y-auto">
              <ApiFault error={save.error} title="没有保存" />
            </div>
          )}
          <p data-form-status className="text-center text-[0.8125rem] text-muted-foreground">
            {!block && status}
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              className="flex-1"
              disabled={!!block || !changed || save.isPending}
              onClick={() => {
                setForm(draftFollowUpForm(issue.run));
                setRequirements(issue.run.extraRequirements ?? '');
                setOverride(overrideOf(issue));
                save.reset();
              }}
            >
              撤销修改
            </Button>
            <Button
              type="button"
              size="lg"
              className="flex-[1.4]"
              disabled={!!block || !changed || !text.ok || save.isPending}
              onClick={() => save.mutate()}
            >
              {save.isPending ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}

/** The issue's Claude runtime override as it is saved; null follows the Agents page. */
function overrideOf(issue: Issue | undefined): ClaudeRuntimeOverride | null {
  return issue?.run.claudeRuntimeOverride ?? null;
}

/** The description is sent as written; only the attachments' placeholders become their paths. */
const DESCRIPTION_HINT =
  '一字不改地发给 Agent；初始会话用提示词时原样代入。可以粘贴、拖入或添加文件，描述里的 ![[文件名]] 在启动时换成文件在设备上的路径。存草稿时可以先不写。';

/** What the additional acceptance requirements are for (self-acceptance PRD「额外验收要求」). */
const REQUIREMENTS_HINT =
  'Agent 默认会自己验证，交上报告和截图；只在需要额外的交付物或检查时填写，比如"写一份 HTML 报告"。';

interface IssueFormProps {
  projectId: string;
  draft?: Issue;
  crumbs?: Crumb[];
  handle?: DraftHandle;
  /**
   * `sheet`: the quick sheet of the ＋ in the top bar (QuickIssueSheet), only the title, the
   * description and the files, the rest as the last new issue chose; it only saves a draft.
   */
  place?: 'page' | 'window' | 'sheet';
  /** The title field takes the focus as the form opens (the ＋'s window and sheet). */
  focusTitle?: boolean;
  /** The sheet: what to do with the issue saved, instead of the dock's turn to its detail. */
  onSaved?: (issue: Issue) => void;
  /** The sheet: 完整表单, the page's form with what is written. */
  onFull?: () => void;
  /** The page carries a note the ＋ started (`handle` is its pinned entry's): saved, it leaves the dock. */
  fromQuick?: boolean;
  /**
   * The new issue page: another project was chosen on its title line. The form has moved what is
   * written there already (`forProject`); the page follows it to the project's address.
   */
  onProjectChange?: (projectId: string) => void;
  /** The new issue page: the project it was opened in, marked 当前 in the picker. */
  current?: string;
}

/**
 * `crumbs` are a draft's, from the trail to it; a new issue's are worked out here. A new issue's
 * form starts from what the last new issue chose (上次新建 Issue 的选择), read afresh as it opens:
 * until then only its top bar shows; unread, it starts from the defaults.
 */
export function IssueForm(props: IssueFormProps) {
  const opening = props.draft === undefined && props.handle === undefined;
  const choices = useIssueChoices(opening);
  const project = useProject(props.projectId);
  if (opening && !choices.isFetchedAfterMount)
    return (props.place ?? 'page') === 'page' ? (
      <TopBar crumbs={props.crumbs ?? newIssueCrumbs(props.projectId, project)} phoneTitle />
    ) : null;
  return <IssueFormBody {...props} />;
}

/** The trail to a new issue's form: the projects, its project, 新建 Issue. */
function newIssueCrumbs(projectId: string, project: { data?: { name: string }; error: unknown }): Crumb[] {
  return [
    PROJECTS_CRUMB,
    { label: crumbLabel(project.data?.name, project.error, '项目'), to: v1.project(projectId) },
    { label: '新建 Issue' },
  ];
}

function IssueFormBody({
  projectId,
  draft,
  crumbs,
  handle: supplied,
  place: surface = 'page',
  focusTitle = false,
  onSaved,
  onFull,
  fromQuick = false,
  onProjectChange,
  current,
}: IssueFormProps) {
  const returned = useReturnedStartError(draft);
  const quick = surface === 'sheet';
  const PageBody = surface === 'page' ? Page : quick ? SheetBody : WindowBody;
  // A new issue can change projects while it is written. Only the text and uploads travel
  // across a reload. Existing issues are restored by IssueFormPage before choosing an editor.
  const last = useIssueChoices(!draft).data?.choices ?? null;
  const kept = useHandedOverDraft('issue-form:new', value => readIssueText(value, undefined, last), !draft && !supplied);
  const [local] = useState(() => createDraftHandle(kept ?? seedDraft(draft, last)));
  const handle = supplied ?? local;
  useDraftOwner(handle);
  const [input, setInput] = useDraftField(handle, 'input');
  const block = useEditGuard(handle, draft);
  const docked = useDockSubmission(handle, surface === 'page' ? 'page' : 'window', fromQuick);
  // A restored page also supplies a handle. Only a dock submission writes its result there.
  const receivedError = docked ? handle.get().startError : returned.error;
  const startError = block ? null : receivedError;
  const dismissStartError = () => {
    if (!docked) void returned.dismiss();
    else if (handle.get().startError) handle.set(current => ({ ...current, startError: null }));
  };
  const outcome = onSaved ? ({ issue }: StartResult) => onSaved(issue) : docked;
  const attachments = useAttachmentDraft(draft?.attachments ?? [], undefined, handle);
  const attachmentIds = attachments.ids();
  const savedIds = (draft?.attachments ?? []).map((attachment) => attachment.id);
  const written = {
    title: input.title,
    description: input.description,
    extraRequirements: input.extraRequirements,
    attachments: attachments.kept(),
  };
  useReloadDraft('issue-form:new', !draft && !dock.owns(handle) && isRewritten(handle.get()) ? written : undefined);
  const [followUps, setFollowUps] = useFollowUpDraft(handle, draft);
  const [override, setOverride] = useDraftField(handle, 'override');
  const set = <Key extends keyof IssueInput>(key: Key, value: IssueInput[Key]) =>
    setInput((current) => ({ ...current, [key]: value }));
  // Where files go into the description: the caret or selection it last had, its end before it had one.
  const descriptionField = useRef<HTMLTextAreaElement>(null);
  const lastSelection = useRef<{ start: number; end: number } | null>(null);
  const [refused, setRefused] = useState<{ name: string; reason: string }[]>([]);
  const [dragging, setDragging] = useState(false);
  const remember = () => {
    const field = descriptionField.current;
    if (field) lastSelection.current = { start: field.selectionStart, end: field.selectionEnd };
  };
  /** Puts `names`' placeholders where the description's selection is, or was, and the caret after them. */
  const place = (names: string[], selection = lastSelection.current, focus = false) => {
    if (names.length === 0) return;
    const field = descriptionField.current;
    const text = field?.value ?? input.description;
    const at = selection ?? { start: text.length, end: text.length };
    const inserted = insertPlaceholders(text, at, names);
    set('description', inserted.text);
    lastSelection.current = { start: inserted.caret, end: inserted.caret };
    if (focus && field) requestAnimationFrame(() => field.setSelectionRange(inserted.caret, inserted.caret));
  };
  /** Adds files from a paste, a drop or the picker, their placeholders where `selection` is. */
  const addFiles = (files: File[], selection = lastSelection.current, focus = false) => {
    const added = attachments.add(files);
    setRefused(added.refused);
    place(added.names, selection, focus);
  };
  const currentSelection = () => {
    const field = descriptionField.current;
    return field ? { start: field.selectionStart, end: field.selectionEnd } : null;
  };
  const pasteFiles = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = classifyPaste(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    addFiles(files, currentSelection(), true);
  };
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes('Files');
  const dropFiles = (event: DragEvent<HTMLTextAreaElement>) => {
    setDragging(false);
    if (!carriesFiles(event)) return;
    event.preventDefault();
    addFiles(Array.from(event.dataTransfer.files), currentSelection(), true);
  };
  const removeAttachment = (key: string) => {
    const name = attachments.remove(key);
    if (name !== undefined)
      set('description', removePlaceholders(descriptionField.current?.value ?? input.description, name));
  };
  const liveOthers = useIssues(projectId).data?.filter((issue) => issue.id !== draft?.id) ?? [];
  const submission = useIssueSubmission({ projectId, draft, handle, dependencies: liveOthers, outcome });
  useEffect(() => {
    if (!submission.pending || !dock.owns(handle)) return;
    dock.busy(true);
    return () => dock.busy(false);
  }, [handle, submission.pending]);
  const others = submission.dependencies;
  const [dependencyQuery, setDependencyQuery] = useState('');
  const filteredDependencies = others.filter((issue) => matchesIssue(issue, dependencyQuery));
  // The device the issue starts on: the one chosen, or the project's master (the server's default).
  const project = useProject(projectId);
  const notGit = project.data?.git === false;
  const master = project.data?.deviceId;
  const directory = useAgentDirectory(projectId, master);
  // Not chosen yet (a new issue): the last new issue's, the preset used last, or Opus at xhigh (the default for
  // execution where Claude is not signed in), on the device as it is now.
  const presets = useAgentPresets();
  const defaults = useFollowUpAgentSettings();
  const selection: AgentSelection = input.agent
    ? { agent: input.agent, provider: input.provider, model: input.model ?? '', effort: input.effort ?? null }
    : defaultExecution(
        presets.data,
        directory.data,
        last && { agent: last.agent, provider: last.provider, model: last.model, effort: last.effort },
        defaults.data?.execute,
      );
  // A start made the draft's worktree and was then turned down: the server keeps it a worktree issue (409 otherwise).
  const worktreeMade = draft?.run.workspace === 'worktree' ? draft.run.worktree : null;
  const chooseWorkspace = (workspace: Workspace) => set('workspace', workspace);
  const blocked = useClaudeBlocked(projectId, selection.agent);
  // Plan mode as it goes out: off while the agent has none on the device, the switch's value kept for another.
  const planMode = planModeSent(input.planMode, lacksPlanMode(directory.data, selection.agent, selection.provider));
  // The follow-ups' rows have to run there too, though they start only once the work is done.
  const rowsProblem = sessionAgentsProblem(
    directory.data,
    selection,
    followUps,
    defaults.data,
    !notGit && input.workspace === 'worktree',
    input.initialKind === 'planning' && planMode,
    directory.device,
  );
  const quickApiIssue =
    quick && directory.data && providerOf(selection) === 'api'
      ? selectionIssue(directory.data, selection, { device: directory.device })
      : undefined;
  const cannotStart =
    blocked || Boolean(directory.error) || !directory.data || Boolean(rowsProblem);
  // What goes out: the form as it stands, with its follow-ups.
  const request: IssueInput = {
    ...input,
    ...(notGit && !worktreeMade && { workspace: 'main' as const }),
    planMode,
    ...selectionRequest(selection),
    ...followUpRequestBody(followUps, directory.data),
    claudeRuntimeOverride: override,
    // The complete list, once there is anything to say about it.
    ...(attachmentIds.length || savedIds.length ? { attachments: attachmentIds } : {}),
  };
  const check = checkIssue(input);
  const hint = notGit ? quickHint(check) : check.hint;
  const invalid = (field: (typeof check.invalid)[number]) => check.invalid.includes(field) || undefined;
  // A file still uploading, or failed and neither retried nor taken out, would be missing from the save.
  const attachmentsHold = attachmentHold(attachments.items, '保存');
  const canSave = !block && check.ok && !attachmentsHold;
  const canStart = !notGit && !block && check.startable && !cannotStart && !attachmentsHold;
  const attachmentsFault =
    submission.error instanceof ApiError && submission.error.code === 'attachments_invalid'
      ? submission.error.message
      : undefined;

  // The pinned entry of the form's handle, when the dock holds it: 有没存的 leaves it out, and it moves along.
  const entryId = dock.get().entries.find((item) => dock.handle(item.id) === handle)?.id;
  // The same form in another project: what is written stays, the device and the dependencies go back to its defaults.
  const switchProject = (next: string) => {
    if (next === projectId) return;
    if (entryId) dock.retarget(entryId, next);
    else handle.set(forProject(handle.get()));
    setDependencyQuery('');
    onProjectChange?.(next);
  };
  const pageCrumbs = crumbs ?? newIssueCrumbs(projectId, project);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const start = submitter?.value === 'start';
    if (start ? canStart : canSave) submission.submit(request, start);
  };

  return (
    <>
      {surface === 'page' && (
        // On a phone the title (新建 Issue, 修改) leads the form's first line, the project on its right.
        <TopBar crumbs={pageCrumbs} />
      )}
      <form
        onSubmit={submit}
        noValidate
        aria-label={quick ? '新建 Issue' : undefined}
        className={
          surface === 'window' ? 'flex min-h-full flex-col' : quick ? 'flex min-h-0 flex-1 flex-col' : undefined
        }
      >
        <div className="contents" inert={submission.pending}>
        <PageBody className={quick ? 'space-y-3 pb-3' : 'space-y-6 pb-8'}>
          {!quick && (
            // The page's title line: on a phone its title (the top bar's h1 is for the screen reader
            // there), the draft's state, then the project, where the sheet and the window have it, and 钉住.
            <div className="flex min-w-0 items-center gap-3">
              {surface === 'page' && (
                <p aria-hidden className="shrink-0 text-[1.0625rem] leading-snug font-bold tracking-[0.01em] sm:hidden">
                  {pageCrumbs.at(-1)!.label}
                </p>
              )}
              {draft && <IssueStatusPlate status={displayStatus(draft)} />}
              <span className="flex-1" />
              {surface === 'page' &&
                (draft ? (
                  <ProjectLabel projectId={projectId} />
                ) : (
                  <ProjectPicker
                    value={projectId}
                    current={current}
                    entryId={entryId}
                    onChange={switchProject}
                    disabled={submission.pending}
                  />
                ))}
              {surface === 'page' && (
                <PinIssueButton
                  projectId={projectId}
                  issueId={draft?.id}
                  handle={handle}
                  disabled={submission.pending}
                />
              )}
            </div>
          )}
          {startError?.code === 'dispatcher_offline' && (
            <CautionBox>Dispatcher 不在线，没有启动。Issue 已存为草稿，可以稍后再启动。</CautionBox>
          )}
          {startError && startError.code !== 'dispatcher_offline' && (
            <StartFaultBox error={startError} device={directory.device} />
          )}
          <Field label="标题" hint="用于列表和通知。" bare={quick}>
            {(id) => (
              <Input
                id={id}
                value={input.title}
                onChange={(event) => set('title', event.target.value)}
                required
                aria-invalid={invalid('title')}
                // The window's and the sheet's start: autoFocus, not code, so that iOS opens the keyboard.
                autoFocus={focusTitle}
                data-dock-field
                placeholder={quick ? '标题' : undefined}
                className={quick ? 'font-bold' : undefined}
              />
            )}
          </Field>

          <Field label="描述" hint={DESCRIPTION_HINT} bare={quick}>
            {(id) => (
              <>
                <Textarea
                  id={id}
                  ref={descriptionField}
                  placeholder={quick ? '描述（可以先不写，启动前再补）' : undefined}
                  className={cn(quick ? 'min-h-24' : 'min-h-40', dragging && 'border-ring ring-2 ring-ring')}
                  value={input.description}
                  onChange={(event) => {
                    set('description', event.target.value);
                    // Text from an input method or dictation comes without a key: no select event follows.
                    remember();
                  }}
                  onSelect={remember}
                  onBlur={remember}
                  onPaste={pasteFiles}
                  onDragOver={(event) => {
                    if (!carriesFiles(event)) return;
                    event.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={dropFiles}
                  data-dragging={dragging || undefined}
                  aria-invalid={invalid('description')}
                />
                <AttachmentStrip
                  issueId={draft?.id}
                  draft={attachments}
                  description={input.description}
                  onAdd={(files) => addFiles(files)}
                  onRemove={removeAttachment}
                  onInsert={(name) => place([name])}
                  refused={refused}
                  fault={attachmentsFault}
                  disabled={submission.pending}
                />
              </>
            )}
          </Field>

          {quick && (
            <QuickSummaryLine
              {...quickSummary({
                setting: initialSetting({ ...input, planMode }, selection.agent),
                workspace: request.workspace,
                fromLast: last !== null,
                selection,
              })}
            />
          )}
          {quickApiIssue && <CautionBox>{quickApiIssue.text}仍可存为草稿。</CautionBox>}

          {!quick && (
            <>
              <Field label="额外验收要求（可不填）" hint={REQUIREMENTS_HINT}>
                {(id) => (
                  <Textarea
                    id={id}
                    value={input.extraRequirements ?? ''}
                    onChange={(event) => set('extraRequirements', event.target.value)}
                    aria-invalid={invalid('extraRequirements')}
                  />
                )}
              </Field>


              {!notGit && <fieldset className="min-w-0 space-y-2">
                <legend className="mb-2 text-sm font-semibold">工作区</legend>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  spacing={0}
                  value={input.workspace}
                  onValueChange={(value) => value && chooseWorkspace(value as Workspace)}
                  className="w-full"
                >
                  <ToggleGroupItem value="main" disabled={worktreeMade !== null} className="h-10 flex-1">
                    主分支（项目目录）
                  </ToggleGroupItem>
                  <ToggleGroupItem value="worktree" className="h-10 flex-1">
                    worktree
                  </ToggleGroupItem>
                </ToggleGroup>
                {worktreeMade ? (
                  <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
                    上次启动时 worktree 已经建好（
                    <code className="font-mono text-xs wrap-anywhere">{worktreeMade.path}</code>），这个 Issue
                    不能再改回主分支。再次启动时直接在这个 worktree 里运行。
                  </p>
                ) : (
                  !notGit && input.workspace === 'worktree' && (
                    <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
                      启动时在主设备上创建独立的 worktree
                      和任务分支，任务在其中运行，项目目录不受影响；完成后需要合并回目标分支，即启动时项目目录所在的分支。
                    </p>
                  )
                )}
              </fieldset>}

              <SessionAgents
                directory={directory}
                initial={{
                  editing: {
                    setting: initialSetting(input, selection.agent),
                    selection,
                    onSelection: (chosen) =>
                      setInput((current) => ({
                        ...current,
                        ...selectionRequest(chosen),
                        provider: knownProvider(providerOf(chosen)),
                      })),
                    onSetting: ({ initialKind, planMode, designSkills }) =>
                      setInput((current) => ({ ...current, initialKind, planMode, designSkills })),
                  },
                }}
                form={followUps}
                onForm={setFollowUps}
                worktree={!notGit && input.workspace === 'worktree'}
                override={override}
                onOverride={setOverride}
                disabled={submission.frozen}
              />

              {others.length > 0 && (
                <fieldset className="min-w-0">
                  <legend className="text-sm font-semibold">依赖（可不选）</legend>
                  <p className="mt-1 mb-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
                    目前只记录，启动时不会等它们完成。
                  </p>
                  <Input
                    aria-label="筛选依赖"
                    placeholder="按序号或标题筛选"
                    value={dependencyQuery}
                    onChange={(event) => setDependencyQuery(event.target.value)}
                    disabled={submission.frozen}
                    className="mb-2"
                  />
                  {filteredDependencies.length === 0 && (
                    <p className="py-2 text-sm text-muted-foreground">没有匹配的 Issue</p>
                  )}
                  <ul className="overflow-hidden rounded-lg border border-panel-edge bg-card">
                    {filteredDependencies.map((issue) => (
                      <li key={issue.id} className="border-b border-rule last:border-b-0">
                        <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5">
                          <Checkbox
                            disabled={submission.frozen}
                            checked={input.dependsOn.includes(issue.id)}
                            onCheckedChange={(checked) => {
                              if (submission.isSubmitting()) return;
                              set(
                                'dependsOn',
                                checked
                                  ? [...input.dependsOn, issue.id]
                                  : input.dependsOn.filter((id) => id !== issue.id),
                              );
                            }}
                          />
                          <span className="min-w-0 flex-1 truncate text-[0.9375rem]">
                            <IssueNumber number={issue.number} /> {issue.title}
                          </span>
                          <IssueStatusPlate status={displayStatus(issue)} />
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              )}

              <PromptPreview
                surface={surface}
                request={issuePreviewInput({ ...input, planMode }, selection.agent, draft?.id)}
                withAttachments={attachments.items.length > 0}
              />
            </>
          )}
        </PageBody>
        </div>

        {quick ? (
          <div className="shrink-0 border-t border-panel-edge bg-card">
            <div className="flex flex-col gap-2 px-4 pt-3 pb-3">
              {submission.error && !attachmentsFault && (
                <div className="max-h-[30dvh] overflow-y-auto">
                  <ApiFault error={submission.error} title="没有保存" />
                </div>
              )}
              {(quickHint(check) ?? attachmentsHold) && (
                <p data-form-status className="text-center text-[0.8125rem] text-muted-foreground">
                  {quickHint(check) ?? attachmentsHold}
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="lg"
                  className="flex-1"
                  disabled={submission.pending}
                  onClick={onFull}
                >
                  完整表单
                </Button>
                <Button
                  type="submit"
                  name="action"
                  value="draft"
                  size="lg"
                  className="flex-[1.4]"
                  disabled={!canSave || submission.pending}
                >
                  {submission.pending ? '保存中…' : '存为草稿'}
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div className="mt-auto sticky bottom-0 z-20 border-t border-panel-edge bg-background">
            <div className="pb-safe mx-auto flex w-full max-w-2xl flex-col gap-2 px-4 pt-3">
              {draft && !submission.pending && (
                <IssueEditNotice handle={handle} issue={draft} reset={() => {
                  dismissStartError();
                  submission.reset();
                }} />
              )}
              {!block && submission.error && !attachmentsFault && (
                <div className="max-h-[45dvh] overflow-y-auto">
                  <ApiFault error={submission.error} />
                </div>
              )}
              {hint && <p className="text-center text-[0.8125rem] text-muted-foreground">{hint}</p>}
              {!hint && attachmentsHold && (
                <p data-attachments-hold className="text-center text-[0.8125rem] text-muted-foreground">
                  {attachmentsHold}
                </p>
              )}
              {notGit && <NotGitNotice projectId={projectId} />}
              {!notGit && !check.hint && !attachmentsHold && rowsProblem && (
                <p data-start-blocked className="text-center text-[0.8125rem] text-muted-foreground">
                  不能启动：{rowsProblem}
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  type="submit"
                  name="action"
                  value="draft"
                  variant="secondary"
                  size="lg"
                  className="flex-1"
                  disabled={!canSave || submission.pending}
                >
                  {draft ? '保存' : '存为草稿'}
                </Button>
                {!notGit && <Button
                  type="submit"
                  name="action"
                  value="start"
                  size="lg"
                  className="flex-[1.4]"
                  disabled={!canStart || submission.pending}
                >
                  {submission.pending
                      ? '提交中…'
                      : draft
                        ? '保存并启动'
                        : '创建并启动'}
                </Button>}
              </div>
            </div>
          </div>
        )}
      </form>
    </>
  );
}

/**
 * The exact first message a start would send, as the server composes it: the description, or the
 * design or planning prompt rendered with it when the initial session designs without the design
 * skills or plans without plan mode, said so above it (`previewOriginNote`). The additional
 * requirements go into the sessions' system instructions, and into the prompt when it uses them.
 */
function PromptPreview({
  request,
  withAttachments,
  surface,
}: {
  request: IssuePreviewInput;
  withAttachments: boolean;
  surface: 'page' | 'window';
}) {
  const uniqueId = useId();
  // Preserve the page's existing semantic anchor; simultaneous dock forms get their own id.
  const headingId = surface === 'page' ? 'preview-heading' : uniqueId;
  const { description } = request;
  const debounced = useDebounced(request, 300);
  const preview = useQuery({
    queryKey: ['preview', debounced],
    queryFn: () => api.previewPrompt(debounced),
    enabled: debounced.description !== '',
    placeholderData: keepPreviousData,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const stale = preview.isPlaceholderData || JSON.stringify(debounced) !== JSON.stringify(request);
  const origin = preview.data && !stale ? previewOriginNote(preview.data) : undefined;

  return (
    <section aria-labelledby={headingId}>
      <div className="mb-2 flex items-baseline justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold">
          发给 Agent 的内容
        </h2>
        <span data-preview-origin className="text-xs text-muted-foreground">
          {stale && description !== '' ? '更新中…' : origin ? `${origin} · 由 Server 生成` : '由 Server 生成'}
        </span>
      </div>
      {description === '' ? (
        <p className="rounded-lg border border-dashed border-input p-3 text-sm text-muted-foreground">
          写好描述后，这里显示启动时一字不差发出去的内容。
        </p>
      ) : preview.error ? (
        <ApiFault error={preview.error} title="预览失败" />
      ) : (
        <pre
          className={`max-h-80 overflow-auto rounded-lg border border-panel-edge bg-card p-3 font-sans text-[0.9375rem] leading-relaxed break-words whitespace-pre-wrap transition-opacity ${stale ? 'opacity-60' : ''}`}
        >
          {preview.data?.text ?? ' '}
        </pre>
      )}
      {withAttachments && (
        <p className="mt-2 text-[0.8125rem] leading-relaxed text-muted-foreground">
          启动时 <code className="font-mono text-xs">![[…]]</code> 会换成文件在设备上的路径，图片会直接附给 Agent。
        </p>
      )}
    </section>
  );
}

/** A labelled field with its hint; `bare` (the quick sheet) keeps the label for the screen reader only and drops the hint. */
function Field({
  label,
  hint,
  bare = false,
  children,
}: {
  label: string;
  hint?: string;
  bare?: boolean;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className={bare ? 'space-y-1.5' : 'space-y-2'}>
      <Label htmlFor={id} className={bare ? 'sr-only' : undefined}>
        {label}
      </Label>
      {children(id)}
      {hint && !bare && <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** The quick sheet's line: the rest of the new issue, as the last one chose, said rather than hidden. */
function QuickSummaryLine({ lead, parts }: { lead: string; parts: string[] }) {
  return (
    <p
      data-quick-summary
      className="border-t border-dashed border-input pt-2 text-[0.8125rem] leading-relaxed text-muted-foreground"
    >
      {lead}：<span className="font-semibold text-foreground">{parts.join(' · ')}</span>
    </p>
  );
}

/**
 * A start the server turned down before any session began: what stopped it, the draft kept, and
 * what to do when the device says (a privacy prompt waiting on it, an unexpected error there).
 */
function StartFaultBox({ error, device }: { error: ProtocolError; device: string | undefined }) {
  const fault = startFault(error, device, '启动');
  return (
    <FaultBox
      title={fault.reason ? `${fault.reason}，没有启动，内容已存为草稿` : '没有启动，内容已存为草稿'}
      code={error.code}
      detail={fault.detail}
    >
      {fault.note && <p className="text-sm leading-relaxed">{fault.note}</p>}
    </FaultBox>
  );
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(JSON.parse(key) as T), ms);
    return () => clearTimeout(timer);
  }, [key, ms]);
  return debounced;
}

function WindowBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('w-full px-4 pt-4', className)}>{children}</div>;
}

/** The quick sheet's fields scroll between its header and its buttons. */
function SheetBody({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('min-h-0 w-full flex-1 overflow-y-auto px-4 pt-1', className)}>{children}</div>;
}
