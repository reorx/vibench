// Where the installers read their newest version, asked the same way without installing anything (measured on
// 2026-12-22, kb/docs/claude-code-behavior.md「命令行的版本与更新」). Not documented by any of them: an answer that
// changed its shape reads as no version, and the update can still be run.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { versionIn, type LatestSource } from './maintenance.ts';

/** The bare version, one file per channel. The channel is the user's setting, as `claude update` takes it. */
export function claudeReleases(
  env: Record<string, string | undefined>,
  base = 'https://downloads.claude.ai/claude-code-releases',
): LatestSource {
  return {
    url: async (run) => {
      // By a process that can be ended: ~/.claude may be a link into iCloud Drive, where an open() can wait for a
      // privacy prompt for ever (privacy.ts).
      const dir = env.CLAUDE_CONFIG_DIR || join(env.HOME || homedir(), '.claude');
      const { stdout } = await run('/bin/cat', [join(dir, 'settings.json')]);
      return `${base}/${/"autoUpdatesChannel"\s*:\s*"stable"/.test(stdout) ? 'stable' : 'latest'}`;
    },
    read: versionIn,
  };
}

/** GitHub's release JSON on their own host: tag_name is rust-v<version>. */
export function codexReleases(base = 'https://releases.openai.com/codex'): LatestSource {
  return {
    url: async () => `${base}/channels/latest`,
    read: (body) => versionIn(/"tag_name"\s*:\s*"([^"]*)"/.exec(body)?.[1] ?? ''),
  };
}

/** Read by Pi itself as it starts: {"ok":true,"version":"1.11.0",…} (measured on 2026-12-25). */
export function piReleases(base = 'https://pi.dev'): LatestSource {
  return {
    url: async () => `${base}/api/latest-version`,
    read: (body) => versionIn(/"version"\s*:\s*"([^"]*)"/.exec(body)?.[1] ?? ''),
  };
}

/** One manifest per system and chip, named as Go names them: darwin_*, linux_* (asked for on 2026-12-23). */
export function agyReleases(
  base = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app',
  { platform, arch }: { platform: string; arch: string } = process,
): LatestSource {
  return {
    url: async () => `${base}/manifests/${platform}_${arch === 'arm64' ? 'arm64' : 'amd64'}.json`,
    read: (body) => versionIn(/"version"\s*:\s*"([^"]*)"/.exec(body)?.[1] ?? ''),
  };
}
