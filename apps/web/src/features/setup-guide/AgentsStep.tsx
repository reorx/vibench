import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { v1 } from '@/app/paths.ts';
import { useDevices } from '@/app/queries.ts';
import { agentsFoot, COORDINATOR_NOTE, folded, type GuideAgent, type GuideAgentRow, LOGIN } from '@/lib/setup-guide.ts';
import { providerMark } from '../agents/ProviderLogo.tsx';
import { Ic } from '../coordinator/parts.tsx';
import { Btn, Cmd, Group, LinkButton, StepPage, useDeviceWords, useGuide } from './parts.tsx';
import { useGuideAgents, useRecheckOnReturn } from './use-guide-agents.ts';

/** 第 2 步: at least one agent that can run a Coordinator. */
export function AgentsStep() {
  const { go } = useGuide();
  const device = useDeviceWords();
  const agents = useGuideAgents();
  useRecheckOnReturn(agents);
  const { rows, offline, checking, recheck } = agents;
  const foot = agentsFoot(rows);
  return (
    <StepPage
      title="登录你平时用的 Agent"
      lede="一个就够。登录了几个，Coordinator 就按活儿从里面挑。"
      offline={offline}
      foot={{
        why: foot.why,
        acts: (
          <Btn kind={foot.ready ? 'go' : ''} disabled={!foot.ready} onClick={() => go('defaults')}>
            继续
          </Btn>
        ),
      }}
    >
      <Group
        name={`「${device}」上的 Agent`}
        aside={!checking && !offline && <LinkButton onClick={recheck}>重新检查</LinkButton>}
      >
        {rows.map((row) => (
          <AgentRow key={row.agent} row={row} device={device} folded={folded(row, rows)} />
        ))}
      </Group>
    </StepPage>
  );
}

function Mark({ agent }: { agent: GuideAgent }) {
  const mark = providerMark(agent)!;
  return (
    <svg className="sg-logo" viewBox={mark.viewBox} fill="currentColor" aria-hidden="true">
      <path d={mark.d} />
    </svg>
  );
}

const STATE_WORDS: Record<Exclude<GuideAgentRow['state'], 'ready' | 'checking' | 'privacy'>, string> = {
  api_key: '只有 API Key',
  logged_out: '没登录',
  missing: '没装',
  paused: '暂停中',
  unanswered: '没有答复',
};

function AgentRow({ row, device, folded }: { row: GuideAgentRow; device: string; folded: boolean }) {
  const { go } = useGuide();
  const { agent, name, state } = row;
  const [open, setOpen] = useState(false);
  const shut = folded && !open;
  const act = (): [ReactNode, string] => {
    switch (state) {
      case 'ready':
        return [
          <>
            <Ic name="check" />
            可用
          </>,
          'on',
        ];
      case 'checking':
        return [
          <>
            <span className="si si-working" />
            正在检查
          </>,
          '',
        ];
      case 'privacy':
        return [<Btn onClick={() => go('permissions')}>去第 1 步允许</Btn>, ''];
      default:
        return [
          <>
            {STATE_WORDS[state]}
            {shut && (
              <LinkButton aria-label={`怎么装 ${name}`} onClick={() => setOpen(true)}>
                怎么装
              </LinkButton>
            )}
          </>,
          'muted',
        ];
    }
  };
  const [words, tone] = act();
  return (
    <div className={`sg-row agent${shut ? ' off' : ''}`} role="group" aria-label={name} data-state={state}>
      <span className="mark">
        <Mark agent={agent} />
      </span>
      <div className="name">{name}</div>
      <div className={`act ${tone}`}>{words}</div>
      {!shut && <Help row={row} device={device} />}
    </div>
  );
}

const INSTALL: Record<GuideAgent, ReactNode> = {
  claude: (
    <>
      <p className="wide">
        在终端里运行，装好后再运行 <code>claude</code>，按提示登录。
      </p>
      <Cmd text="curl -fsSL https://claude.ai/install.sh | bash" />
    </>
  ),
  codex: (
    <>
      <p className="wide">
        在终端里运行，装好后再运行 <code>codex login</code>。
      </p>
      <Cmd text="npm install -g @openai/codex" />
    </>
  ),
  agy: (
    <p className="wide">
      先装 Antigravity CLI，再运行 <code>agy login</code>。
      <a className="sg-link" href="https://antigravity.google/docs/cli/install" target="_blank" rel="noreferrer">
        安装说明
      </a>
    </p>
  ),
};

/** What to do about it, or what it is when it works. */
function Help({ row: { agent, name, state, meta, reason }, device }: { row: GuideAgentRow; device: string }) {
  const note = COORDINATOR_NOTE[agent];
  switch (state) {
    case 'checking':
      return null;
    case 'ready':
      return (
        <>
          <p className="wide sg-meta">{meta}</p>
          {note && <p className="wide sg-after">{note}</p>}
        </>
      );
    case 'missing':
      return INSTALL[agent];
    case 'logged_out':
      return (
        <>
          <p className="wide">已经装好了，还差登录。在「{device}」的终端里运行，按提示登录：</p>
          <Cmd text={LOGIN[agent]} />
          {agent === 'claude' && (
            <p className="wide sg-after">
              没有订阅？
              <Link className="sg-link" to={v1.agents()}>
                改用 API Key
              </Link>
              ，它只能跑单独开的 Issue。
            </p>
          )}
        </>
      );
    case 'api_key':
      return (
        <>
          <p className="wide">
            单独开的 Issue 能用它跑，Coordinator 还不行。在终端里登录 Claude 订阅，或者登录下面任意一个。
          </p>
          <Cmd text={LOGIN.claude} />
        </>
      );
    case 'privacy':
      return (
        <p className="wide">它的配置文件在等系统授权，Vibench 还读不了，所以查不出登录了没有。</p>
      );
    case 'paused':
      return <p className="wide">{reason}</p>;
    case 'unanswered':
      return <Unanswered agent={agent} name={name} reason={reason} />;
  }
}

/** It did not answer: the network or the proxy, most of the time. Only Claude's proxy is Vibench's to set. */
function Unanswered({ agent, name, reason }: { agent: GuideAgent; name: string; reason?: string }) {
  const { guide } = useGuide();
  const proxy = useDevices().data?.find(({ id }) => id === guide.device?.id)?.claudeProxy;
  if (agent !== 'claude')
    return (
      <p className="wide">
        可能是网络不通，或者 {name} 启动太慢。{reason}
      </p>
    );
  return (
    <>
      <p className="wide">
        可能是网络不通。
        {proxy ? (
          <>
            现在走的代理是 <code>{proxy}</code>，要换的话，换成你的代理地址运行：
          </>
        ) : (
          '现在没有设代理，需要的话换成你的代理地址运行：'
        )}
      </p>
      <Cmd text="~/.vibench/bin/vibench config set dispatcher.claude_proxy http://127.0.0.1:7890" />
    </>
  );
}
