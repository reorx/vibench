import { ChevronLeft } from 'lucide-react';
import { Badge } from '@/features/update/parts.tsx';
import { UpdateChip } from '@/features/update/UpdateChip.tsx';
import { useUpdateScope } from '@/features/update/update-scope.ts';

/**
 * The way back to the list, or to the page this one was come to from, at the left of a phone's head. This page has no menu: a new Vibench is told here, and
 * beside it how its download goes. Apart from the Thread's column, which need not be drawn again for that.
 */
export function PhoneHome({ onHome }: { onHome: () => void }) {
  const { dot } = useUpdateScope().view;
  return (
    <>
      <button type="button" className="mob-icon" aria-label="返回" aria-description={dot} onClick={onHome}>
        <ChevronLeft size={22} />
        {dot && <Badge />}
      </button>
      <UpdateChip />
    </>
  );
}
