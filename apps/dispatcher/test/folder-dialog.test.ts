// The system's folder window (protocol v53), with a stand-in for it: no test opens a real window.
import { afterEach, expect, it } from 'bun:test';
import { FolderDialog, type FolderDialogOptions } from '../src/commands/dialog.ts';

const opened: FolderDialog[] = [];
afterEach(() => {
  for (const dialog of opened.splice(0)) dialog.stop();
});
function dialog(shell: string, options: Partial<FolderDialogOptions> = {}) {
  const made = new FolderDialog({
    home: '/Users/me',
    platform: 'darwin',
    command: (message, start) => ['/bin/sh', '-c', shell, 'sh', message, start],
    ...options,
  });
  opened.push(made);
  return made;
}
const ask = { id: 'dlg_1', message: '选一个文件夹', start: null };
const STAYS = 'exec /bin/sleep 30';
const codeOf = (answer: Promise<unknown>) => answer.catch((error: { code: string }) => error.code);

it('选了哪个就回哪个，取消回 null；要说的话和起始位置原样传过去', async () => {
  const chosen = dialog(`printf '{"path":"%s"}' "$1|$2"`);
  expect(await chosen.choose({ ...ask, start: '/Users/me/Code' })).toEqual({ path: '选一个文件夹|/Users/me/Code' });
  expect(await dialog(`echo '{"path":null}'`).choose(ask)).toEqual({ path: null });
});

it('同时只开一个，关掉以后能再开', async () => {
  const one = dialog(STAYS);
  const first = one.choose(ask);
  expect(await codeOf(one.choose({ ...ask, id: 'dlg_2' }))).toBe('dialog_open');
  one.close({ id: 'dlg_2' });
  expect(await codeOf(one.choose({ ...ask, id: 'dlg_2' }))).toBe('dialog_open');
  one.close({ id: 'dlg_1' });
  // Again before the first one has ended: its answer must not end this one.
  const second = one.choose({ ...ask, id: 'dlg_2' });
  expect(await first).toEqual({ path: null });
  expect(await codeOf(one.choose(ask))).toBe('dialog_open');
  one.stop();
  expect(await second).toEqual({ path: null });
});

it('放着没人管，到时自己关', async () => {
  expect(await dialog(STAYS, { timeoutMs: 30 }).choose(ask)).toEqual({ path: null });
});

it('打不开时说原因；不是 macOS 就没有这个窗口', async () => {
  const failed = dialog('echo "no window server" >&2; exit 1').choose(ask);
  expect(await failed.catch((error) => [error.code, error.detail])).toEqual(['internal_error', 'no window server']);
  expect(await codeOf(dialog(STAYS, { platform: 'linux' }).choose(ask))).toBe('capability_unavailable');
});
