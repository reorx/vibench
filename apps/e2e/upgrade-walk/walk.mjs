// The walkthrough's web client for the temporary host. The version headers are the ones the running Server names.
//   node walk.mjs start "<message>" [worktree]  a new Issue with a Sonnet session; waits for the turn to end
//   node walk.mjs send "<message>"      a message to that session; waits for the turn to end
//   node walk.mjs show                  the session as the page reads it
//   node walk.mjs post "<message>"      a message to that session, without waiting for anything
//   node walk.mjs until "<regex>" [s]   until an item after the last start, send or post matches; prints what came after it
//   node walk.mjs coordinator open <name> <folder> "<message>"    a new Coordinator, called <name> here alone, in the
//                                       project of that folder of the host; waits for its answer
//   node walk.mjs coordinator tell <name> "<message>"    without waiting: `until` looks at the session of its Router
//   node walk.mjs coordinator worker <name> <worker>     waits for that Worker, whose session `until` looks at from then on
//   node walk.mjs coordinator list      the ones the Server has, each with its Workers
//   node walk.mjs models [<name>…]      the model of each entry in the projects' configuration, and in what is kept of
//                                       those Coordinators; what was written stands after a #
//   node walk.mjs raw <METHOD> <path>   one request with the login
//   node walk.mjs update                what GET /api/update says, in one line
//   node walk.mjs update check          asks for the newest version
//   node walk.mjs update download|restart <version> [n]    n requests at once; says how many runs came of them
//   node walk.mjs update cancel
//   node walk.mjs update until <regex> <seconds>    until that line matches; prints each line that is new
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const R = '/private/tmp/vb-w3';
const BASE = 'http://127.0.0.1:51980';
const STATE = `${R}/walk.json`;
const saved = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const keep = (more) => writeFileSync(STATE, JSON.stringify(Object.assign(saved, more), null, 2));

