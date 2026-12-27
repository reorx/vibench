import { parseArgs } from 'node:util';
import { relayCommand } from '../relay/management.ts';
import { relayCommandSchema, safeError } from '../relay/rpc.ts';
import { endPasskeyLoginsOffline, pairLink, printPairLink } from './owner.ts';
import { relayStateDir, DEFAULT_RELAY_URL } from '../relay/state.ts';

const LOOKUP = '\n查看申请  https://vibench.dev/survey#status';
const messages: Record<string, string> = {
  join_unknown:
    '加入结果未确认。请再提交一次同一枚准入码。',
  relay_full: '中转已满，这次没有用掉准入码。你已排队，轮到你时会发邮件。' + LOOKUP,
  relay_waiting: '中转的空位正留给排在前面的人。这次没有用掉准入码。你已排队，轮到你时会发邮件。' + LOOKUP,
  relay_full_manual: '中转已满，这次没有用掉准入码。请联系发给你准入码的人核对。',
  relay_checking: '暂时无法核对中转名额。这次没有用掉准入码，请稍后再试。',
  relay_unreachable: '未能连接中转，准入码尚未发送。请检查网络后再试。',
  state_error: '无法使用本机中转配置，请检查主机状态和存储权限。',
  rate_limited: '尝试次数过多，请稍后再试。',
  invalid_message: '命令参数或输入格式有误。加入中转时请粘贴完整的准入码。',
  host_revoked: '这台 Mac 的中转登记已失效。可能是维护者撤销了资格，也可能是这台 Mac 已用同一枚码重新加入。若要恢复这份安装，请运行 ~/.vibench/bin/vibench relay leave --yes，再用原准入码加入。这会取代上一次登记。仍被拒绝或要换机，请联系维护者。',
  not_joined: '这台主机还没有加入中转，需要准入码',
  already_joined: '这台主机已有登记。请运行 ~/.vibench/bin/vibench relay status 查看状态，无需重复加入。',
  confirmation_required: '需要 leave --yes：主机 ID 将改变，所有设备须重新配对；管理员仍需另行撤销旧主机。',
  invite_invalid: '准入码无效，请重新复制完整的准入码。',
  invite_expired: '准入码已过期，请联系发给你准入码的人。',
  invite_expired_linked: '准入码已过期，不能再用。到调查页「查看申请」，用申请邮箱验证后可以换新码，不用重填调查。' + LOOKUP,
  invite_used: '这枚准入码已用过，中转没有认出这台 Mac。只有当初用它加入的那台 Mac 可以再用。仍无法加入，请联系维护者，不要发送准入码。',
  invite_revoked: '准入码已撤销。先运行 ~/.vibench/bin/vibench relay status 查看本机状态，未确认请联系维护者，不要重试。',
  relay_unjoined: '这台 Mac 还没有加入中转，请先运行 ~/.vibench/bin/vibench relay join 并输入准入码。',
  relay_revoked: '中转资格已被撤销，不能生成配对链接。请联系维护者。',
  relay_disabled: '中转已关闭，不能生成配对链接；先 relay on',
  web_origin_missing: '没有设置 VIBENCH_WEB_ORIGIN（托管网页的地址），不能生成配对链接',
  host_identity_unavailable: '主机的 Noise 身份文件不可用（缺失、损坏或权限不对），不能生成配对链接',
  user_missing: '还没有创建账号，先运行 user:set',
  state_busy: '状态目录被另一个进程占着，而且没有运行中的 Server 回应',
  configuration_error: '本机中转配置或身份文件不可用。离线生成配对链接需要完整的 Server 配置。',
};
async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((arg) => arg !== '--');
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { url: { type: 'string' }, 'invite-stdin': { type: 'boolean' }, yes: { type: 'boolean' } },
  });
  const command = positionals[0];
  if (positionals.length !== 1) throw new Error('invalid_message');
  if (command === 'pair-link') {
    if (values.url || values['invite-stdin'] || values.yes) throw new Error('invalid_message');
    printPairLink(await pairLink(process.env));
    return;
  }
  let input: unknown = { command };
  if (command === 'join') {
    if (!values['invite-stdin'] || values.yes) throw new Error('invalid_message');
    let invite = '';
    for await (const chunk of process.stdin) {
      invite += chunk.toString();
      if (invite.length > 256) throw new Error('invalid_message');
    }
    input = { command, url: values.url ?? DEFAULT_RELAY_URL, invite: invite.trim() };
  } else if (values.url || values['invite-stdin'] || (values.yes && command !== 'leave'))
    throw new Error('invalid_message');
  if (command === 'leave') input = { command, yes: values.yes };
  const parsed = relayCommandSchema.safeParse(input);
  if (!parsed.success) throw new Error('invalid_message');
  const status = await relayCommand(relayStateDir(process.env), parsed.data, {
    hostChanged: () => endPasskeyLoginsOffline(process.env),
  });
  console.log(JSON.stringify(status, null, 2));
  if (status.membership === 'revoked') console.error(messages.host_revoked);
  if (command === 'leave')
    console.error('再次加入后主机 ID 将改变，所有设备须重新配对。');
}
main().catch((error) => {
  const code = safeError(error);
  console.error(JSON.stringify({ error: code, message: messages[code] ?? code }));
  process.exitCode = 1;
});
