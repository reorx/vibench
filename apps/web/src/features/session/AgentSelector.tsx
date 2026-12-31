import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useId, type ReactNode } from 'react';
import { useInterfacePaths } from '@/app/interface.ts';
import { useDeviceName, useProject } from '@/app/queries.ts';
import { api, sync } from '@/app/runtime.ts';
import { ApiFault, CautionBox } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { GeminiQuota, ProviderStatus, useProviderStatus } from '@/features/agents/ProviderStatus.tsx';
import { beingChecked, rereadWhileChecked } from '@/lib/agent-directory.ts';
import { latestName } from '@/lib/agent-picker.ts';
import type { AgentModel, AgentSelection, ClaudeProvider } from '@/lib/api/types.ts';
import { directoryEntry, providerOf, providerLabel } from '@/lib/claude-provider.ts';
import { SIGNAL_BOX_AGENTS } from '@/lib/device-error.ts';
import { byProvider } from '@/lib/pi-models.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { selectionIssue } from '@/lib/selection-problem.ts';

/** The agents and models of the device a session will run on: `deviceId` when chosen, the project's master otherwise. */
export function useAgentDirectory(projectId: string, chosenDeviceId?: string) {
  const project = useProject(projectId);
  const deviceId = chosenDeviceId ?? project.data?.deviceId;
  const directory = useDirectory(deviceId, projectId, 60_000);
  return { ...directory, error: project.error ?? directory.error };
}

/** The device is known already. The prompts page has no project, Deck inspects the selected project's directory. */
export function useDeviceDirectory(deviceId: string | undefined, projectId?: string) {
  return useDirectory(deviceId, projectId, projectId === undefined ? 60_000 : 0);
}

/**
 * Read as the model page does: the last check at once, the device asked again behind it, and what that finds read when
 * it is pushed (`sync.storeListedDevice`). Only `recheck`, the user's own refresh, waits for the device; `refreshing`
 * while it does, or while there is nothing to show yet.
 */
function useDirectory(deviceId: string | undefined, projectId: string | undefined, staleTime: number) {
  const device = useDeviceName(deviceId);
  const query = useQuery({
    queryKey: queryKeys.agentDirectory(deviceId, projectId),
    queryFn: () => api.listAgents(deviceId!, projectId),
    enabled: Boolean(deviceId),
    staleTime,
  });
  const { refetch } = query;
  const checking = query.data?.some(beingChecked) ?? false;
  useEffect(
    () => (checking ? rereadWhileChecked(() => void refetch({ cancelRefetch: false })) : undefined),
    [checking, deviceId, projectId, refetch],
  );
  const live = useMutation({
    mutationFn: (at: { deviceId: string; projectId: string | undefined }) =>
      api.listAgents(at.deviceId, at.projectId, true),
    onSuccess: (entries, at) => sync.storeAgentDirectory(at.deviceId, at.projectId, entries),
  });
  // Asked of the device shown now, not of the one before it.
  const here = live.variables?.deviceId === deviceId && live.variables?.projectId === projectId;
  // A failed refresh is over once the directory has been read since.
  const failed = here && live.submittedAt >= query.dataUpdatedAt ? live.error : null;
  return {
    ...query,
    error: failed ?? query.error,
    device,
    deviceId,
    refreshing: (here && live.isPending) || (query.isFetching && !query.data),
    recheck: () => {
      if (deviceId) live.mutate({ deviceId, projectId });
    },
  };
}

export { agentLabel } from '@/lib/labels.ts';

/**
 * agents: the agents offered (the three an issue runs on unless told; the side agent's model is Claude only).
 * effortOptional: no effort is offered as the model's own default instead of asking for one.
 * legend: what the choice is for, when a form has another one (the verification agent of the issue form).
 */
