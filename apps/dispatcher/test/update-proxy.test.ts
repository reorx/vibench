import { afterEach, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionMismatchReason } from '@vibench/protocol';
import { selfUpdate, updateRoute } from '../src/self-update.ts';

const now = 700000;
for (const allowed of [false, true]) {
  for (const configured of [false, true]) {
    const canBorrow = allowed && configured;
    it(`allowed=${allowed}, configured=${configured}: only recent direct failure bypasses backoff`, () => {
      expect(updateRoute(undefined, now, allowed, configured)).toBe('direct');
      for (const failed of [undefined, 'direct', 'proxy'] as const) {
        expect(updateRoute({ attemptedAt: 100000, failed }, now, allowed, configured)).toBe('direct');
        expect(updateRoute({ attemptedAt: 100001, failed }, now, allowed, configured)).toBe(
          canBorrow && failed === 'direct' ? 'proxy' : 'backoff',
        );
      }
    });
  }
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const clean of cleanups.splice(0)) clean();
});

function serve(answer: () => Response) {
  const asked: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch(request) {
      asked.push(new URL(request.url).pathname);
      return answer();
    },
  });
  cleanups.push(() => server.stop(true));
  return { asked, url: `http://127.0.0.1:${server.port}` };
}

it.each(['ok', 'bad checksum', 'proxy offline'])('borrows only for the published file: %s', async (outcome) => {
  const stateDir = mkdtempSync(join(tmpdir(), 'vibench-update-'));
  cleanups.push(() => rmSync(stateDir, { recursive: true, force: true }));
  const executable = join(stateDir, 'dispatcher');
  const marker = () => JSON.parse(readFileSync(join(stateDir, 'self-update-backoff.json'), 'utf8'));
  writeFileSync(executable, 'old');
  const proxy = serve(() => new Response(outcome === 'ok' ? 'new' : 'wrong'));
  const host = serve(
    () =>
      new Response(null, {
        status: 302,
        headers: {
          'X-Vibench-Protocol': '8',
          'X-Vibench-Sha256': createHash('sha256').update('new').digest('hex'),
          Location: 'http://127.0.0.1:1/release',
        },
      }),
  );
  const url = outcome === 'proxy offline' ? 'http://127.0.0.1:1' : proxy.url;
  const input = {
    stateDir,
    executable,
    serverUrl: host.url,
    reason: versionMismatchReason(8),
    now,
    claudeProxy: url.replace('//', '//user:SECRET@'),
  };
  const first = await selfUpdate(input).catch(String);
  expect(first).toContain('download failed');
  expect(marker()).toEqual({ attemptedAt: now, failed: 'direct' });
  expect(await selfUpdate(input)).toBe('backoff');
  expect(proxy.asked).toEqual([]);
  const second = await selfUpdate({ ...input, reason: versionMismatchReason(8, true) }).catch(String);
  expect(second).not.toContain('SECRET');
  expect(host.asked).toHaveLength(2);
  expect(proxy.asked).toEqual(outcome === 'proxy offline' ? [] : ['/release']);
  if (outcome === 'ok') expect(second).toBe('updated');
  if (outcome === 'bad checksum') {
    expect(second).toContain('checksum mismatch');
    expect(marker()).toEqual({ attemptedAt: now });
  }
  if (outcome === 'proxy offline') expect(marker().failed).toBe('proxy');
  expect(readFileSync(executable, 'utf8')).toBe(outcome === 'ok' ? 'new' : 'old');
});
