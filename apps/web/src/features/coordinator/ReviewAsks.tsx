import { useContext, useEffect, useState } from 'react';
import type { CoordinatorArtifact, CoordinatorReview } from '@/lib/api/types.ts';
import { artifactId, versionsOf } from '@/lib/coordinator-artifacts.ts';
import { type ReviewFile, waitingFiles } from '@/lib/coordinator-reviews.ts';
import { askWords } from '@/lib/review-words.ts';
import { shortSpan } from '@/lib/coordinator-work.ts';
import { formatSpan } from '@/lib/format.ts';
import { bunchOf, waitWords } from '@/lib/report-kinds.ts';
import { KindIcon, unsentFocus, useUnsent } from './Artifacts.tsx';
import type { CoordinatorActions } from './CoordinatorWorkPage.tsx';
import { HoverTip } from './HoverTip.tsx';
import { Artifacts } from './parts.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import type { MobileWork } from './use-mobile-work.ts';
import './review.css';

// 「需要你审阅」 above the input (kb/docs/coordinator/ui/02-work.md「需要你审阅」): the files that wait for the user, the
// longest first. Pressing one opens it with those the user was asked for together with it; 搁置 puts it off right there. The desktop has a line
// each over the Questions' own, the phone the first as a card with the rest behind one line.

/** How many the desktop lists before 「还有 N 个」. */
const LISTED = 3;

type Shelve = CoordinatorActions['onShelve'];

/** The files that wait, without those just shelved: until that is read again they still wait. */
function useWaiting(shelve: Shelve) {
  const { list, reviews } = useContext(Artifacts);
  /** By file, where each stood as it was shelved. */
  const [gone, setGone] = useState<ReadonlyMap<number, { was: CoordinatorReview; sent: boolean }>>(new Map());
  const held = ({ artifact: { n }, review }: ReviewFile) => (gone.get(n)?.was === review ? gone.get(n)! : null);
  const files = waitingFiles(reviews, list).filter((file) => !held(file)?.sent);
  const put = (n: number, value?: { was: CoordinatorReview; sent: boolean }) =>
    setGone((before) => {
      const next = new Map(before);
      if (value) next.set(n, value);
      else next.delete(n);
      return next;
    });
  return {
    files,
    going: (file: ReviewFile) => held(file) !== null,
    shelve:
      shelve &&
      ((file: ReviewFile) => {
        const { artifact, review: was } = file;
        put(artifact.n, { was, sent: false });
        void shelve(artifactId(artifact)).then((went) =>
          went ? put(artifact.n, { was, sent: true }) : put(artifact.n),
        );
      }),
  };
}

/** Opens a file, with what is written on it and not sent beside it. */
function useOpenFile() {
  const { open, unsent } = useContext(Artifacts);
  return open && ((artifact: CoordinatorArtifact) => open(artifact, undefined, unsentFocus(unsent, artifact)));
}

function Unsent({ artifact }: { artifact: CoordinatorArtifact }) {
  const { list } = useContext(Artifacts);
  const words = useUnsent(versionsOf(artifact, list));
  return words ? <span className="un">{words}</span> : null;
}

export function ReviewAsks({ now, onShelve }: { now: Date; onShelve?: Shelve }) {
  const { files, going, shelve } = useWaiting(onShelve);
  const open = useOpenFile();
  const [all, setAll] = useState(false);
  if (files.length === 0) return null;
  const shown = all ? files : files.slice(0, LISTED);
  const more = files.length - shown.length;
  return (
    <div className="asks" role="group" aria-label="需要你审阅">
      <p className="rv-h">需要你审阅</p>
      {shown.map((file) => {
        const { artifact, review } = file;
        const id = artifactId(artifact);
        return (
          <div key={artifact.n} className="rv-row">
            <HoverTip tip={askWords(artifact)}>
              <button type="button" className="ask" disabled={!open} onClick={() => open?.(artifact)}>
                <KindIcon of={artifact} waits />
                <span className="ask-t">
                  <span className="id">{id}</span>
                  {artifact.title}
                  <span className="w">{artifact.worker}</span>
                  <Unsent artifact={artifact} />
                </span>
                <span className="ask-tm">{shortSpan(review.request!.at, now)}</span>
              </button>
            </HoverTip>
            {shelve ? (
              <HoverTip tip="先不看，不算同意。等它的事先不做，别的照常">
                <button
                  type="button"
                  className="rv-off"
                  aria-label={`搁置 ${id}`}
                  disabled={going(file)}
                  onClick={() => shelve(file)}
                >
                  搁置
                </button>
              </HoverTip>
            ) : null}
          </div>
        );
      })}
      {more > 0 ? (
        <button type="button" className="ask-more" onClick={() => setAll(true)}>
          还有 {more} 个
        </button>
      ) : null}
    </div>
  );
}

export function MobileReviews({ mobile, now, onShelve }: { mobile: MobileWork; now: Date; onShelve?: Shelve }) {
  const { files, going, shelve } = useWaiting(onShelve);
  const open = useOpenFile();
  const listing = mobile.layer === 'reviews';
  const none = files.length === 0;
  useEffect(() => {
    if (listing && none) mobile.close();
  }, [listing, none]);
  const [first] = files;
  const off = (file: ReviewFile) =>
    shelve ? (
      <button
        type="button"
        className="rv-off"
        aria-label={`搁置 ${artifactId(file.artifact)}`}
        disabled={going(file)}
        onClick={() => shelve(file)}
      >
        搁置
      </button>
    ) : null;
  const name = ({ artifact }: ReviewFile) => (
    <strong>
      <span className="id">{artifactId(artifact)}</span> {artifact.title}
    </strong>
  );
  return (
    <>
      {first ? (
        <div className="mob-need rv" role="group" aria-label="需要你审阅">
          <button type="button" className="mob-copy" onClick={() => open?.(first.artifact)}>
            {name(first)}
            <small>
              {first.artifact.kind ? waitWords(bunchOf([first.artifact])) : first.artifact.worker} · 已等 {formatSpan(+now - Date.parse(first.review.request!.at))}
              <Unsent artifact={first.artifact} />
            </small>
          </button>
          {off(first)}
          <button
            type="button"
            aria-label={`审阅 ${artifactId(first.artifact)}`}
            onClick={() => open?.(first.artifact)}
          >
            <b>审阅</b>
          </button>
        </div>
      ) : null}
      {files.length > 1 ? (
        <button type="button" className="mob-link" onClick={() => mobile.open('reviews')}>
          还有 {files.length - 1} 个文件要你审阅
        </button>
      ) : null}
      <PhoneSheet title={`需要你审阅 ${files.length} 个文件`} open={listing && !none} onClose={mobile.close}>
        {files.map((file) => (
          <div key={file.artifact.n} className="rv-mrow">
            <button type="button" className="copy" onClick={() => open?.(file.artifact)}>
              {name(file)}
              <small>
                {file.artifact.worker}
                {file.artifact.forUser ? ` · ${file.artifact.forUser}` : ''}
              </small>
            </button>
            {off(file)}
          </div>
        ))}
      </PhoneSheet>
    </>
  );
}
