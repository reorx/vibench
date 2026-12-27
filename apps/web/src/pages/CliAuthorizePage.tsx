import { useMutation } from '@tanstack/react-query';
import { Check, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { useCliAuthorization } from '@/app/queries.ts';
import { api, queryClient } from '@/app/runtime.ts';
import { ApiFault, CautionBox, Page, RowsSkeleton, TopBar } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { PermissionPicker, UserCodeForm } from '@/features/account/cli-parts.tsx';
import { NotVerified, usePasskeyVerification } from '@/features/account/PasskeyVerifySheet.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { CliAuthorization, CliPermission } from '@/lib/api/types.ts';
import {
  authorizationState,
  cliPermissionLabel,
  DEFAULT_CLI_PERMISSION,
  normalizeUserCode,
} from '@/lib/cli-clients.ts';
import { formatWhen } from '@/lib/format.ts';
import { PasskeyVerificationDeclined, withPasskeyVerification } from '@/lib/passkey-verification.ts';
import { queryKeys } from '@/lib/query-keys.ts';

/**
 * 批准命令行客户端 (/account/cli/authorize?code=…, kb/plans/2026-11-18-cli-client-skill/login-and-read.md「批准页」):
 * the address `vibench login` prints, or where the account page's code field leads. It shows the
 * client's name, the code to check against the terminal and when it asked; the user picks one of the
 * three permissions (read only unless changed) and approves, or denies. A passkey login on the hosted
 * page proves its user first. A request past its twenty minutes, approved or denied says so and takes
 * nothing more; without a code, or with one that cannot be, the user types it in.
 */
export function CliAuthorizePage() {
  const paths = useInterfacePaths();
  const [params] = useSearchParams();
  const code = params.get('code') ?? undefined;
  return (
    <>
      <TopBar crumbs={[{ label: '账号', to: paths.account() }, { label: '批准命令行客户端' }]} phoneTitle />
      <Page className="space-y-6">
        {/* Another code is another request: nothing chosen or refused for the last one carries over. */}
        <Authorization key={code ?? ''} code={code} />
      </Page>
    </>
  );
}

function Authorization({ code }: { code: string | undefined }) {
  const paths = useInterfacePaths();
  const userCode = code === undefined ? undefined : normalizeUserCode(code);
  const read = useCliAuthorization(userCode);
  const [permission, setPermission] = useState<CliPermission>(DEFAULT_CLI_PERMISSION);
  const verification = usePasskeyVerification('批准这个命令行客户端');
  const decide = useMutation({
    mutationFn: (decision: { approve: true; permission: CliPermission } | { approve: false }) =>
      decision.approve
        ? withPasskeyVerification(
            () => api.approveCliAuthorization(userCode!, decision.permission),
            verification.confirm,
          )
        : api.denyCliAuthorization(userCode!),
    retry: false,
    onSuccess: (answer, decision) => {
      queryClient.setQueryData<CliAuthorization>(queryKeys.cliAuthorization(userCode!), answer);
      if (decision.approve) void queryClient.invalidateQueries({ queryKey: queryKeys.cliClients });
    },
    // Approved or denied elsewhere meanwhile: read it again to show which.
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'authorization_processed') void read.refetch();
    },
  });
  const state = authorizationState({ code, data: read.data, error: read.error, decisionError: decide.error });

  switch (state.kind) {
    case 'enter':
      return (
        <section className="space-y-3">
          <p className="text-[0.9375rem] leading-relaxed">
            在终端里运行 <code className="font-mono text-[0.8125rem]">~/.vibench/bin/vibench login</code>
            ，它会打印批准链接和验证码。打不开链接时，在这里输入验证码。
          </p>
          {state.invalid !== undefined && (
            <CautionBox>
              地址里的验证码 <span className="font-mono whitespace-pre-wrap">{state.invalid}</span> 不对，重新输入一次。
            </CautionBox>
          )}
          <UserCodeForm autoFocus />
        </section>
      );
    case 'loading':
      return <RowsSkeleton rows={3} />;
    case 'fault':
      return (
        <ApiFault error={state.error} title="读不到这个申请">
          <Button variant="secondary" onClick={() => void read.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      );
    case 'expired':
      return (
        <section className="space-y-4">
          <CautionBox>
            <p className="font-semibold">验证码已失效</p>
            <p>
              申请后 20 分钟内有效；过期了，或者验证码不对，都会这样。在终端里重新运行{' '}
              <code className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">~/.vibench/bin/vibench login</code>，照它给的验证码输入。终端里还是原来那个验证码的话，申请还没过期，核对一下输的是否一致；要换一个就运行{' '}
              <code className="font-mono text-[0.8125rem] [overflow-wrap:anywhere]">~/.vibench/bin/vibench login --new</code>。
            </p>
          </CautionBox>
          <UserCodeForm />
        </section>
      );
    case 'approved':
    case 'denied': {
      const approved = state.kind === 'approved';
      const here = decide.isSuccess && decide.variables;
      return (
        <section className="space-y-4">
          <Request authorization={state.authorization} />
          <div
            role="status"
            className="flex gap-2 rounded-lg border border-panel-edge bg-card p-3 text-sm leading-relaxed"
          >
            <Check aria-hidden className="mt-0.5 size-4 shrink-0" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold">
                {approved ? '已批准' : '已拒绝'}
                {approved && here && here.approve && `，权限：${cliPermissionLabel(here.permission)}`}
              </p>
              <p className="text-muted-foreground">
                {approved
                  ? '终端里的命令行几秒内就会登录。之后可以在账号页改它的名字、权限，或者撤销它。'
                  : '终端里的命令行会提示申请被拒绝。'}
              </p>
              {decide.error instanceof ApiError && decide.error.code === 'authorization_processed' && (
                <p className="text-muted-foreground">这个申请在别处已经处理过了，没有再改。</p>
              )}
            </div>
          </div>
          {approved && (
            <Button asChild variant="secondary" className="w-full sm:w-auto">
              <Link to={paths.account()}>去账号页</Link>
            </Button>
          )}
        </section>
      );
    }
    case 'pending':
      return (
        <section className="space-y-5">
          <Request authorization={state.authorization} />
          <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            核对验证码和终端里显示的一致，再批准。批准后它能用你的账号访问这台 Mac 的
            Vibench，随时可以在账号页改权限或撤销。
          </p>
          <PermissionPicker value={permission} onChange={setPermission} disabled={decide.isPending} />
          {decide.error instanceof PasskeyVerificationDeclined ? (
            <NotVerified what="没有批准" />
          ) : (
            decide.error && <ApiFault error={decide.error} title="没有完成" />
          )}
          <div className="grid grid-cols-[1fr_1.4fr] gap-2">
            <Button
              type="button"
              variant="secondary"
              size="lg"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ approve: false })}
            >
              {decide.isPending && !decide.variables.approve ? '拒绝中…' : '拒绝'}
            </Button>
            <Button
              type="button"
              size="lg"
              disabled={decide.isPending}
              onClick={() => decide.mutate({ approve: true, permission })}
            >
              {decide.isPending && decide.variables.approve ? '批准中…' : '批准'}
            </Button>
          </div>
          {verification.sheet}
        </section>
      );
  }
}

/** Who asked, the code to check against the terminal, and when. */
function Request({ authorization }: { authorization: CliAuthorization }) {
  return (
    <div className="space-y-3 rounded-lg border border-panel-edge bg-card p-4">
      <div className="flex items-start gap-3">
        <SquareTerminal aria-hidden className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-[0.8125rem] text-muted-foreground">命令行客户端</p>
          <p className="text-[1.0625rem] leading-snug font-bold break-words whitespace-pre-wrap">
            {authorization.name}
          </p>
        </div>
      </div>
      <div>
        <p className="text-[0.8125rem] text-muted-foreground">验证码</p>
        <p aria-label="验证码" className="font-mono text-[1.0625rem] font-bold tracking-[0.12em] tabular">
          {authorization.userCode}
        </p>
      </div>
      <p className="text-[0.8125rem] text-muted-foreground">
        申请于 <span className="font-mono tabular">{formatWhen(authorization.requestedAt)}</span>
      </p>
    </div>
  );
}
