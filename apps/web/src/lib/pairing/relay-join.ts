import { relayInviteSchema } from '@vibench/connection/relay';
import type { RelayJoinErrorCode } from '@vibench/http';
import { WEB_ADDRESS_GUIDE } from '../connection/version-notice.ts';
import { ApiError, VersionMismatchError } from '../api/client.ts';

// Only fixed copy goes on screen. A missing or unfamiliar response can also mean the code was consumed.
const messages: Record<RelayJoinErrorCode, string> = {
  relay_join_forbidden:
    '请在这台 Mac 上打开安装时显示的地址，用密码登录后加入中转。也可以在终端运行 ~/.vibench/bin/vibench relay join。',
  invite_invalid: '准入码无效。请从邮件中重新复制完整的一行。',
  invite_expired: '准入码已过期，请联系发给你准入码的人。',
  invite_expired_linked: '准入码已过期，不能再用。到调查页「查看申请」，用申请邮箱验证后可以换新码，不用重填调查。',
  relay_full: '中转已满，这次没有用掉准入码。你已排队，轮到你时会发邮件。',
  relay_waiting: '中转的空位正留给排在前面的人。这次没有用掉准入码。你已排队，轮到你时会发邮件。',
  relay_full_manual: '中转已满，这次没有用掉准入码。请联系发给你准入码的人核对。',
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

/** The page where a queued or expired application is looked up with the email it was made with. */
export const APPLICATION_URL = 'https://vibench.dev/survey#status';
export const SUPPORT_ADDRESS = 'vibench-support@intake.llc';
// Only these refusals leave an application behind, so only they point to it. A manual code never does.
const lookups: RelayJoinErrorCode[] = ['relay_full', 'relay_waiting', 'invite_expired_linked'];

export const invalidCode = { text: messages.invite_invalid, check: false, retry: false, lookup: false };

export function joinFailure(error: unknown) {
  if (
    (error instanceof ApiError && error.status === 403 && error.code === 'web_host_forbidden') ||
    (error instanceof VersionMismatchError &&
      error.state.status === 'unreadable' &&
      error.state.reason === 'web_host_forbidden')
  )
    return { text: WEB_ADDRESS_GUIDE, check: false, retry: false, lookup: false };
  const code =
    error instanceof ApiError && Object.hasOwn(messages, error.code)
      ? (error.code as RelayJoinErrorCode)
      : 'join_unknown';
  return {
    text: messages[code],
    retry: code === 'join_unknown',
    check: ['join_unknown', 'invite_used', 'invite_revoked', 'already_joined'].includes(code),
    lookup: lookups.includes(code),
  };
}
