import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { headedElsewhere } from '@/app/coordinator-switch.ts';
import { paths } from '@/app/paths.ts';
import type { CoordinatorArtifact, CoordinatorDetail } from '@/lib/api/types.ts';
import { artifactId, namedArtifact } from '@/lib/coordinator-artifacts.ts';
import { requestOpens, viewerRow } from '@/lib/coordinator-reviews.ts';
import { CoordinatorFileViewer } from './CoordinatorFileViewer.tsx';
import { closeViewer, leaveViewerWindow } from './window.ts';

/**
 * The viewer on a page of its own (`?artifact=A3-2`), where the Deck, the phone's list and a notification
 * (RequestPage) lead: with the files it opens with by itself (`viewerRow`), and the Coordinator behind it once it
 * closes. The address is always the version shown, and the file that came along with it when one is open
 * (`&file=plan%2Findex.md`): one it does not have is as none. In the window 「在新窗口打开」 opened (window.ts) closing
 * it closes the window, and nothing is said of the Questions that wait: they are answered in the window it came from.
 * `fresh`: read since the page opened, so that a file it lacks is not there.
 */
export function ArtifactPage({
  version,
  member,
  detail,
  fresh,
}: {
  version: string;
  member: string | null;
  detail: CoordinatorDetail;
  fresh: boolean;
}) {
  const { id } = detail.summary;
  const file = namedArtifact(version, detail.artifacts);
  if (file) return <Shown key={id} file={file} member={member ?? undefined} detail={detail} fresh={fresh} />;
  return <NoFile id={id} words={fresh ? '找不到这个版本。' : READING} />;
}

const READING = '正在读这个文件。';

function NoFile({ id, words }: { id: string; words: string }) {
  return (
    <main className="p-6">
      {words}
      <Link className="underline" to={paths.coordinator(id)} replace>
        回到 Coordinator
      </Link>
    </main>
  );
}

/** The address a notification gives (`?request=12`, the seq of a request to review): goes on to one of its files. */
export function RequestPage({ entry, detail, fresh }: { entry: number; detail: CoordinatorDetail; fresh: boolean }) {
  const { id } = detail.summary;
  const { state } = useLocation();
  const artifact = requestOpens(entry, detail.reviews, detail.artifacts);
  if ((artifact === null && !fresh) || headedElsewhere(id)) return <NoFile id={id} words={READING} />;
  const to = artifact === null ? paths.coordinator(id) : paths.coordinatorArtifact(id, artifact);
  return <Navigate to={to} replace state={state} />;
}

function Shown({
  file,
  member,
  detail,
  fresh,
}: {
  file: CoordinatorArtifact;
  member: string | undefined;
  detail: CoordinatorDetail;
  fresh: boolean;
}) {
  const navigate = useNavigate();
  // The phone's round goes on after the file (use-mobile-work.ts).
  const { state, search } = useLocation();
  const { summary, artifacts, reviews, tasks } = detail;
  const { id } = summary;
  const ended = summary.state === 'ended';
  const open = (opened: number) => ({ ...viewerRow(file, { reviews, list: artifacts }), fresh, opened });
  const [held, setHeld] = useState(() => open(0));
  // The address was changed to a file of none of the tabs, or they were chosen from what was read before.
  const other = !held.files.some(({ n }) => n === file.n);
  if ((fresh && !held.fresh) || other) setHeld(open(held.opened + (other ? 1 : 0)));
  const { files: row, together, name, question } = held;
  const files = row.map((each) =>
    each.n === file.n ? file : (namedArtifact(`A${each.n}`, artifacts) ?? each),
  );
  const to = (where: string) => {
    if (!headedElsewhere(id)) void navigate(where, { replace: true, state });
  };
  // Come back to from the switcher, the Worker that was open beside the Thread is there again once the file closes.
  const beside = [...new URLSearchParams(search)].filter(([name]) => name === 'worker' || name === 'workerSession');
  const stay = (where: string) => {
    const rest = new URLSearchParams(beside).toString();
    to(rest ? `${where}${where.includes('?') ? '&' : '?'}${rest}` : where);
  };
  const show = (artifact: string) => stay(paths.coordinatorArtifact(id, artifact));
  const leave = (where: string) => {
    leaveViewerWindow();
    to(where);
  };
  const close = () => closeViewer(() => stay(paths.coordinator(id)));
  const title = `${artifactId(file)} ${file.title}`;
  useEffect(() => {
    const original = document.title;
    document.title = title;
    return () => {
      document.title = original;
    };
  }, [title]);
  return (
    <CoordinatorFileViewer
      // Opened anew: at its usual size, with nothing of the last one's.
      key={held.opened}
      coordinator={detail}
      files={files}
      list={artifacts}
      ended={ended}
      index={Math.max(
        files.findIndex(({ n }) => n === file.n),
        0,
      )}
      onIndex={(index, artifact) => show(artifact ?? artifactId(files[index]!))}
      onVersion={show}
      onArtifact={show}
      member={member}
      onMember={(path) => {
        if (path !== member) stay(paths.coordinatorArtifact(id, artifactId(file), path));
      }}
      onClose={close}
      onWorker={(worker) => leave(`${paths.coordinator(id)}?${new URLSearchParams({ worker })}`)}
      onTurn={(entry, worker) => leave(paths.coordinatorTurn(id, worker, entry))}
      review={{
        reviews,
        tasks,
        together: together && !ended,
        name,
        question,
      }}
    />
  );
}
