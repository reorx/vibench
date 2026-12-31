// For the tests that run the real analysis of the relay's package (deploy/hosted/relay-changes.ts) in a throwaway
// repository: deploy-all-fixture.ts and release-prepare.test.ts.
import { createRequire } from 'node:module';
import { relative } from 'node:path';
import { write } from './release-fixture.ts';

const playwright = createRequire(
  createRequire(new URL('../../apps/e2e/package.json', import.meta.url)).resolve('playwright/package.json'),
);
const version = playwright('playwright-core/package.json').version;

/** Real Playwright paths in an empty cache, with stand-ins for the executables. */
export function browsers(cache: string) {
  const { registry, registryDirectory } = playwright('playwright-core/lib/coreBundle').registry;
  for (const name of ['chromium', 'chromium-headless-shell', 'webkit']) {
    const path = relative(registryDirectory, registry.findExecutable(name).executablePath());
    write(cache, path, '', 0o755);
  }
  return cache;
}

/**
 * A small workspace shaped like the real one, for the relay's analysis: the relay imports one file of
 * packages/connection, a constant of version.ts (the real relay does not; here it shows that only what the bundle
 * uses counts), zod and drizzle-orm. The lockfile has a peer (bun-types) with its own dependency, and another
 * package's dependency (left-pad).
 */
export const WORKSPACE: Record<string, string> = {
  'apps/web/package.json': JSON.stringify({
    name: '@vibench/web',
    dependencies: { '@vibench/work-report': 'workspace:*', '@vibench/connection': 'workspace:*' },
  }),
  'packages/work-report/package.json': JSON.stringify({
    name: '@vibench/work-report',
    dependencies: { '@vibench/format': 'workspace:*' },
  }),
  'packages/formatter/package.json': JSON.stringify({ name: '@vibench/format' }),
  'pnpm-workspace.yaml': 'packages:\n  - "packages/*"\n  - "apps/*"\n',
  'apps/relay/package.json': JSON.stringify({
    name: '@vibench/relay',
    type: 'module',
    dependencies: { '@vibench/connection': 'workspace:*', 'drizzle-orm': '1.0.0', zod: '^4.6.5' },
  }),
  'apps/relay/src/main.ts': [
    "import { sql } from 'drizzle-orm';",
    "import { z } from 'zod';",
    "import { RELAY_RECORD_MAX_BYTES } from '@vibench/connection/relay';",
    "import { TUNNEL_VERSION } from '@vibench/connection/version';",
    '// limits',
    'export const limits = z.object({ max: z.number().max(RELAY_RECORD_MAX_BYTES) });',
    'console.log(sql, TUNNEL_VERSION, limits);',
    '',
  ].join('\n'),
  'apps/relay/drizzle/0001_init/migration.sql': 'CREATE TABLE hosts (id text);\n',
  'deploy/hosted/cli.ts': "const nodeVersion = '24.18.0';\n",
  'packages/connection/package.json': JSON.stringify({
    name: '@vibench/connection',
    type: 'module',
    exports: { './relay': './src/relay.ts', './version': './src/version.ts' },
    dependencies: { '@vibench/http': 'workspace:*', zod: '^4.6.5' },
  }),
  'packages/connection/src/relay.ts': 'export const RELAY_RECORD_MAX_BYTES = 65536;\n',
  'packages/connection/src/version.ts': [
    "import type { VersionInfo } from '@vibench/http';",
    'export const API_VERSION = 47;',
    'export const TUNNEL_VERSION = 1;',
    'export const info = (v: VersionInfo) => v;',
    '',
  ].join('\n'),
  'packages/http/package.json': JSON.stringify({ name: '@vibench/http', type: 'module', exports: { '.': './src/index.ts' } }),
  'packages/http/src/index.ts': 'export type VersionInfo = { apiVersion: number };\n',
  'pnpm-lock.yaml': `lockfileVersion: '9.0'

importers:

  .:
    devDependencies:
      esbuild:
        specifier: 0.28.2
        version: 0.28.2

  apps/relay:
    dependencies:
      '@vibench/connection':
        specifier: workspace:*
        version: link:../../packages/connection
      drizzle-orm:
        specifier: 1.0.0
        version: 1.0.0(bun-types@1.4.2)(zod@4.6.5)
      zod:
        specifier: ^4.6.5
        version: 4.6.5

  apps/e2e:
    devDependencies:
      playwright:
        version: ${version}

  apps/web:
    devDependencies:
      playwright:
        version: ${version}
    dependencies:
      left-pad:
        specifier: ^1.3.0
        version: 1.3.0

  packages/connection:
    dependencies:
      '@vibench/http':
        specifier: workspace:*
        version: link:../http
      zod:
        specifier: ^4.6.5
        version: 4.6.5

packages:

  '@types/node@26.6.3':
    resolution: {integrity: sha512-a}

  bun-types@1.4.2:
    resolution: {integrity: sha512-b}

  esbuild@0.28.2:
    resolution: {integrity: sha512-f}

  drizzle-orm@1.0.0:
    resolution: {integrity: sha512-c}
    peerDependencies:
      bun-types: '*'
      zod: ^3.25.0 || ^4.0.0
    peerDependenciesMeta:
      bun-types:
        optional: true

  left-pad@1.3.0:
    resolution: {integrity: sha512-d}

  zod@4.6.5:
    resolution: {integrity: sha512-e}

snapshots:

  playwright@${version}:
    dependencies:
      playwright-core: ${version}

  '@types/node@26.6.3': {}

  bun-types@1.4.2:
    dependencies:
      '@types/node': 26.6.3

  drizzle-orm@1.0.0(bun-types@1.4.2)(zod@4.6.5):
    optionalDependencies:
      bun-types: 1.4.2
      zod: 4.6.5

  esbuild@0.28.2: {}

  left-pad@1.3.0: {}

  zod@4.6.5: {}
`,
};
