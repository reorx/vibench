import { type Ref, useState } from 'react';
import type { AgentEntry, CoordinatorGuidelinesInput, CoordinatorMeta } from '@/lib/api/types.ts';
import { commandFailure } from '@/lib/coordinator-error.ts';
import {
  checkWords,
  coordinatorModel,
  legacySettings,
  midwayChanges,
  overrideMark,
  readingHint,
  reloadedWords,
} from '@/lib/running-preference.ts';
import type { CoordinatorSession } from '@/lib/session-facts.ts';
import {
  ITEM_NAMES,
  modelRow,
  MESSAGES_OPTIONS,
  NOTIFY_OPTIONS,
  optionWords,
  READ_OPTIONS,
  startSource,
  type TwoOptions,
} from '@/lib/start-preference.ts';
import { modelInWords } from '@/lib/labels.ts';
import { type HoldsWords, OwnGuidelines } from './OwnGuidelines.tsx';
import {
  ConfigNote,
  COORDINATOR_ABOUT,
  CoordinatorNote,
  Faults,
  FilePath,
  Group,
  Guidelines,
  GuidelinesNote,
  Hint,
  Line,
  QuotaAlertRules,
  ReadModel,
  Row,
  useNote,
  WorkerGroup,
  WorkerNote,
} from './preference.tsx';

/**
 * The settings a Coordinator runs on: the guidelines of its own, which are changed here, and what its file says,
 * read only: the same groups as the start options, with what differs from the file in blue and since when.
 * `session`: the one at work, to say what it does not follow yet; null after an End.
 */
