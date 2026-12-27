import type { CallReader } from '../interface.ts';
import { fileTraces } from './view.ts';

export const piCallReader: CallReader = {
  fileTraces,
  opens: ['read'],
  /** Pi has none of its own. These are the names in the extensions known for it: @tintinweb/pi-subagents, Pi's example. */
  delegates: ['Agent', 'subagent'],
  writes: ['edit', 'write'],
  picture: '[image]',
};
