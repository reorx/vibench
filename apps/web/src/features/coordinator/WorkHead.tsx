import { useWithKey } from '@/features/cmd-bar/KeyCap.tsx';
import { Badge } from '@/features/update/parts.tsx';
import { UpdateChip } from '@/features/update/UpdateChip.tsx';
import { useUpdateScope } from '@/features/update/update-scope.ts';
import { HoverTip } from './HoverTip.tsx';
import { Ic } from './parts.tsx';
import './coordinator-list.css';

/** The switch between this Coordinator and the list of every one (ui/02-work.md「所有 Coordinator」). */
export interface ListToggle {
  open: boolean;
  /** How many things wait for the user on the other Coordinators. */
  waiting: number;
  toggle: () => void;
}

/**
 * The head of the left column, the same on both of its layers: the Coordinator's own and the list over it.
 * `title` is undefined while nothing of the Coordinator is read yet, null while it has no name.
 */
export function WorkHead({
  title,
  onHome,
  list,
}: {
  title: string | null | undefined;
  onHome?: () => void;
  list?: ListToggle;
}) {
  // This page has no menu: a new Vibench is told on the way home, where the card is.
  const { dot } = useUpdateScope().view;
  return (
    <header className="head">
      <nav className="crumbs" aria-label="位置">
        {onHome ? (
          <>
            <HoverTip tip={dot ?? 'Home'} named={!dot}>
              <button type="button" className="ib link" aria-label="Home" onClick={onHome}>
                <Ic name="home" />
                {dot && <Badge />}
              </button>
            </HoverTip>
            <UpdateChip narrow />
          </>
        ) : (
          <HoverTip tip="Home">
            <span className="ib">
              <Ic name="home" />
            </span>
          </HoverTip>
        )}
        <span className="sep">›</span>
        <HoverTip tip={title === undefined ? 'Coordinator' : (title ?? '新的 Coordinator')}>
          <span className="ib on">
            <Ic name="coord" />
          </span>
        </HoverTip>
      </nav>
      {list && <Toggle {...list} />}
    </header>
  );
}

function Toggle({ open, waiting, toggle }: ListToggle) {
  const withKey = useWithKey();
  const label = open
    ? '回到这个 Coordinator 的信息'
    : `显示所有 Coordinator${waiting > 0 ? `，其他的有 ${waiting} 件事等你处理` : ''}`;
  return (
    <HoverTip tip={open ? label : withKey(label, 'l')} named>
      <button type="button" className="ib link list-toggle" aria-pressed={open} aria-label={label} onClick={toggle}>
        {!open && waiting > 0 && <span className="amber">{waiting}</span>}
        <Ic name="list" />
      </button>
    </HoverTip>
  );
}
