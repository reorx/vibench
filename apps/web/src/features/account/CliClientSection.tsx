import { useMutation } from '@tanstack/react-query';
import { Ban, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { useCliClients } from '@/app/queries.ts';
import { api, queryClient } from '@/app/runtime.ts';
import { ApiFault, RowsSkeleton } from '@/components/panel.tsx';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Section } from '@/features/devices/device-parts.tsx';
import { ApiError } from '@/lib/api/client.ts';
import type { CliClient, CliPermission } from '@/lib/api/types.ts';
import { cliPermissionLabel } from '@/lib/cli-clients.ts';
import { formatWhen } from '@/lib/format.ts';
import { PasskeyVerificationDeclined, withPasskeyVerification } from '@/lib/passkey-verification.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { PermissionPicker, UserCodeForm } from './cli-parts.tsx';
import { EditableName } from './EditableName.tsx';
import { NotVerified, usePasskeyVerification } from './PasskeyVerifySheet.tsx';

/**
 * 命令行客户端 on the account page (kb/plans/2026-11-18-cli-client-skill/login-and-read.md「账号页」): the
 * `vibench` command lines this account approved, each with its permission, when it was approved and
 * last used; a name to change in place, a permission to change (a passkey login proves its user
 * first) and revoking one, after which its next command finds itself logged out. Under them, the code
 * a terminal printed can be typed in, for a phone that cannot open the terminal's link. With none yet,
 * one sentence says how a terminal logs in.
 */
export function CliClientSection() {
  const clients = useCliClients();
  return (
    <Section title="命令行客户端">
      <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
        在终端里使用的 <code className="font-mono">vibench</code> 命令行，这台 Mac 上的、别的设备上的都可以，批准后才能访问
        Vibench。可以随时改权限或撤销。
      </p>
      {clients.isPending ? (
        <RowsSkeleton rows={1} />
      ) : clients.error ? (
        <ApiFault error={clients.error} title="读不到命令行客户端">
          <Button variant="secondary" onClick={() => void clients.refetch()}>
            再试一次
          </Button>
        </ApiFault>
      ) : clients.data.length === 0 ? (
        <p className="rounded-lg border border-dashed border-input p-3 text-sm leading-relaxed text-muted-foreground">
          还没有命令行客户端。在终端里运行{' '}
          <code className="font-mono text-[0.8125rem]">~/.vibench/bin/vibench login --name &lt;名字&gt;</code>
          ，打开它打印的链接批准，或者在下面输入验证码。
        </p>
      ) : (
        <ul aria-label="命令行客户端" className="overflow-hidden rounded-lg border border-panel-edge bg-card">
          {clients.data.map((client) => (
            <ClientRow key={client.id} client={client} />
          ))}
        </ul>
      )}
      <UserCodeForm />
    </Section>
  );
}

/** Writes what the server answered into the list, in place. */
function storeClients(change: (held: CliClient[]) => CliClient[]): void {
  queryClient.setQueryData<CliClient[]>(queryKeys.cliClients, (held) => held && change(held));
}

function ClientRow({ client }: { client: CliClient }) {
  const [sheet, setSheet] = useState<'permission' | 'revoke'>();
  const rename = useMutation({
    mutationFn: (name: string) => api.updateCliClient(client.id, { name }),
    retry: false,
    onSuccess: (saved) => storeClients((held) => held.map((one) => (one.id === saved.id ? saved : one))),
  });
  // The new name while it is saved; the old one again if it was refused.
  const shown = rename.isPending ? rename.variables : client.name;
  return (
    <li data-cli-client-id={client.id} className="border-b border-rule px-3 py-3 last:border-b-0">
      <div className="flex items-start gap-3">
        <SquareTerminal aria-hidden className="mt-1 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-1">
          <EditableName
            name={shown}
            fieldLabel="命令行客户端的名字"
            saving={rename.isPending}
            onSave={(name) => {
              rename.reset();
              rename.mutate(name);
            }}
          />
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm">
              权限：<span className="font-semibold">{cliPermissionLabel(client.permission)}</span>
            </span>
            <Button type="button" variant="secondary" size="xs" onClick={() => setSheet('permission')}>
              改权限
            </Button>
          </div>
          <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            批准于 <span className="font-mono tabular">{formatWhen(client.approvedAt)}</span>
            {' · '}
            {client.lastUsedAt ? (
              <>
                最近使用 <span className="font-mono tabular">{formatWhen(client.lastUsedAt)}</span>
              </>
            ) : (
              '还没用过'
            )}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`撤销 ${client.name}`}
          title="撤销"
          onClick={() => setSheet('revoke')}
        >
          <Ban />
        </Button>
      </div>
      {rename.isError && (
        <div className="mt-2">
          <ApiFault error={rename.error} title="名字没有改成" />
        </div>
      )}
      {sheet === 'permission' && <PermissionSheet client={client} onClose={() => setSheet(undefined)} />}
      {sheet === 'revoke' && <RevokeSheet client={client} onClose={() => setSheet(undefined)} />}
    </li>
  );
}

