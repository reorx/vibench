// What a Mac needs to run Vibench with nobody at it (spec
// 逻辑变动 status): both LaunchAgents registered as this version writes them, enabled and loaded, the tools
// the Agents need on their PATH, automatic login of this user, no system sleep. Each unmet condition is one
// problem line with its fix. Not restarting after a power cut (pmset autorestart) is not checked: the user keeps
// it off on purpose.
import { CLI } from '../display-command.ts';
import { accessSync, constants, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readDispatcherToml } from './config.ts';
import type { AdminContext } from './context.ts';
import type { BootRecord } from './launcher.ts';
import { LABELS, plistPath, SERVICES, type ServiceName } from './launchd.ts';
import { dispatcherConfigured, pathSnapshot, plistPathValue, servicePlist } from './services.ts';

interface ServiceRegistration {
  plist: string;
  /** The plist exists. */
  registered: boolean;
  /** It is what this version writes (with the PATH it has). */
  matches: boolean;
  /** Not `launchctl disable`d; null when launchctl could not tell. */
  enabled: boolean | null;
  loaded: boolean;
  /** Tools the service needs that its plist's PATH does not have. */
  missingTools: string[];
}

export interface UnattendedReport {
  services: Record<ServiceName, ServiceRegistration>;
  laptop: boolean;
  /** pmset sleep (on AC power): 0 never; null when it could not be read. */
  systemSleepMinutes: number | null;
  autoLogin: { user: string; matches: boolean } | null;
  lastBoot: Record<ServiceName, BootRecord | null>;
  problems: string[];
}

/**
 * A value of `pmset -g custom`, from the "AC Power:" section when there is one (a laptop lists "Battery
 * Power:" too), else from the only one; null when the key is not there.
 */
export function powerValue(output: string | null, key: string): number | null {
  if (output === null) return null;
  const sections = output.split(/(?=^\S.*:\s*$)/m);
  const section =
    sections.find((part) => part.startsWith('AC Power:')) ?? sections.find((part) => /^\S.*:/m.test(part)) ?? output;
  const value = section.match(new RegExp(`^\\s*${key}\\s+(\\d+)\\s*$`, 'm'))?.[1];
  return value === undefined ? null : Number(value);
}

/** What the Dispatcher's Agents need on PATH: git always, claude unless dispatcher.toml names it. */
function neededTools(ctx: AdminContext, service: ServiceName): string[] {
  if (service === 'server') return [];
  const toml = readDispatcherToml(ctx.paths.dispatcherToml, {}) ?? {};
  return ['git', ...(typeof toml.claude_path === 'string' ? [] : ['claude'])];
}

function executableOn(path: string, tool: string): boolean {
  return path
    .split(':')
    .filter((dir) => dir.startsWith('/'))
    .some((dir) => {
      try {
        accessSync(join(dir, tool), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

function registration(ctx: AdminContext, service: ServiceName, disabled: string | null): ServiceRegistration {
  const label = LABELS[service];
  const file = plistPath(ctx.osHome, label);
  const registered = existsSync(file);
  const path = (registered && plistPathValue(file)) || pathSnapshot(ctx.env.PATH, ctx.osHome);
  const expected = servicePlist({ service, home: ctx.home, osHome: ctx.osHome, path });
  return {
    plist: file,
    registered,
    matches: registered && readFileSync(file, 'utf8') === expected,
    enabled:
      disabled === null
        ? null
        : !disabled.includes(`"${label}" => true`) && !disabled.includes(`"${label}" => disabled`),
    loaded: ctx.services.loaded(service),
    missingTools: registered ? neededTools(ctx, service).filter((tool) => !executableOn(path, tool)) : [],
  };
}

export function lastBoot(ctx: AdminContext, service: ServiceName): BootRecord | null {
  const file = join(ctx.paths.boot, `${service}.json`);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as BootRecord;
  } catch {
    return null;
  }
}

export function unattended(
  ctx: AdminContext,
  paired = dispatcherConfigured(ctx),
  failures: Partial<Record<ServiceName, string>> = {},
): UnattendedReport {
  const disabled = ctx.launchctl.printDisabled();
  const services = Object.fromEntries(
    SERVICES.map((service) => [service, registration(ctx, service, disabled)]),
  ) as Record<ServiceName, ServiceRegistration>;
  const power = ctx.system.output(['/usr/bin/pmset', '-g', 'custom']);
  const laptop = power !== null && /^Battery Power:/m.test(power);
  const systemSleepMinutes = powerValue(power, 'sleep');
  const login = ctx.system.output([
    '/usr/bin/defaults',
    'read',
    '/Library/Preferences/com.apple.loginwindow',
    'autoLoginUser',
  ]);
  const autoLogin = login ? { user: login, matches: login === ctx.system.username() } : null;
  const boots = Object.fromEntries(SERVICES.map((service) => [service, lastBoot(ctx, service)])) as Record<
    ServiceName,
    BootRecord | null
  >;

  const problems: string[] = [];
  for (const service of SERVICES) {
    if (service === 'dispatcher' && !paired) {
      problems.push(`这台 Mac 还没有设置完：运行 ${CLI} setup`);
      continue;
    }
    const failure = failures[service];
    if (failure) problems.push(failure);
    const s = services[service];
    if (!s.registered) {
      problems.push(`${service} 没有注册成后台服务：运行 ${CLI} setup（或 ${CLI} service enable ${service}）`);
      continue;
    }
    if (!s.matches)
      // restart, not enable: enable rewrites the file and leaves the running service with what it was loaded with.
      problems.push(
        `${service} 的 plist 和这个版本写的不一样：运行 ${CLI} service restart ${service} 重写并重启${service === 'dispatcher' ? '（会结束进行中的会话，之后自动恢复）' : ''}`,
      );
    if (s.enabled === false)
      problems.push(`${service} 被 launchctl disable 了，登录后不会启动：运行 ${CLI} service enable ${service}`);
    if (!s.loaded) problems.push(`${service} 没有在运行：运行 ${CLI} service start ${service}`);
    if (s.missingTools.length)
      problems.push(
        `${service} 的 PATH 里没有 ${s.missingTools.join('、')}：装好后在终端里运行 ${CLI} service enable ${service}（用这个终端的 PATH 重写），再 ${CLI} service restart ${service}`,
      );
    const boot = boots[service];
    if (boot?.ok === false)
      problems.push(`${service} 上次启动失败：${boot.message}；看 ${join(ctx.paths.logs, `${service}.log`)}`);
  }
  if (systemSleepMinutes === null) problems.push('读不到系统睡眠的设置：运行 pmset -g custom 核对');
  else if (systemSleepMinutes > 0)
    problems.push(
      `系统空闲 ${systemSleepMinutes} 分钟后会睡眠${laptop ? '（接电源时）' : ''}：在终端运行 sudo pmset -a sleep 0`,
    );
  if (!autoLogin?.matches)
    problems.push(
      '没有开自动登录（或自动登录的不是当前用户）：系统设置 → 用户与群组 → 自动以此身份登录，选当前用户（开着文件保险箱时不能自动登录）',
    );
  return { services, laptop, systemSleepMinutes, autoLogin, lastBoot: boots, problems };
}
