import { ulid } from 'ulid';

export type IdPrefix =
  | 'hv'
  | 'ht'
  | 'psub'
  | 'nsnd'
  | 'pk'
  | 'pkl'
  | 'pair'
  | 'dsp'
  | 'cli'
  | 'usr'
  | 'prj'
  | 'crd'
  | 'iss'
  | 'ses'
  | 'cmd'
  | 'dlg'
  | 'ii'
  | 'iiv'
  | 'cat'
  | 'act'
  | 'stp'
  | 'sub'
  | 'upl'
  | 'cfl'
  | 'rpt'
  | 'fil'
  /** A session of @vibench/sessions (on its device; the server keeps its copy in as_replica_sessions). */
  | 'as';

/** e.g. ses_01K6A8Q2ZB7M3X9T4V5W6Y7Z8A. Sorts by creation time. */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${ulid()}`;
}
