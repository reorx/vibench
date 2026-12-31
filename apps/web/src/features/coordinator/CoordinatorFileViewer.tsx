import { onScreen } from './coordinator-id.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { paths } from '@/app/paths.ts';
import { useAcceptancePage } from '@/app/coordinator-queries.ts';
import { useMediaQuery, WIDE_SCREEN } from '@/components/use-media-query.ts';
import { broughtAt, type MarkdownFrame, SourceDialog, type Trail } from '@/features/files/FileViewer.tsx';
import { Desk } from '@/features/files/DeskView.tsx';
import { isMarkablePage, isPicture, isRunPage } from '@/features/files/markable.ts';
import { coordinatorSource } from '@/features/files/source.ts';
import { useNow } from '@/features/workbench/use-now.ts';
import { sidesOf } from '@/lib/acceptance-page.ts';
import type { CoordinatorDetail } from '@/lib/api/types.ts';
import { commentCount } from '@/lib/coordinator-annotations.ts';
import { artifactId, artifactKind, KIND_WORDS, listedKind, versionsOf } from '@/lib/coordinator-artifacts.ts';
import type { NumberedMark } from '@/lib/coordinator-marks.ts';
import { heldTask } from '@/lib/coordinator-reviews.ts';
import { AcceptancePage } from './AcceptancePage.tsx';
import { AnnotatedText } from './AnnotatedText.tsx';
import { CommentPanel, CommentSheet } from './AnnotationPanel.tsx';
import { PicturesOf } from './CommentPictures.tsx';
import type { FileView } from './CoordinatorWorkPage.tsx';
import { DeskBar, DeskButton } from './DeskBar.tsx';
import { MarkBar, MarkBox, MarkButton, MarkHint } from './Marking.tsx';
import { MarkingFiles } from './MarkLayer.tsx';
import { LeaveBox, ReviewBar, ReviewSend } from './ReviewSend.tsx';
import { KindBar, ReviewActs, ReviewAsk, ReviewTabs, ReviewTell } from './ReviewViewer.tsx';
import { PageErrorsNote } from './PageErrorsNote.tsx';
import { useStable, useStableOptional } from './stable.ts';
import { type SaveBox, UnsavedWords } from './unsaved-words.ts';
import { type AnnotatedPassages, useAnnotating } from './use-annotating.ts';
import { useArtifactOpened } from './use-artifact-opened.ts';
import { useDesk } from './use-desk.ts';
import { useMarking } from './use-marking.ts';
import { useReviewing } from './use-reviewing.ts';
import { ViewerHead } from './ViewerHead.tsx';
import { isViewerWindow } from './window.ts';

/** How many of the files looked at stay as they were left, with the one shown. A phone has less memory for them. */
const KEPT = { wide: 6, phone: 3 };

/**
 * The viewer of a Coordinator's stored files (kb/docs/coordinator/ui/02-work.md「看文件：查看器」): the one
 * an issue's files open in, over the group it was opened on. An Artifact is the snapshot taken when
 * it was submitted, so its device is never asked: the file changed, deleted, its Worker archived or
 * the device offline, it opens the same. A file the user attached has the plain head (name, size, type).
 * An Artifact has three rows, whose heights hold for every file (kb/plans/2026-12-23-review-together/index.md): what
 * the files are for, the one shown and sending (ViewerHead.tsx, ReviewSend.tsx); a tab each, when there is more than
 * one; what kind it is, what to check and what can be done with it (ReviewViewer.tsx). On a phone all that is pressed is at the
 * bottom, and a web page can have the whole screen, laid out as on a desktop (use-desk.ts). What the user says of it
 * stands beside it (意见, AnnotationPanel.tsx), and what of it they mark lies over it
 * (Marking.tsx). The files looked at stay as they were left until it closes (features/files/KeptFiles.tsx). An acceptance page and a plan page are drawn as such (AcceptancePage.tsx). It lies over the work page, or
 * over none as on a page by itself (ArtifactPage.tsx), beside the sidebar (viewer-place.tsx). Reads
 * through the runtime's `api`, so the page that holds the data gives it to the work page (pages/CoordinatorPage.tsx).
 */
