import { Check, ChevronRight, X } from 'lucide-react';
import { AlertDialog } from 'radix-ui';
import { type ReactNode, useState } from 'react';
import { useAcceptancePage } from '@/app/coordinator-queries.ts';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx';
import { itemName } from '@/lib/acceptance-page.ts';
import type { CoordinatorArtifact } from '@/lib/api/types.ts';
import {
  type AnnotationDraft,
  bodyOf,
  byFile,
  type CommentBody,
  draftHold,
  inTextOrder,
  picturesWith,
  saysNothing,
} from '@/lib/coordinator-annotations.ts';
import { artifactId } from '@/lib/coordinator-artifacts.ts';
import { markPlace } from '@/lib/coordinator-marks.ts';
import { fileCount, leaveWords, sendTip, sendWords } from '@/lib/coordinator-reviews.ts';
import { PictureLine } from './CommentPictures.tsx';
import { HoverTip } from './HoverTip.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { Did, FileIcon } from './ReviewViewer.tsx';
import type { Reviewing } from './use-reviewing.ts';
import './annotations.css';
import './review.css';

// Sending what was done with the files opened together (kb/docs/coordinator/ui/02-work.md「审阅一个文件」): one press, one
// message. Review lists what goes and what does not; with one file there is no Review, only Send. At the end of the head
// on the desktop, at the bottom of a phone. Closed with something not sent, the viewer asks.

/** Grey with nothing to send, outlined in black with something, black with all of it. `last`: it stands in a box. */
function SendButton({
  reviewing: { pile, actions, step, sending, send, read },
  last = false,
  className = '',
  onSend,
}: {
  reviewing: Reviewing;
  last?: boolean;
  className?: string;
  onSend?: () => void;
}) {
  // The Review list and the leave dialog always send exactly what they list.
  const mark = !last && step.button === 'read';
  const off = sending || (last ? !pile.going.length || !!pile.hold : !step.act);
  const look = off ? '' : last || mark || pile.done ? ' solid' : ' some';
  const tip = sending ? '' : last ? sendTip(pile, actions.lgtm) : step.tip;
  return (
    <HoverTip tip={tip} align="end">
      {/* A button that cannot be pressed is told nothing of the mouse. */}
      <span className="rv-tipped">
        <button
          type="button"
          className={`rv-b send${look}${className}`}
          disabled={off}
          onClick={() => {
            onSend?.();
            if (mark) read();
            else send();
          }}
        >
          {mark && <Check aria-hidden />}
          {sending ? '正在发送' : last ? sendWords(pile) : step.words}
        </button>
      </span>
    </HoverTip>
  );
}

/** What stands at the end of the head on the desktop. */
export function ReviewSend({
  coordinatorId,
  reviewing,
  onVersion,
}: {
  coordinatorId: string;
  reviewing: Reviewing;
  onVersion: (id: string) => void;
}) {
  const { pile } = reviewing;
  const [open, setOpen] = useState(false);
  const off = pile.going.length === 0;
  return (
    <>
      {pile.solo ? null : (
        <Popover open={open && !off} onOpenChange={setOpen}>
          <HoverTip tip={open ? '' : off ? '先处理一份' : '看看每一份要发什么'} align="end">
            <span className="rv-tipped">
              <PopoverTrigger className="rv-b review" disabled={off}>
                Review
              </PopoverTrigger>
            </span>
          </HoverTip>
          <PopoverContent
            align="end"
            sideOffset={8}
            collisionPadding={16}
            aria-label={TITLE}
            className="an rv-pop rv-rev"
          >
            <p className="title">{TITLE}</p>
            <ReviewList
              coordinatorId={coordinatorId}
              reviewing={reviewing}
              onVersion={onVersion}
              onPicked={() => setOpen(false)}
            />
            <div className="foot">
              <SendButton reviewing={reviewing} last onSend={() => setOpen(false)} />
            </div>
          </PopoverContent>
        </Popover>
      )}
      <SendButton reviewing={reviewing} />
    </>
  );
}

