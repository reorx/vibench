import { cn } from 'cn';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { Link } from 'react-router';
import { v1 } from '@/app/paths.ts';
import { useClaudeApiCredentials } from '@/app/queries.ts';
import { api } from '@/app/runtime.ts';
import { Plate } from '@/components/panel.tsx';
import type { DeviceAgent, DeviceDetail } from '@/lib/api/types.ts';
import { claudeApiAvailable, directoryEntry } from '@/lib/claude-provider.ts';
import { providerErrorWords } from '@/lib/device-error.ts';
import {
  AGENT_NAMES,
  accountText,
  noQuotaYet,
  quotaView,
  type QuotaWindowView,
  reportsQuota,
} from '@/lib/devices.ts';
import { formatWhen } from '@/lib/format.ts';
import { resetWhen } from '@/lib/home.ts';
import { queryKeys } from '@/lib/query-keys.ts';

/**
 * Claude Code and Codex on the device: installed, version, logged in, the account, Claude's
 * protection, and the last known quota of each window (PRD 最近一次已知额度).
 */
export function AgentList({ device, now }: { device: DeviceDetail; now: number }) {
  return (
    <ul className="overflow-hidden rounded-lg border border-panel-edge bg-card">
      {device.agents.map((agent) => (
        <li key={agent.agent} className="space-y-3 border-b border-rule px-4 py-3 last:border-b-0">
          <AgentHead agent={agent} />
          <dl className="space-y-1 text-[0.8125rem] leading-relaxed">
            <div className="flex gap-2">
              <dt className="w-12 shrink-0 text-muted-foreground">账号</dt>
              <dd className={cn('min-w-0 break-words', !agent.account && 'text-muted-foreground')}>
                {accountText(agent.account)}
              </dd>
            </div>
            {agent.agent === 'claude' && (
              <div className="flex gap-2">
                <dt className="w-12 shrink-0 text-muted-foreground">保护</dt>
                <dd className="min-w-0 break-words">
                  <GuardText guard={device.claudeGuard} />
                </dd>
              </div>
            )}
            <div className="flex gap-2">
              <dt className="w-12 shrink-0 text-muted-foreground">检查</dt>
              <dd className="text-muted-foreground">
                {agent.checkedAt ? (
                  <>
                    <time className="font-mono text-xs tabular" dateTime={agent.checkedAt}>
                      {formatWhen(agent.checkedAt)}
                    </time>
                    {agent.stale && '（旧结果）'}
                  </>
                ) : (
                  '还没检查过'
                )}
              </dd>
            </div>
          </dl>
          {reportsQuota(agent.agent) && <Quota agent={agent} now={now} />}
          {agent.agent === 'agy' && agent.checkedAt && !agent.authenticated && (
            <p>{!agent.installed && '安装 Antigravity CLI 后，'}在设备的终端运行 agy login。</p>
          )}
          {agent.agent === 'pi' && agent.installed && !agent.authenticated && (
            <p>在设备的终端运行 pi，输入 /login 登录一家供应商。</p>
          )}
          {agent.agent === 'claude' && <ClaudeApiStatus agent={agent} device={device} />}
        </li>
      ))}
    </ul>
  );
}

function ClaudeApiStatus({ agent, device }: { agent: DeviceAgent; device: DeviceDetail }) {
  const credentials = useClaudeApiCredentials();
  const held = credentials.data;
  const available = claudeApiAvailable(held);
  const directory = useQuery({
    queryKey: queryKeys.agentDirectory(device.id, undefined),
    queryFn: () => api.listAgents(device.id, undefined),
    enabled: available && agent.installed && device.online,
    staleTime: 60_000,
  });
  const entry = directoryEntry(directory.data, { agent: 'claude', provider: 'api' });
  const protectedError = providerErrorWords(entry?.error?.code ?? entry?.inspection?.error?.code);
  const ready =
    device.online &&
    available &&
    entry &&
    !entry.error &&
    !entry.inspection?.error &&
    entry.inspection?.installed &&
    entry.inspection.authenticated;
  return (
    <section aria-label="Claude API" className="space-y-1.5 border-t border-rule pt-3 text-[0.8125rem]">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h4 className="text-xs font-bold">Claude API</h4>
        {held && (
          <Plate tone={available ? 'ink' : held.unreadable ? 'amber' : 'faint'}>
            {held.unreadable ? 'API Key 无法读取' : held.configured ? '已配置' : '未配置'}
          </Plate>
        )}
        {held?.keyPreview && <code className="text-muted-foreground">{held.keyPreview}</code>}
        {held && !available && (
          <Link to={v1.agents()} className="font-semibold underline underline-offset-2">
            {held.unreadable ? '到 Agents 页更换 Key' : '到 Agents 页配置 Key'}
          </Link>
        )}
      </div>
      {!held && <p className="text-muted-foreground">{credentials.error ? '读不到凭证状态' : '正在读取凭证状态…'}</p>}
      {ready && !agent.authenticated && <p>本机未登录订阅 · Claude API 可用</p>}
      {available && device.online && protectedError && <p className="text-caution-ink">{protectedError}</p>}
      {held?.balanceLowAt && <p className="text-caution-ink">最近余额不足 · {formatWhen(held.balanceLowAt)}</p>}
      <p className="text-muted-foreground">剩余美元额度将在二期接入 Admin API 后显示</p>
    </section>
  );
}