export function CoordinatorFileViewer({
  coordinator,
  files,
  list,
  index,
  focus,
  ended,
  member: first,
  onMember,
  review: context,
  place = 'page',
  ...ways
}: FileView & {
  coordinator: Pick<CoordinatorDetail, 'summary' | 'workers'>;
  /** Nothing more can be said to it: its files are read only. */
  ended: boolean;
}) {
  const coordinatorId = coordinator.summary.id;
  const now = new Date(useNow());
  // Run once 「电脑宽度」 was left, they go on from the address it came back to.
  const onIndex = useStable(ways.onIndex);
  const onVersion = useStable(ways.onVersion);
  const onArtifact = useStableOptional(ways.onArtifact);
  const onClose = useStable(ways.onClose);
  const onWorker = useStable(ways.onWorker);
  const onThread = useStableOptional(ways.onThread);
  const onTurn = useStable(ways.onTurn);
  const file = files[index]!;
  const shown = 'n' in file ? file : null;
  /** An acceptance page is drawn from what the Server read of it, not from the file (AcceptancePage.tsx). */
  const isPage = !!shown?.page;
  const [boxes] = useState(() => new Set<SaveBox>());
  /** What is written in a box still open is kept as if it were saved; false when it cannot be. */
  const keep = (leaving = false) => [...boxes].every((save) => save(leaving));
  // Gone back from, or the page itself left, there is nobody to say no to: then also what cannot be sent as it is. Before
  // the boxes are gone, whose own effects end after this one's.
  useLayoutEffect(() => {
    const leave = () => {
      for (const save of boxes) save(true);
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [boxes]);
  const [trail, setTrail] = useState<Trail>({ index, paths: first ? [first] : [] });
  /** One that came along with it is open over it. */
  const member = shown ? broughtAt(shown.files, trail, index) : undefined;
  const takesDesk = !!shown && !shown.clearedAt && isRunPage(member ?? shown);
  const desk = useDesk(takesDesk);
  // A phone turned on its side is wider than one, and stays as it was.
  const wide = useMediaQuery(WIDE_SCREEN) && !desk.on;
  const version = shown && artifactId(shown);
  useArtifactOpened(coordinatorId, shown);
  const tellMember = useStable(() => onMember?.(member?.path));
  useEffect(() => tellMember(), [tellMember, version, member?.path]);
  const page = useAcceptancePage(coordinatorId, isPage ? artifactId(shown!) : undefined);
  const versions = shown ? versionsOf(shown, list) : [];
  const thread = (go: ((entry: number) => void) | undefined) =>
    go && ((entry: number) => void (keep() && desk.leave(() => go(entry))));
  const annotating = useAnnotating({
    id: coordinatorId,
    artifact: shown && !shown.clearedAt ? artifactId(shown) : undefined,
    file: member?.path,
    passages: member ? artifactKind(member.mime) === 'doc' : !!shown && !isPage && artifactKind(shown.mime) === 'doc',
    items: isPage ? (page.data?.page.items ?? []) : null,
    ended,
    focus,
    onThread: thread(onThread),
  });
  const area = useRef<HTMLDivElement>(null);
  const shrink = useRef<(() => boolean) | null>(null);
  const marking = useMarking({
    annotating,
    wide,
    area,
    keep,
    onFile: (path) => toBrought({ index, paths: path === undefined ? [] : [...brought, path] }),
    onEscape: () => {
      if (desk.on) desk.leave();
      else if (!shrink.current?.()) leave();
    },
    onPanned: (left, top) => desk.now.scroller.current?.scrollBy({ left, top, behavior: 'instant' }),
  });
  const aiming = marking?.aiming ?? false;
  const { on: isDesk, zoom } = desk;
  // A place is marked at its own size.
  useLayoutEffect(() => {
    if (isDesk && aiming) zoom(true);
  }, [isDesk, aiming, zoom]);
  /** Goes on once the pictures of the places marked are taken: showing something else would end that, and 「电脑宽度」. */
  const settled = (run: () => void) => {
    const go = () => desk.leave(run);
    if (marking) marking.settled(go);
    else go();
  };
  const close = () => settled(onClose);
  /**
   * The phone's sheet of comments: opened to read them, or to write. It lies over the file, so it is there by itself only
   * for the comments of a message, which the viewer was opened for.
   */
  const [listing, setListing] = useState<'read' | 'write' | null>(focus?.entry === undefined ? null : 'read');
  const reviewing = useReviewing({
    id: coordinatorId,
    shown,
    files,
    index,
    list,
    now,
    context,
    ended,
    keep: () => keep(),
    settled,
    onShow: (at, artifact) => {
      setListing(null);
      onIndex(at, artifact);
    },
    onClose: close,
  });
  /** What × does, and Escape. */
  const leave = reviewing ? reviewing.leave : close;
  const [text, setText] = useState<AnnotatedPassages | null>(null);
  /** The comment gone to from the list, while the file it is on is not drawn yet. */
  const wanted = useRef<{ id: string; file: string | undefined } | null>(null);
  const toBrought = (next: Trail) => {
    if (keep()) settled(() => setTrail(next));
  };
  const brought = trail.index === index ? trail.paths : [];
  const goTo = (id: string, file: string | undefined) => {
    if (file === member?.path) return text?.jump(id);
    wanted.current = { id, file };
    toBrought({ index, paths: file ? [...brought, file] : [] });
  };
  const onText = useStable((next: AnnotatedPassages | null) => {
    setText(next);
    const to = wanted.current;
    if (!next || !to || next.file !== to.file) return;
    wanted.current = null;
    if (!next.unplaced.has(to.id)) next.jump(to.id);
  });
  const escape = useRef<(() => boolean) | null>(null);
  const onEscape = useStable(() => {
    if (marking?.escape() || escape.current?.()) return true;
    if (desk.on) desk.leave();
    return desk.on;
  });

  const write = () => {
    if (wide && annotating?.panel) return annotating.setPanel(false);
    // iOS opens the keyboard only for a field focused within the tap itself, so the field is there before it ends.
    flushSync(() => (wide ? annotating?.setPanel(true) : setListing('write')));
    onScreen('textarea[data-overall]')?.focus();
  };
  const read = () => (wide ? annotating?.setPanel(!annotating.panel) : setListing('read'));
  const toVersion = (id: string) => {
    if (!keep()) return;
    settled(() => onVersion(id));
  };
  const toArtifact = onArtifact && ((id: string) => void (keep() && settled(() => onArtifact(id))));
  const toWorker = (name: string) => void (keep() && desk.leave(() => onWorker(name)));
  const toTurn = (entry: number, worker: string) => void (keep() && desk.leave(() => onTurn(entry, worker)));
  /** It is a file that takes marks, whether it is read yet or not. */
  const marksExpected =
    isPage && !member
      ? !!page.data?.page.items.some((item) => sidesOf(item).some(({ shown }) => 'image' in shown))
      : !!shown && (isPicture((member ?? shown).mime) || isMarkablePage(member ?? shown));
  const acts = shown && annotating && reviewing && !ended && (
    <ReviewActs
      artifact={shown}
      annotating={annotating}
      reviewing={reviewing}
      held={heldTask(shown, context.tasks)}
      wide={wide}
      writing={wide ? annotating.panel : listing !== null}
      onWrite={write}
    />
  );
  const ask = shown && reviewing && (
    <ReviewAsk
      artifact={shown}
      reviewing={reviewing}
      annotating={annotating}
      list={list}
      wide={wide}
      onVersion={toVersion}
      onArtifact={toArtifact}
      onComments={read}
    >
      {wide && acts ? (
        <div className="rv-acts">
          {marking ? <MarkButton marking={marking} expected={marksExpected} disabled={reviewing.sending} /> : null}
          {acts}
        </div>
      ) : null}
    </ReviewAsk>
  );
  // With each file it comes in anew.
  const lead = !wide && ask && (
    <div key={shown?.n} className="rv-lead">
      {ask}
    </div>
  );
  const annotated: MarkdownFrame | undefined =
    annotating?.passages === true
      ? (words, area) => (
          <AnnotatedText
            key={`${annotating.artifact} ${annotating.file ?? ''}`}
            annotating={annotating}
            area={area}
            escape={escape}
            lead={isPage ? null : lead}
            onText={onText}
          >
            {words}
          </AnnotatedText>
        )
      : undefined;
  const drawn = shown && isPage && (
    <AcceptancePage
      key={artifactId(shown)}
      coordinatorId={coordinatorId}
      artifact={shown}
      read={page}
      annotating={annotating}
      wide={wide}
      now={now}
      lead={lead}
      escape={escape}
      onText={onText}
      onChecked={({ worker, entry }) => (entry === null ? toWorker(worker) : toTurn(entry, worker))}
    />
  );
  const comments = annotating &&
    reviewing && {
      annotating,
      // In the whole of the page the place is in sight, wherever it is.
      marking: marking && {
        ...marking,
        show: (mark: NumberedMark) => {
          desk.whole();
          marking.show(mark);
        },
      },
      now,
      text,
      goTo,
      // With several files what is written here goes with the others: putting it away is all there is to do.
      onDone: () => {
        if (reviewing.pile.solo) return reviewing.send();
        if (wide) annotating.setPanel(false);
        else setListing(null);
      },
      approvedBy: shown?.kind !== 'result' && reviewing.review?.state === 'lgtm' ? reviewing.review.entry : null,
    };
  /** Something can be sent: not once the Coordinator ended. */
  const sends =
    (!ended || !!reviewing?.actions.read) && (!!annotating || !!reviewing?.tabs || !!reviewing?.actions.read);
  const viewer = (
    <UnsavedWords.Provider value={boxes}>
      <SourceDialog
        sources={files.map((each) => coordinatorSource(coordinatorId, each))}
        index={index}
        onIndex={reviewing ? reviewing.go : onIndex}
        onClose={leave}
        markdown={annotated}
        body={drawn ? { name: KIND_WORDS[listedKind(shown)], drawn } : undefined}
        trail={[
          trail,
          (next) => {
            wanted.current = null;
            toBrought(next);
          },
        ]}
        onEscape={onEscape}
        bare={desk.on}
        place={place}
        artifact={version ?? undefined}
        shrink={shrink}
        most={wide ? KEPT.wide : KEPT.phone}
        head={(parts) =>
          shown && reviewing ? (
            <ViewerHead
              coordinator={coordinator}
              shown={shown}
              parts={parts}
              title={reviewing.title}
              versions={versions}
              review={reviewing.review}
              wide={wide}
              now={now}
              address={
                isViewerWindow() || shown.clearedAt
                  ? undefined
                  : paths.coordinatorArtifact(coordinatorId, artifactId(shown), member?.path)
              }
              said={reviewing.said}
              desk={takesDesk ? <DeskButton desk={desk} disabled={aiming} /> : null}
              onPopOut={() => keep()}
              onPoppedOut={close}
              onVersion={toVersion}
              onBrought={(path) => toBrought({ index, paths: path === null ? [] : [...brought, path] })}
              onWorker={toWorker}
              onClose={reviewing.leave}
            >
              {sends ? (
                <ReviewSend coordinatorId={coordinatorId} reviewing={reviewing} onVersion={toVersion} />
              ) : null}
            </ViewerHead>
          ) : undefined
        }
        bar={
          shown && reviewing ? (
            <>
              <ReviewTabs reviewing={reviewing} wide={wide} />
              <ReviewTell reviewing={reviewing} />
              {wide ? ask : <KindBar artifact={shown} reviewing={reviewing} annotating={annotating} list={list} />}
            </>
          ) : undefined
        }
        frame={(body) => (
          <>
            <div className="rv-body">
              <div
                ref={area}
                className={`file${reviewing?.way ? ` enter-${reviewing.way}` : ''}${aiming && wide ? ' aiming' : ''}`}
              >
                {text || drawn ? null : lead}
                <Desk.Provider value={shown ? desk.now : undefined}>
                  <MarkingFiles marking={marking}>{body}</MarkingFiles>
                </Desk.Provider>
                {/* Not while marking: what it covers may be what the user wants to mark. */}
                {marking && !aiming ? (
                  <PageErrorsNote errors={marking.errors.shown} onClose={marking.errors.putAway} />
                ) : null}
                {marking && wide ? <MarkHint marking={marking} /> : null}
                {marking && annotating ? <MarkBox marking={marking} annotating={annotating} now={now} wide={wide} /> : null}
              </div>
              {comments && wide && annotating.panel ? <CommentPanel {...comments} /> : null}
            </div>
            {comments && !wide ? (
              <CommentSheet
                {...comments}
                open={listing !== null}
                typing={listing === 'write'}
                onClose={() => setListing(null)}
              />
            ) : null}
            {marking && aiming && !wide ? (
              <MarkBar marking={marking} />
            ) : desk.on ? (
              <DeskBar
                desk={desk}
                comments={
                  acts
                    ? {
                        count: commentCount(reviewing.draft),
                        open: listing !== null,
                        disabled: reviewing.sending,
                        write,
                      }
                    : undefined
                }
              />
            ) : reviewing && !wide && sends ? (
              <ReviewBar coordinatorId={coordinatorId} reviewing={reviewing} onVersion={toVersion}>
                {acts}
              </ReviewBar>
            ) : null}
            {reviewing ? (
              <LeaveBox reviewing={reviewing} wide={wide} kept={annotating?.kept ?? true} onLeave={close} />
            ) : null}
          </>
        )}
      />
    </UnsavedWords.Provider>
  );
  return <PicturesOf.Provider value={coordinatorId}>{viewer}</PicturesOf.Provider>;
}
