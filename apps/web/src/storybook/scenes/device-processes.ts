import type { DeviceMonitor, DeviceProcess } from '@vibench/http';
import type { World } from '../fake-server.ts';
import { ago } from '../fixtures.ts';
import { coordinatorWorld } from './coordinators.ts';

// A busy Mac: two Workers of a Coordinator at work, one of them running tests, the Coordinator itself and a third
// Worker idle, and an Issue's session just started, without a CPU reading yet.

const MB = 1024 ** 2;
const GB = 1024 ** 3;

type Sample = Omit<DeviceProcess, 'session' | 'coordinator' | 'waitingFor'>;

function sample(fields: Partial<Sample> & { pid: number }): Sample {
  return {
    startedAt: ago(3 * 3600),
    agent: 'claude',
    members: 6,
    rssBytes: 500 * MB,
    cpuPercent: 0.4,
    command: null,
    commandSince: null,
    state: 'idle',
    idleSince: null,
    ...fields,
  };
}

const ofCoordinator = (who: string, fields: Parameters<typeof sample>[0]): DeviceProcess => ({
  ...sample(fields),
  coordinator: { id: 'c-search', title: '全文搜索', who, sessionId: `as_${who}` },
  waitingFor: null,
});

/** Largest memory first, as the server sends them. */
const processes: DeviceProcess[] = [
  ofCoordinator('router', { pid: 41002, rssBytes: 980 * MB, idleSince: ago(1500) }),
  ofCoordinator('search-ui', {
    pid: 41377,
    rssBytes: 720 * MB,
    state: 'working',
    cpuPercent: 8.2,
    command: 'node node_modules/vite/bin/vite.js build --mode production',
    commandSince: ago(20),
  }),
  ofCoordinator('docs', { pid: 41590, agent: 'codex', rssBytes: 610 * MB, idleSince: ago(2700) }),
  {
    ...sample({ pid: 43120, startedAt: ago(15), members: 2, rssBytes: 450 * MB, cpuPercent: null, state: 'working' }),
    session: {
      id: 'ses_release',
      name: 'session-1',
      issueId: 'i86',
      issueNumber: 86,
      issueTitle: '发布前核对更新日志',
      projectId: 'p-vibench',
      projectName: 'vibench',
    },
    waitingFor: null,
  },
  ofCoordinator('search-index', {
    pid: 42266,
    members: 14,
    rssBytes: 390 * MB,
    state: 'working',
    cpuPercent: 412,
    command: 'bun test --isolate test/search-index.test.ts test/search-rank.test.ts test/search-query.property.test.ts',
    commandSince: ago(5 * 60 + 10),
  }),
];

export const DEVICE = 'dev_local';

export function busyDevice(fields: Partial<DeviceMonitor> = {}): World {
  return coordinatorWorld({
    monitors: {
      [DEVICE]: {
        monitor: {
          at: ago(12),
          stale: false,
          dispatcher: { rssBytes: 96 * MB, startedAt: ago(26 * 3600) },
          machine: {
            cpuCount: 10,
            load1: 7.42,
            memTotalBytes: 32 * GB,
            memUsedBytes: 24 * GB,
            memPressure: 'normal',
            diskTotalBytes: 926 * GB,
            diskFreeBytes: 410 * GB,
          },
          processes,
          unattributed: [],
          ...fields,
        },
      },
    },
  });
}
