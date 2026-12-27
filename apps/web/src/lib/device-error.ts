import type { ProtocolError } from './api/types.ts';
import { agentLabel, startErrorReason } from './labels.ts';

// What an error the device reported says to the user: what is wrong, on which device, and what to do
// (ri-tcc-explore 第 3 节). The model directory's entries (lib/selection-problem.ts) and the starts the
// server turned down (startFault) both say it this way.
//
// The privacy codes are the dispatcher's (apps/dispatcher/src/privacy.ts): macOS waits for someone to
// answer its prompt on that Mac (privacy_pending), or has refused (privacy_denied). Their detail has
// one line per location, `<location>, waiting for permission: <entry> -> <target>` or
// `<location>, denied: <path>`; their message names the locations in English.

/** The protected locations as the dispatcher names them, as macOS calls them in Chinese. */
const PLACES: Record<string, string> = {
  'iCloud Drive': 'iCloud 云盘',
  'cloud storage': '云存储',
  Desktop: '桌面',
  Documents: '文稿',
  Downloads: '下载',
  volumes: '外接卷',
};
const STATES: Record<string, string> = { 'waiting for permission': '在等授权', denied: '被拒绝' };
const LINE = /^(.+?), (waiting for permission|denied): (.*)$/;
const SETTINGS = '系统设置 → 隐私与安全性 → 文件与文件夹';
const LOGS = '如果出错的是主机，在主机终端运行 ~/.vibench/bin/vibench logs dispatcher。';

const placeName = (label: string) => (Object.hasOwn(PLACES, label) ? PLACES[label]! : label);
/** The device at the start of a sentence: its name and a space before the Chinese, or 设备. */
export const lead = (device: string | undefined) => (device ? `${device} ` : '设备');
/** The device inside a sentence: spaced on both sides, or 设备. */
export const inner = (device: string | undefined) => (device ? ` ${device} ` : '设备');

/** The detail's lines in Chinese, one location each: 「iCloud 云盘，在等授权：<entry> → <target>」. Other lines as they came. */
export function privacyLines(detail: string | undefined): string {
  return (detail ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const match = LINE.exec(line);
      if (!match) return line;
      const [, label, state, paths] = match;
      return `${placeName(label!)}，${STATES[state!]}：${paths!.replace(' -> ', ' → ')}`;
    })
    .join('\n');
}

/**
 * The locations the error is about, quoted: those waiting for privacy_pending, those refused for
 * privacy_denied. From the detail's lines, else from the message.
 */
export function privacyPlaces(error: ProtocolError): string {
  const state = error.code === 'privacy_pending' ? 'waiting for permission' : 'denied';
  const listed = (error.detail ?? '').split('\n').flatMap((line) => {
    const match = LINE.exec(line);
    return match && match[2] === state ? [match[1]!] : [];
  });
  const named = /access (?:to )?(.+)$/.exec(error.message)?.[1]?.split(', ') ?? [];
  const labels = [...new Set(listed.length ? listed : named)];
  return labels.length ? labels.map((label) => `「${placeName(label)}」`).join('、') : '受保护的位置';
}

export interface DeviceErrorWords {
  /** What is wrong, on which device; no full stop. */
  title: string;
  /** What to do, in whole sentences. */
  hint?: string;
  /** Shown under it as it is: the locations a privacy prompt holds, in Chinese. */
  detail?: string;
}

/** The Agents page is Signal Box's: the Coordinator pages say so, and do not link to it. */
export const SIGNAL_BOX_AGENTS = 'Signal Box 的 Agents 页';

export function providerErrorWords(code: string | undefined, agentsPage?: string): string | undefined {
  if (code !== 'claude_api_key_missing' && code !== 'claude_api_transport_unprotected') return undefined;
  const words = deviceErrorWords({ code, message: '' }, { retry: '试', agentsPage });
  return words ? `${words.title}。${words.hint}` : undefined;
}

/**
 * The words for the device's own errors, undefined for the others. device: its name, 设备 when not
 * known. retry: how the user tries again where the words show, said after 再 (点「刷新模型目录」, 启动).
 * agent: the agent the device was asked about, for its timeout. agentsPage: where the API key is set.
 */