const TITLE = '要发给 Coordinator 的';

/** The bottom of a phone, in two parts: what is done with this file (`children`), and what is to be sent. */
export function ReviewBar({
  coordinatorId,
  reviewing,
  onVersion,
  children,
}: {
  coordinatorId: string;
  reviewing: Reviewing;
  onVersion: (id: string) => void;
  children: ReactNode;
}) {
  const { pile } = reviewing;
  const [open, setOpen] = useState(false);
  const count = fileCount([...pile.going, ...pile.later]);
  return (
    <footer className="rv-bar">
      {children || <span className="rv-dec none" />}
      {pile.solo || reviewing.result ? (
        <SendButton reviewing={reviewing} className=" end" />
      ) : (
        <button
          type="button"
          className={`rv-b end review${pile.done ? ' solid' : ''}`}
          aria-label={count > 0 ? `Review，${count} 份处理了没发` : 'Review，还没有处理过的'}
          disabled={count === 0}
          onClick={() => setOpen(true)}
        >
          Review{count > 0 ? <span className="count">{count}</span> : null}
        </button>
      )}
      <PhoneSheet
        title={TITLE}
        open={open && count > 0}
        onClose={() => setOpen(false)}
        foot={<SendButton reviewing={reviewing} last onSend={() => setOpen(false)} />}
      >
        <ReviewList
          coordinatorId={coordinatorId}
          reviewing={reviewing}
          onVersion={onVersion}
          onPicked={() => setOpen(false)}
        />
      </PhoneSheet>
    </footer>
  );
}

/** What goes, then what does not: a row a file, which goes back to it. */
function ReviewList({
  coordinatorId,
  reviewing: { pile, tabs, go },
  onVersion,
  onPicked,
}: {
  coordinatorId: string;
  reviewing: Reviewing;
  onVersion: (id: string) => void;
  onPicked: () => void;
}) {
  const row = (artifact: CoordinatorArtifact, draft?: AnnotationDraft) => (
    <Row
      key={artifactId(artifact)}
      coordinatorId={coordinatorId}
      artifact={artifact}
      draft={draft}
      onPick={() => {
        onPicked();
        const at = tabs?.findIndex((tab) => tab.artifact.n === artifact.n) ?? -1;
        if (tabs?.[at]?.shown) onVersion(artifactId(artifact));
        else go(at, artifactId(artifact));
      }}
    />
  );
  return (
    <div className="rows">
      {pile.going.map(({ artifact, draft }) => row(artifact, draft))}
      {pile.later.length > 0 ? <p className="apart">这次放不下，发完再发</p> : null}
      {pile.later.map(({ artifact, draft }) => row(artifact, draft))}
      {pile.undone.length > 0 ? <p className="apart">还没处理，这次不发</p> : null}
      {pile.undone.map((artifact) => row(artifact))}
    </div>
  );
}

/** `draft`: what goes with it; without it nothing was done. */
function Row({
  coordinatorId,
  artifact,
  draft,
  onPick,
}: {
  coordinatorId: string;
  artifact: CoordinatorArtifact;
  draft?: AnnotationDraft;
  onPick: () => void;
}) {
  const hold = draft && draftHold(draft);
  return (
    <button type="button" className={`r${draft ? '' : ' none'}`} onClick={onPick}>
      <span className="top">
        <FileIcon of={artifact} waits={!draft} />
        <span className="num">{artifactId(artifact)}</span>
        <span className="tt">{artifact.title}</span>
        {draft ? <Did draft={draft} /> : null}
        <ChevronRight aria-hidden />
      </span>
      {hold ? <span className="an-hold">{hold}</span> : null}
      {draft ? <Said coordinatorId={coordinatorId} artifact={artifactId(artifact)} draft={draft} /> : null}
    </button>
  );
}

/**
 * The user's own words and pictures: what goes along with shelving it, or each comment under what it is on. The first of
 * a passage on each file that came along has that file's path over it.
 */
