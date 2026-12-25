// What `pnpm test:hosted --changed` picks for a change (src/hosted-changes.ts). No git, no checks run.
// Daily work picks nothing: only the hosted parts themselves pick their checks, and the release runs them all.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { API_VERSION_ONLY, CHECKS, E2E_FILES, RULES, onlyApiVersion, ruleFor, select } from '../src/hosted-changes.ts';

const picked = (...paths: string[]) => [...select(paths).picked.keys()];
const BROWSER = ['hosted', 'hosted-pairing', 'hosted-push', 'hosted-security', 'hosted-sandbox', 'hosted-direct'];

describe('daily work picks nothing', () => {
  it("the Web's pages, features, layout, navigation, data layer and styles (#60 picked every check)", () => {
    for (const path of [
      'apps/web/src/pages/IssuePage.tsx',
      'apps/web/src/pages/HomePage.tsx',
      'apps/web/src/pages/WorkbenchPage.tsx',
      'apps/web/src/features/workbench/IssueColumn.tsx',
      'apps/web/src/features/form-dock/DockBody.tsx',
      'apps/web/src/app/entry-memory.ts',
      'apps/web/src/app/AppLayout.tsx',
      'apps/web/src/app/routes.tsx',
      'apps/web/src/components/app-header.tsx',
      'apps/web/src/lib/api/client.ts',
      'apps/web/src/lib/sync.ts',
      'apps/web/src/lib/workflow-state.ts',
      'apps/web/src/index.css',
      'apps/web/src/pages/IssuePage.stories.tsx',
      'apps/web/test/issue-back-restore.test.tsx',
    ])
      expect(picked(path), path).toEqual([]);
  });

  it("the Server's business logic, routes, database and new files; the Dispatcher, the protocol and the texts sent to agents", () => {
    for (const path of [
      'apps/server/src/domain/sessions/launch.ts',
      'apps/server/src/domain/issues.ts',
      'apps/server/src/domain/brand-new.ts',
      'apps/server/src/domain/attachments.ts',
      'apps/server/src/domain/session-templates.ts',
      'apps/server/src/http/app.ts',
      'apps/server/src/db/schema.ts',
      'apps/server/src/gateway/gateway.ts',
      'apps/server/src/runtime.ts',
      'apps/server/drizzle/20261112000000_x/migration.sql',
      'apps/dispatcher/src/session-manager.ts',
      'packages/protocol/src/messages.ts',
      'packages/http/src/sessions.ts',
      'packages/prompts/src/blocks/claude-replies.ts',
      'packages/prompts/package.json',
    ])
      expect(picked(path), path).toEqual([]);
  });

  it('recognizes the sessions and Coordinator packages as daily work', () => {
    const paths = ['packages/sessions/src/sessions.ts', 'packages/coordinator/src/index.ts'];
    const selected = select(paths);
    expect(selected.unknown).toEqual([]);
    expect(selected.picked.size).toBe(0);
  });

  it('an API_VERSION bump with its fingerprint, dependencies, docs, tests and leftovers of a test run', () => {
    expect(
      select([
        API_VERSION_ONLY,
        'packages/connection/contracts/api-history.json',
        'apps/server/src/http/api-contract.ts',
        'pnpm-lock.yaml',
        'package.json',
        'AGENTS.md',
        'kb/plans/x.md',
        'apps/server/test/restart.test.ts',
        'apps/e2e/test/m1.e2e.test.ts',
        'apps/e2e/src/hosted-changes.ts',
        'apps/server/.vitest/json/output.json',
        'scripts/test-run.ts',
        'deploy_all.sh',
      ]).picked.size,
    ).toBe(0);
  });
});

