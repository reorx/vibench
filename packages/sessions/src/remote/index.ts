// The server's proxy of the sessions (kb/plans/2026-12-07-runtime-layering/sessions-on-device.md「新模块」,
// step 8): createSessionsProxy implements SessionsApi over the replica (as_replica_sessions, as_replica_items,
// made with schema.ts' sessionColumns and itemColumns and read through reads.ts with readTables) and the
// commands waiting for the device (as_commands). Exported from the package's index through this file.
//
// Like device/, it imports only the package's own files, the protocol and drizzle's query part: no database
// is opened here, no file touched, no node: module; the database and the link are the host's.

export {
  createSessionsProxy,
  readProxyPendingInputs,
  ReplicaRejected,
  type ProxyLink,
  type SessionsProxy,
  type SessionsProxyHost,
} from './proxy.ts';
export {
  asCommands,
  asDeviceStores,
  asReplicaItems,
  asReplicaMeta,
  asReplicaOutbox,
  asReplicaSessions,
  asReplicaSync,
  REPLICA_TABLES,
  type CommandKind,
  type CommandRow,
  type CommandState,
  type ProxyOfflineWait,
  type ReplicaOrigin,
  type ReplicaSyncRow,
} from './schema.ts';
