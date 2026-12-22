import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { get } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadConfig } from './config.ts';

import type { Logger } from './logger.ts';
import { callManagement } from './relay/rpc.ts';
import { createRuntime } from './runtime.ts';

// The release build's check of an unpacked package (kb/plans/2026-11-13-release-install/release-package.md, A5 step 6): the
// Server in the package's bin/vibench (`__server-cli smoke`) migrates an empty database with the package's migrations,
// starts with the package's Web and binaries, and answers. It catches what compiling breaks (a module that does not
// load, a resource that is not where the binary looks) before the package is published; Web Push and passkeys only
// show on a real Mac. Nothing is left behind.

export interface SmokeOptions {
  /** What the Server is told it is (VIBENCH_VERSION); the downloads must report it. */
  version?: string;
  logger?: Logger;
}

export interface SmokeResult {
  ok: true;
  version: string;
  migrations: number;
  checks: string[];
}

/** Throws with what failed. `root` is the package: server/drizzle, web/, bin/vibench, bin/vibench-dispatcher. */
export async function smoke(packageRoot: string, options: SmokeOptions = {}): Promise<SmokeResult> {
  const root = resolve(packageRoot);
  const version = options.version ?? '0.0.0-smoke';
  const logger = options.logger ?? { info() {}, warn() {}, error() {} };
  const paths = {
    drizzle: join(root, 'server', 'drizzle'),
    web: join(root, 'web'),
    cli: join(root, 'bin', 'vibench'),
    dispatcher: join(root, 'bin', 'vibench-dispatcher'),
  };
  for (const path of [paths.drizzle, join(paths.web, 'index.html'), paths.cli, paths.dispatcher])
    if (!existsSync(path)) throw new Error(`the package has no ${path.slice(root.length + 1)} (${path})`);
  const migrations = readdirSync(paths.drizzle).filter((name) => /^\d{14}_/.test(name)).length;
  // A static file besides the page: sirv streams files from disk, which a file inside a binary cannot be (server-on-bun M13).
  const assets = join(paths.web, 'assets');
  const asset = existsSync(assets) ? readdirSync(assets).filter((name) => statSync(join(assets, name)).isFile()).sort()[0] : undefined;
  if (!asset) throw new Error(`the package has no file in web/assets (${assets})`);

  const work = mkdtempSync(join(tmpdir(), 'vibench-smoke-'));
  try {
    const relayStateDir = join(work, 'relay');
    // As the launcher starts it: the migrations and the binaries are found through VIBENCH_RESOURCE_DIR.
    const config = {
      ...loadConfig({
        VIBENCH_AGENT_KEY: randomBytes(32).toString('base64url'),
        VIBENCH_RESOURCE_DIR: join(root, 'server'),
        VIBENCH_DB_PATH: join(work, 'vibench.sqlite'),
        VIBENCH_MIGRATION_BACKUP: 'off',
        VIBENCH_RELAY_STATE_DIR: relayStateDir,
        VIBENCH_PORT: '0',
        VIBENCH_VERSION: version,
        VIBENCH_BUILD_ID: 'smoke',
      }),
      webDist: paths.web,
      webPort: 0,
    };
    const runtime = createRuntime(config, { logger });
    try {
      await runtime.listen();
      const main = `http://127.0.0.1:${(runtime.server.address() as AddressInfo).port}`;
      const web = `http://127.0.0.1:${(runtime.webServer!.address() as AddressInfo).port}`;
      const checks: string[] = [];
      const check = async (name: string, ok: () => boolean | Promise<boolean>) => {
        if (!(await ok())) throw new Error(`smoke check ${name} failed`);
        checks.push(name);
      };
      await check('migrations', () => Number(runtime.db.$client.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get()?.n) === migrations);
      await check('healthz', async () => (await json(`${main}/healthz`)).ok === true);
      const platform = process.arch === 'x64' ? 'darwin-x64' : 'darwin-arm64';
      await check('cli_download', () => download(`${main}/cli/download/${platform}`, paths.cli, 'x-vibench-cli-version', version));
      await check('dispatcher_download', () => download(`${main}/dispatcher/download/${platform}`, paths.dispatcher, 'x-vibench-version', version));
      await check('web_index', async () => (await fetchOk(`${web}/`)).text().then((text) => text === readFileSync(join(paths.web, 'index.html'), 'utf8')));
      await check('web_asset', async () =>
        Buffer.from(await (await fetchOk(`${web}/assets/${encodeURIComponent(asset)}`)).arrayBuffer()).equals(readFileSync(join(assets, asset))),
      );
      await check('web_api_version', async () => (await json(`${web}/api/version`)).build === 'smoke');
      await check('server_status', async () => {
        const status = (await callManagement(relayStateDir, { command: 'server_status' })) as { version: string; migrations: number };
        return status.version === version && status.migrations === migrations;
      });
      return { ok: true, version, migrations, checks };
    } finally {
      await runtime.close();
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * GET of the Server just started, over node:http and not fetch: Bun's fetch goes through HTTP(S)_PROXY even for
 * 127.0.0.1 (server-on-bun M8).
 */
function localGet(url: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    get(url, (reply) => {
      const chunks: Buffer[] = [];
      reply.on('data', (chunk: Buffer) => chunks.push(chunk));
      reply.on('error', reject);
      reply.on('end', () =>
        resolve(
          new Response(Buffer.concat(chunks), { status: reply.statusCode!, headers: reply.headers as Record<string, string> }),
        ),
      );
    }).on('error', reject);
  });
}

async function fetchOk(url: string): Promise<Response> {
  const response = await localGet(url);
  if (!response.ok) throw new Error(`GET ${url}: HTTP ${response.status} ${await response.text()}`);
  return response;
}

async function json(url: string): Promise<Record<string, unknown>> {
  return (await (await fetchOk(url)).json()) as Record<string, unknown>;
}

/** The bytes are the file's, with its checksum and the version the Server was told. */
async function download(url: string, file: string, header: string, version: string): Promise<boolean> {
  const response = await fetchOk(url);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha = createHash('sha256').update(bytes).digest('hex');
  return (
    bytes.equals(readFileSync(file)) && response.headers.get('x-vibench-sha256') === sha && response.headers.get(header) === version
  );
}