export function PreferenceSection({
  meta,
  switchRequested,
  session,
  entries,
  reload,
  saveGuidelines,
  holds,
}: {
  meta: CoordinatorMeta;
  switchRequested?: boolean;
  session: CoordinatorSession | null;
  entries: AgentEntry[] | undefined;
  /** Reads the files again; gives the settings it took back. Not after an End. */
  reload?: () => Promise<string[]>;
  /** Replaces its own guidelines. Not after an End. */
  saveGuidelines?: (input: CoordinatorGuidelinesInput) => Promise<unknown>;
  holds?: Ref<HoldsWords>;
}) {
  const { preference, routerMode, features } = meta;
  // Opened before there were config files: no settings of a file, or such settings with changes made on the way.
  const legacy = !preference?.files.length;
  const source = legacy ? null : startSource(preference, true);
  const overrides = preference?.overrides ?? [];
  const settings = preference ?? legacySettings(meta);
  const changes = midwayChanges(overrides, legacy);
  const mark = (path: string) => overrideMark(overrides, path);
  const about = useNote(
    '配置文件',
    <ConfigNote why={source?.why ?? ''}>
      改了文件，点「重新读取」才用上。Coordinator 的模型和读项目从它的下一条会话起生效，Worker
      的只影响之后新开的。这个 Coordinator 自己的 Guidelines、开工时选的和你用「换个模型」选的会保留，中途改的会取消。
    </ConfigNote>,
  );
  const [result, setResult] = useState<{ text: string; failed: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  const { router } = meta.defaults;
  const read = () => {
    setPending(true);
    setResult(null);
    reload!()
      .then(
        (dropped) =>
          setResult({
            text:
              legacy && !dropped.length
                ? '已改用配置文件'
                : reloadedWords(dropped, overrides, router.model ? modelInWords(router.agent, router.model) : ''),
            failed: false,
          }),
        (error: unknown) => setResult({ text: commandFailure('reload', error), failed: true }),
      )
      .finally(() => setPending(false));
  };
  const { hours, checks, files, mute, worktree } = checkWords(meta.checks);
  const alertRules = preference?.quotaAlerts ?? [];
  const model = coordinatorModel(modelRow(settings.router.models), {
    session,
    switchRequested,
    mode: routerMode,
    mark: mark('router.models'),
    entries,
  });
  return (
    <section aria-label="配置">
      <OwnGuidelines lines={meta.ownGuidelines} save={saveGuidelines} holds={holds} />
      {(saveGuidelines || meta.ownGuidelines.length > 0) && <hr />}
      <Line
        acts={
          reload && (
            <button type="button" className="pf-link" disabled={pending} onClick={read}>
              {pending ? '正在读…' : legacy ? '改用配置文件' : '重新读取'}
            </button>
          )
        }
      >
        {source ? (
          <>
            {source.line} <FilePath path={source.path}>{about.button}</FilePath>
          </>
        ) : (
          '这是有配置文件之前开的，用的是当时的设置'
        )}
      </Line>
      {source && about.note}
      {result && (
        <p className={result.failed ? 'pf-say red' : 'pf-say'} role={result.failed ? 'alert' : 'status'}>
          {result.text}
        </p>
      )}
      {source && <Faults faults={source.faults} />}
      {changes && (
        <div className="pf-bar">
          <span>{changes}</span>
        </div>
      )}
      <Group
        name="Coordinator"
        about={COORDINATOR_ABOUT}
        note={
          <CoordinatorNote>
            <b>定期检查</b>：系统定时看一遍没做完的 Task、开着的 Flag 和交给你看的文件，把停了太久的、你一直没打开过的告诉
            Coordinator。Flag 和文件只在工作时段里看，时间按运行 Vibench 的那台电脑算。<b>额度提醒</b>：Agent 的 7
            天额度低于你定的线时，把你写的要求告诉 Coordinator，配置文件里写了才有。<b>worktree 回收</b>：这个 Coordinator
            建的 worktree 太久没人用，系统就删掉它的目录和分支，里面的 tmp/ 会留一份。想改这几项，改配置文件里的{' '}
            <code>work_hours</code>、<code>checks</code>、<code>quota_alerts</code> 和 <code>worktrees</code>
            ，再点「重新读取」。其他几项直接告诉 Coordinator 就行。
          </CoordinatorNote>
        }
      >
        <Row name="模型">
          <ReadModel row={model.row} entries={entries} own={!!mark('router.models')} />
          <Hint words={[model.hint]} />
        </Row>
        <Setting
          name={ITEM_NAMES.read}
          options={READ_OPTIONS}
          value={routerMode === 'in-project'}
          own={!!mark('router.readProject')}
          hint={readingHint(routerMode, session, mark('router.readProject'))}
        />
        <Setting
          name={ITEM_NAMES.notify}
          options={NOTIFY_OPTIONS}
          value={features.notify_router}
          own={!!mark('router.notify')}
          hint={mark('router.notify')}
        />
        <Setting
          name={ITEM_NAMES.messages}
          options={MESSAGES_OPTIONS}
          value={features.worker_messages}
          own={!!mark('router.workerMessages')}
          hint={mark('router.workerMessages')}
        />
        <Row name="工作时段">
          {hours ? <span className="pf-value">{hours}</span> : <Hint words={['没有设，不检查 Flag 和文件']} />}
        </Row>
        <Row name="定期检查">
          <span className="pf-value">{checks}</span>
          {files && <span className="pf-value">{files}</span>}
          <Hint words={[mute]} />
        </Row>
        <Row name="worktree 回收">
          <span className="pf-value">{worktree}</span>
          <Hint words={['还有没合入的提交或没提交的文件就不回收，让 Coordinator 处理']} />
        </Row>
        {alertRules.length > 0 && <QuotaAlertRules rules={alertRules} on={features.quota_alerts} />}
        {preference && (!legacy || preference.guidelines) && (
          <Guidelines
            text={preference.guidelines}
            mark={mark('guidelines')}
            note={
              <GuidelinesNote>
                这里的来自配置文件，用同一份文件的 Coordinator 都照着做。只想改这一个 Coordinator，用上面的「只在这个 Coordinator 的 Guidelines」；都要改，就改配置文件，再点「重新读取」。
              </GuidelinesNote>
            }
          />
        )}
      </Group>
      <WorkerGroup
        preference={settings}
        entries={entries}
        mark={mark}
        note={<WorkerNote>想换的话，直接告诉 Coordinator。只影响之后新开的 Worker，正在跑的不变。</WorkerNote>}
      />
    </section>
  );
}

function Setting({
  name,
  options,
  value,
  own,
  hint,
}: {
  name: string;
  options: TwoOptions;
  value: boolean;
  own: boolean;
  hint: string | undefined;
}) {
  return (
    <Row name={name}>
      <span className={own ? 'pf-own' : 'pf-value'}>{optionWords(options, value)}</span>
      <Hint words={[hint]} />
    </Row>
  );
}
