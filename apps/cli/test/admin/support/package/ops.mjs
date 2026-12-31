// Every other script of a fake package's server/cli/ (relay, set-user, session-stop, verification-remove,
// dev-to-live): logs how it was called to <cwd>/run/fake-ops.log and answers like the real one where
// `vibench` reads the answer. relay keeps its membership in <VIBENCH_RELAY_STATE_DIR>/fake-relay.json;
// set-user keeps the one user's name in run/fake-user (--show prints it) and refuses a second name (user_exists)
// without --rename, like the Server. A package without node/ runs it from its
// bin/vibench as `ops.mjs --via <that bin/vibench> <script> …` (`__server-cli`); `program` says which ran it.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const via = process.argv[2] === '--via';
const program = via ? process.argv[3] : 'node';
const script = via ? process.argv[4] : basename(process.argv[1], '.mjs');
const args = process.argv.slice(via ? 5 : 2);
const env = process.env;
const stdin = process.stdin.isTTY ? '' : readFileSync(0, 'utf8');
mkdirSync(join(process.cwd(), 'run'), { recursive: true });
appendFileSync(
  join(process.cwd(), 'run', 'fake-ops.log'),
  JSON.stringify({
    program,
    script,
    args,
    stdin,
    db: env.VIBENCH_DB_PATH ?? null,
    relay: env.VIBENCH_RELAY_STATE_DIR ?? null,
    agentKey: Boolean(env.VIBENCH_AGENT_KEY),
    webOrigin: env.VIBENCH_WEB_ORIGIN ?? null,
  }) + '\n',
);

if (script === 'relay') {
  mkdirSync(env.VIBENCH_RELAY_STATE_DIR, { recursive: true });
  const state = join(env.VIBENCH_RELAY_STATE_DIR, 'fake-relay.json');
  const membership = existsSync(state) ? JSON.parse(readFileSync(state, 'utf8')).membership : 'unjoined';
  const status = (m) => ({ relayUrl: m === 'joined' ? 'wss://relay.example' : null, hostId: m === 'joined' ? 'hst_1' : null, membership: m, enabled: m === 'joined', connection: m === 'joined' ? 'connected' : 'idle', devices: 0, lastError: null, observedAt: new Date().toISOString(), stale: false });
  if (args[0] === 'status') console.log(JSON.stringify(status(membership), null, 2));
  else if (args[0] === 'join') {
    // What the Server's relay script prints on a refusal: one JSON line, its message may span lines.
    const refusals = {
      'REFUSED-FULL': { error: 'relay_full_manual', message: '中转已满，这次没有用掉准入码。请在有效期内稍后再试。手工发放的码请联系发码人。' },
      'REFUSED-UNKNOWN': { error: 'join_unknown', message: '加入结果未确认。请再提交一次同一枚准入码。' },
    };
    if (refusals[stdin.trim()]) {
      console.error(JSON.stringify(refusals[stdin.trim()]));
      process.exit(1);
    }
    if (!['INVITE-OK', 'ri_A-z_' + '9'.repeat(39), 'vb_2x4y6z8a0b1c2d3e4f5g6h7j8k'].includes(stdin.trim())) {
      console.error(JSON.stringify({ error: 'invite_invalid', message: '邀请码无效' }));
      process.exit(1);
    }
    writeFileSync(state, JSON.stringify({ membership: 'joined' }));
    console.log(JSON.stringify(status('joined'), null, 2));
  } else if (args[0] === 'pair-link') {
    if (membership !== 'joined') {
      console.error(JSON.stringify({ error: 'relay_unjoined', message: '这台 Mac 还没有加入中转' }));
      process.exit(1);
    }
    console.log('https://app.vibench.dev/pair#fake-link');
    console.log('[QR]');
  } else console.log(JSON.stringify(status(membership), null, 2));
} else if (script === 'set-user') {
  const file = join(process.cwd(), 'run', 'fake-user');
  const [name, option] = args;
  const current = existsSync(file) ? readFileSync(file, 'utf8') : null;
  if (name === '--show') {
    console.log(JSON.stringify({ username: current }));
    process.exit(0);
  }
  if (current !== null && current !== name && option !== '--rename') {
    console.error('user_exists');
    process.exit(1);
  }
  if ((stdin.split('\n')[0] ?? '').length < 8) {
    console.error('the password needs at least 8 characters');
    process.exit(1);
  }
  writeFileSync(file, name);
  console.log(`Password set for ${name}. Existing logins were signed out.`);
} else console.log(`${script} ran`);
