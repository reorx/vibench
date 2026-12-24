// The walkthrough's stand-in for app.vibench.dev and GitHub, on 127.0.0.1:51981: release.json of the version it is told
// to offer, and the packages of tmp/upgrade-walk/packages with Range, as fast as it is told.
//   node site.mjs                         serves
//   node site.mjs offer <version|none>    what release.json names from now on
//   node site.mjs rate <bytes/s|0>        0: as fast as it goes
//   node site.mjs down <seconds>          ends every connection now and takes none for so long
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';

const PORT = 51981;
const PACKAGES = new URL('../../../tmp/upgrade-walk/packages/', import.meta.url).pathname;
const [command, value] = process.argv.slice(2);
if (command) {
  console.log((await (await fetch(`http://127.0.0.1:${PORT}/control?${command}=${value}`)).text()).trim());
  process.exit(0);
}
const told = { offer: 'none', rate: 0, down: 0 };
const name = (version) => `vibench-${version}-darwin-arm64.tar.gz`;
/** The outer release.json of a local build, as the public one says it. */
function release(version) {
  const file = JSON.parse(readFileSync(`${PACKAGES}${name(version).replace(/\.tar\.gz$/, '')}.release.json`, 'utf8'));
  return JSON.stringify({ ...file, channel: 'stable', notes: `走查用的 ${version}` });
}
const sockets = new Set();
const log = (...line) => console.log(new Date().toISOString().slice(11, 23), ...line);
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://site');
  if (url.pathname === '/control') {
    for (const [key, to] of url.searchParams) told[key] = key === 'offer' ? to : Number(to);
    log('told', JSON.stringify(told));
    response.end(JSON.stringify(told));
    if (url.searchParams.has('down')) {
      told.until = Date.now() + told.down * 1000;
      setTimeout(() => sockets.forEach((socket) => socket.destroy()), 50);
    }
    return;
  }
  if (url.pathname === '/release.json') {
    if (told.offer === 'none') return response.writeHead(404).end();
    log('release.json', told.offer);
    return response.end(release(told.offer));
  }
  const version = /^\/reorx\/vibench\/releases\/download\/v([\d.]+)\//.exec(url.pathname)?.[1];
  if (!version || !url.pathname.endsWith(`/${name(version)}`)) return response.writeHead(404).end();
  const file = PACKAGES + name(version);
  const { size } = statSync(file);
  const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? '')?.[1] ?? 0);
  log('package', version, 'from', from, 'of', size);
  response.writeHead(from ? 206 : 200, {
    'content-length': size - from,
    'accept-ranges': 'bytes',
    ...(from && { 'content-range': `bytes ${from}-${size - 1}/${size}` }),
  });
  const step = 256 * 1024;
  for (let at = from; at < size && !response.destroyed; at += step) {
    await new Promise((resolve) => {
      const part = createReadStream(file, { start: at, end: Math.min(at + step, size) - 1 });
      part.on('end', resolve).on('error', resolve);
      response.once('close', resolve);
      part.pipe(response, { end: false });
    });
    if (told.rate) await new Promise((resolve) => setTimeout(resolve, (step / told.rate) * 1000));
  }
  response.end();
});
server.on('connection', (socket) => {
  if (Date.now() < (told.until ?? 0)) return socket.destroy();
  sockets.add(socket);
  socket.on('error', () => {}).on('close', () => sockets.delete(socket));
});
server.listen(PORT, '127.0.0.1', () => log('serves', PACKAGES));
