import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { programs, type Recording } from '../../../../packages/perf/src/sampler.ts';
import type { Capture } from '../../../../packages/perf/src/summary.ts';

// Inspect only the fields used to compute the program percentages.
function profile(value: unknown): value is Recording['profile'] {
  const p = value as Recording['profile'];
  if (
    !p ||
    !Number.isFinite(p.startTime) ||
    !Number.isFinite(p.endTime) ||
    p.endTime < p.startTime ||
    !Array.isArray(p.nodes) ||
    !Array.isArray(p.samples) ||
    !Array.isArray(p.timeDeltas)
  )
    return false;
  const ids = new Set<number>();
  for (const node of p.nodes) {
    const f = node?.callFrame;
    if (
      !f ||
      !Number.isSafeInteger(node.id) ||
      ids.has(node.id) ||
      typeof f.url !== 'string' ||
      typeof f.functionName !== 'string' ||
      !Number.isInteger(f.lineNumber) ||
      (node.children != null && (!Array.isArray(node.children) || !node.children.every(Number.isSafeInteger)))
    )
      return false;
    ids.add(node.id);
  }
  return p.samples.every((id) => ids.has(id)) && p.timeDeltas.every(Number.isFinite);
}

export async function readCaptures(dir: string, from: number, to: number) {
  const captures: Capture[] = [];
  const files = await readdir(dir, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw e;
    return [];
  });
  for (const file of files) {
    const match = /^(device-)?(?:record-(\d{13})\.cpuprofile|memory-(\d{13})\.json)$/.exec(file.name);
    if (!match || !file.isFile()) continue;
    const at = Number(match[2] ?? match[3]);
    if (at < from || at >= to) continue;
    const source = match[1] ? 'device' : 'server';
    let data: unknown;
    try {
      data = JSON.parse(await readFile(join(dir, file.name), 'utf8'));
    } catch (error) {
      // The writer may still be appending, or may have just expired the file.
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (match[2]) {
      if (!profile(data)) continue;
      const seconds = data.vibenchRecordingSeconds;
      const stack = programs(data).filter(
        ([fn, url]) => /^[\w.$<>]+$/.test(fn) && /^(?:[\w.-]+|node:sqlite)$/.test(url),
      );
      captures.push({
        at,
        source,
        stack,
        coverageMs: (data.endTime - data.startTime) / 1000,
        seconds: seconds != null && Number.isInteger(seconds) && seconds >= 5 && seconds <= 120 ? seconds : undefined,
      });
    } else if (data && typeof data === 'object' && !Array.isArray(data)) {
      const objects = Object.fromEntries(
        Object.entries(data).filter(([name, n]) => /^[\w.$<> ]+$/.test(name) && Number.isSafeInteger(n) && n >= 0),
      );
      captures.push({ at, source, objects });
    }
  }
  return captures;
}
