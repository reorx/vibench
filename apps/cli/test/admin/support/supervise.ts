// launchd's part for one job, in a process of its own (fake-tool, `launchctl bootstrap` with FAKE_LAUNCHCTL_RUNS set):
// supervise.ts <plist> <state>. Runs the program with the environment of the plist and what the stand-in itself needs,
// again when it was killed and not when it ended (KeepAlive.SuccessfulExit=false); what is left of its process group goes
// with it. SIGTERM is `bootout`. <state> holds this process's pid while the job is there to be stopped.
import { closeSync, openSync, rmSync, writeFileSync } from 'node:fs';
import { parseJob } from './job-launchd.ts';

const [plist, state] = process.argv.slice(2) as [string, string];
const job = parseJob(plist);
const { FAKE_TOOL_STATE, FAKE_TOOL_LOG, FAKE_LAUNCHCTL_RUNS, BUN_RUNTIME_TRANSPILER_CACHE_PATH } = process.env;
const own = { FAKE_TOOL_STATE, FAKE_TOOL_LOG, FAKE_LAUNCHCTL_RUNS, BUN_RUNTIME_TRANSPILER_CACHE_PATH };

let stopping = false;
let child: Bun.Subprocess | undefined;
process.on('SIGTERM', () => {
  stopping = true;
  child?.kill('SIGTERM');
});
writeFileSync(state, `${process.pid}\n`);
while (!stopping) {
  const log = openSync(job.log, 'a');
  child = Bun.spawn(job.args, { env: { ...job.env, ...own }, stdin: 'ignore', stdout: log, stderr: log, detached: true });
  closeSync(log);
  await child.exited;
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {}
  if (child.exitCode === 0) break;
}
rmSync(state, { force: true });
