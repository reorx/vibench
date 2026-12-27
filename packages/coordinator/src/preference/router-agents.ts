import type { AgentId } from '@vibench/protocol';

/** Enabled for new Router sessions, independent of installation and login. */
export const ROUTER_AGENTS: readonly AgentId[] = ['claude', 'codex', 'agy', 'pi'];
