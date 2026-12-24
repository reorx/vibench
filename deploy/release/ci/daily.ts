// The first job of the daily check (.github/workflows/daily.yml): which version everybody gets now, and the one before
// it, which the check upgrades from. A version that was withdrawn is neither.
import { runScript } from '../outputs.ts';
import { releases, stableVersions } from '../published.ts';

await runScript(() => {
  const [version, previous] = stableVersions(releases());
  if (!previous) throw Error('公开的稳定版不到两个，没有可以升级的');
  return { version, previous };
});