function PermissionSheet({ client, onClose }: { client: CliClient; onClose: () => void }) {
  const [permission, setPermission] = useState<CliPermission>(client.permission);
  // A new permission is a sensitive operation: a passkey login proves its user first.
  const verification = usePasskeyVerification('修改权限');
  const save = useMutation({
    mutationFn: () =>
      withPasskeyVerification(() => api.updateCliClient(client.id, { permission }), verification.confirm),
    retry: false,
    onSuccess: (saved) => {
      storeClients((held) => held.map((one) => (one.id === saved.id ? saved : one)));
      onClose();
    },
  });
  return (
    <Sheet open onOpenChange={(open) => !open && !save.isPending && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="min-w-0 break-words">「{client.name}」的权限</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 overflow-y-auto px-4 pb-4">
          <SheetDescription className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            改了马上生效，它的下一条命令就按新的权限。
          </SheetDescription>
          <PermissionPicker value={permission} onChange={setPermission} disabled={save.isPending} />
          {save.error instanceof PasskeyVerificationDeclined ? (
            <NotVerified what="没有改权限" />
          ) : (
            save.error && <ApiFault error={save.error} title="权限没有改成" />
          )}
          <div className="grid grid-cols-[1fr_1.4fr] gap-2">
            <Button type="button" variant="secondary" size="lg" disabled={save.isPending} onClick={onClose}>
              取消
            </Button>
            <Button
              type="button"
              size="lg"
              disabled={save.isPending || permission === client.permission}
              onClick={() => save.mutate()}
            >
              {save.isPending ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
        {verification.sheet}
      </SheetContent>
    </Sheet>
  );
}

function RevokeSheet({ client, onClose }: { client: CliClient; onClose: () => void }) {
  const revoke = useMutation({
    mutationFn: () => api.revokeCliClient(client.id),
    retry: false,
    onSuccess: () => storeClients((held) => held.filter((one) => one.id !== client.id)),
    // Gone already (revoked elsewhere, or it logged itself out): the list is read again.
    onError: (error) => {
      if (error instanceof ApiError && error.status === 404) void queryClient.invalidateQueries({ queryKey: queryKeys.cliClients });
    },
  });
  return (
    <Sheet open onOpenChange={(open) => !open && !revoke.isPending && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle className="min-w-0 break-words">撤销「{client.name}」？</SheetTitle>
        </SheetHeader>
        <div className="space-y-4 overflow-y-auto px-4 pb-4">
          <SheetDescription className="text-[0.8125rem] leading-relaxed text-muted-foreground">
            撤销后，它的下一条命令会报未登录。要再用，在终端里重新运行 <code className="font-mono">~/.vibench/bin/vibench login</code>
            ，再批准一次。
          </SheetDescription>
          {revoke.error && <ApiFault error={revoke.error} title="没有撤销" />}
          <div className="grid grid-cols-[1fr_1.4fr] gap-2">
            <Button type="button" variant="secondary" size="lg" disabled={revoke.isPending} onClick={onClose}>
              取消
            </Button>
            <Button type="button" size="lg" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
              {revoke.isPending ? '撤销中…' : '确认撤销'}
            </Button>
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
