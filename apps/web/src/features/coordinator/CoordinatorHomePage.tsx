import { Fragment, type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import type {
  ClaudeProvider,
  CoordinatorModelChoice,
  CoordinatorRouterMode,
  CreateCoordinatorInput,
} from '../../lib/api/types.ts';
import {
  type CoordinatorRow,
  type InboxTarget,
  homeLists,
  homeRow,
  inboxCount,
  inboxGroups,
} from '../../lib/coordinator-home.ts';
import type { ProjectChoice } from '../../lib/coordinator-view.ts';
import { HoverTip } from './HoverTip.tsx';
import { KindMark } from './KindMark.tsx';
import { Ic } from './parts.tsx';
import { routerOverrides } from '../../lib/deck-composer.ts';
import { useCoordinatorPrefetch } from '../../app/coordinator-prefetch.ts';
import { useStartPreference } from '../../app/queries.ts';
import { modelRow } from '../../lib/start-preference.ts';
import { useAgentDirectory } from '../session/AgentSelector.tsx';
import { CoordinatorModelPicker } from './Models.tsx';
import { FeatureChoice, RouterModeChoice } from './RouterModeChoice.tsx';
import { MutedName, MuteWords } from './NoticeMute.tsx';
import { middleButton } from './window.ts';
import './coordinator.css';
import './mobile.css';
import { MobileInbox, type PhoneInbox } from './MobileInbox.tsx';

// The Coordinator home page on a desktop (kb/docs/coordinator/ui/01-home.md): every Coordinator on the
// left with 「新建 Coordinator」 on top, and what waits for the user across them in the middle. No Workers
// column. Display only, like the work page: whoever renders it holds the list and acts on the clicks.
// A row of 「等你处理」 only leads there: Questions are answered on the work page.

/** A read still on its way, or why it failed. */
interface ReadState {
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}

export interface CoordinatorHomePageProps {
  mobile?: PhoneInbox;
  coordinators: readonly CoordinatorRow[];
  projects: readonly ProjectChoice[];
  now: Date;
  /** The list of Coordinators, when it is not there yet. */
  list?: ReadState;
  /** The registered projects, when they are not there yet. */
  projectList?: ReadState;
  /** A new Coordinator is being made. */
  creating?: boolean;
  /** Why the last one was not made. */
  createError?: string | null;
  /** Into a Coordinator's work page; from 「等你处理」 with what the user came for. */
  onOpen: (id: string, target?: InboxTarget) => void;
  onCreate: (projectId: string, options: Omit<CreateCoordinatorInput, 'projectId'>) => void;
  /** Whether Claude API can be picked; undefined hides the choice (COORDINATOR_PROVIDER_CHOICE). */
  apiAvailable?: boolean;
  providerStatus?: ReactNode;
  menu?: ReactNode;
  updateCard?: ReactNode;
  onAddProject?: () => void;
}

export function CoordinatorHomePage({
  mobile,
  coordinators,
  projects,
  now,
  list = {},
  projectList = {},
  creating = false,
  createError = null,
  onOpen,
  onCreate,
  apiAvailable,
  providerStatus,
  menu: navigation,
  updateCard,
  onAddProject,
}: CoordinatorHomePageProps) {
  const prefetch = useCoordinatorPrefetch();
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [provider, setProvider] = useState<ClaudeProvider>('subscription');
  const [routerMode, setRouterMode] = useState<CoordinatorRouterMode>();
  const [notify, setNotify] = useState<boolean>();
  const [messages, setMessages] = useState<boolean>();
  const [modelProject, setModelProject] = useState('');
  const [routerModel, setRouterModel] = useState<CoordinatorModelChoice>();
  const [advanced, setAdvanced] = useState(false);
  const refusal = useId();
  // Why one was not made reads under the project it was for while the menu is open there; once the
  // menu is closed (or that project is gone from it), under 「新建 Coordinator」.
  const atPick = picking && createError !== null && projects.some((project) => project.id === picked);
  const [endedOpen, setEndedOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const lists = homeLists(coordinators);
  const inbox = inboxGroups(coordinators, now);
  // The project menu takes the focus: its first project that can be picked, or the menu itself when
  // none can, so Escape always reaches it; closing gives the focus back to 「新建 Coordinator」.
  const firstPick = projects.findIndex((project) => project.unavailable === null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picking && firstPick < 0) menu.current?.focus();
  }, [picking, firstPick]);
  const close = () => {
    setPicking(false);
    trigger.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === 'Escape' &&
      picking &&
      !event.defaultPrevented &&
      event.currentTarget.contains(event.target as Node)
    )
      close();
  };
  const emptyProjects = (
    <>
      还没有登记项目。
      {onAddProject && (
        <button
          type="button"
          className="underline"
          onClick={() => {
            setPicking(false);
            onAddProject();
          }}
        >
          添加 Project
        </button>
      )}
    </>
  );
  return (
    <div className={mobile ? 'crd home mobile' : 'crd home'}>
      <aside className="col left" aria-label="所有 Coordinator">
        <header className="head" style={{ justifyContent: 'space-between' }}>
          <h1>Coordinator</h1>
          {navigation}
        </header>
        <div className="scroll lbody">
          {updateCard}
          {mobile && !list.loading && !list.error && (
            <>
              <MobileInbox inbox={mobile} />
              <h2>
                Coordinator <span>{lists.open.length}</span>
              </h2>
            </>
          )}
          <button
            style={mobile ? { position: 'static', width: '100%' } : undefined}
            ref={trigger}
            type="button"
            className={`newrow${picking ? ' on' : ''}`}
            aria-haspopup="menu"
            aria-expanded={picking}
            // Still focusable: Escape in the menu gives the focus back here while one is being made.
            aria-disabled={creating || undefined}
            onClick={() => {
              if (!creating) setPicking(!picking);
            }}
            onKeyDown={onKeyDown}
          >
            <Ic name="plus" />
            {creating ? '正在新建' : '新建 Coordinator'}
          </button>
          {createError && !atPick ? (
            <p className="cmd-err in-list" role="alert">
              {createError}
            </p>
          ) : null}
          <ReadNote state={list} what="Coordinator 列表" />
          {mobile && !projectList.loading && !projectList.error && !projects.length && (
            <p className="sec-empty">{emptyProjects}</p>
          )}
          {!list.loading && !list.error && lists.open.length === 0 && lists.ended.length === 0 ? (
            <p className="sec-empty">还没有 Coordinator。新建一个，对它说要做的事</p>
          ) : null}
          <div className="rows" role="group" aria-label="进行中">
            {lists.open.map((row) => (
              <HomeRow key={row.id} row={row} now={now} onOpen={onOpen} prefetch={prefetch} />
            ))}
          </div>
          {lists.ended.length > 0 ? (
            <>
              <button
                type="button"
                className={`foldrow${endedOpen ? ' open' : ''}`}
                aria-expanded={endedOpen}
                onClick={() => setEndedOpen(!endedOpen)}
              >
                {mobile ? '已结束' : '已 end'} · {lists.ended.length}
                <Ic name="chev" />
              </button>
              {endedOpen ? (
                <div className="rows" role="group" aria-label="已 end">
                  {lists.ended.map((row) => (
                    <HomeRow key={row.id} row={row} now={now} onOpen={onOpen} prefetch={prefetch} />
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      </aside>
      {!mobile && (
        <>
          <div className="split" />
          <main className="col center" aria-label="等你处理">
            <header className="head">
              <span className="ctitle">
                等你处理<span className="n">{inboxCount(inbox)}</span>
              </span>
            </header>
            <div className="scroll">
              <div className="inbox">
                {list.loading || list.error ? null : inbox.length === 0 ? (
                  <p className="empty">没有在等你的事</p>
                ) : null}
                {inbox.map((group) => (
                  <section key={group.id} className="ibg" aria-label={group.title}>
                    <button
                      type="button"
                      className="ibg-h"
                      onAuxClick={middleButton(group.id)}
                      onClick={() => onOpen(group.id)}
                      {...prefetch(group.id)}
                    >
                      <span>{group.title}</span>
                      <span className="c3">{group.project}</span>
                    </button>
                    <div className="rows">
                      {group.items.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          className="row ib-row"
                          onAuxClick={middleButton(group.id, item.target)}
                          onClick={() => onOpen(group.id, item.target)}
                          {...prefetch(group.id)}
                        >
                          <span className="ico">
                            {item.kind === 'flag' ? (
                              <span className="amber">
                                <Ic name="flag" />
                              </span>
                            ) : item.kind === 'question' ? (
                              <span className="si si-waiting_user" role="img" aria-label="等你回答" />
                            ) : item.kind === 'review' ? (
                              <span className="amber" role="img" aria-label="等你审阅">
                                {item.report ? <KindMark kind={item.report} waits named /> : <Ic name="doc" />}
                              </span>
                            ) : (
                              <span className="si si-error" role="img" aria-label="出错" />
                            )}
                          </span>
                          <span className="main">
                            <span className="t1">
                              {item.id ? <span className="kind">{item.id}</span> : null}
                              {item.title}
                            </span>
                            <span className="t2">{item.sub}</span>
                          </span>
                          <span className="tm">{item.ago}</span>
                        </button>
                      ))}
                    </div>
                    {group.more > 0 ? <p className="sec-empty">另有 {group.more} 条，进去看</p> : null}
                  </section>
                ))}
              </div>
            </div>
          </main>
        </>
      )}
      {picking ? (
        <>
          <button type="button" className="menu-back" aria-label="关掉菜单" onClick={close} />
          <div className="menu at-new" role="menu" aria-label="选项目" ref={menu} tabIndex={-1} onKeyDown={onKeyDown}>
            <p className="mcap">选一个项目，进到一个空的 Coordinator</p>
            {apiAvailable !== undefined && (
              <div className="space-y-2 border-b border-rule px-3 py-2 text-sm">
                <label className="flex flex-wrap items-center gap-2 font-semibold">
                  Provider
                  <select
                    value={provider}
                    disabled={creating}
                    onChange={(event) => setProvider(event.target.value === 'api' ? 'api' : 'subscription')}
                    className="min-h-8 rounded-md border border-input bg-card px-2 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="subscription">Claude 订阅</option>
                    <option value="api" disabled={!apiAvailable}>
                      Claude API
                    </option>
                  </select>
                </label>
                {providerStatus}
              </div>
            )}
            <details
              className="border-b border-rule px-3 py-2 text-sm"
              open={advanced}
              onToggle={(event) => setAdvanced(event.currentTarget.open)}
            >
              {/* Folded, it still says when the choice is not the default. */}
              <summary className="cursor-pointer font-semibold">
                高级
                {!advanced && routerMode && (routerMode === 'in-project' ? ' · 可以读项目' : ' · 不读项目')}
                {!advanced && notify !== undefined && (notify ? ' · 接收中途通知' : ' · 不接收中途通知')}
                {!advanced &&
                  messages !== undefined &&
                  (messages ? ' · 允许 Worker 互发消息' : ' · 不允许 Worker 互发消息')}
                {!advanced && routerModel && ' · 已单独选择模型'}
              </summary>
              <div className="space-y-3 pt-2">
                <RouterModeChoice value={routerMode} onChange={setRouterMode} disabled={creating} />
                <FeatureChoice item="messages" value={messages} onChange={setMessages} disabled={creating} />
                <FeatureChoice item="notify" value={notify} onChange={setNotify} disabled={creating} />
                <label className="block">
                  Coordinator 模型
                  <select
                    className="block w-full rounded-md border border-input bg-card p-1"
                    value={modelProject}
                    disabled={creating}
                    onChange={(event) => {
                      setModelProject(event.target.value);
                      setRouterModel(undefined);
                    }}
                  >
                    <option value="">按配置文件</option>
                    {projects
                      .filter((p) => !p.unavailable)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          为 {p.name} 单独选择
                        </option>
                      ))}
                  </select>
                </label>
                {modelProject && (
                  <ProjectPicker
                    key={modelProject}
                    projectId={modelProject}
                    value={routerModel}
                    disabled={creating}
                    onChange={setRouterModel}
                  />
                )}
              </div>
            </details>
            <ReadNote state={projectList} what="项目" />
            {!projectList.loading && !projectList.error && projects.length === 0 ? (
              <p className="minfo">{emptyProjects}</p>
            ) : null}
            {projects.map((project, index) => {
              const refused = atPick && project.id === picked;
              return (
                <Fragment key={project.id}>
                  <HoverTip tip={`${project.device} · ${project.path}`}>
                    <button
                      type="button"
                      role="menuitem"
                      className="mi"
                      autoFocus={index === firstPick}
                      disabled={project.unavailable !== null || (provider === 'api' && !apiAvailable)}
                      // One at a time. Not `disabled`: the focus stays on the pick, so Escape reaches the menu.
                      aria-disabled={creating || undefined}
                      aria-describedby={refused ? refusal : undefined}
                      onClick={(event) => {
                        if (creating) return;
                        // Safari does not focus a clicked button.
                        event.currentTarget.focus();
                        setPicked(project.id);
                        onCreate(project.id, {
                          ...(provider === 'api' && { provider }),
                          ...routerOverrides({
                            routerMode,
                            notify,
                            messages,
                            routerModel: project.id === modelProject ? routerModel : undefined,
                          }),
                        });
                      }}
                    >
                      <span className="pj">
                        <Ic name="folder" />
                        <span>{project.name}</span>
                      </span>
                      <span className="pj-w">{creating && project.id === picked ? '正在新建' : project.note}</span>
                    </button>
                  </HoverTip>
                  {refused ? (
                    <p id={refusal} className="cmd-err in-menu" role="alert">
                      {createError}
                    </p>
                  ) : null}
                </Fragment>
              );
            })}
          </div>
        </>
      ) : null}
    </div>
  );
}

function ProjectPicker({
  projectId,
  value,
  disabled,
  onChange,
}: {
  projectId: string;
  value?: CoordinatorModelChoice;
  disabled: boolean;
  onChange: (choice?: CoordinatorModelChoice) => void;
}) {
  const directory = useAgentDirectory(projectId);
  const preference = useStartPreference(projectId, true);
  return (
    <CoordinatorModelPicker
      directory={directory}
      disabled={disabled}
      value={value}
      file={preference.data && modelRow(preference.data.router.models)}
      changed={value !== undefined}
      onChoose={onChange}
    />
  );
}

function ReadNote({ state, what }: { state: ReadState; what: string }) {
  if (state.error)
    return (
      <p className="sec-empty" role="alert">
        <span className="red">
          读不到{what}：{state.error}
        </span>
        {state.onRetry ? (
          <button type="button" className="lnk" onClick={state.onRetry}>
            再读一次
          </button>
        ) : null}
      </p>
    );
  return state.loading ? (
    <p className="sec-empty" role="status">
      正在读{what}
    </p>
  ) : null;
}

function HomeRow({
  row,
  now,
  onOpen,
  prefetch,
}: {
  row: CoordinatorRow;
  now: Date;
  onOpen: (id: string) => void;
  prefetch: ReturnType<typeof useCoordinatorPrefetch>;
}) {
  const look = homeRow(row, now);
  const mute = row.state === 'ended' ? null : row.noticeMute;
  return (
    <button
      type="button"
      className="row"
      onAuxClick={middleButton(row.id)}
      onClick={() => onOpen(row.id)}
      {...prefetch(row.id)}
    >
      <span className="ico">
        <span className={`si si-${look.icon}`} aria-hidden="true" />
      </span>
      <span className="main">
        <span className={`t1${look.untitled || look.icon === 'ended' ? ' c2' : ''}`}>
          <MutedName mute={mute}>{look.title}</MutedName>
        </span>
        <span className="t2">
          {look.line}
          {look.wait ? <span className={`sep-dot ${look.wait.tone}`}>{look.wait.text}</span> : null}
          {look.marks.map((mark) => (
            <span key={mark} className="sep-dot whitespace-nowrap">
              {mark}
            </span>
          ))}
          <MuteWords mute={mute} />
        </span>
      </span>
      <span className="tm">{look.ago}</span>
    </button>
  );
}
