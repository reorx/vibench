import type { Device } from '../../src/index.ts';

// Both servers start with a failed proxy download. Withdrawing permission restores the direct failure.
// Repeated requests must be idempotent and the next grant must let the device try again.
export async function proxyPermissionChanges(save: (allowed: boolean) => Promise<Device>) {
  const states = [];
  for (const allowed of [true, false, false, true, true]) {
    const { updateProxyAllowed, upgrade } = await save(allowed);
    states.push([updateProxyAllowed, upgrade?.state, upgrade?.downloadFailed]);
  }
  return states;
}

export const expectedProxyChanges = [
  [true, 'incomplete', 'proxy'],
  [false, 'incomplete', 'direct'],
  [false, 'incomplete', 'direct'],
  [true, 'upgrading', 'direct'],
  [true, 'upgrading', 'direct'],
];
