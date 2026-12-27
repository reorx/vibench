import type { ViewAdapter } from '../interface.ts';
import { deriveView } from './view.ts';

/** No readQuota: Pi is paid by API key. */
export const piViewAdapter: ViewAdapter = { agent: 'pi', deriveView };
