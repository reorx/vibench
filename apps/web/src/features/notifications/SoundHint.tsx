import { Volume2, X } from 'lucide-react';
import { useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { paths, v1 } from '@/app/paths.ts';
import { pageAlerts } from '@/app/runtime.ts';
import '@/features/coordinator/coordinator.css';
import { Act } from './DeviceCard.tsx';
import './notifications.css';

/** Once in a browser, after the first sound of a notice: where it came from, and where to turn it off. */
export function SoundHint() {
  const shown = useSyncExternalStore(pageAlerts.watch, () => pageAlerts.hint);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (!shown) return null;
  const page = (pathname.startsWith('/v1') ? v1 : paths).notifications();
  return (
    <div className="crd nt-hint" role="status">
      <Volume2 aria-hidden size={17} />
      <span>刚才是 Vibench 的提示音。可以在「通知」里关掉。</span>
      {pathname !== page && (
        <Act
          onClick={() => {
            pageAlerts.closeHint();
            void navigate(page);
          }}
        >
          去「通知」
        </Act>
      )}
      <button type="button" className="nt-i" aria-label="关闭" onClick={pageAlerts.closeHint}>
        <X aria-hidden size={15} />
      </button>
    </div>
  );
}
