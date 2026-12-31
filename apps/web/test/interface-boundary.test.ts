import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fc } from '../../../packages/connection/test/support/property.ts';
import { paths, v1 } from '../src/app/paths.ts';

it('两个菜单之外，页面和功能区只引用本界面的地址', () => {
  const root = new URL('../src/', import.meta.url);
  const found: string[] = [];
  for (const file of globSync('{pages,features,components}/**/*.{ts,tsx}', { cwd: root })) {
    if (file.endsWith('.stories.tsx')) continue;
    const source = readFileSync(new URL(file, root), 'utf8');
    const modern = /^(features\/(cmd-bar|deck|sidebar|coordinator|models|projects|storage|setup-guide|autopilot)\/|pages\/(Autopilot|Coordinator|Models|Storage|WorkReport)|features\/agents\/ProviderStatus)/.test(file);
    for (const [, group, name] of source.matchAll(/\b(paths|v1)\.(\w+)\s*\(/g)) {
      if (file === 'features/deck/DeckHeader.tsx' && name === 'home') continue;
      if (file === 'components/app-header.tsx' && name === 'coordinators') continue;
      // Non-git Issues can only be worked on by a Coordinator in the project's Deck.
      if (file === 'features/issue/NotGitNotice.tsx' && group === 'paths' && name === 'deck') continue;
      // An Issue has no address of its own in the new interface yet.
      if (file === 'features/storage/OwnerLink.tsx' && name === 'issue') continue;
      // Both interfaces share the device page, and a Coordinator has an address in the new one alone.
      if (file === 'features/devices/ProcessPanel.tsx' && name === 'coordinator') continue;
      // The Claude API Key is set on the old interface's Agents page alone.
      if (file === 'features/setup-guide/AgentsStep.tsx' && name === 'agents') continue;
      if (
        modern
          ? group === 'v1'
          : group === 'paths' && /^(deck|projectSettings|newCoordinator|coordinators?)$/.test(name!)
      )
        found.push(file + ':' + name);
    }
    if (/(?:to=|href=|navigate\()\s*['"]\/(?!\/)/.test(source)) found.push(file + ':硬编码');
  }
  expect(found).toEqual([]);
});

it('两套命令行批准链接保留同一份验证码', () => {
  fc.assert(
    fc.property(fc.string(), (code) => {
      expect(v1.cliAuthorize(code)).toBe('/v1' + paths.cliAuthorize(code));
    }),
    { seed: 1216 },
  );
});

it('设备页两套界面同一个地址，只差 /v1 前缀', () => {
  expect(v1.devices()).toBe('/v1' + paths.devices());
  fc.assert(
    fc.property(fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/), (id) => {
      expect(v1.device(id)).toBe('/v1' + paths.device(id));
    }),
    { seed: 1218 },
  );
});
