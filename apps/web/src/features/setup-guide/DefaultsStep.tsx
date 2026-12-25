import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useSetupDecision } from '@/app/queries.ts';
import { api, sync } from '@/app/runtime.ts';
import { ApiError } from '@/lib/api/client.ts';
import { privacyFault } from '@/lib/device-error.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { stepStatus } from '@/lib/setup-guide.ts';
import { useDeviceDirectory } from '../session/AgentSelector.tsx';
import type { AgentEntry, DeviceCoordinatorPreferenceResponse } from '@/lib/api/types.ts';
import { type DefaultsFile, defaultsRows, defaultsView } from '@/lib/setup-defaults.ts';
import { ModelFace } from '../coordinator/Models.tsx';
import { Ic } from '../coordinator/parts.tsx';
import { Btn, Group, LinkButton, StepPage, useGuide, useOffline } from './parts.tsx';
import { useDevicePreference } from './use-device-preference.ts';

export function DefaultsStep() {
  const { guide, go } = useGuide();
  const offline = useOffline();
  const id = guide.device?.id ?? '';
  const client = useQueryClient();
  const decide = useSetupDecision();
  const key = queryKeys.devicePreference(id);
  const read = useDevicePreference();
  // The preview takes the agents' last check as it is: look at them again first, or a login just made is missed.
  const recheck = useMutation({
    mutationFn: async () => {
      await api.listAgents(id, undefined, true);
      await client.invalidateQueries({ queryKey: key });
      sync.refreshSetupGuide();
    },
    retry: false,
  });
  const entries = useDeviceDirectory(offline ? undefined : id).data;
  const done = stepStatus(guide, 'defaults') === 'done';
  return (
    <DefaultsView
      read={recheck.isPending ? undefined : read.data}
      entries={entries}
      error={recheck.error?.message ?? (read.data ? null : read.error?.message)}
      done={done}
      saving={decide.isPending}
      failed={decide.error && writeFault(decide.error, guide.device?.name)}
      onRecheck={() => recheck.mutate()}
      onUse={() =>
        done
          ? go('phone')
          : decide.mutate(
              { action: 'confirm_defaults' },
              // What refused it may be what the preview shows since: a file that appeared, a login that ran out.
              { onSuccess: () => go('phone'), onError: () => void client.invalidateQueries({ queryKey: key }) },
            )
      }
    />
  );
}

/** What the device said, and where macOS holds it, what to click there. */
function writeFault(error: Error, device: string | undefined): string {
  const held = error instanceof ApiError ? privacyFault(error, device, '试') : undefined;
  return held ? `${held.title}。${held.hint}` : error.message;
}

interface DefaultsProps {
  read: DeviceCoordinatorPreferenceResponse | undefined;
  /** The agents on the device, for the models' names. */
  entries?: AgentEntry[];
  /** It could not be read at all. */
  error?: string | null;
  /** Confirmed before, and the file is there. */
  done?: boolean;
  /** The file is being written. */
  saving?: boolean;
  /** Why it was not. */
  failed?: string | null;
  onUse: () => void;
  onRecheck: () => void;
}

/** 第 3 步: which work goes to which model, confirmed once. Changing it is the Coordinator's to do later. */
function DefaultsView({ read, entries, error, done = false, saving = false, failed, onUse, onRecheck }: DefaultsProps) {
  const { guide } = useGuide();
  const offline = useOffline();
  const view = defaultsView(read);
  const refused = view.file?.kind === 'new' ? failed : null;
  const rows = defaultsRows(read);
  const ready = view.foot.ready && !saving;
  return (
    <StepPage
      title="什么活，用什么模型"
      lede={view.lede}
      offline={offline}
      foot={{
        red: !!refused || !!error,
        why: error
          ? `没有查到：${error}`
          : refused
            ? '配置文件没写进去，这一步还没完成'
            : view.foot.why,
        acts: error ? (
          <Btn onClick={onRecheck}>再查一次</Btn>
        ) : (
          <Btn kind={ready ? 'go' : ''} disabled={!ready} onClick={onUse}>
            {saving ? '正在保存…' : refused ? '再试一次' : done ? '继续' : '就用这些'}
          </Btn>
        ),
      }}
    >
      <Group
        name="Coordinator 和它派出的 Worker"
        aside={view.recheck && <LinkButton onClick={onRecheck}>重新检查</LinkButton>}
      >
        <table className="sg-table">
          <tbody>
            {rows.map(({ work, role, choice }, i) => (
              <tr key={role} className={i === 0 ? 'sum' : undefined}>
                <td>{work}</td>
                <td>{role}</td>
                <td>
                  {choice === undefined ? (
                    <span className="sg-skel" />
                  ) : choice === null ? (
                    <span className="red">没有能用的模型</span>
                  ) : (
                    <ModelFace choice={choice} entries={entries} />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Group>
      {view.file && <FileCard file={view.file} failed={refused} text={guide.preferenceText} onRecheck={onRecheck} />}
    </StepPage>
  );
}

function FileCard({
  file,
  failed,
  text,
  onRecheck,
}: {
  file: DefaultsFile;
  failed?: string | null;
  text: string;
  onRecheck: () => void;
}) {
  const { go } = useGuide();
  const [shown, setShown] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  // The button is always in sight, the reason is under the table.
  useEffect(() => {
    if (failed) root.current?.scrollIntoView({ block: 'nearest' });
  }, [failed]);
  const card = (red: boolean, act: ReactNode, words: ReactNode, more?: ReactNode) => (
    <div ref={root} className={`sg-file${red ? ' red' : ''}`} data-kind={file.kind}>
      <Ic name="doc" />
      <code>{file.path}</code>
      {act ?? <span />}
      {words}
      {more}
    </div>
  );
  const recheck = <LinkButton onClick={onRecheck}>重新检查</LinkButton>;
  switch (file.kind) {
    case 'new':
      if (failed)
        return card(
          true,
          null,
          <p role="alert">
            <span className="red">没写进去：{failed}</span>
          </p>,
        );
      return card(
        false,
        <LinkButton aria-expanded={shown} onClick={() => setShown(!shown)}>
          {shown ? '收起' : '看看内容'}
        </LinkButton>,
        <p>点「就用这些」会新建这个文件，写进整份配置，没登录的几家也在里面。第 6 步会带你试着改一次。</p>,
        shown && <pre className="sg-yaml">{text}</pre>,
      );
    case 'kept':
      return card(false, null, <p>你已经有这个文件，上面的表是按它算出来的。Vibench 不会改它。</p>);
    case 'broken':
      return card(
        true,
        recheck,
        <p>
          <span className="red">{file.problems}</span>{' '}
          这份文件暂时用不上，上面的表是内置配置。可以先继续，第一个 Coordinator 会先提出帮你修好它。
        </p>,
      );
    case 'unreadable':
      return card(
        true,
        recheck,
        <p>
          <span className="red">读不了这个文件：{file.problems}</span> 上面的表是内置配置。文件已经在那里，所以不会新建。
        </p>,
      );
    case 'no_model':
      return card(
        true,
        file.login ? recheck : null,
        <div style={{ gridColumn: '2 / -1' }}>
          <ul className="sg-code">
            {file.problems.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <span className="sg-act">
            {file.login ? (
              <Btn kind="go" onClick={() => go('agents')}>
                去登录
              </Btn>
            ) : (
              <Btn kind="go" onClick={onRecheck}>
                重新检查
              </Btn>
            )}
          </span>
        </div>,
      );
  }
}
