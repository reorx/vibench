// A stand-in for claude and agy, run as `bun fake-model.ts <folder> <their arguments>`. rules.json of the folder says what
// each call does by a word in its input, one outcome per call and `ok` after the last; every call is logged.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [folder, ...args] = process.argv.slice(2) as [string, ...string[]];
const at = (name: string) => join(folder, name);
const agy = args.includes('--agent');
const input = agy ? args[args.indexOf('-p') + 1]! : await Bun.stdin.text();
const system = agy
  ? readFileSync(join(args[args.indexOf('--add-dir') + 1]!, '.agents/agents/deputy-eval.md'), 'utf8')
  : args[args.indexOf('--system-prompt') + 1]!;

const rules = existsSync(at('rules.json'))
  ? (JSON.parse(readFileSync(at('rules.json'), 'utf8')) as { match: string; outcomes: string[] }[])
  : [];
const rule = rules.find((r) => input.includes(r.match));
const before = existsSync(at('log.jsonl'))
  ? readFileSync(at('log.jsonl'), 'utf8')
      .split('\n')
      .filter((line) => line && JSON.parse(line).match === rule?.match).length
  : 0;
const env = process.env;
appendFileSync(
  at('log.jsonl'),
  JSON.stringify({
    match: rule?.match ?? '',
    input,
    system,
    args,
    env: { HTTP_PROXY: env.HTTP_PROXY, HTTPS_PROXY: env.HTTPS_PROXY, NO_PROXY: env.NO_PROXY, ALL_PROXY: env.ALL_PROXY },
  }) + '\n',
);

const outcome = rule?.outcomes[before] ?? 'ok';
if (outcome === 'hold') while (!existsSync(at('release'))) await Bun.sleep(10);

const say = (result: string, more: object = {}) => {
  console.log(
    JSON.stringify(
      agy
        ? { status: 'SUCCESS', response: result, conversation_id: `made-${before}-${input.length}` }
        : { result, total_cost_usd: 0.01, is_error: false, ...more },
    ),
  );
};
// One judgement for each Question the message holds; a made-up sent text has no heading and is one Question.
const asked = input.match(/^### /gm)?.length ?? 1;
const answer = (more: object, count = asked) => JSON.stringify(Array(count).fill({ why: 'made-up why', ...more }));

if (outcome === 'exit') {
  console.error('made-up crash');
  process.exit(3);
}
if (outcome === 'quota') {
  say("You've hit your limit · resets 3pm", { is_error: true, api_error_status: 429 });
  process.exit(1);
}
if (outcome === 'garbage') say('not a judgement');
else if (outcome === 'leaving') say(answer({ id: 'Q1', leave: false, sure: 80 }));
else if (outcome === 'wrong-id') say(answer({ id: 'Q999', touches: 'dev', sure: 40 }));
else if (outcome === 'unsure') say(answer({ id: 'Q1', touches: 'easy', sure: 40 }));
else if (outcome === 'short') say(answer({ id: 'Q1', touches: 'easy', sure: 90 }, asked - 1));
else say(answer({ id: 'Q1', touches: 'easy', sure: 90 }));
