import type { VersionPair } from './versions.ts';

/**
 * The versions this page and its paired host last said to each other, kept beside the pairing
 * (lib/tunnel/store.ts): the service worker keeps the page that goes with the host (sw/shell.ts).
 */

export interface VersionRecord {
  schema: 1;
  hostId: string;
  page: VersionPair;
  host: VersionPair;
  at: number;
}

function valid(pair: VersionPair): boolean {
  return (
    Number.isSafeInteger(pair?.apiVersion) &&
    pair.apiVersion > 0 &&
    Number.isSafeInteger(pair.tunnelVersion) &&
    pair.tunnelVersion > 0
  );
}

export function versionRecord(value: unknown): VersionRecord | undefined {
  const record = value as VersionRecord;
  if (
    record?.schema === 1 &&
    typeof record.hostId === 'string' &&
    /^rh_[A-Za-z0-9_-]{43}$/.test(record.hostId) &&
    valid(record.page) &&
    valid(record.host) &&
    Number.isSafeInteger(record.at) &&
    record.at >= 0
  )
    return record;
  return undefined;
}
