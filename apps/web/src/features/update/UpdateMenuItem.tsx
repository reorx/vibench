import { cn } from 'cn';
import { CircleArrowUp } from 'lucide-react';
import { DropdownMenu as Drop } from 'radix-ui';
import { useUpdateScope } from './update-scope.ts';
import './update.css';

/** The menu's line of the installed version, always there: what can be done about it now, and the way to the panel. */
export function UpdateMenuItem() {
  const { view, act } = useUpdateScope();
  const { row } = view;
  if (!row) return null;
  return (
    <Drop.Item
      className={cn('u-row', row.off && 'off')}
      disabled={row.off}
      onSelect={() => act(row.view ? { do: 'open', view: row.view } : { do: 'open' })}
    >
      <CircleArrowUp />
      {row.text}
      {row.small && <small>{row.small}</small>}
    </Drop.Item>
  );
}
