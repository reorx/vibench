import { ago, device, issue, project } from '../fixtures.ts';
import { coordinatorWorld } from './coordinators.ts';

// The Projects of Project 管理, and of the window that adds one.

export const HOUR = 3600;
const DAY = 24 * HOUR;
const at = (id: string, name: string, path: string, parts: Partial<Parameters<typeof project>[0]> = {}) =>
  project({ id, name, path, deviceId: 'dev_local', createdAt: ago(40 * DAY), ...parts });
const noted = (id: string, projectId: string, number: number, title: string, seconds: number) =>
  issue({ id, projectId, number, title, createdAt: ago(seconds), updatedAt: ago(seconds), run: { session: null, status: 'draft' } });

/** Two devices; one Project with Coordinators at work, one without git, one whose folder is gone, two deleted. */
export function managed() {
  const demo = coordinatorWorld();
  return coordinatorWorld({
    devices: [
      ...demo.devices,
      device({ id: 'dev_old', name: '旧 MacBook', online: false, removed: true }),
    ],
    projects: [
      at('p-vibench', 'vibench', '/Users/you/Code/vibench'),
      at('p-notes', 'notes-site', '/Users/you/Code/notes-site'),
      at('p-weekly', '周报', '/Users/you/Documents/周报', { git: false, currentBranch: null }),
      at('p-recipes', 'recipe-box', '/Users/you/Code/recipe-box'),
      at('p-mobile', 'mobile-app', '/Users/you/Code/mobile-app', { deviceId: 'dev_orbit' }),
      at('p-blog', 'old-blog', '/Users/you/Code/old-blog', { deletedAt: ago(3 * DAY) }),
      at('p-trip', 'trip-2025', '/Users/you/trip-2025', { deviceId: 'dev_old', deletedAt: ago(20 * DAY) }),
    ],
    issues: [
      noted('i1', 'p-vibench', 236, 'Issue 全文搜索', 2 * HOUR),
      noted('i2', 'p-vibench', 241, 'Issue 列表按标签筛选', 5 * HOUR),
      noted('i3', 'p-weekly', 1, '整理十二月的周报', 2 * DAY),
      noted('i4', 'p-recipes', 8, '导入旧菜谱', 9 * DAY),
      noted('i5', 'p-blog', 12, '换一个主题', 30 * DAY),
      noted('i6', 'p-trip', 3, '订酒店', 60 * DAY),
    ],
    missingFolders: ['p-recipes'],
  });
}
