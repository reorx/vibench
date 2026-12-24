// Records what a page, an anonymous health check and the marker say while versions change: node watch.mjs <seconds>
// Prints a line whenever one of the answers differs from the line before.
import { existsSync, readFileSync, readlinkSync } from 'node:fs';

const R = '/private/tmp/vb-w3';
const H = `${R}/home/.vibench`;
const { cookie } = JSON.parse(readFileSync(`${R}/walk.json`, 'utf8'));
const until = Date.now() + Number(process.argv[2] ?? 60) * 1000;

async function ask(port, path, withCookie) {
  try {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: withCookie ? { cookie } : {}, signal: AbortSignal.timeout(900),
    });
    const text = await answer.text();
    let code = '';
    try { const body = JSON.parse(text); code = body.error?.code ?? (body.build ? body.build.slice(0, 7) : ''); } catch { /* not JSON */ }
    return `${answer.status}${code ? ` ${code}` : ''}`;
  } catch (error) {
    return error.cause?.code ?? error.name;
  }
}
function marker() {
  try {
    const { kind: action, phase, recovery } = JSON.parse(readFileSync(`${H}/run/upgrade.json`, 'utf8'));
    return `${action}/${phase}${recovery ? ` recovery ${recovery.attempts}${recovery.failedAt ? ' failed' : ''}` : ''}`;
  } catch { return '-'; }
}
function link() {
  try { return readlinkSync(`${H}/current`).slice(-14); } catch { return existsSync(`${H}/bin/vibench`) ? 'bin' : '-'; }
}
/** What GET /api/update says of the run, which the page shows. */
async function update() {
  try {
    const answer = await fetch('http://127.0.0.1:51980/api/update', { headers: { cookie }, signal: AbortSignal.timeout(900) });
    if (!answer.ok) return String(answer.status);
    const { run, ready } = await answer.json();
    return `${run ? `${run.kind} ${run.state}/${run.step}${run.failure ? ` ${run.failure.code} ${run.failure.outcome}` : ''}` : '-'} ready ${ready?.version ?? '-'}`;
  } catch (error) { return error.cause?.code ?? error.name; }
}
let before = '';
while (Date.now() < until) {
  const [run, version, anonymous, signedIn, devices, page, server] = await Promise.all([
    update(),
    ask(51980, '/api/version'), ask(51980, '/api/auth/me'), ask(51980, '/api/auth/me', true),
    ask(51980, '/api/devices', true), ask(51980, '/'), ask(51979, '/api/version'),
  ]);
  const line = `marker ${marker()} | version ${version} | me anonymous ${anonymous} | me signed in ${signedIn} | devices ${devices} | page ${page} | server port ${server} | current ${link()} | update ${run}`;
  if (line !== before) console.log(`${new Date().toISOString().slice(11, 23)} ${line}`);
  before = line;
  await new Promise((resolve) => setTimeout(resolve, 100));
}
