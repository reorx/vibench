import { readdir, readFile, readlink, realpath } from 'node:fs/promises';
import { agentEnvironment } from '../agents/environment.ts';

const unknown = 'cannot determine working directories';
const inside = (root: string, cwd: string) => cwd === root || cwd.startsWith(root + '/');

/** null only after a successful scan. If access is denied, leave the directory for the long timeout. */
export async function occupancy(path: string, platform = process.platform, proc = '/proc'): Promise<string | null> {
  try {
    const root = await realpath(path);
    if (platform === 'darwin') return await macOccupant(root);
    if (platform === 'linux') return await linuxOccupant(root, proc);
    return unknown;
  } catch {
    return unknown;
  }
}

async function macOccupant(root: string) {
  const child = Bun.spawn(['/usr/sbin/lsof', '-nP', '-d', 'cwd', '-F0pcn'], {
    env: agentEnvironment(),
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
    timeout: 10_000,
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  if (code) return unknown;
  let pid = '',
    command = '',
    checked = false;
  for (const field of output.split('\0')) {
    const line = field.replace(/^\n/, '');
    const kind = line[0];
    const value = line.slice(1);
    if (kind === 'p') pid = value;
    if (kind === 'c') command = value;
    if (kind !== 'n' || !value.startsWith('/')) continue;
    checked = true;
    if (inside(root, value)) return pid + ' ' + command;
  }
  return checked ? null : unknown;
}

async function linuxOccupant(root: string, proc: string) {
  let checked = false;
  for (const pid of await readdir(proc)) {
    if (!/^\d+$/.test(pid)) continue;
    const cwd = await readlink(proc + '/' + pid + '/cwd').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null; // Process exited or kernel thread.
    });
    if (!cwd) continue;
    checked = true;
    if (inside(root, cwd)) return pid + ' ' + (await readFile(proc + '/' + pid + '/comm', 'utf8')).trim();
  }
  return checked ? null : unknown;
}
