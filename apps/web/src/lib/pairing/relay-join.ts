import { relayInviteSchema } from '@vibench/connection/relay';
import type { RelayJoinErrorCode } from '@vibench/http';
import { WEB_ADDRESS_GUIDE } from '../connection/version-notice.ts';
import { ApiError, VersionMismatchError } from '../api/client.ts';

// Only fixed copy goes on screen. A missing or unfamiliar response can also mean the code was consumed.
const fullMessage = '中转已满，这次没有用掉准入码。请在有效期内稍后再试。手工发放的码请联系发码人。';
const messages: Record<RelayJoinErrorCode, string> = {
  relay_join_forbidden:
    '请在这台 Mac 上打开安装时显示的地址，用密码登录后加入中转。也可以在终端运行 ~/.vibench/bin/vibench relay join。',
  invite_invalid: '准入码无效。请从邮件中重新复制完整的一行。',
  invite_expired: '准入码已过期，请联系发给你准入码的人。',
  invite_expired_linked: '准入码已过期。打开「获取准入码」，输入填写问卷时用的邮箱即可获取新码。',
  relay_full: fullMessage,
  relay_waiting: fullMessage,
  relay_full_manual: fullMessage,
  relay_checking: '暂时无法核对中转名额。这次没有用掉准入码，请稍后再试。',
  invite_used: '这枚准入码已用过，中转没有认出这台 Mac。只有当初用它加入的那台 Mac 可以再用。',
  invite_revoked: '这枚准入码已撤销。',
  already_joined: '这台 Mac 已有登记。',
  rate_limited: '尝试次数过多，请稍后再试。',
  relay_unreachable: '未能连接中转，准入码尚未发送。请检查网络后再试。',
  relay_unavailable: '中转暂时无法接受加入请求，请稍后再试。',
  relay_state_error: '读写本机中转配置失败，请检查存储权限。',
  join_unknown: '加入结果未确认。请再提交一次同一枚准入码。',
};

export function validRelayCode(code: string): boolean {
  return relayInviteSchema.safeParse(code).success;
}

export const RECOVERY_URL = 'https://vibench.dev/survey#code';
export const SUPPORT_ADDRESS = 'vibench-support@intake.llc';

export const invalidCode = { text: messages.invite_invalid, check: false, retry: false, recover: false };

export function joinFailure(error: unknown) {
  if (
    (error instanceof ApiError && error.status === 403 && error.code === 'web_host_forbidden') ||
    (error instanceof VersionMismatchError &&
      error.state.status === 'unreadable' &&
      error.state.reason === 'web_host_forbidden')
  )
    return { text: WEB_ADDRESS_GUIDE, check: false, retry: false, recover: false };
  const code =
    error instanceof ApiError && Object.hasOwn(messages, error.code)
      ? (error.code as RelayJoinErrorCode)
      : 'join_unknown';
  return {
    text: messages[code],
    retry: code === 'join_unknown',
    check: ['join_unknown', 'invite_used', 'invite_revoked', 'already_joined'].includes(code),
    recover: code === 'invite_expired_linked',
  };
}
