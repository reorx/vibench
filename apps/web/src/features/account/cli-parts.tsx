import { type FormEvent, useId, useState } from 'react';
import { useNavigate } from 'react-router';
import { cn } from 'cn';
import { useInterfacePaths } from '@/app/interface.ts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { CliPermission } from '@/lib/api/types.ts';
import { CLI_PERMISSIONS, normalizeUserCode } from '@/lib/cli-clients.ts';

/**
 * The three permissions of a command-line client as a row of cards to choose one from (a radio group:
 * the arrows move the choice), each its name and what it lets the client do. Used when approving a
 * login and when changing an approved client's permission.
 */
export function PermissionPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: CliPermission;
  onChange: (permission: CliPermission) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="mb-2 text-sm font-bold text-muted-foreground">权限</legend>
      {CLI_PERMISSIONS.map((one) => (
        <label
          key={one.value}
          className="flex min-h-12 cursor-pointer flex-col gap-0.5 rounded-lg border border-input bg-card px-3 py-2.5 transition-colors hover:bg-secondary has-[:checked]:border-foreground has-[:checked]:bg-accent has-[:checked]:shadow-[inset_0_0_0_1px_var(--foreground)] has-[:disabled]:cursor-default has-[:disabled]:opacity-60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2 has-[:focus-visible]:ring-offset-background"
        >
          <input
            type="radio"
            name={name}
            value={one.value}
            checked={value === one.value}
            onChange={() => onChange(one.value)}
            className="sr-only"
          />
          <span className="text-[0.9375rem] leading-tight font-bold">{one.label}</span>
          <span className="text-[0.8125rem] leading-snug text-muted-foreground">{one.detail}</span>
        </label>
      ))}
    </fieldset>
  );
}

/**
 * Typing in the code a terminal printed, for when its link cannot be opened here (a phone): it goes to
 * the approval page of that code. Case, spaces and the dash are the user's to leave out; what cannot be
 * a code is said under the field and goes nowhere.
 */
export function UserCodeForm({ autoFocus = false }: { autoFocus?: boolean }) {
  const paths = useInterfacePaths();
  const navigate = useNavigate();
  const id = useId();
  const [text, setText] = useState('');
  const [wrong, setWrong] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const code = normalizeUserCode(text);
    if (!code) return setWrong(true);
    navigate(paths.cliAuthorize(code));
  };
  return (
    <form onSubmit={submit} className="space-y-1.5">
      <label htmlFor={id} className="text-sm font-bold text-muted-foreground">
        输入验证码
      </label>
      <div className="flex gap-2">
        <Input
          id={id}
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setWrong(false);
          }}
          placeholder="XXXX-XXXX"
          autoCapitalize="characters"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={wrong || undefined}
          aria-describedby={`${id}-note`}
          className="h-10 min-w-0 flex-1 font-mono tracking-wider uppercase"
        />
        <Button type="submit" size="lg" disabled={text.trim() === ''}>
          去批准
        </Button>
      </div>
      <p
        id={`${id}-note`}
        role={wrong ? 'alert' : undefined}
        className={cn(
          'text-[0.8125rem] leading-relaxed',
          wrong ? 'font-semibold text-caution-ink' : 'text-muted-foreground',
        )}
      >
        {wrong
          ? '验证码是终端里显示的 8 位字母和数字，例如 ABCD-EFGH。'
          : '终端里 ~/.vibench/bin/vibench login 打印的 8 位验证码，大小写都行。'}
      </p>
    </form>
  );
}