// While versions change there is nobody to ask; the one that has come names its own when it refuses that of before.
const updating = process.argv[2] === 'update' && saved.cookie;
let version = updating ? saved.version : await (await fetch(`${BASE}/api/version`)).json();
if (!updating) keep({ version });
const headers = () => ({
  'content-type': 'application/json',
  'x-vibench-api-version': String(version.apiVersion),
  'x-vibench-tunnel-version': String(version.tunnelVersion),
});
async function call(method, path, body) {
  const answer = await fetch(`${BASE}${path}`, {
    method, headers: { ...headers(), cookie: saved.cookie ?? '' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await answer.text();
  const said = text ? JSON.parse(text) : null;
  if (said?.error?.code === 'version_mismatch' && said.versions.apiVersion !== version.apiVersion) {
    version = said.versions;
    keep({ version });
    return call(method, path, body);
  }
  return { status: answer.status, body: said };
}
async function ok(method, path, body) {
  const answer = await call(method, path, body);
  if (answer.status >= 300) throw new Error(`${method} ${path} → ${answer.status} ${JSON.stringify(answer.body).slice(0, 600)}`);
  return answer.body;
}
async function login() {
  if (saved.cookie && (await call('GET', '/api/auth/me')).status === 200) return;
  const answer = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST', headers: headers(), body: JSON.stringify({ username: 'probe', password: 'walk-password-1' }),
  });
  if (!answer.ok) throw new Error(`login ${answer.status} ${await answer.text()}`);
  keep({ cookie: answer.headers.getSetCookie()[0].split(';')[0] });
}
/** The host's own device is connected; what is sent before is answered 200 with a startError. */
async function online(seconds) {
  const from = Date.now();
  while (Date.now() - from < seconds * 1000) {
    const answer = await call('GET', '/api/devices');
    if (answer.status === 200 && answer.body.devices.some((device) => device.online)) return Date.now() - from;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the device is not online after ${seconds} s`);
}
/** As the page does it: a session that ended with its Dispatcher is resumed by the message. */
async function say(text) {
  const { status } = (await ok('GET', `/api/sessions/${saved.sessionId}`)).session;
  const answer = await ok('POST', `/api/sessions/${saved.sessionId}/${status === 'running' ? 'messages' : 'resume'}`, { text });
  if (answer.startError) throw new Error(`was ${status}, not resumed: ${JSON.stringify(answer.startError)}`);
  return status;
}
async function items(id) {
  return (await ok('GET', `/api/sessions/${id}/items?after=0&limit=200`)).items;
}
/** What an item says; a tool call has no text of its own, so all of it. */
const said = (item) => item.text ?? item.message ?? item.outcome ?? item.status ?? JSON.stringify(item);
const line = (item) => `  ${item.id} ${item.kind} ${JSON.stringify(said(item)).slice(0, 160)}`;
/** Until a turn ended after `after`; 30 s is far above what these one-line answers take. */
async function turnEnd(id, after) {
  const from = Date.now();
  while (Date.now() - from < 30_000) {
    const all = await items(id);
    const end = all.find((item) => item.id > after && item.kind === 'turn_end');
    if (end) return { all, ms: Date.now() - from };
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const session = await ok('GET', `/api/sessions/${id}`);
  throw new Error(`no turn end: ${JSON.stringify(session).slice(0, 900)}\n${(await items(id)).map(line).join('\n')}`);
}
function native(id) {
  const db = new DatabaseSync(`${R}/home/.vibench/data/vibench.sqlite`, { readOnly: true });
  const row = db.prepare('select agent_session_id as id from as_replica_sessions where id = ?').get(id);
  db.close();
  return row?.id;
}

async function projectOf(folder) {
  const projects = saved.projects ?? {};
  if (!projects[folder]) keep({ projects: { ...projects, [folder]: (await ok('POST', '/api/projects', { path: `${R}/${folder}` })).project.id } });
  return saved.projects[folder];
}
const overview = async (id) => (await ok('GET', `/api/coordinators/${id}`)).parts;
/** What find gives, once it does. */
async function awaited(what, seconds, find) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const found = await find();
    if (found) return found;
    if (Date.now() > until) throw new Error(`${what}: not after ${seconds} s`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}
/** `until` looks at the session from now on, or from its beginning. */
const lookAt = async (sessionId, now) => keep({ sessionId, mark: now ? ((await items(sessionId)).at(-1)?.id ?? 0) : 0 });
const COORDINATOR = {
  async open(name, folder, text) {
    const { id } = (await ok('POST', '/api/coordinators', { projectId: await projectOf(folder) })).summary;
    keep({ coordinators: { ...saved.coordinators, [name]: id } });
    await ok('POST', `/api/coordinators/${id}/messages`, { text });
    const session = await awaited('a session of its Router', 15, async () => (await overview(id)).router.session);
    await lookAt(session.id);
    const { all, ms } = await turnEnd(session.id, 0);
    const { agent, model, effort } = session.choice;
    console.log(`API ${version.apiVersion} ${name} runs on ${agent} ${model} ${effort}; turn ended after ${ms} ms\n${all.map(line).join('\n')}`);
  },
  async tell(name, text) {
    const id = saved.coordinators[name];
    const { session } = (await overview(id)).router;
    if (session) await lookAt(session.id, true);
    await ok('POST', `/api/coordinators/${id}/messages`, { text });
    if (!session) await lookAt((await awaited('a session of its Router', 15, async () => (await overview(id)).router.session)).id);
    console.log(`told ${name}`);
  },
  async worker(name, worker) {
    const id = saved.coordinators[name];
    const { sessions, agent, model, effort } = await awaited(`${worker} of ${name}`, 15, async () =>
      (await overview(id)).workers.find((each) => each.name === worker && each.sessions.length));
    await lookAt(sessions.at(-1).id);
    console.log(`${worker} runs on ${agent} ${model} ${effort}`);
  },
  async list() {
    for (const { id } of (await ok('GET', '/api/coordinators')).coordinators) {
      const name = Object.keys(saved.coordinators).find((each) => saved.coordinators[each] === id) ?? id;
      const workers = (await overview(id)).workers.map((each) => `${each.name} ${each.agent} ${each.status}`);
      console.log(`${name}: ${workers.join(', ') || 'no Workers'}`);
    }
  },
};
function choices(what, { router, worker, roles }) {
  const lists = { coordinator: router.models, worker: worker.models, ...Object.fromEntries(roles.map((role) => [role.name, role.models])) };
  for (const [list, models] of Object.entries(lists))
    for (const { text, choice, problem } of models)
      console.log(`${what} ${list}: ${choice ? `${choice.agent} ${choice.model} ${choice.effort}` : problem} # ${text}`);
}

/** What the page would show, in one line; the Server may be away. */
function updateLine({ current, latest, ready, run, blocked, impact }) {
  const of = run && `${run.kind} ${run.from}→${run.to} ${run.state}/${run.step}${run.download ? ` ${run.download.received}/${run.download.size}` : ''}`;
  return [
    `current ${current}`, `latest ${latest?.version ?? '-'}`, `ready ${ready?.version ?? '-'}`, `run ${of ?? '-'}`,
    `failure ${run?.failure ? `${run.failure.code} ${run.failure.outcome} 「${run.failure.message}」` : '-'}`,
    `blocked ${blocked?.code ?? '-'}`, `working ${impact.working}`,
  ].join(' | ');
}
async function updateNow() {
  try {
    const { status, body } = await call('GET', '/api/update');
    return status === 200 ? { line: updateLine(body), body } : { line: `${status} ${body?.error?.code ?? ''}` };
  } catch (error) {
    return { line: `no answer: ${error.cause?.code ?? error.name}` };
  }
}

const [command, ...rest] = process.argv.slice(2);
if (!updating) await login();
if (command === 'start') {
  const projectId = await projectOf('project');
  const agent = { agent: 'claude', model: 'claude-sonnet-5', effort: 'low' };
  const made = await ok('POST', `/api/projects/${projectId}/issues`, {
    title: '升级走查', description: rest[0], initialKind: 'default', planMode: false, workspace: rest[1] ?? 'main', ...agent,
    executeAgent: 'claude', executeModel: 'claude-sonnet-5', executeEffort: 'low',
    autoReview: false, verificationMode: 'off', start: true,
  });
  // `start: true` starts it; the answer may come before there is a session.
  let sessionId = made.session?.id;
  for (let tries = 0; !sessionId && tries < 40; tries++) {
    const answer = await ok('GET', `/api/issues/${made.issue.id}`);
    sessionId = answer.issue.run?.session?.id;
    if (!sessionId) await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!sessionId) throw new Error(JSON.stringify(await ok('GET', `/api/issues/${made.issue.id}`)).slice(0, 1800));
  keep({ sessionId });
  const { all, ms } = await turnEnd(sessionId, 0);
  console.log(`API ${version.apiVersion} session ${sessionId} native ${native(sessionId)} turn ended after ${ms} ms`);
  console.log(all.map(line).join('\n'));
} else if (command === 'send') {
  const before = (await items(saved.sessionId)).at(-1)?.id ?? 0;
  keep({ mark: before });
  const status = await say(rest[0]);
  console.log(`was ${status}`);
  const { all, ms } = await turnEnd(saved.sessionId, before);
  console.log(`API ${version.apiVersion} session ${saved.sessionId} native ${native(saved.sessionId)} turn ended after ${ms} ms`);
  console.log(all.filter((item) => item.id > before).map(line).join('\n'));
} else if (command === 'post') {
  const mark = (await items(saved.sessionId)).at(-1)?.id ?? 0;
  const status = await say(rest[0]);
  keep({ mark });
  console.log(`posted, was ${status}, last item ${mark}`);
} else if (command === 'until') {
  const wanted = new RegExp(rest[0]);
  const from = Date.now();
  let all = [];
  while (Date.now() - from < Number(rest[1] ?? 60) * 1000) {
    all = await items(saved.sessionId);
    if (all.some((item) => item.id > saved.mark && wanted.test(said(item)))) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  const found = all.some((item) => item.id > saved.mark && wanted.test(said(item)));
  console.log(all.filter((item) => item.id > saved.mark).map(line).join('\n'));
  console.log(`${found ? 'found' : 'NOT FOUND'} /${rest[0]}/ after ${Date.now() - from} ms; native ${native(saved.sessionId)}`);
  if (!found) process.exit(1);
} else if (command === 'online') {
  console.log(`the device is online after ${await online(Number(rest[0] ?? 40))} ms`);
} else if (command === 'show') {
  const session = (await ok('GET', `/api/sessions/${saved.sessionId}`)).session;
  const all = await items(saved.sessionId);
  console.log(`API ${version.apiVersion} native ${native(saved.sessionId)} status ${session.status} run ${session.runState ?? ''} items ${all.length}`);
  console.log(all.map(line).join('\n'));
} else if (command === 'update') {
  const [verb, about, count] = rest;
  if (!verb) console.log((await updateNow()).line);
  else if (verb === 'until') {
    const from = Date.now();
    let before = '';
    for (;;) {
      const { line } = await updateNow();
      // The bytes change all the time: a line for each quarter is enough.
      const quarter = line.replace(/ (\d+)\/(\d+)/, (_, received, size) => ` ${Math.floor((received / size) * 4)}/4 下载`);
      if (quarter !== before) console.log(`  ${((Date.now() - from) / 1000).toFixed(1)}s ${quarter}`);
      before = quarter;
      if (new RegExp(about).test(line)) break;
      if (Date.now() - from > Number(count) * 1000) {
        console.log(`NOT FOUND /${about}/ after ${count} s`);
        process.exit(1);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  } else if (verb === 'check' || verb === 'cancel') {
    const { status, body } = await call('POST', `/api/update/${verb}`);
    console.log(status, body.error ? JSON.stringify(body.error) : updateLine(body));
  } else {
    const all = await Promise.all(
      Array.from({ length: Number(count ?? 1) }, () => call('POST', `/api/update/${verb}`, { version: about })),
    );
    const statuses = [...new Set(all.map(({ status }) => status))];
    const runs = [...new Set(all.map(({ body }) => body.run?.id))];
    console.log(`${all.length} × ${verb} ${about}: answers ${statuses}, runs ${runs}`);
    if (statuses.length !== 1 || runs.length !== 1 || statuses[0] !== 202) {
      console.log(all.map(({ status, body }) => `  ${status} ${JSON.stringify(body.error ?? body.run?.id)}`).join('\n'));
      process.exit(1);
    }
  }
} else if (command === 'coordinator') {
  await COORDINATOR[rest[0]](...rest.slice(1));
} else if (command === 'models') {
  for (const [folder, projectId] of Object.entries(saved.projects))
    choices(folder, (await ok('GET', `/api/deck/preference?projectId=${projectId}`)).preference);
  for (const name of rest) choices(`kept by ${name}`, (await overview(saved.coordinators[name])).meta.preference);
} else if (command === 'raw') {
  console.log(JSON.stringify(await call(rest[0], rest[1], rest[2] && JSON.parse(rest[2])), null, 1).slice(0, 4000));
}
