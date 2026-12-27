import type { UseQueryResult } from '@tanstack/react-query';
import { useId } from 'react';
import { useClaudeApiCredentials } from '@/app/queries.ts';
import { CoordinatorModelPicker } from '@/features/coordinator/Models.tsx';
import {
  ConfigNote,
  COORDINATOR_ABOUT,
  CoordinatorNote,
  Faults,
  FilePath,
  Group,
  Guidelines,
  GuidelinesNote,
  Line,
  Row,
  useNote,
  WorkerGroup,
  WorkerNote,
} from '@/features/coordinator/preference.tsx';
import { useDeviceDirectory } from '@/features/session/AgentSelector.tsx';
import { plainModel } from '@/lib/agent-picker.ts';
import type { AgentEntry, CoordinatorPreference, DeckProject } from '@/lib/api/types.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { apiProblem, COORDINATOR_PROVIDER_CHOICE, type StartDraft } from '@/lib/deck-composer.ts';
import { deviceErrorWords } from '@/lib/device-error.ts';
import { ApiError } from '@/lib/api/client.ts';
import {
  changeSummary,
  ITEM_NAMES,
  type ModelRow,
  modelRow,
  MESSAGES_OPTIONS,
  NOTIFY_OPTIONS,
  optionWords,
  READ_OPTIONS,
  type StartItem,
  startSource,
  type TwoOptions,
} from '@/lib/start-preference.ts';

export function useStartDirectory(project: DeckProject | undefined) {
  const credentials = useClaudeApiCredentials();
  const directory = useDeviceDirectory(project?.deviceId, project?.id);
  const error = credentials.error ?? directory.error;
  const apiBlock = !project
    ? '先选 Project，再选择 Provider 和模型。'
    : error
      ? '无法检查 Claude API，' + errorWords(error)
      : credentials.isPaused || directory.isPaused
        ? '连接中断，无法检查 Claude API。'
        : apiProblem(
            credentials.isFetching ? undefined : credentials.data,
            directory.isFetching ? undefined : directory.data,
          );
  return {
    directory,
    apiBlock,
    low: !!credentials.data?.balanceLowAt,
    checking: credentials.isFetching || directory.isFetching,
    refresh: () => {
      void credentials.refetch();
      if (project) void directory.refetch();
    },
  };
}

type Edit = (patch: Partial<StartDraft>) => void;
type Status = ReturnType<typeof useStartDirectory>;

/** Why the files could not be read, with the device's own errors in the page's words. */
function readWords(read: UseQueryResult<CoordinatorPreference>, device: string | undefined): string | undefined {
  const { error } = read;
  if (error instanceof ApiError)
    return deviceErrorWords(error, { device, retry: '读一次' })?.title ?? errorWords(error);
  return error ? errorWords(error) : read.isPaused ? '连接中断' : undefined;
}

/**
 * 选项 under the composer (kb/plans/2026-12-16-start-options/index.md): which config file this start uses
 * and what it says, the Coordinator's settings and the Workers' apart. Three of them can be changed for
 * this start; those changed turn blue and are named on a bar that is there only then.
 */
