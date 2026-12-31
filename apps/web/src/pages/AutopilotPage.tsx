import { House } from 'lucide-react';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useAutopilot } from '@/app/queries.ts';
import { useWorkPageColor } from '@/app/theme.tsx';
import { DeputyPrompt } from '@/features/autopilot/DeputyPrompt.tsx';
import { LevelTable } from '@/features/autopilot/LevelTable.tsx';
import { ManualCoordinators } from '@/features/autopilot/ManualCoordinators.tsx';
import { Preferences } from '@/features/autopilot/Preferences.tsx';
import { Trials } from '@/features/autopilot/Trials.tsx';
import { WorkHours } from '@/features/autopilot/WorkHours.tsx';
import { HoverTip } from '@/features/coordinator/HoverTip.tsx';
import { CoordinatorMenu } from '@/features/deck/DeckHeader.tsx';
import { ReadNotice } from '@/features/deck/ReadNotice.tsx';
import { useNow } from '@/features/workbench/use-now.ts';
import '@/features/storage/storage.css';
import '@/features/notifications/notifications.css';
import '@/features/autopilot/autopilot.css';

/**
 * autopilot 和工作时段 (kb/plans/2026-12-30-autopilot-levels/index.md「页面」): on the left the working hours, how far each
 * rest turns autopilot on by itself, and what each level does; on the right what the deputy goes by, how it does and
 * the Coordinators changed by hand. The frame is the notifications page's.
 */
export function AutopilotPage() {
  useWorkPageColor();
  const read = useAutopilot();
  const now = new Date(useNow());
  const settings = read.data;
  return (
    <div className="crd dk stg nt au">
      <header className="stg-head">
        <HoverTip tip="回到首页" named>
          <Link to={paths.home()} aria-label="回到首页">
            <House size={18} />
          </Link>
        </HoverTip>
        <span aria-hidden>›</span>
        <h1>autopilot 和工作时段</h1>
        <CoordinatorMenu />
      </header>
      <main className="stg-body">
        <ReadNotice query={read} name="工作时段" />
        <div className="nt-cols">
          <div>
            {settings ? <WorkHours settings={settings} now={now} /> : null}
            <LevelTable />
          </div>
          {settings ? (
            <div>
              <Preferences settings={settings} now={now} />
              <DeputyPrompt now={now} />
              <Trials settings={settings} />
              <ManualCoordinators settings={settings} now={now} />
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
