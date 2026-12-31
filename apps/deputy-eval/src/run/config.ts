// What a run goes by on this machine: the model programs, the proxy and the pause file, as the Dispatcher has them
// (kb/docs/claude-safety.md). The service's own environment has no proxy (process-compose starts it), so it is looked up
// here, and a Claude call without one configured does not go out.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BadRequest } from '../db/read.ts';

export type Engine = 'claude' | 'agy';

export interface RunConfig {
  /** The command and its leading arguments; tests put a stand-in program here. */
  claude: string[];
  agy: string[];
  haltFile: string;
  devConfig: string;
  /** What the model programs inherit, before the proxy is set. */
  env: Readonly<Record<string, string | undefined>>;
  concurrency: Record<Engine, number>;
  timeoutMs: Record<Engine, number>;
  /** How often a call in flight looks for the pause file. */
  haltPollMs: number;
}

export function runConfig(more: Partial<RunConfig> = {}): RunConfig {
  return {
    claude: ['claude'],
    agy: ['agy'],
    haltFile: join(homedir(), '.halt.claude'),
    devConfig: join(homedir(), '.vibench.dev', 'dispatcher.toml'),
    env: process.env,
    concurrency: { claude: 6, agy: 4 },
    timeoutMs: { claude: 240_000, agy: 300_000 },
    haltPollMs: 1000,
    ...more,
  };
}

export const engineOf = (model: string): Engine => (model.startsWith('gemini') ? 'agy' : 'claude');

/** Only a missing file lets calls through; anything else there, readable or not, pauses. */
export function halted(config: RunConfig): boolean {
  try {
    lstatSync(config.haltFile);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

function proxyValue(value: unknown, key: string): string {
  if (value === 'none') return value;
  if (typeof value !== 'string' || !URL.canParse(value)) throw new BadRequest(`${key} 不是代理地址`);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new BadRequest(`${key} 要是 HTTP 或 HTTPS 代理`);
  return value;
}

function configured(config: RunConfig, envName: string, tomlKey: string): string | undefined {
  const outer = config.env[envName];
  if (outer !== undefined) return proxyValue(outer, envName);
  if (!existsSync(config.devConfig)) return undefined;
  const value = (Bun.TOML.parse(readFileSync(config.devConfig, 'utf8')) as Record<string, unknown>)[tomlKey];
  return value === undefined ? undefined : proxyValue(value, tomlKey);
}

/** The proxy as it may be shown: without the name and password in it. */
export function shown(proxy: string): string {
  if (proxy === 'none') return '直连';
  const url = new URL(proxy);
  url.username = url.password = '';
  return url.toString().replace(/\/$/, '');
}

/** 'none' means connect directly, and only when someone wrote it. */
export function proxyFor(config: RunConfig, engine: Engine): string {
  if (engine === 'agy') return configured(config, 'VIBENCH_AGY_PROXY', 'agy_proxy') ?? 'none';
  const proxy = configured(config, 'VIBENCH_CLAUDE_PROXY', 'claude_proxy');
  if (proxy === undefined)
    throw new BadRequest(
      `没配代理，不跑。设环境变量 VIBENCH_CLAUDE_PROXY，或在 ${config.devConfig} 写 claude_proxy（要直连就写 none）。`,
    );
  return proxy;
}