export function StartOptions({
  draft,
  edit,
  status,
  read,
  changed,
}: {
  draft: StartDraft;
  edit: Edit;
  status: Status;
  /** The settings a start would use now (useStartPreference). */
  read: UseQueryResult<CoordinatorPreference>;
  changed: readonly StartItem[];
}) {
  if (!draft.projectId)
    return (
      <div className="dk-start-options pf">
        <Line>先选 Project，才知道用哪份配置文件</Line>
      </div>
    );
  const failed = readWords(read, status.directory.device);
  const loading = !read.data && !failed;
  const summary = changeSummary(changed);
  return (
    <div className="dk-start-options pf">
      <Source read={read} failed={failed} />
      {loading ? (
        <div className="pf-rows" aria-hidden>
          {['模型', ITEM_NAMES.read, ITEM_NAMES.notify, ITEM_NAMES.messages].map((name) => (
            <Row key={name} name={name}>
              <i className="dk-so-blank" />
            </Row>
          ))}
        </div>
      ) : (
        <>
          {changed.length > 0 && (
            <div className="pf-bar" role="status">
              <span>
                <b>{summary.count}</b>：{summary.names}。只对这次开工生效，不写回文件
              </span>
              <button
                type="button"
                className="pf-link"
                onClick={() =>
                  edit({ routerModel: undefined, routerMode: undefined, notify: undefined, messages: undefined })
                }
              >
                全部恢复
              </button>
            </div>
          )}
          <CoordinatorRows draft={draft} edit={edit} status={status} preference={read.data} changed={changed} />
          {read.data && (
            <WorkerGroup
              preference={read.data}
              entries={status.directory.data}
              note={<WorkerNote>这两项这里只能看。想换的话，开工后直接告诉 Coordinator。</WorkerNote>}
            />
          )}
        </>
      )}
    </div>
  );
}

function Source({ read, failed }: { read: UseQueryResult<CoordinatorPreference>; failed: string | undefined }) {
  const source = read.data && startSource(read.data);
  const { button, note } = useNote(
    '配置文件',
    <ConfigNote why={source?.why ?? ''}>在这里改的只对这次开工生效，不写回文件。</ConfigNote>,
  );
  const line = source?.line ?? (failed ? '读不到配置文件：' + failed : '正在读配置文件…');
  return (
    <>
      <Line
        acts={
          (source || failed) && (
            <button type="button" className="pf-link" disabled={read.isFetching} onClick={() => void read.refetch()}>
              {read.isFetching ? '正在读…' : source ? '重新读取' : '再读一次'}
            </button>
          )
        }
      >
        <span className={!source && failed ? 'red' : undefined} role={!source && failed ? 'alert' : undefined}>
          {line}
        </span>{' '}
        {source && <FilePath path={source.path}>{button}</FilePath>}
      </Line>
      {source && failed && <p className="pf-say red">重新读取没成功，下面是上次读到的：{failed}</p>}
      {source && <Faults faults={source.faults} />}
      {!source && (
        <p className="pf-say">
          {failed ? '连上以后再读一次。也可以先在下面指定，没指定的开工时按配置文件。' : '不用等它，可以直接开工。'}
        </p>
      )}
      {source && note}
    </>
  );
}

function CoordinatorRows({
  draft,
  edit,
  status,
  preference,
  changed,
}: {
  draft: StartDraft;
  edit: Edit;
  status: Status;
  preference: CoordinatorPreference | undefined;
  changed: readonly StartItem[];
}) {
  const { directory } = status;
  const router = preference?.router;
  const file = router && modelRow(router.models);
  const model = changed.includes('model');
  return (
    <Group
      name="Coordinator"
      about={COORDINATOR_ABOUT}
      note={<CoordinatorNote>配置文件没写的项，用内置的默认值。</CoordinatorNote>}
    >
      <Row name="模型">
        <CoordinatorModelPicker
          directory={directory}
          disabled={!directory.deviceId || !!draft.pending}
          value={draft.routerModel}
          file={file}
          changed={model}
          onChoose={(routerModel) => edit({ routerModel })}
        />
        {model ? (
          <Original
            words={
              file && (file.kind === 'none' ? `配置文件里的 ${file.text}` : `原来是 ${fileModel(file, directory.data)}`)
            }
            restore={() => edit({ routerModel: undefined })}
          />
        ) : !draft.routerModel && file?.kind === 'none' ? (
          <span className="red">选一个能用的才能开工</span>
        ) : !draft.routerModel && file?.kind === 'unchecked' ? (
          <span className="pf-hint">还没拿到这台设备的模型列表，开工时再核对</span>
        ) : null}
      </Row>
      {COORDINATOR_PROVIDER_CHOICE && <ProviderRow draft={draft} edit={edit} status={status} />}
      <Switch
        name={ITEM_NAMES.read}
        options={READ_OPTIONS}
        value={draft.routerMode && draft.routerMode === 'in-project'}
        file={router?.readProject}
        changed={changed.includes('read')}
        onChange={(value) => edit({ routerMode: value === undefined ? undefined : value ? 'in-project' : 'isolated' })}
      />
      <Switch
        name={ITEM_NAMES.notify}
        options={NOTIFY_OPTIONS}
        value={draft.notify}
        file={router?.notify}
        changed={changed.includes('notify')}
        onChange={(notify) => edit({ notify })}
      />
      <Switch
        name={ITEM_NAMES.messages}
        options={MESSAGES_OPTIONS}
        value={draft.messages}
        file={router?.workerMessages}
        changed={changed.includes('messages')}
        onChange={(messages) => edit({ messages })}
      />
      {preference && (
        <Guidelines
          text={preference.guidelines}
          note={
            <GuidelinesNote>
              它是写在配置文件里的一整段文字，所以这里只能看。想改的话，开工后直接告诉
              Coordinator：可以只改这一次，也可以让它写回配置文件。
            </GuidelinesNote>
          }
        />
      )}
    </Group>
  );
}

