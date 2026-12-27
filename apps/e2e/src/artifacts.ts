// What is kept from a run in its log directory before the run directory is removed. Used by the
// normal teardown and by the guardian after an aborted run.
import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { PI_SESSIONS } from './pi.ts';
import { archivePlans, archiveTranscripts } from './transcript.ts';

/** An empty claude configuration directory, for a claude that is not logged in. Kept with the logs. */
export const NOAUTH_DIR = 'claude-noauth';

/**
 * Returns claude's project directories that were moved out of ~/.claude/projects. The plan files
 * those sessions wrote in ~/.claude/plans go along, to plans/.
 */
export function keepArtifacts(root: string, logDir: string): string[] {
  const codexSessions=join(root,'codex-home','sessions');
  if(existsSync(codexSessions))cpSync(codexSessions,join(logDir,'codex-sessions'),{recursive:true});
  for (const name of ['server.sqlite', 'server.sqlite-wal', 'server.sqlite-shm', NOAUTH_DIR, PI_SESSIONS]) {
    const path = join(root, name);
    if (existsSync(path)) cpSync(path, join(logDir, name), { recursive: true });
  }
  const moved = archiveTranscripts(root, join(logDir, 'transcripts'));
  archivePlans(join(logDir, 'transcripts'), join(logDir, 'plans'));
  return moved;
}
