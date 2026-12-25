import type { AgentId } from './common.ts';

// kb/docs/glossary.md「存储」. All numbers are bytes; dates are calendar days on the Server.
export type StorageCategory = 'backup' | 'worktree' | 'session' | 'program' | 'file' | 'other';
export type StorageTotals = Record<StorageCategory, number>;
export type StorageKind =
  | 'upgradeBackup'
  | 'manualBackup'
  | 'serverBackup'
  | 'deviceBackup'
  | 'worktree'
  | 'deviceStore'
  | 'replica'
  | 'legacy'
  | 'version'
  | 'bin'
  | 'artifact'
  | 'coordinatorAttachment'
  | 'issueFile'
  | 'deviceAttachment'
  | 'serverOther'
  | 'freePages'
  | 'logs'
  | 'other';
export type StorageError = 'timeout' | 'denied' | 'unavailable';

export interface StorageOwner {
  kind: 'coordinator' | 'issue';
  id: string;
  number: number | null;
  title: string;
  projectId: string;
  projectName: string;
  ended: boolean;
  /** API 204: of the directory of a worktree a Coordinator has on record. worker: who made it; null: the Coordinator itself. */
  worktree?: { name: string; worker: string | null };
}
export interface StorageItem {
  category: StorageCategory;
  kind: StorageKind;
  count: number;
  bytes: number;
  path?: string;
  keepCount?: number;
  keepDays?: number;
  /** replica and deviceStore: days a step keeps its full input and output once its session ended; 0: always. */
  detailKeepDays?: number;
  keepMonths?: number;
  error?: StorageError;
  previousBytes?: number;
  parts?: Array<{ path: string; bytes: number; current?: boolean; error?: StorageError; owner?: StorageOwner }>;
}
export interface StorageResult {
  at: string;
  root: string;
  complete: boolean;
  totalBytes: number;
  categories: StorageTotals;
  items: StorageItem[];
  server: null | {
    bytes: number;
    sessionBytes: number;
    fileBytes: number;
    freeBytes: number;
    walBytes: number;
    shmBytes: number;
  };
  store: null | { bytes: number; freeBytes: number; eventBytes: number; itemBytes: number };
  agents: Array<{ agent: AgentId; count: number; missing: number; bytes: number }>;
  largest: Array<StorageOwner & { sessionBytes: number; fileBytes: number; totalBytes: number }>;
}
export interface StorageDevice {
  deviceId: string;
  name: string;
  local: boolean;
  online: boolean;
  measuring: boolean;
  error: StorageError | null;
  diskTotalBytes: number | null;
  diskFreeBytes: number | null;
  result: StorageResult | null;
  history: Array<{ date: string; at: string; categories: StorageTotals | null }>;
}
export interface StorageResponse {
  today: string;
  devices: StorageDevice[];
}
export interface StorageMeasureResponse {
  measuring: true;
}