export function AgentSelector({
  directory,
  value,
  onChange,
  planMode = false,
  disabled = false,
  agents = ['claude', 'codex', 'agy'],
  effortOptional = false,
  providerLocked = false,
  legend = 'Agent 与模型',
}: {
  directory: ReturnType<typeof useAgentDirectory>;
  value: AgentSelection | null;
  onChange: (value: AgentSelection) => void;
  planMode?: boolean;
  disabled?: boolean;
  agents?: AgentSelection['agent'][];
  effortOptional?: boolean;
  /** A parent control owns the Provider. Only offer Agent, model and effort here. */
  providerLocked?: boolean;
  legend?: string;
}) {
  const id = useId();
  const status = useProviderStatus(directory.deviceId);
  const entry = value ? directoryEntry(directory.data, value) : undefined;
  const models = entry?.inspection?.models ?? [];
  const model = models.find((m) => m.id === value?.model);
  const efforts = model?.efforts ?? [];
  const agentsPage = 'agents' in useInterfacePaths() ? undefined : SIGNAL_BOX_AGENTS;
  const problem = selectionIssue(directory.data, value, {
    planMode,
    effortOptional,
    device: directory.device,
    agentsPage,
  });
  const pickModel = (modelId: string) => {
    if (!value) return;
    const next = models.find((candidate) => candidate.id === modelId);
    onChange({ ...value, model: modelId, effort: next?.defaultEffort ?? null });
  };
  const pickProvider = (agent: AgentSelection['agent'], provider: ClaudeProvider | null) => {
    const candidates = directoryEntry(directory.data, { agent, provider })?.inspection?.models ?? [];
    const next =
      candidates.find((candidate) => candidate.id === value?.model) ??
      candidates.find((candidate) => candidate.isDefault) ??
      candidates[0];
    onChange({ agent, provider, model: next?.id ?? '', effort: next?.defaultEffort ?? null });
  };
  return (
    <fieldset disabled={disabled} className="min-w-0 space-y-3">
      <legend className="text-sm font-semibold">{legend}</legend>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <Choice
          id={`${id}-agent`}
          label="Agent"
          value={value?.agent ?? ''}
          onChange={(agent) => {
            if (agent === 'claude' || agent === 'codex' || agent === 'agy' || agent === 'pi')
              pickProvider(agent, agent === 'claude' ? 'subscription' : null);
          }}
        >
          {!value && (
            <option value="" disabled>
              请选择 Agent
            </option>
          )}
          {agents.includes('claude') && <option value="claude">Claude Code</option>}
          {agents.includes('codex') && <option value="codex">Codex</option>}
          {agents.includes('agy') && <option value="agy">Antigravity</option>}
          {agents.includes('pi') && <option value="pi">Pi</option>}
        </Choice>
        {!providerLocked && value?.agent === 'claude' && (
          <Choice
            id={`${id}-provider`}
            label="Provider"
            value={providerOf(value) ?? 'subscription'}
            onChange={(provider) => {
              if (provider === 'subscription' || (provider === 'api' && status.apiAvailable))
                pickProvider('claude', provider);
            }}
          >
            <option value="subscription">Claude 订阅</option>
            <option value="api" disabled={!status.apiAvailable}>
              Claude API
            </option>
            {value.provider && value.provider !== 'subscription' && value.provider !== 'api' && (
              <option value={value.provider} disabled>
                {providerLabel(value.provider)}
              </option>
            )}
          </Choice>
        )}
        <Choice
          id={`${id}-model`}
          label="Model"
          disabled={!value}
          value={value?.model ?? ''}
          onChange={(model) => pickModel(model)}
        >
          {!model && <option value={value?.model ?? ''}>{(value && latestName(value)) || value?.model || '请选择模型'}</option>}
          {value?.agent === 'pi' ? (
            byProvider(models).map(([provider, held]) => (
              <optgroup key={provider} label={provider}>
                <ModelOptions models={held} />
              </optgroup>
            ))
          ) : (
            <ModelOptions models={models} />
          )}
        </Choice>
        <Choice
          id={`${id}-effort`}
          label="Effort"
          disabled={!value}
          value={value?.effort ?? ''}
          onChange={(effort) => {
            if (value) onChange({ ...value, effort: effort || null });
          }}
        >
          <option value="">
            {!value
              ? '请选择 effort'
              : model?.defaultEffort
                ? `默认（${model.defaultEffort}）`
                : efforts.length
                  ? effortOptional
                    ? '不指定（用模型自己的默认）'
                    : '请选择 effort'
                  : '不适用'}
          </option>
          {value?.effort && !efforts.includes(value?.effort) && (
            <option value={value?.effort}>{value?.effort}（当前不可用）</option>
          )}
          {efforts.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </Choice>
        <div className="flex items-end">
          <Button
            type="button"
            variant="secondary"
            disabled={directory.refreshing}
            onClick={directory.recheck}
          >
            {directory.refreshing ? '正在刷新…' : '刷新模型目录'}
          </Button>
        </div>
      </div>
      {value?.agent === 'agy' && <GeminiQuota status={status} />}
      {!providerLocked && value?.agent === 'claude' && <ProviderStatus status={status} showMissing />}
      {entry?.checkedAt && (
        <p className="text-xs text-muted-foreground">
          模型目录检查时间：{new Date(entry.checkedAt).toLocaleTimeString()}
        </p>
      )}
      {directory.error ? (
        <ApiFault error={directory.error} title="无法读取模型目录" />
      ) : problem ? (
        <CautionBox>
          <p>{problem.text}</p>
          {problem.hint && <p className="mt-1">{problem.hint}</p>}
        </CautionBox>
      ) : null}
      {!directory.error && problem?.detail && (
        <pre className="overflow-auto text-xs whitespace-pre-wrap">{problem.detail}</pre>
      )}
      {value?.agent === 'codex' && (
        <p className="text-[0.8125rem] text-muted-foreground">
          Codex 支持规划与批注；结构化提问已在规划模式验证，普通模式可能使用文字提问。
        </p>
      )}
    </fieldset>
  );
}

const ModelOptions = ({ models }: { models: AgentModel[] }) =>
  models.map((model) => (
    <option key={model.id} value={model.id}>
      {model.displayName} · {model.id}
    </option>
  ));

function Choice({
  id,
  label,
  value,
  onChange,
  children,
  disabled = false,
}: {
  disabled?: boolean;
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label htmlFor={id} className="flex min-w-0 flex-col gap-2 text-sm font-semibold">
      {label}
      <select
        disabled={disabled}
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full min-w-0 rounded-md border border-input bg-card px-3 text-base font-normal text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {children}
      </select>
    </label>
  );
}
