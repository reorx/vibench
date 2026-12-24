// The public release, on this Mac: release.json at the root, the packages where GitHub has them. And a Mac whose codesign
// says that every program is ours, which is asked of a downloaded package before anything else.
import { readFileSync } from 'node:fs';
import type { SystemFacts } from '../../../src/admin/context.ts';
import type { FakePackage } from './fake-package.ts';
import { fixedSystem } from './context.ts';

export const SIGNING = { teamId: 'YU3FMV36N2', identity: 'Developer ID Application: T' };

export function ourPrograms(facts: Parameters<typeof fixedSystem>[0] = {}): SystemFacts {
  return {
    ...fixedSystem({
      signature: (file) => ({
        invalid: null,
        unreadable: null,
        signature: {
          teamId: SIGNING.teamId,
          authority: SIGNING.identity,
          identifier: file.endsWith('.app')
            ? 'dev.vibench.host'
            : file.endsWith('dispatcher')
              ? 'dev.vibench.dispatcher'
              : 'dev.vibench.cli',
        },
      }),
      ...facts,
    }),
    run: () => ({ code: 0, stdout: '' }),
  };
}

export type Answer = (request: Request, body: Uint8Array<ArrayBuffer>) => Response | Promise<Response>;

/** With Range, as GitHub's. */
const whole: Answer = (request, body) => {
  const from = Number(/^bytes=(\d+)-$/.exec(request.headers.get('range') ?? '')?.[1] ?? 0);
  if (!from) return new Response(body);
  return new Response(body.slice(from), {
    status: 206,
    headers: { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` },
  });
};

export function releaseSite() {
  const site = {
    /** What was asked for, as `release.json` or the package's name, with the Range. */
    asked: [] as string[],
    manifest: undefined as Record<string, unknown> | undefined,
    body: new Uint8Array(0) as Uint8Array<ArrayBuffer>,
    answer: whole as Answer,
    /** The names of the files GitHub attached after it was public. */
    attached: [] as string[],
    /** `pkg` is the newest public version from now on; undefined: the site is down. */
    offer(pkg: FakePackage | undefined, more: Record<string, unknown> = {}) {
      site.manifest = pkg && {
        ...JSON.parse(readFileSync(pkg.release, 'utf8')),
        channel: 'stable',
        notes: `${pkg.version} 的说明`,
        ...more,
      };
      if (pkg) site.body = new Uint8Array(readFileSync(pkg.archive));
    },
    whole,
    url: '',
    downloads: () => site.asked.filter((name) => name !== 'release.json').length,
    stop: () => void server.stop(true),
  };
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 0,
    fetch: (request) => {
      const name = new URL(request.url).pathname.split('/').at(-1)!;
      const range = request.headers.get('range');
      site.asked.push(range ? `${name} ${range}` : name);
      if (name.startsWith('vibench-devices-'))
        return site.attached.includes(name) ? Response.json({}) : new Response('', { status: 404 });
      if (name !== 'release.json') return site.answer(request, site.body);
      return site.manifest ? Response.json(site.manifest) : new Response('down', { status: 503 });
    },
  });
  site.url = server.url.href;
  return site;
}
