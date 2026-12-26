// Runs scripts/test-run.ts's main() with the steps, root and lock from FAKE_PLAN, for scripts/test/test-run.test.ts.
// FAKE_PLAN.results (by step label) stands in for running the steps: each prints its output and ends as given at
// once, so a time limit is reached without waiting for it. A result's packages are what pnpm reports. FAKE_PLAN.scope stands in for pnpm ls. Passes are recorded
// only in FAKE_PLAN.passed.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassedStore } from '../../test-passed.ts';
import { failedFiles, failureLines, fileTimes, main, packageProgress, type Step, type StepResult } from '../../test-run.ts';

type Result = { output: string; code?: number | null; timedOut?: boolean; packages?: Record<string, boolean> };

const plan = JSON.parse(process.env.FAKE_PLAN ?? '{}');
const results: Record<string, Result> | undefined = plan.results;

async function fakeStep(step: Step, opts: { limitMs: number; onOutput?: (chunk: string) => void }): Promise<StepResult> {
  const result = results![step.label];
  if (!result) throw new Error(`no result for the step ${step.label}`);
  if (result.packages) {
    const status = Object.entries(result.packages).map(([dir, ok]) => [
      join(plan.root, dir),
      { status: ok ? 'passed' : 'failure', duration: 1000 },
    ]);
    const summary = { executionStatus: Object.fromEntries(status) };
    writeFileSync(join(plan.root, 'pnpm-exec-summary.json'), JSON.stringify(summary));
  }
  const output = `fake step: limit ${Math.round(opts.limitMs / 1000)}s\nfake args: ${step.args.join(' ')}\n${result.output}`;
  opts.onOutput?.(output);
  const progress = packageProgress(output);
  return {
    code: result.code ?? null,
    signal: null,
    ms: 1000,
    timedOut: result.timedOut ?? false,
    aborted: false,
    tail: output.split('\n').filter(Boolean).slice(-15),
    failures: failureLines(output),
    failedFiles: failedFiles(output),
    fileTimes: fileTimes(output),
    ...(progress.length && { progress }),
  };
}

process.exitCode = await main(plan.command, {
  root: plan.root,
  groups: plan.groups,
  lockDir: plan.lock ?? null,
  pollMs: plan.pollMs,
  extra: plan.extra,
  passed: plan.passed ? new PassedStore(plan.passed, '本机') : null,
  ...(results && { runStep: fakeStep }),
  ...('scope' in plan && {
    pnpmScope: (_root: string, args: string[]) =>
      plan.scope?.filter((dir: string) => !args.includes(`!./${dir}`)) ?? null,
  }),
});
