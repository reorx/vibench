import { X } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Sheet, SheetClose, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet.tsx';

/** A sheet of the viewer's on the phone: one annotation, the comments, shelving, what the file is (annotations.css). */
export function PhoneSheet({
  title,
  sub,
  open,
  onClose,
  typing = false,
  guarded,
  clear = false,
  foot,
  children,
}: {
  title: string;
  sub?: string;
  open: boolean;
  onClose: () => void;
  /** It opens to be written in: the focus stays in its field. Otherwise no keyboard comes over it. */
  typing?: boolean;
  /** Whether a tap outside would lose words. */
  guarded?: () => boolean;
  /** What is under it stays as bright as it was: it is about something there. */
  clear?: boolean;
  /** Stays under what scrolls. */
  foot?: ReactNode;
  children: ReactNode;
}) {
  // What it showed stays while it slides away.
  const [shown, setShown] = useState({ title, sub, foot, children });
  if (open && (shown.children !== children || shown.title !== title || shown.sub !== sub || shown.foot !== foot))
    setShown({ title, sub, foot, children });
  const drawn = open ? { title, sub, foot, children } : shown;
  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        data-annotation-ui
        aria-describedby={undefined}
        className="an an-sheet"
        overlayClassName={clear ? 'bg-transparent' : undefined}
        onOpenAutoFocus={(event) => {
          if (!typing) return;
          event.preventDefault();
          (event.currentTarget as HTMLElement).querySelector('textarea')?.focus();
        }}
        onPointerDownOutside={(event) => guarded?.() && event.preventDefault()}
      >
        <SheetHeader>
          <SheetTitle>
            {drawn.title}
            {drawn.sub ? <span className="sub">{drawn.sub}</span> : null}
          </SheetTitle>
          <SheetClose className="an-shut" aria-label="关闭">
            <X size={18} aria-hidden />
          </SheetClose>
        </SheetHeader>
        <div className="an-scroll">{drawn.children}</div>
        {drawn.foot ? <div className="an-sheet-foot">{drawn.foot}</div> : null}
      </SheetContent>
    </Sheet>
  );
}
