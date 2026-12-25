// The system's own window to choose a folder, on the screen of this Mac (protocol v53). One at a time.
import type { Subprocess } from 'bun';
import type { CommandPayload, ResultPayload } from '@vibench/protocol';
import { CommandError } from '../errors.ts';
import script from './choose-folder.jxa' with { type: 'text' };

/** Nobody is at the Mac any more: the window goes, as if cancelled. */
const LEFT_OPEN_MS = 10 * 60_000;

export interface FolderDialogOptions {
  home: string;
  platform: NodeJS.Platform;
  timeoutMs?: number;
  /** Tests: what stands in for the window. */
  command?: (message: string, start: string) => string[];
}

export class FolderDialog {
  private open?: { id: string; child: Subprocess };
  constructor(private readonly options: FolderDialogOptions) {}

  async choose({
    id,
    message,
    start,
  }: CommandPayload<'dialog.chooseFolder'>): Promise<ResultPayload<'dialog.chooseFolder'>> {
    const { home, platform, timeoutMs = LEFT_OPEN_MS, command = systemWindow } = this.options;
    if (platform !== 'darwin') throw new CommandError('capability_unavailable', 'only macOS has this window');
    if (this.open) throw new CommandError('dialog_open', 'another folder window is open on this device');
    const child = Bun.spawn(command(message, start ?? ''), {
      // HOME: whose language and favourites the window shows.
      env: { PATH: '/usr/bin:/bin', HOME: home },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const open = { id, child };
    this.open = open;
    const timer = setTimeout(() => this.close({ id }), timeoutMs);
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    clearTimeout(timer);
    if (this.open === open) this.open = undefined;
    else return { path: null };
    if (code !== 0) throw new CommandError('internal_error', 'the folder window could not be opened', stderr.trim());
    const { path } = JSON.parse(stdout) as { path: string | null };
    return { path };
  }

  /** The one with this id, if it is still there. It answers null then. */
  close({ id }: CommandPayload<'dialog.close'>): Record<string, never> {
    if (this.open?.id === id) this.stop();
    return {};
  }

  /** Also when the connection is lost: nobody would hear what is chosen. */
  stop(): void {
    this.open?.child.kill();
    this.open = undefined;
  }
}

const systemWindow = (message: string, start: string) => [
  '/usr/bin/osascript',
  '-l',
  'JavaScript',
  '-e',
  script,
  message,
  start,
];
