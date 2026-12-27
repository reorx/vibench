import type { JsonObject } from '@vibench/protocol';
import type { RequestBody } from '../../items.ts';

/** Pi asks nothing: the dialogs of the user's extensions are cancelled on the device. */
export function readRequest(_name: string, _input: JsonObject): RequestBody {
  return { kind: 'other', native: true };
}
