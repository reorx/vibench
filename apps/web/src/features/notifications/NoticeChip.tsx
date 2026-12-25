import { Bell, BellOff } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { paths } from '@/app/paths.ts';
import { usePhone } from '@/features/coordinator/CoordinatorFrame.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import type { AlertMark } from '@/lib/page-alerts.ts';
import './notifications.css';

/**
 * Beside the menu button of a desktop page: this device's notifications are broken or were never turned on, or
 * another's are broken, in words; it leads to the notifications page, where it is not shown. A phone has the same at
 * the end of the menu's own line.
 */
export function NoticeChip({ mark }: { mark: AlertMark | null }) {
  const phone = usePhone();
  const there = useLocation().pathname === paths.notifications();
  if (!mark || phone || there) return null;
  const Icon = mark.tone === 'red' ? BellOff : Bell;
  return (
    <HoverTip tip={mark.tip}>
      <Link to={paths.notifications()} className={`nt-chip${mark.tone === 'red' ? ' red' : ''}`}>
        <Icon aria-hidden size={14} />
        {mark.text}
      </Link>
    </HoverTip>
  );
}
