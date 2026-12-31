import type { DeviceFiles } from '../context.ts';
import { parsePreference } from './parse.ts';
import { MAX_BYTES, type Config, type PreferenceFile } from './schema.ts';

type Scope = PreferenceFile['scope'];
type Location = { deviceId: string; path: string };
type Locations = { project?: Location; global: Location };
export interface LoadedFile extends PreferenceFile {
  data: Config | null;
  errorLines?: number[];
}

export async function loadPreferences(
  paths: Locations,
  readFile: DeviceFiles['readFile'],
  deadlineMs: number,
  installed = false,
) {
  async function read(scope: Scope, location: Location): Promise<LoadedFile> {
    const { path, deviceId } = location;
    const base = { scope, path, data: null };
    try {
      const result = await readFile(deviceId, path, { maxBytes: MAX_BYTES, deadlineMs });
      if (!result.ok) {
        const { code, message } = result.error;
        if (code === 'path_not_found') return { ...base, state: 'missing', problems: [] };
        return { ...base, state: code === 'too_large' ? 'invalid' : 'unreadable', problems: [message || code] };
      }
      const parsed = parsePreference(new TextDecoder('utf-8', { fatal: true }).decode(result.value.bytes), installed);
      return {
        scope,
        path,
        data: parsed.data,
        state: parsed.data ? 'ok' : 'invalid',
        errorLines: [...new Set(parsed.problems.filter((p) => !p.warning).map((p) => p.line))],
        problems: parsed.problems.map((p) => '第 ' + p.line + ' 行：' + p.message),
      };
    } catch (error) {
      return { ...base, state: 'unreadable', problems: [String(error)] };
    }
  }
  return Promise.all([...(paths.project ? [read('project', paths.project)] : []), read('global', paths.global)]);
}
