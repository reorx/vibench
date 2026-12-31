import { expectTypeOf, it } from '@vibench/test-kit';
import type {
  Device,
  DeviceAgent,
  DeviceAgentQuota,
  DeviceDetail,
  DevicePermissionReport,
  PairingCode,
  PairingStatus,
  RequestDevicePermissionInput,
  RequestDevicePermissionResponse,
} from '../src/index.ts';

it('lists devices with their agents and quota, the same as the detail has them', () => {
  expectTypeOf<Device['agents']>().toEqualTypeOf<DeviceAgent[]>();
  expectTypeOf<DeviceAgent['quota']>().toEqualTypeOf<DeviceAgentQuota>();
  expectTypeOf<DeviceDetail['agents']>().toEqualTypeOf<DeviceAgent[]>();
  expectTypeOf<DeviceDetail['permissions']>().toEqualTypeOf<DevicePermissionReport | null>();
  expectTypeOf<DeviceDetail>().toExtend<Device>();
  expectTypeOf<RequestDevicePermissionInput['mode']>().toEqualTypeOf<'ask' | 'settings' | undefined>();
  expectTypeOf<RequestDevicePermissionResponse['outcome']>().toEqualTypeOf<
    'already_granted' | 'prompted' | 'settings_opened' | 'screen_locked' | 'unavailable'
  >();
});

it('always sends the device hints and exposes pairing status without secrets', () => {
  expectTypeOf<Device['autoUpdate']>().toEqualTypeOf<boolean>();
  expectTypeOf<Device['sshTargetSuggestion']>().toEqualTypeOf<string | null>();
  expectTypeOf<Device['updateProxyAllowed']>().toEqualTypeOf<boolean>();
  expectTypeOf<Device['upgrade']>().toEqualTypeOf<{
    state: 'upgrading' | 'incomplete';
    from: string;
    since: string;
    downloadFailed: 'direct' | 'proxy' | null;
  } | null>();
  expectTypeOf<PairingCode>().toEqualTypeOf<{ id: string; code: string; expiresAt: string; installCommand: string }>();
  expectTypeOf<PairingStatus>().toEqualTypeOf<{
    id: string;
    expiresAt: string;
    usedAt: string | null;
    deviceId: string | null;
  }>();
});
