import { createContext, type ReactNode, useContext } from 'react';
import { useWorkPageColor } from '@/app/theme.tsx';
import { useKeyboardInset } from '@/components/use-keyboard-inset.ts';
import { useMediaQuery } from '@/components/use-media-query.ts';

import { PageShown } from './coordinator-id.ts';

export function usePhone() {
  return !useMediaQuery('(min-width: 768px)');
}

/** What the window has left for a page under the notices across its top, above the keyboard. */
export function useFrameHeight(): string {
  return `calc(100dvh - var(--top-banners-height, 0px) - ${useKeyboardInset()}px)`;
}

/** The page lies on the sheet beside the sidebar (features/sidebar/MainLayout.tsx), which gives it its place. */
export const InSheet = createContext(false);

/** Keep the same ground and available height while either the code or the data is loading. */
export function CoordinatorFrame({ children }: { children: ReactNode }) {
  useWorkPageColor();
  const height = useFrameHeight();
  const inSheet = useContext(InSheet);
  return (
    <div
      data-tall-headers={useContext(PageShown) ? '' : undefined}
      className={inSheet ? 'flex flex-col' : 'flex flex-col bg-white dark:bg-[#1b1b1b]'}
      style={{ height: inSheet ? '100%' : height }}
    >
      <div className="min-h-0 flex-1 overflow-x-auto max-md:overflow-hidden">{children}</div>
    </div>
  );
}