describe('the hosted parts pick the checks that test them', () => {
  it.each([
    'apps/e2e/test/hosted-direct.test.ts',
    'apps/server/src/cli/direct.ts',
    'apps/web/src/app/direct-path.ts',
    'apps/web/src/app/ConnectionGate.tsx',
    'apps/web/src/app/ConnectionSignals.tsx',
    'apps/web/src/pages/ConnectionPage.tsx',
  ])('%s picks hosted-direct', (path) => {
    expect(picked(path)).toContain('hosted-direct');
  });

  it('the relay: every e2e file and its slow test', () => {
    expect(picked('apps/relay/src/relay.ts')).toEqual([...E2E_FILES, 'relay-slow']);
    expect(picked('apps/relay/test/resources.test.ts')).toEqual(['relay-slow']);
  });

  it("tunnel frames and the Server's side of the tunnel: every e2e file", () => {
    expect(picked('packages/connection/src/tunnel.ts')).toEqual([...E2E_FILES, 'web-build']);
    expect(picked('apps/server/src/relay/http-tunnel.ts')).toEqual([...E2E_FILES]);
    expect(picked('apps/server/src/main.ts')).toEqual([...E2E_FILES]);
  });

  it("the Server's passkeys, login and pairing: every e2e file", () => {
    for (const path of [
      'apps/server/src/auth/passkeys.ts',
      'apps/server/src/auth/service.ts',
      'apps/server/src/cli/set-user.ts',
      'apps/server/src/domain/pairing.ts',
    ])
      expect(picked(path), path).toEqual([...E2E_FILES]);
  });

  it('push: the Server only hosted-push; the envelope and the service worker the Web build too', () => {
    expect(picked('apps/server/src/domain/push.ts')).toEqual(['hosted-push']);
    expect(picked('packages/connection/src/push.ts')).toEqual(['hosted-push', 'web-build']);
    expect(picked('apps/web/sw/handlers.ts')).toEqual([...BROWSER, 'web-build']);
    expect(picked('apps/web/src/lib/push-client.ts')).toEqual(['hosted-push']);
    expect(picked('apps/web/src/features/notifications/DeviceCard.tsx')).toEqual(['hosted-push']);
    expect(picked('apps/web/src/features/notifications/DeviceSound.tsx')).toEqual([]);
  });

  it('the page sandbox: its check and the Web build', () => {
    expect(picked('packages/connection/src/attachments.ts')).toEqual(['hosted-sandbox', 'web-build']);
    expect(picked('apps/web/sandbox/frame.ts')).toEqual(['hosted-sandbox', 'web-build']);
    expect(picked('apps/server/src/domain/file-serving.ts')).toEqual(['hosted-sandbox']);
  });

  it("what the hosted page shows in the sandbox: its files through the tunnel and the plan's embedded previews pick hosted-sandbox", () => {
    for (const path of [
      'apps/web/src/features/files/hosted-files.tsx',
      'apps/web/src/features/artifact-embed/ArtifactEmbed.tsx',
      'apps/web/src/features/artifact-embed/EmbedViewport.tsx',
      'apps/web/src/features/artifact-embed/frame.tsx',
      'apps/web/src/features/artifact-embed/new-file.ts',
    ])
      expect(picked(path), path).toEqual(['hosted-sandbox']);
    // Next to them, still daily work: the local viewer and the file chips; stories stay documents.
    expect(picked('apps/web/src/features/files/FileViewer.tsx')).toEqual([]);
    expect(picked('apps/web/src/features/files/FileChip.tsx')).toEqual([]);
    expect(picked('apps/web/src/features/artifact-embed/ArtifactEmbed.stories.tsx')).toEqual([]);
  });

  it("the Web's hosted shell, tunnel, pairing and login code: every browser check", () => {
    expect(picked('apps/web/src/hosted/main.tsx')).toEqual([...BROWSER, 'web-build']);
    for (const path of [
      'apps/web/src/lib/tunnel/connection.ts',
      'apps/web/src/lib/pairing/flow.ts',
      'apps/web/src/lib/passkey.ts',
      'apps/web/src/app/webauthn.ts',
      'apps/web/src/app/hosted-app.tsx',
      'apps/web/src/pages/LoginPage.tsx',
      'apps/web/src/features/account/PasskeySection.tsx',
    ])
      expect(picked(path), path).toEqual(BROWSER);
  });

  it("the connection notices: what combines the tunnel's state, and what draws it and follows the page", () => {
    for (const path of [
      'apps/web/src/lib/connection-signal.ts',
      'apps/web/src/lib/page-presence.ts',
      'apps/web/src/app/ConnectionSignals.tsx',
      'apps/web/src/app/connection-signal-context.ts',
    ])
      expect(picked(path), path).toEqual(BROWSER);
  });

  it("the Web's build config and static files: every browser check and the build; the local entry only the build", () => {
    expect(picked('apps/web/vite.config.ts')).toEqual([...BROWSER, 'web-build']);
    expect(picked('apps/web/package.json')).toEqual([...BROWSER, 'web-build']);
    expect(picked('apps/web/src/main.tsx')).toEqual(['web-build']);
  });

  it('the runtime versions and the version comparison: everything', () => {
    expect(picked('mise.toml')).toEqual([...CHECKS]);
    expect(picked('packages/connection/src/version.ts')).toEqual([...CHECKS]);
    expect(picked('packages/noise/src/noise.ts')).toEqual([...CHECKS]);
  });

  it('the harness and its hooks pick every e2e file; one check file picks itself', () => {
    expect(picked('apps/e2e/src/hosted/harness.ts')).toEqual([...E2E_FILES]);
    expect(picked('apps/e2e/src/tunnel/proxy.ts')).toEqual([...E2E_FILES]);
    expect(picked('apps/e2e/test/hosted-security.test.ts')).toEqual(['hosted-security']);
    expect(picked('apps/e2e/src/hosted/sandbox-pages.ts')).toEqual(['hosted-sandbox']);
    expect(picked('apps/e2e/src/hosted/plan-seed.ts')).toEqual(['hosted-sandbox']);
    expect(picked('apps/e2e/src/hosted/session-seed.ts')).toEqual(['hosted']);
  });

  it("the Web's push channel and the traffic recorder the check reads it with pick the tunnel's push check", () => {
    expect(picked('apps/web/src/lib/stream.ts')).toEqual(['hosted']);
    expect(picked('apps/web/src/lib/traffic-recorder.ts')).toEqual(['hosted']);
    expect(picked('apps/web/src/app/TrafficRecorderPanel.tsx')).toEqual(['hosted']);
  });
});

