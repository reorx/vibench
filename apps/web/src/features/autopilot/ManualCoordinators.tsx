import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { paths } from '@/app/paths.ts';
import { useDeckCoordinators } from '@/app/queries.ts';
import { sync } from '@/app/runtime.ts';
import type { AutopilotSettings } from '@/lib/api/types.ts';
import { handWords, opensItself } from '@/lib/autopilot.ts';
import { UNTITLED } from '@/lib/cmd-bar.ts';
import { autopilotFailure } from '@/lib/coordinator-error.ts';

type Changed = AutopilotSettings['coordinators'][number];

/**
 * 你手动改过的: the Coordinators on another level than the working hours say, and the way back of each. With no rest that
 * has it come on by itself, the way back is off, in the words of the card (Autopilot.tsx); one that is off has none.
 */
export function ManualCoordinators({ settings, now }: { settings: AutopilotSettings; now: Date }) {
  const open = useDeckCoordinators(null).data?.rows.filter(({ state }) => state === 'open');
  const changed = settings.coordinators.filter(({ until }) => Date.parse(until) > now.getTime());
  if (changed.length === 0) return null;
  const others = open && open.length - changed.length;
  const never = !opensItself(settings.day);
  return (
    <section aria-label="你手动改过的">
      <div className="stg-title">
        <h2>你手动改过的</h2>
        {others ? <span>
            其余 {others} 个{never ? '关着' : '跟着自动'}
          </span> : null}
      </div>
      <ul className="nt-list">
        {changed.map((each) => (
          <Row
            key={each.id}
            coordinator={each}
            projectId={open?.find(({ id }) => id === each.id)?.projectId ?? null}
            never={never}
          />
        ))}
      </ul>
    </section>
  );
}

function Row({ coordinator, projectId, never }: { coordinator: Changed; projectId: string | null; never: boolean }) {
  const back = useMutation({
    mutationFn: () => sync.deck.setAutopilot(coordinator.id, projectId, { follow: true }),
    onSettled: () => sync.refreshAutopilot(),
    networkMode: 'always',
    retry: false,
  });
  const name = coordinator.title ?? UNTITLED;
  const words = never ? '现在就关掉' : '回到自动';
  return (
    <li>
      <div>
        <b>
          <Link to={paths.coordinator(coordinator.id)}>{name}</Link>
        </b>
        <p>{handWords(coordinator)}</p>
        {back.error ? (
          <p className="red" role="alert">
            {autopilotFailure(back.error)}
          </p>
        ) : null}
      </div>
      {never && coordinator.level === 'off' ? null : (
        <button
          type="button"
          className="nt-link"
          aria-label={`「${name}」${words}`}
          aria-disabled={back.isPending}
          onClick={() => back.isPending || back.mutate()}
        >
          {words}
        </button>
      )}
    </li>
  );
}
