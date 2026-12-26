import { House } from 'lucide-react';
import { Link } from 'react-router';
import { useInterfacePaths } from '@/app/interface.ts';
import { paths } from '@/app/paths.ts';
import { TopBar } from '@/components/panel.tsx';
import { CoordinatorMenu } from '@/features/deck/DeckHeader.tsx';
import { DeviceCard } from '@/features/notifications/DeviceCard.tsx';
import { MutedCoordinators } from '@/features/notifications/MutedCoordinators.tsx';
import { MySounds } from '@/features/notifications/MySounds.tsx';
import { NoticeTypes } from '@/features/notifications/NoticeTypes.tsx';
import { ReceivingDevices } from '@/features/notifications/ReceivingDevices.tsx';
import { useDeviceNotices } from '@/features/notifications/use-device-notices.ts';
import '@/features/storage/storage.css';
import '@/features/notifications/notifications.css';

/**
 * 通知 (kb/plans/2026-12-25-notification-sound): on the left what holds for the whole account, which types of notice
 * it wants, their sounds, the ones the user recorded and the Coordinators muted; on the right this device, whether it
 * is notified and heard, and the devices a push goes to. In one column this device comes first. The frame is the storage page's; from the old pages it stands under
 * their top bar.
 */
export function NotificationsPage() {
  if (useInterfacePaths() !== paths)
    return (
      <>
        <TopBar crumbs={[{ label: '通知' }]} />
        <div className="crd dk stg nt nt-old">
          <Notifications />
        </div>
      </>
    );
  return (
    <div className="crd dk stg nt">
      <header className="stg-head">
        <Link to={paths.home()} aria-label="回到首页" title="回到首页">
          <House size={18} />
        </Link>
        <span aria-hidden>›</span>
        <h1>通知</h1>
        <CoordinatorMenu />
      </header>
      <Notifications />
    </div>
  );
}

function Notifications() {
  const device = useDeviceNotices();
  return (
    <main className="stg-body">
      <div className="nt-cols">
        <div>
          <NoticeTypes />
          <MySounds />
          <MutedCoordinators />
        </div>
        <div>
          <DeviceCard device={device} />
          <ReceivingDevices settings={device.settings} own={device.own} />
        </div>
      </div>
    </main>
  );
}
