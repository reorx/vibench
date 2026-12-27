import { shortBuild } from '../web-build.ts';
import type { VersionView } from './version-control.ts';
import type { HostVersions, VersionPair } from './versions.ts';

/**
 * The notice at the top of the page while the versions do not let it use the server. refresh writes
 * the drafts down and reloads; force_refresh reloads though they could not be written; recheck asks
 * for the versions again.
 */
export interface VersionNotice {
  tone: 'caution' | 'danger';
  title: string;
  body: string;
  copy?: { kind: 'copy_command' };
  /** The page's versions, and the host's when known: one line each. */
  versions: string[];
  action?: { kind: 'refresh' | 'force_refresh' | 'recheck'; label: string };
}

export const UPGRADE_COMMAND = '~/.vibench/bin/vibench upgrade';

/** The page that goes with the Mac is on its way: the same words on every page, the pairing's too. */
export const CHANGING_PAGE = '正在换成和 Mac 配套的网页';
/** It could not be had: no network, no room. */
export const CHANGE_FAILED = '没能换成和 Mac 配套的网页';
/** It was opened, and the versions differ all the same. */
export const CHANGED_IN_VAIN = '换过网页，还是和 Mac 对不上';

/**
 * What to do when no page helps. `noPage`: the site was asked for the Mac's page and has none (the Mac was
 * not updated for so long, or its versions were withdrawn); otherwise it could not be asked (a browser
 * without service workers).
 */
export function upgradeNotice(
  direction: 'mixed' | 'host_older' | 'web_older',
  { pairing = false, noPage = false }: { pairing?: boolean; noPage?: boolean } = {},
) {
  const next = pairing ? '更新后再用新的配对链接。' : '';
  if (direction === 'web_older')
    return {
      title: '网页还没有这个版本',
      body:
        'Mac 上的 Vibench 比这个网站新。' +
        (pairing ? '请等网站发布。' + next : '等网站发布后会自动恢复，现在可以在 Mac 上用浏览器打开 Vibench。'),
      copy: undefined,
    };
  const copy = { kind: 'copy_command' } as const;
  if (direction === 'mixed')
    return {
      title: '网页和 Mac 的版本对不上',
      body: '先在这台 Mac 的终端运行 ' + UPGRADE_COMMAND + (pairing ? '。' + next : '，再回来重新检查。'),
      copy,
    };
  return {
    title: noPage ? '这台 Mac 上的 Vibench 太久没更新' : '这台 Mac 上的 Vibench 需要更新',
    body:
      (noPage ? '请先在 Mac 上更新，更新之前这里不能操作。' : '网页已经是新版，Mac 更新之前这里不能操作。') +
      'Mac 上的会话照常进行。在这台 Mac 的终端运行 ' +
      UPGRADE_COMMAND +
      (pairing ? '。' + next : '，完成后这里自动连上。'),
    copy,
  };
}
export const WEB_ADDRESS_GUIDE =
  '请在运行 Vibench 的 Mac 上，用安装时显示的地址打开网页。也可以用 localhost 或 127.0.0.1 加上网页端口（默认 4638）。要从局域网里的其他设备访问，在这台 Mac 上运行 ~/.vibench/bin/vibench config set server.web_bind <这台 Mac 的 IP>，说明见文档的『远程访问』。';
const REFRESH = { kind: 'refresh', label: '刷新' } as const;
const FORCE_REFRESH = { kind: 'force_refresh', label: '仍然刷新' } as const;
const RECHECK = { kind: 'recheck', label: '重新检查' } as const;
const AGAIN = { kind: 'recheck', label: '再试一次' } as const;

/** Writing the drafts down for after a reload failed (also said by the offline shell's 刷新, shell-update.ts). */
export const DRAFTS_UNSAVED = '没发出的内容没能保存，刷新会丢失。先复制要留的内容，再刷新。';

/**
 * What the page says about the versions, or nothing while it may use the server (and offline: each
 * place says 连不上 Server as before). Never a host or relay name: they are not verified here.
 * `webBuild` is the page's own build id (src/lib/web-build.ts), shown beside the host's.
 */
