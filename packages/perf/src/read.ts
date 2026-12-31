import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DAY, recordFile } from './files.ts';
import { BUCKETS_MS, OPERATIONS, SPANS, type PerfRecord } from './types.ts';

const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const string = (v: unknown) => typeof v === 'string';
const nullable = (v: unknown) => v === null || number(v);
function object(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function values(v: unknown, valid: (x: unknown) => boolean) {
  return object(v) && Object.values(v).every(valid);
}
function numbers(v: unknown, count = 3) {
  return Array.isArray(v) && v.length === count && v.every(number);
}
function valid(row: unknown): row is PerfRecord {
  if (!object(row) || !string(row.v) || !number(row.at)) return false;
  if (row.kind === 'sql') return values(row.text, string);
  if (row.kind === 'stallHit')
    return row.source === 'server' && typeof row.ms === 'number' && row.ms >= 400 && row.ms < 1000;
  if (row.kind === 'minute') {
    return (
      values(row.work, (v) => numbers(v)) &&
      values(row.cmd, (v) => numbers(v)) &&
      numbers(row.stall) &&
      values(
        row.req,
        (v) => Array.isArray(v) && v.length === 4 && numbers(v.slice(0, 3)) && numbers(v[3], BUCKETS_MS.length + 1),
      ) &&
      values(row.sql, (v) => numbers(v, 4)) &&
      Array.isArray(row.err) &&
      row.err.every(
        (e) =>
          object(e) &&
          (e.operation === undefined || string(e.operation)) &&
          string(e.message) &&
          string(e.name) &&
          string(e.code) &&
          number(e.count) &&
          number(e.total),
      ) &&
      number(row.up) &&
      [row.cpuMs, row.waitMs, row.readMb, row.wroteMb, row.memMb, row.heapMb].every(nullable) &&
      (row.objects === undefined || values(row.objects, number)) &&
      (row.size === undefined || (object(row.size) && [row.size.dbMb, row.size.walMb, row.size.entries].every(number)))
    );
  }
  if (
    ((row.clock !== undefined || row.mono !== undefined) && !(string(row.clock) && number(row.mono))) ||
    !number(row.ms) ||
    !Array.isArray(row.sql) ||
    !row.sql.every((q) => Array.isArray(q) && string(q[0]) && numbers(q.slice(1)))
  )
    return false;
  if (row.kind === 'stall') {
    return (
      [row.cpuMs, row.pageReads, row.load, row.unnamedMs].every(number) &&
      nullable(row.diskReadMb) &&
      nullable(row.coreWaitMs) &&
      Array.isArray(row.work) &&
      row.work.every((w) => object(w) && string(w.name) && number(w.ms) && number(w.count)) &&
      Array.isArray(row.open) &&
      row.open.every(string) &&
      (row.stack === null ||
        (Array.isArray(row.stack) &&
          row.stack.every((f) => Array.isArray(f) && string(f[0]) && string(f[1]) && numbers(f.slice(2), 2))))
    );
  }
  return (
    OPERATIONS.some((k) => row.kind === k) &&
    string(row.name) &&
    (row.via === undefined || row.via === 'w' || row.via === 't') &&
    (row.bytes === undefined || number(row.bytes)) &&
    (row.cut === undefined || typeof row.cut === 'boolean') &&
    Array.isArray(row.spans) &&
    row.spans.every(
      (s, i) =>
        Array.isArray(s) &&
        SPANS.includes(s[0]) &&
        numbers(s.slice(1, 4)) &&
        Number.isInteger(s[3]) &&
        s[3] >= -1 &&
        s[3] < i &&
        (s.length === 4 || (s.length === 5 && string(s[4]))),
    ) &&
    Array.isArray(row.blocked) &&
    row.blocked.every((b) => Array.isArray(b) && b.length === 3 && number(b[0]) && number(b[1]) && string(b[2]))
  );
}

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') throw error;
}

/** Merge [from,to) in Unix ms. Include SQL definitions for the matching days. */
export async function readRecords(dir: string, { from = -Infinity, to = Infinity } = {}): Promise<PerfRecord[]> {
  const rows: PerfRecord[] = [];
  if (from >= to) return rows;
  const files = await readdir(dir, { withFileTypes: true }).catch(missing);
  for (const file of files ?? []) {
    const info = recordFile(file.name);
    if (!file.isFile() || !info || info.day >= to || info.day + DAY <= from) continue;
    const contents = await readFile(join(dir, file.name), 'utf8').catch(missing);
    if (!contents) continue;
    for (const line of contents.split('\n')) {
      if (!line) continue;
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!valid(row) || row.source !== info.source || row.at < info.day || row.at >= info.day + DAY) continue;
      if ((info.group === 'minutes') !== (row.kind === 'minute' || row.kind === 'sql')) continue;
      if (row.kind === 'sql' || (row.at >= from && row.at < to)) rows.push(row);
    }
  }
  return rows.sort((a, b) => a.at - b.at);
}
