import { smokeChoice } from './model.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { saveJson, SmokeHost } from './host.ts';
import { runSmoke, SmokeFailure } from './run.ts';
import { SmokeStory } from './story.ts';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const usage =
  '用法：pnpm --filter @vibench/e2e coordinator-smoke [--agent claude|codex|agy|pi] [--model gemini-hydrogen:high|<提供方>/<型号>:<effort>] [--output <证据父目录>]';

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      agent: { type: 'string' },
      model: { type: 'string' },
      help: { type: 'boolean' },
      output: { type: 'string' },
    },
  });
  if (values.help) {
    console.log(usage);
    return 0;
  }
  const choice = smokeChoice(values.agent, values.model);
  const date = new Date();
  const localDate = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const parent =
    values.output === undefined
      ? join(root, 'tmp', `${localDate}-coordinator-smoke`)
      : resolve(process.env.INIT_CWD ?? root, values.output);
  mkdirSync(parent, { recursive: true });
  const dir = join(parent, `smoke-${date.toISOString().replaceAll(':', '-')}-${randomUUID().slice(0, 8)}`);
  mkdirSync(dir, { mode: 0o700 });
  console.log(`证据目录 ${dir}`);

  const controller = new AbortController();
  const deadline = setTimeout(
    () => controller.abort(new SmokeFailure('unverified', '达到全程 30 分钟时限')),
    30 * 60_000,
  );
  const interrupt = () => controller.abort(new SmokeFailure('unverified', '本轮收到退出信号'));
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const signal of signals) process.on(signal, interrupt);
  try {
    const story = new SmokeStory(new SmokeHost(dir, controller.signal, choice));
    const report = await runSmoke({
      start: () => story.start(),
      steps: story.steps(),
      cleanup: () => story.cleanup(),
      save: (value) => saveJson(dir, 'report.json', value),
      print: console.log,
    });
    const passed = report.steps.filter((step) => step.status === 'passed').length;
    if (report.failure) console.error(`[${report.failure.kind}] ${report.failure.message}`);
    if (!report.cleanup?.clean) console.error(`清理未确认完成，见 ${join(dir, 'cleanup.json')}`);
    console.log(
      `通过 ${passed}/${report.steps.length}，未完成 ${report.steps.length - passed} 项，` +
        `耗时 ${(report.ms / 1000).toFixed(1)}s，报告 ${join(dir, 'report.json')}`,
    );
    return report.ok ? 0 : 1;
  } finally {
    clearTimeout(deadline);
    for (const signal of signals) process.off(signal, interrupt);
  }
}

main()
  .then((status) => {
    process.exitCode = status;
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
