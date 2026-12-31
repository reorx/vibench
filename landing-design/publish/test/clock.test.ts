import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createWorker } from '../worker/index.ts';

test.beforeEach((t) => {
  assert.ok('mock' in t);
  const outbound = t.mock.method(globalThis, 'fetch', () => assert.fail('outbound fetch'));
  t.after(() => assert.equal(outbound.mock.callCount(), 0));
});

const path = '/_ops/clock';
const nonce = '0123456789abcdef'.repeat(2);
const request = (suffix: string, method = 'GET') => new Request('https://site.invalid' + suffix, { method });

const makeWorker = (now: () => number) => createWorker({ version: 2, now, send: async () => assert.fail('mail') });
async function dispatch(req: Request, worker = makeWorker(() => assert.fail('unexpected clock read'))) {
  const accesses: PropertyKey[] = [];
  const forbidden = new Proxy(
    {},
    {
      get(_, key) {
        accesses.push(key);
        assert.fail(String(key));
      },
    },
  ) as Parameters<typeof worker.fetch>[1];
  const response = await Reflect.apply(worker.fetch, worker, [req, forbidden, forbidden]);
  assert.deepEqual(accesses, []);
  return response;
}

test('retired clock path returns 404 without sampling, reflecting the nonce or using bindings', async (t) => {
  const now = t.mock.fn(() => 1800000000000);
  const worker = makeWorker(now);
  let seed = 417;
  const next = () => (seed = (seed * 16807) % 2147483647);
  const queries = ['', '?n=', '?n=' + nonce, '?n=' + nonce + '&n=' + nonce];
  for (let i = 0; i < 16; i++) {
    queries.push('?n=' + Array.from({ length: 32 }, () => (next() % 16).toString(16)).join(''));
  }
  for (const query of queries) {
    const response = await dispatch(request(path + query), worker);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), '');
  }
  for (const method of ['POST', 'HEAD', 'OPTIONS', 'PUT'])
    assert.equal((await dispatch(request(path + '?n=' + nonce, method), worker)).status, 404);
  assert.equal(now.mock.callCount(), 0);
});

test('only the eight business paths precede assets', async () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const business = [
    '/survey/submit',
    '/survey/resend',
    '/survey/capacity',
    '/access/claim',
    '/access/ack',
    '/access/admit',
    '/access/capacity',
    '/survey/export',
  ];
  assert.deepEqual(config.assets.run_worker_first, business);
  for (const other of ['/', '/docs', '/survey', '/install.sh', path + '/', path + 'x', '/_ops/Clock'])
    assert.equal((await dispatch(request(other + '?n=' + nonce))).status, 404);
  for (const route of business) {
    assert.equal((await dispatch(request(route))).status, 405);
    // The export route is closed (404) before it looks at any binding; the others answer by their own rules.
    const expected = route === '/survey/export' ? 404 : route.startsWith('/survey/') ? 403 : 415;
    assert.equal((await dispatch(request(route, 'POST'))).status, expected);
  }
});