export function versionNotice(
  { state, mode, outcome }: VersionView,
  client: VersionPair,
  webBuild?: string,
): VersionNotice | undefined {
  const local = mode.kind === 'local';
  const ours = `${local ? '页面' : '网页'} ${webBuild === undefined ? pairText(client) : buildText(client, webBuild)}`;
  if (state.status === 'unreadable') {
    if (local && state.reason === 'web_host_forbidden')
      return {
        tone: 'danger',
        title: '无法用这个地址访问 Vibench',
        body: WEB_ADDRESS_GUIDE,
        versions: [],
        action: RECHECK,
      };
    return local
      ? {
          tone: 'danger',
          title: '读不懂 Server 的版本',
          body: 'Server 的回答里没有认得出的版本，可能是 Server 太旧，或中间的代理改了回答。弄清之前不能操作。',
          versions: [ours],
          action: RECHECK,
        }
      : { tone: 'danger', title: '无法连接主机', body: '读不懂主机的版本回答。', versions: [ours], action: RECHECK };
  }
  if (state.status !== 'mismatch') return undefined;
  const versions = [ours, `${local ? 'Server' : '主机'} ${hostText(state.host)}`];

  if (local) {
    if (outcome === 'reloading')
      return { tone: 'caution', title: '正在刷新', body: '没发出的内容已存在这个标签页里。', versions };
    if (outcome === 'drafts_unsaved' || outcome === 'mark_unsaved') {
      return {
        tone: 'caution',
        title: '页面版本已变化，请刷新',
        body: DRAFTS_UNSAVED,
        versions,
        action: FORCE_REFRESH,
      };
    }
    return {
      tone: 'caution',
      title: '页面版本已变化，请刷新',
      body: '页面和 Server 的接口版本不一致，刷新前不能操作。没发出的内容会先存在这个标签页里，刷新后还在。',
      versions,
      action: REFRESH,
    };
  }

  switch (outcome) {
    case 'switching':
    case 'reloading':
      return {
        tone: 'caution',
        title: CHANGING_PAGE,
        body: 'Mac 上的 Vibench 换了版本。换好后会自动刷新一次，没发出的内容还在。',
        versions,
      };
    case 'reloaded_before':
      return {
        tone: 'caution',
        title: CHANGED_IN_VAIN,
        body: '已经为 Mac 的这个版本刷新过一次，不再自动刷新。没发出的内容还在。',
        versions,
        action: AGAIN,
      };
    case 'drafts_unsaved':
    case 'mark_unsaved':
      return {
        tone: 'caution',
        title: '网页需要刷新一次',
        body: `刷新后就是和 Mac 配套的网页。${DRAFTS_UNSAVED}`,
        versions,
        action: FORCE_REFRESH,
      };
    case 'unsaved':
      return {
        tone: 'caution',
        title: '网页需要刷新一次',
        body: '刷新后就是和 Mac 配套的网页。这个网页上有改动还没保存，现在保存不了。先复制要留的内容，再刷新。',
        versions,
        action: REFRESH,
      };
    case 'switch_failed':
      return {
        tone: 'caution',
        title: CHANGE_FAILED,
        body: '网络断了，或者这台设备的存储空间不够。原来的网页和没发出的内容都还在，联网后再试。一直不行，就完全退出浏览器再打开。',
        versions,
        action: AGAIN,
      };
    default:
      return {
        tone: 'caution',
        ...upgradeNotice(state.direction, { noPage: outcome === 'no_page' }),
        versions,
        action: RECHECK,
      };
  }
}

function pairText({ apiVersion, tunnelVersion }: VersionPair): string {
  return `API ${apiVersion} · 隧道 ${tunnelVersion}`;
}

function hostText(host: HostVersions): string {
  return host.build === undefined ? pairText(host) : buildText(host, host.build);
}

function buildText(pair: VersionPair, build: string): string {
  return `${pairText(pair)} · 构建 ${shortBuild(build)}`;
}