function AgentHead({ agent }: { agent: DeviceAgent }) {
  const state = !agent.checkedAt
    ? { tone: 'unknown' as const, text: '未知' }
    : !agent.installed
      ? { tone: 'faint' as const, text: '未安装' }
      : agent.authenticated
        ? { tone: 'ink' as const, text: '已登录' }
        : { tone: 'amber' as const, text: '未登录' };
  return (
    <div className="flex items-center gap-2">
      <h3 className="min-w-0 flex-1 truncate text-[0.9375rem] font-bold">
        {AGENT_NAMES[agent.agent] ?? agent.agent}
        {agent.version && (
          <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{agent.version}</span>
        )}
      </h3>
      <Plate tone={state.tone}>{state.text}</Plate>
    </div>
  );
}

function GuardText({ guard }: { guard: DeviceDetail['claudeGuard'] }) {
  if (!guard) return <span className="text-muted-foreground">还没有上报</span>;
  if (guard.state === 'clear') return <>正常</>;
  // A caution, as the protection banner shows it: Claude waits for the user, nothing broke.
  return (
    <span className="inline-flex items-start gap-1 text-caution-ink">
      <TriangleAlert className="mt-1 size-3.5 shrink-0" />
      <span>
        <span className="font-semibold">{guard.state === 'halted' ? '已暂停' : '正在停止'}</span>
        {guard.reason && <span> · {guard.reason}</span>}
      </span>
    </span>
  );
}

/** The share left of each window, its reset and when it was seen; no data yet is said not to be a zero. */
function Quota({ agent, now }: { agent: DeviceAgent; now: number }) {
  const view = quotaView(agent, now);
  return (
    <section
      aria-label={`${AGENT_NAMES[agent.agent] ?? agent.agent} 的额度`}
      className="space-y-2 border-t border-rule pt-3"
    >
      <div className="flex items-center gap-2">
        <h4 className="flex-1 text-xs font-bold text-muted-foreground">剩余额度</h4>
        {view.offline && <Plate tone="faint">设备离线</Plate>}
      </div>
      {view.kind === 'empty' ? (
        <p className="text-[0.8125rem] text-muted-foreground">{noQuotaYet(agent.agent)}</p>
      ) : (
        <ul className="space-y-2.5">
          {view.windows.map((window) => (
            <QuotaRow key={window.key} window={window} now={now} />
          ))}
        </ul>
      )}
    </section>
  );
}

function QuotaRow({ window, now }: { window: QuotaWindowView; now: number }) {
  const today = new Date(now);
  return (
    <li className="space-y-1" data-quota-window={window.key}>
      <div className="flex items-baseline gap-2 text-[0.8125rem]">
        <span className="w-24 shrink-0 font-bold">{window.label}</span>
        <span
          className={cn('min-w-0 flex-1', (window.left === null || window.faded) && 'text-muted-foreground')}
        >
          {window.left === null ? (
            window.note
          ) : (
            <>
              剩余 <span className="font-mono tabular">{window.left}%</span>
            </>
          )}
        </span>
        {window.level === 'low' && <Plate tone="amber">快用完</Plate>}
        {window.level === 'out' && <Plate>用完了</Plate>}
      </div>
      {window.left !== null && (
        <div
          role="meter"
          aria-label={`${window.label}剩余`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={window.left}
          className="h-1.5 overflow-hidden rounded-sm bg-muted"
        >
          <div
            className={cn('h-full bg-foreground', window.faded && 'opacity-35')}
            style={{ width: `${window.left}%` }}
          />
        </div>
      )}
      {window.observedAt && (
        <p className="text-xs text-muted-foreground">
          {window.resetsAt && window.left !== null && (
            <>
              <time className="font-mono tabular" dateTime={window.resetsAt}>
                {resetWhen(window.resetsAt, today)}
              </time>
              {' 重置 · '}
            </>
          )}
          采集于{' '}
          <time className="font-mono tabular" dateTime={window.observedAt}>
            {formatWhen(window.observedAt, today)}
          </time>
        </p>
      )}
    </li>
  );
}
