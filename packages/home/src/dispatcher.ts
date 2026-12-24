// Which id a Dispatcher goes by and where it keeps its state, from what dispatcher.toml says. The Dispatcher uses
// it for itself; the installed `vibench` finds the device store by it, to copy it before an upgrade and put it back.
import { hostname } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { VibenchPaths } from './index.ts';

/** The keys of dispatcher.toml that decide it. An empty value counts as not set. */
export interface DispatcherPlace {
  server_url: string;
  dispatcher_id?: string;
  state_dir?: string;
}

/** `dispatcher_id`, else `dsp_<hostname>`. */
export function dispatcherIdOf(place: Pick<DispatcherPlace, 'dispatcher_id'>): string {
  return place.dispatcher_id || `dsp_${hostname().replace(/\.local$/, '')}`;
}

/**
 * `state_dir` (`~` is `osHome`, a relative one is from `cwd`, where the Dispatcher runs), else one directory per
 * dispatcher and per server it talks to, `dispatcher/<id>@<host_port>`. The id alone is not enough: two dispatchers
 * on one machine (say a development and a production one) both default to dsp_<hostname>, and sharing a directory
 * they would report and delete each other's sessions.
 */
export function dispatcherStateDir(
  paths: Pick<VibenchPaths, 'dispatcher'>,
  place: DispatcherPlace,
  from: { osHome: string; cwd: string },
): string {
  const { state_dir } = place;
  if (state_dir === '~') return from.osHome;
  if (state_dir?.startsWith('~/')) return join(from.osHome, state_dir.slice(2));
  if (state_dir) return isAbsolute(state_dir) ? state_dir : resolve(from.cwd, state_dir);
  const safe = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, '_');
  return join(paths.dispatcher, `${safe(dispatcherIdOf(place))}@${safe(new URL(place.server_url).host)}`);
}