const fileModel = (file: ModelRow, entries: AgentEntry[] | undefined) =>
  file.kind === 'runs' ? `${plainModel(file.choice, entries)} · ${file.choice.effort ?? '默认 effort'}` : file.text;

/** Beside a setting changed here: what the file says (when it is known), and back to it. */
function Original({ words, restore }: { words: string | undefined; restore: () => void }) {
  return (
    <span className="pf-hint">
      {words && <span>{words}</span>}
      <button type="button" className="pf-link" onClick={restore}>
        恢复
      </button>
    </span>
  );
}

/** Two choices, one of them the file's. Choosing the file's own again is taking the change back. */
function Switch({
  name,
  options,
  value,
  file,
  changed,
  onChange,
}: {
  name: string;
  options: TwoOptions;
  value: boolean | undefined;
  /** What the file says; undefined while it is not known. */
  file: boolean | undefined;
  changed: boolean;
  onChange: (value?: boolean) => void;
}) {
  const id = useId();
  const now = value ?? file;
  return (
    <Row name={name} id={id}>
      <span className="dk-so-switch" role="radiogroup" aria-labelledby={id} data-changed={changed || undefined}>
        {options.map(([option, label]) => (
          <label key={label}>
            <input
              type="radio"
              name={id}
              className="sr-only"
              checked={now === option}
              onChange={() => onChange(option === file ? undefined : option)}
            />
            <span>{label}</span>
          </label>
        ))}
      </span>
      {changed ? (
        <Original
          words={file === undefined ? undefined : `原来是「${optionWords(options, file)}」`}
          restore={() => onChange()}
        />
      ) : now === undefined ? (
        <span className="pf-hint">按配置文件</span>
      ) : null}
    </Row>
  );
}

/** Claude 订阅 or Claude API. Not shown now (COORDINATOR_PROVIDER_CHOICE). */
function ProviderRow({ draft, edit, status }: { draft: StartDraft; edit: Edit; status: Status }) {
  const { directory, apiBlock, low, checking, refresh } = status;
  return (
    <Row name="Provider">
      <select
        aria-label="Coordinator 的 Provider"
        value={draft.provider}
        disabled={!directory.deviceId}
        onChange={(event) => edit({ provider: event.target.value === 'api' ? 'api' : 'subscription' })}
      >
        <option value="subscription">Claude 订阅</option>
        <option value="api" disabled={!!apiBlock}>
          Claude API
        </option>
      </select>
      {(apiBlock || low) && (
        <span className="pf-hint" role="status">
          {apiBlock ?? 'Claude API 最近余额不足。'}
          {apiBlock && directory.deviceId && !checking && (
            <button type="button" className="pf-link" onClick={refresh}>
              重新检查
            </button>
          )}
        </span>
      )}
    </Row>
  );
}
