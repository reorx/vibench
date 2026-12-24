import { CircleArrowUp, LoaderCircle } from 'lucide-react';
import { cn } from 'cn';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { useUpdateScope } from './update-scope.ts';
import './update.css';

/**
 * How far a download is, and then that it waits for the restart, beside the menu button of every page and beside the way
 * home of a Coordinator's: in words, and not to be put away. Opens the panel. `narrow`: a Coordinator's left column.
 */
export function UpdateChip({ narrow = false }: { narrow?: boolean }) {
  const { view, act } = useUpdateScope();
  const phone = usePhone();
  const { chip } = view;
  if (!chip) return null;
  const Icon = chip.busy ? LoaderCircle : CircleArrowUp;
  return (
    <HoverTip tip={chip.tip}>
      <button
        type="button"
        className={cn('u u-chip', chip.busy && 'busy')}
        aria-haspopup="dialog"
        aria-label={chip.text}
        onClick={() => act({ do: 'open' })}
      >
        <Icon aria-hidden className={cn('u-i', chip.busy && 'u-spin')} />
        {narrow || phone ? (
          <>
            <span className="u-short">{chip.short}</span>
            <span className="u-shortest">{chip.shortest}</span>
          </>
        ) : (
          chip.text
        )}
      </button>
    </HoverTip>
  );
}