export function deviceErrorWords(
  error: ProtocolError,
  { device, retry, agent, agentsPage = 'Agents 页' }: { device?: string; retry: string; agent?: string; agentsPage?: string },
): DeviceErrorWords | undefined {
  const again = `可以再${retry}；一直这样，就查看${inner(device)}的 Dispatcher 日志。${LOGS}`;
  switch (error.code) {
    case 'claude_api_key_missing':
      return {
        title: 'Claude API 缺少可用的 API Key',
        hint: `请到 ${agentsPage}配置后再试。已有会话继续使用所选 Provider。`,
      };
    case 'claude_api_transport_unprotected':
      return {
        title: `${lead(device)}的连接未达到 Claude API 的保护要求`,
        hint: '本机 Dispatcher 需连接 CLI 管理的 owner Unix socket。子设备需连接 Server 直接终止 TLS 的专用入口。配置好后再试。',
      };
    case 'privacy_pending': {
      const places = privacyPlaces(error);
      return {
        title: `${lead(device)}在等你允许 vibench 访问${places}`,
        hint: `到${inner(device)}屏幕前（或用屏幕共享），在问 vibench 能否访问${places}的弹框上点「允许」，再${retry}。弹框不见了，就在${inner(device)}的${SETTINGS}里找到 vibench，打开${places}。`,
        ...(error.detail ? { detail: privacyLines(error.detail) } : {}),
      };
    }
    case 'privacy_denied': {
      const places = privacyPlaces(error);
      return {
        title: `${lead(device)}上的 vibench 没有访问${places}的权限`,
        hint: `在${inner(device)}的${SETTINGS}里找到 vibench，打开${places}，再${retry}。`,
        ...(error.detail ? { detail: privacyLines(error.detail) } : {}),
      };
    }
    case 'dispatcher_offline':
      return { title: `${lead(device)}离线`, hint: `等它上线后再${retry}。` };
    case 'agent_timeout': {
      // The dispatcher says how long it waited (`… did not finish within 25 s`); an older one does not.
      const seconds = /within (\d+) s\b/.exec(error.message)?.[1];
      const when = seconds ? `${seconds} 秒内没有答复` : '没有按时答复';
      return { title: `${lead(device)}上的 ${agent ? agentLabel(agent) : 'Agent'} ${when}`, hint: again };
    }
    case 'command_timeout':
      return { title: `${lead(device)}没有按时答复`, hint: again };
    // The check before a start got no answer, nothing went out (KI-122).
    case 'agent_check_unanswered':
      return { title: `检查${inner(device)}上的 ${agent ? agentLabel(agent) : 'Agent'} 时没有得到答复`, hint: again };
    case 'internal_error':
      return {
        title: `${lead(device)}上出了意外错误`,
        hint: `详情在${inner(device)}的 Dispatcher 日志里。${LOGS}`,
      };
    default:
      return undefined;
  }
}

/** macOS holds the device on its privacy prompt (privacy_pending), or has refused it (privacy_denied). */
export const isPrivacyCode = (code: string | undefined): boolean =>
  code === 'privacy_pending' || code === 'privacy_denied';

/**
 * A command the device could not do for macOS privacy (409 privacy_*: adding a project, the
 * worktree's commands, and the failures the worktree card keeps of them), in the words the editing
 * page has: which device, waiting or refused, what to do, the locations it is held at. undefined for
 * any other code, which keeps the server's text. retry: how the user tries again there, said after 再.
 */
export function privacyFault(
  error: { code: string; message: string; detail?: string | null },
  device: string | undefined,
  retry: string,
): DeviceErrorWords | undefined {
  if (!isPrivacyCode(error.code)) return undefined;
  const { code, message, detail } = error;
  return deviceErrorWords({ code, message, ...(detail ? { detail } : {}) }, { device, retry });
}

export interface StartFault {
  /** What stopped the start, when there are words for it. */
  reason?: string;
  /** Shown under it as it is: the raw text, or the locations a privacy prompt holds. */
  detail?: string;
  /** What to do. */
  note?: string;
}

/**
 * A start the server turned down (startError): the privacy codes and internal_error in the device's
 * words (internal_error shows its message, never its detail: an old dispatcher sent its stack
 * there); any other code its reason, if any, and its raw text. what: the action, as 再 says it (启动).
 */
export function startFault(error: ProtocolError, device: string | undefined, what: string): StartFault {
  if (error.code === 'claude_api_key_missing' || error.code === 'claude_api_transport_unprotected') {
    const words = deviceErrorWords(error, { device, retry: what })!;
    return { reason: words.title, note: words.hint };
  }
  if (error.code === 'privacy_pending' || error.code === 'privacy_denied' || error.code === 'internal_error') {
    const words = deviceErrorWords(error, { device, retry: what })!;
    const detail = error.code === 'internal_error' ? error.message : words.detail;
    return { reason: words.title, ...(detail ? { detail } : {}), note: words.hint! };
  }
  return { reason: startErrorReason(error.code), detail: error.detail ?? error.message };
}
