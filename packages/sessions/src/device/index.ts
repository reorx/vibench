// The device's side of the sessions (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「新模块」,
// steps 5 and 6): the device store's migrations (DEVICE_MIGRATIONS) and markBoot, the sync with the server
// (createDeviceSync) and the local device's entry (attachLocal). Exported from the package's index through
// this file; the fake device for the tests is exported from @vibench/sessions/testing through ./testing.ts.
//
// Like remote/, it imports only the package's own files, the protocol and drizzle's query part: no database
// is opened here, no file touched, no node: module; the database and the link are the host's.

export { markBoot, storeIdOf } from './boot.ts';
export { attachLocal } from './local.ts';
export {
  CLAUDE_API_KEEP_MS,
  createDeviceSync,
  DEVICE_RETENTION_MS,
  type DeviceCommandName,
  type DeviceHostParts,
  type DeviceLink,
  type DeviceSync,
  type DeviceSyncOptions,
} from './sync.ts';
export { DEVICE_MIGRATIONS, type DeviceMigration } from './migrations.ts';
export {
  asApplied,
  asChanges,
  asMeta,
  asOutboxUid,
  asReports,
  asRuns,
  asSecrets,
  asSync,
  DEVICE_MIGRATIONS_TABLE,
  DEVICE_TRIGGER_NAMES,
  DEVICE_TRIGGERS,
} from './schema.ts';

export { deviceStorage, type DeviceStorage } from './storage.ts';
