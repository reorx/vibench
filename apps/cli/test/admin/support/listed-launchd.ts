// launchctl in the test's own process, for services that only have to be listed and not to run: what launchd says of a job
// is what its plist has. fake-tool, the stand-in program, starts a dozen processes for one bootstrap; launchd.test.ts
// holds the two against each other.
import { readFileSync } from 'node:fs';
import type { Launchctl, ServiceState } from '../../../src/admin/launchd.ts';
import { readJob } from './job-launchd.ts';

export function listedLaunchd() {
  const jobs = new Map<string, ServiceState>();
  /** Each call, as launchctl's arguments without the domain. */
  const calls: string[] = [];
  const ctl: Launchctl = {
    bootstrap: (path) => {
      calls.push(`bootstrap ${path}`);
      const { label, args, env } = readJob(readFileSync(path, 'utf8'));
      if (jobs.has(label)) throw new Error('launchctl bootstrap 失败（5）：Bootstrap failed: 5: Input/output error');
      jobs.set(label, { state: 'running', path, program: args[0], args, osHome: env.HOME, root: env.VIBENCH_HOME });
    },
    bootout: (label) => {
      calls.push(`bootout ${label}`);
      return jobs.delete(label);
    },
    stop: async (label) => ({ wasLoaded: ctl.bootout(label), gone: true }),
    print: (label) => {
      calls.push(`print ${label}`);
      return jobs.get(label);
    },
    kickstart: (label, { kill } = {}) => void calls.push(`kickstart ${kill ? '-k ' : ''}${label}`),
    enable: (label) => void calls.push(`enable ${label}`),
    disable: (label) => void calls.push(`disable ${label}`),
    printDisabled: () => {
      calls.push('print-disabled');
      return null;
    },
  };
  return { ctl, calls };
}