function Said({ coordinatorId, artifact, draft }: { coordinatorId: string; artifact: string; draft: AnnotationDraft }) {
  const { verdict, why, annotations, items, marks, words, wordPictures } = draft;
  const onItems = items.length > 0 || marks.some(({ spot }) => spot.picture);
  const page = useAcceptancePage(coordinatorId, onItems ? artifact : undefined);
  const itemOf = (item: string | undefined) => page.data?.page.items.find(({ id }) => id === item);
  const named = (item: string) => {
    const its = itemOf(item);
    return its ? itemName(its) : item;
  };
  const said: (CommentBody & { id: string; file?: string; quote: string | null })[] =
    verdict === 'shelved'
      ? [{ id: 'why', quote: null, text: why, pictures: [] }]
      : [
          ...items.map((said) => ({ id: said.id, quote: named(said.item), ...bodyOf(said) })),
          ...marks.map((said) => ({
            id: said.id,
            quote: markPlace(said.spot, itemOf(said.spot.picture?.item)),
            text: said.text,
            pictures: picturesWith(said),
          })),
          ...byFile(inTextOrder(annotations)).flatMap(({ file, annotations }) =>
            annotations.map((said, at) => ({
              id: said.id,
              file: at === 0 ? file : undefined,
              quote: said.quote,
              ...bodyOf(said),
            })),
          ),
          { id: 'words', quote: null, text: words, pictures: wordPictures },
        ];
  const shown = said.filter((each) => !saysNothing(each));
  if (shown.length === 0) return null;
  return (
    <span className="said-list">
      {shown.map(({ id, file, quote, text, pictures }) => (
        <span key={id} className="one">
          {file ? <span className="along">{file}</span> : null}
          {quote === null ? null : <span className="an-quote">{quote}</span>}
          <PictureLine pictures={pictures} />
          {text}
        </span>
      ))}
    </span>
  );
}

/** Asked as the viewer is closed with something done and not sent. `kept`: the browser holds it. */
export function LeaveBox({
  reviewing,
  wide,
  kept,
  onLeave,
}: {
  reviewing: Reviewing;
  wide: boolean;
  kept: boolean;
  onLeave: () => void;
}) {
  const { pile, leaving, stay } = reviewing;
  // Over the viewer alone, whose colours and corners it takes.
  const [mark, setMark] = useState<HTMLElement | null>(null);
  const files = [...pile.going, ...pile.later];
  return (
    <>
      <span ref={setMark} hidden />
      <AlertDialog.Root open={leaving && files.length > 0} onOpenChange={(open) => !open && stay()}>
        <AlertDialog.Portal container={mark?.closest<HTMLElement>('.rv-viewer')}>
          <AlertDialog.Overlay className="rv-veil" onClick={stay} />
          <AlertDialog.Content className="rv-leave">
            <div className="top">
              <AlertDialog.Title className="title">{files.length > 0 ? leaveWords(pile) : ''}</AlertDialog.Title>
              {wide ? null : (
                <button type="button" className="rv-x" aria-label="关闭" onClick={stay}>
                  <X aria-hidden />
                </button>
              )}
            </div>
            <ul className="kept">
              {files.map(({ artifact, draft }) => (
                <li key={artifactId(artifact)}>
                  <FileIcon of={artifact} />
                  <span className="num">{artifactId(artifact)}</span>
                  <span className="tt">{artifact.title}</span>
                  <Did draft={draft} />
                </li>
              ))}
            </ul>
            <AlertDialog.Description className="what">
              {kept
                ? '先不发也不会丢，下次打开还在，只是 Coordinator 还不知道。'
                : '浏览器没存下来，不发的话，关掉页面就没了。'}
            </AlertDialog.Description>
            <div className="buttons">
              <AlertDialog.Cancel className="rv-b">接着看</AlertDialog.Cancel>
              <button type="button" className="rv-b" onClick={onLeave}>
                先不发
              </button>
              <SendButton reviewing={reviewing} last onSend={stay} />
            </div>
          </AlertDialog.Content>
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </>
  );
}
