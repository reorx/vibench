import { useQueries, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, sync } from '@/app/runtime.ts';
import type { AgentEntry, AgentId, Device } from '@/lib/api/types.ts';
import { ApiError } from '@/lib/api/client.ts';
import { faultWords, PAGE_AGENTS, type RefreshOutcome, refreshOutcome } from '@/lib/agent-models.ts';
import { errorWords } from '@/lib/coordinator-error.ts';
import { queryKeys } from '@/lib/query-keys.ts';

/**
 * The agents of a device, each read by itself: the Server answers once it has checked the agent, and the first
 * to answer does not wait for the slowest. Read again when the device comes back.
 */
export function useDeviceAgents({ id, online }: Device) {
  const client = useQueryClient();
  const queries = useQueries({
    queries: PAGE_AGENTS.map((agent) => ({
      queryKey: queryKeys.deviceAgent(id, agent),
      queryFn: () => api.listAgents(id, undefined, false, agent),
      staleTime: 0,
      refetchOnWindowFocus: false,
    })),
  });
  const was = useRef(online);
  useEffect(() => {
    if (online && !was.current) void client.invalidateQueries({ queryKey: ['agents', id] });
    was.current = online;
  }, [client, id, online]);
  return PAGE_AGENTS.map((agent, index) => ({ agent, ...queries[index]! }));
}

/** Why asking for an agent failed before it reached the device. */
export const requestFault = (error: unknown, agent: AgentId, device: string) =>
  error instanceof ApiError
    ? faultWords({ code: error.code, message: errorWords(error) }, agent, device)
    : '没有连上 Vibench 的 Server';

export interface Refresh {
  running: boolean;
  /** null: nothing to say, or the user closed it. */
  outcome: RefreshOutcome | null;
  /** The rows it brought: marked until the page is left, whether or not the outcome is closed. */
  added: readonly string[];
  /** When the failed update was, whose words the user closed: the Server keeps it until the next one. */
  closedFault: string | null;
}

const IDLE: Refresh = { running: false, outcome: null, added: [], closedFault: null };

/**
 * The refreshes asked for while the page is open, and what updates brought, by device and agent: looking at another
 * device keeps them.
 */
export function useRefreshes(keyPreview: string | null) {
  const client = useQueryClient();
  const [held, setHeld] = useState<Record<string, Refresh>>({});
  const put = useCallback((key: string, change: Partial<Refresh>) => {
    setHeld((all) => ({ ...all, [key]: { ...(all[key] ?? IDLE), ...change } }));
  }, []);
  const refresh = useCallback(
    async (device: Device, agent: AgentId) => {
      const key = `${device.id}/${agent}`;
      const before = client.getQueryData<AgentEntry[]>(queryKeys.deviceAgent(device.id, agent));
      put(key, { running: true, outcome: null, added: [] });
      let outcome: RefreshOutcome | null;
      try {
        const after = await api.listAgents(device.id, undefined, true, agent);
        await sync.storeDeviceAgent(device.id, agent, after);
        outcome = refreshOutcome({ agent, before, after, device: device.name, keyPreview });
      } catch (error) {
        outcome = { kind: 'failed', reason: requestFault(error, agent, device.name) };
      }
      put(key, { running: false, outcome, added: outcome && outcome.kind !== 'failed' ? outcome.added : [] });
    },
    [client, keyPreview, put],
  );
  const say = useCallback(
    (deviceId: string, agent: AgentId, outcome: Exclude<RefreshOutcome, { kind: 'failed' }> | null) =>
      put(`${deviceId}/${agent}`, { outcome, added: outcome?.added ?? [] }),
    [put],
  );
  const clear = useCallback((deviceId: string, agent: AgentId) => say(deviceId, agent, null), [say]);
  return {
    say,
    clear,
    of: (deviceId: string, agent: AgentId) => held[`${deviceId}/${agent}`] ?? IDLE,
    refresh,
    close: (deviceId: string, agent: AgentId) => put(`${deviceId}/${agent}`, { outcome: null }),
    closeFault: (deviceId: string, agent: AgentId, at: string) => put(`${deviceId}/${agent}`, { closedFault: at }),
  };
}
