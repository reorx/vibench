import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { middleButton } from '@/features/coordinator/window.ts';
import { paths } from '@/app/paths.ts';
import { useProjects } from '@/app/queries.ts';
import { api, sync } from '@/app/runtime.ts';
import { composerKey } from '@/lib/deck-composer.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { AGENT_NAMES } from '@/lib/devices.ts';
import { ApiError } from '@/lib/api/client.ts';
import { firstAsk, guideProject, PROJECT_KEPT, stepStatus } from '@/lib/setup-guide.ts';
import { Ic } from '../coordinator/parts.tsx';
import { Btn, LinkButton, StepPage, useGuide, useOffline } from './parts.tsx';
import { useDevicePreference } from './use-device-preference.ts';
import { useKept } from './use-kept.ts';
import '../deck/start-composer.css';

/** 第 6 步, before it starts; from then on the user is on the Coordinator's own page (FirstRunStrip.tsx). */
export function FirstRunStep() {
  const { guide, go } = useGuide();
  const navigate = useNavigate();
  const offline = useOffline();
  const [chosen] = useKept(PROJECT_KEPT, '');
  const project = guideProject(useProjects().data, guide.device?.id, chosen);
  // The one the Coordinator starts with, by the configuration just confirmed.
  const lead = useDevicePreference().data?.models?.coordinator.agent;
  const runner = lead && AGENT_NAMES[lead];
  const folder = project?.git === false;
  const [text, setText] = useKept('first-ask', project ? firstAsk(project.git) : '');
  // One that opened without the guide hearing of it: pressing again must not open a second.
  const [opened, setOpened] = useKept('first-run', '');
  const [again, setAgain] = useState(false);
  const start = useMutation({
    mutationFn: async () => {
      let id = opened;
      if (!id) {
        id = (await sync.deck.start({ projectId: project!.id, text, issueIds: [] })).coordinator.summary.id;
        setOpened(id);
      }
      sync.storeSetupGuide(await api.decideSetupGuide({ action: 'start_first_run', coordinatorId: id }));
      return id;
    },
    retry: false,
    onSuccess: (id) => {
      setOpened('');
      void navigate(paths.coordinator(id));
    },
  });
  const running = guide.firstCoordinatorId;
  const ready = !!project && !offline && !!text.trim() && !start.isPending;
  const submit = () => {
    if (ready) start.mutate();
  };
  if (running && stepStatus(guide, 'first_run') === 'done')
    return (
      <StepPage
        title="第一个 Coordinator 跑通了"
        lede="以后在首页写一句话就能开工。"
        foot={{
          acts: (
            <>
              <Btn
                kind="quiet"
                onAuxClick={middleButton(running)}
                onClick={() => void navigate(paths.coordinator(running))}
              >
                去看结果
              </Btn>
              <Btn kind="go" onClick={() => go('app')}>
                继续
              </Btn>
            </>
          ),
        }}
      />
    );
  if (running && !again)
    return (
      <StepPage
        title="第一个 Coordinator 已经开始了"
        lede="等它派出的 Worker 交了结果、它也回了话，这一步就完成了。"
        foot={{
          acts: (
            <>
              <span className="why">上次开始的还没有结果。</span>
              <Btn kind="quiet" onClick={() => setAgain(true)}>
                重新开始一个
              </Btn>
              <Btn
                kind="go"
                onAuxClick={middleButton(running)}
                onClick={() => void navigate(paths.coordinator(running))}
              >
                去看进展
              </Btn>
            </>
          ),
        }}
      />
    );
  return (
    <StepPage
      title="跑起第一个 Coordinator"
      lede="你对 Coordinator 说要做什么，它派 Worker 去做，再把结果带回来。下面这段话已经替你写好，可以改。"
      offline={offline}
      foot={{
        why: `会用掉一点${runner ? ` ${runner} ` : ' Agent '}的额度。这一步不能跳过，跑过一次才知道前面都设对了。`,
      }}
    >
      <fieldset className="dk-start-box" disabled={start.isPending}>
        <div className="dk-start-tags">
          {project ? (
            <span className="dk-start-tag">
              <span title={project.path}>{project.name}</span>
            </span>
          ) : (
            <span className="dk-start-hint">
              还没有 Project。<LinkButton onClick={() => go('project')}>先添加一个</LinkButton>
            </span>
          )}
        </div>
        <textarea
          rows={3}
          aria-label="对 Coordinator 说的话"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (composerKey(event.nativeEvent) !== 'start') return;
            event.preventDefault();
            submit();
          }}
        />
        <div className="dk-start-tools">
          <span className="dk-start-space" />
          <button type="button" className="dk-start-go" disabled={!ready} onClick={submit}>
            {start.isPending ? '正在开始…' : '开始'} <kbd aria-hidden>↵</kbd>
          </button>
        </div>
      </fieldset>
      {start.error && (
        <p className="dk-start-hint red" role="alert">
          {startFault(start.error)}
        </p>
      )}
      <ol className="sg-plan">
        <li>
          <span>
            <Ic name="bot" />
          </span>
          <span>
            <b>派一个 Worker 去读{folder ? '文件夹' : '仓库'}。</b>你能在旁边看它读到哪了。
          </span>
        </li>
        <li>
          <span>
            <Ic name="in" />
          </span>
          <span>
            <b>把结果带回来。</b>{folder ? '文件夹里有些什么、是怎么组织的。' : '这个仓库做什么、怎么运行、怎么跑测试。'}
          </span>
        </li>
        <li>
          <span>
            <Ic name="ask" />
          </span>
          <span>
            <b>问你要不要改配置。</b>不改也行，不影响设置完成。
          </span>
        </li>
      </ol>
    </StepPage>
  );
}

function startFault(error: Error): string {
  const unknown = !(error instanceof ApiError) || ['outcome_unknown', 'network_error'].includes(error.code);
  return unknown
    ? '不知道开成了没有。先去首页看看有没有新的 Coordinator，没有再点「开始」。'
    : `没有开始：${errorWords(error)}`;
}
