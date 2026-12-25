import { AlertDialog } from 'radix-ui';
import { type ReactElement, type ReactNode, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';

/** A question before something is done: beside the button that asks it, on a phone from the bottom. */
export function Ask({
  question,
  label,
  tip = null,
  align = 'end',
  trigger,
  open,
  onOpenChange,
  fault,
  children,
}: {
  question: string;
  /** What it is about, in a few words. */
  label: string;
  /** Over the button. */
  tip?: string | null;
  /** Which edge of the button it is in line with. */
  align?: 'start' | 'end';
  trigger: ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  fault?: ReactNode;
  /** The answers. */
  children: ReactNode;
}) {
  const phone = usePhone();
  const [button, setButton] = useState<HTMLButtonElement | null>(null);
  // Within the page, whose colours it takes.
  const container = button?.closest<HTMLElement>('.crd');
  const answers = <div className="nt-ask-acts">{children}</div>;
  if (phone)
    return (
      <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
        <AlertDialog.Trigger ref={setButton} asChild>
          {trigger}
        </AlertDialog.Trigger>
        <AlertDialog.Portal container={container}>
          <AlertDialog.Overlay className="nt-shade" />
          <AlertDialog.Content className="nt-ask from-below" aria-describedby={undefined}>
            <AlertDialog.Title>{question}</AlertDialog.Title>
            {fault}
            {answers}
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    );
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <HoverTip tip={open ? null : tip} named>
        <PopoverTrigger ref={setButton} asChild>
          {trigger}
        </PopoverTrigger>
      </HoverTip>
      <PopoverContent container={container} align={align} collisionPadding={8} className="nt-ask" aria-label={label}>
        <p>{question}</p>
        {fault}
        {answers}
      </PopoverContent>
    </Popover>
  );
}