describe('the rules as a whole', () => {
  it('every check is picked by some rule', () => {
    for (const check of CHECKS)
      expect(
        RULES.some((rule) => rule.checks.includes(check)),
        check,
      ).toBe(true);
  });

  it('a path no rule knows picks nothing and is listed', () => {
    const selection = select(['brand-new/x.ts', 'kb/notes/a.md']);
    expect(selection.unknown).toEqual(['brand-new/x.ts']);
    expect(selection.picked.size).toBe(0);
  });

  it('each pick says the rule and the path', () => {
    expect(select(['apps/server/src/domain/push.ts']).picked.get('hosted-push')).toEqual([
      'Server 的 Web Push（apps/server/src/domain/push.ts）',
    ]);
  });

  it('the paths of one rule are said once, the first three named', () => {
    const relay = ['a', 'b', 'c', 'd', 'e'].map((name) => `apps/relay/src/${name}.ts`);
    const selection = select([...relay, 'apps/server/src/domain/push.ts', relay[0]!]);
    expect(selection.picked.get('hosted-push')).toEqual([
      `中转（${relay.slice(0, 3).join('、')} 等 5 个）`,
      'Server 的 Web Push（apps/server/src/domain/push.ts）',
    ]);
    expect(selection.picked.get('relay-slow')).toEqual([`中转（${relay.slice(0, 3).join('、')} 等 5 个）`]);
  });

  it('the e2e files are the ones vitest.config.ts runs under test:hosted', () => {
    const config = readFileSync(join(import.meta.dirname, '..', 'vitest.config.ts'), 'utf8');
    const hosted = /const HOSTED = \[([^\]]*)\]/.exec(config)![1]!;
    expect([...hosted.matchAll(/'test\/(.+)\.test\.ts'/g)].map((m) => m[1])).toEqual([...E2E_FILES]);
  });

  it('an exception goes before the rule it is an exception to: the first rule a path matches decides', () => {
    expect(ruleFor('apps/server/src/relay/host.ts')?.checks).toEqual([...E2E_FILES]);
    expect(ruleFor('apps/server/src/http/app.ts')?.checks).toEqual([]);
    expect(ruleFor('packages/noise/THIRD_PARTY_NOTICES.md')?.checks).toEqual([...CHECKS]);
    expect(ruleFor('packages/connection/contracts/api-history.json')?.checks).toEqual([]);
  });
});

describe('onlyApiVersion', () => {
  const diff = (...lines: string[]) =>
    [
      'diff --git a/x b/x',
      '--- a/packages/connection/src/version.ts',
      '+++ b/packages/connection/src/version.ts',
      '@@ -3 +3 @@',
      ...lines,
    ].join('\n');

  it('true when the changed lines are API_VERSION and nothing else', () => {
    expect(onlyApiVersion(diff(' context', '-export const API_VERSION = 34;', '+export const API_VERSION = 35;'))).toBe(
      true,
    );
  });

  it('false when anything else changed, or nothing did', () => {
    expect(
      onlyApiVersion(
        diff('-export const API_VERSION = 34;', '+export const API_VERSION = 35;', '+export const TUNNEL_VERSION = 2;'),
      ),
    ).toBe(false);
    expect(onlyApiVersion(diff('-export const TUNNEL_VERSION = 1;', '+export const TUNNEL_VERSION = 2;'))).toBe(false);
    expect(onlyApiVersion('')).toBe(false);
  });
});
