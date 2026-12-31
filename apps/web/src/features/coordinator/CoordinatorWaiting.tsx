import { ArrowUp, PanelsTopLeft, Plus, Search, X } from 'lucide-react';
import { createContext, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useProjects } from '@/app/queries.ts';
import { coordinatorDrafts } from '@/app/runtime.ts';
import { AttachmentPicker } from '@/features/attachments/AttachmentStrip.tsx';
import { useViewerPlace } from '@/features/files/viewer-place.tsx';
import { AutopilotStill } from '@/features/autopilot/Autopilot.tsx';
import { Wheel } from '@/features/autopilot/AutopilotIcon.tsx';
import type { CoordinatorSummary } from '@/lib/api/types.ts';
import { COMMANDS } from '@/lib/coordinator-mention.ts';
import { wordsIn } from '@/lib/coordinator-switch.ts';
import type { Rails } from '@/lib/work-rails.ts';
import { usePhone } from './CoordinatorFrame.tsx';
import { Ic } from './parts.tsx';
import { PhoneHome } from './PhoneHome.tsx';
import { useViewSettings } from './ViewSettings.tsx';
import { useWorkRails } from './use-work-rails.ts';
import { StillRail } from './WorkRails.tsx';
import './coordinator.css';
import './mobile.css';
import './recap.css';
import './overview-card.css';
import './thread-nav.css';
import './review.css';
import './waiting.css';

// The work page of a Coordinator that is not read yet (kb/docs/coordinator/ui/02-work.md「换到另一个 Coordinator」): its
// own frame, by the work page's own class names, so that nothing moves as the content comes; and what brings that up.

/** What a list says of a Coordinator before it is read. `projectName`: where the list has it. */
export type Listed = Partial<Pick<CoordinatorSummary, 'state' | 'projectId' | 'autopilot'>> &
  Pick<CoordinatorSummary, 'title'> & { projectName?: string };

/** Since when the user waits, and whether the grey stands at once: something was waited for before it. */
export const Wait = createContext<{ since: number; now: boolean } | null>(null);

const called = (title: string | null) => title ?? '新的 Coordinator';

/** Said once it takes long, not before: most pages are there within a moment. */
function Words({ children }: { children: string }) {
  const [mounted] = useState(() => performance.now());
  const since = useContext(Wait)?.since ?? mounted;
  const [late, setLate] = useState(() => wordsIn(since, performance.now()) === 0);
  useEffect(() => {
    setLate(wordsIn(since, performance.now()) === 0);
    const timer = setTimeout(() => setLate(true), wordsIn(since, performance.now()));
    return () => clearTimeout(timer);
  }, [since]);
  return (
    <span className="wt-words" role="status">
      {late && children}
    </span>
  );
}

/** Grey bars, each as wide as given; '' leaves a line out. */
function Bars({ widths }: { widths: readonly string[] }) {
  return widths.map((width, at) => <i key={at} className={width ? undefined : 'gap'} style={{ width }} />);
}

function Rows({ widths }: { widths: readonly string[] }) {
  return widths.map((width) => (
    <div key={width} className="wt-row">
      <b />
      <div>
        <Bars widths={[width, '46%']} />
      </div>
    </div>
  ));
}

const useNowMark = () => (useContext(Wait)?.now ? '' : undefined);

/** In place of the Thread while it is read. `title`: undefined while nothing says what it is called. */
export function ThreadWaiting({ title }: { title: string | null | undefined }) {
  return (
    <div className="wt-thread">
      <div className="wt" data-now={useNowMark()}>
        <div className="wt-said" />
        <Bars widths={['88%', '94%', '61%', '', '72%', '80%', '', '90%', '84%', '38%']} />
        <Words>{title === undefined ? '还在读这个 Coordinator 的内容…' : `还在读「${called(title)}」的内容…`}</Words>
      </div>
    </div>
  );
}

export function CoordinatorWaiting({
  id,
  listed,
  linked,
  onHome,
  error,
  onReadAgain,
}: {
  id: string;
  listed: Listed | undefined;
  /** The columns the address leads to: open as they will be. */
  linked: Partial<Rails>;
  /** On the phone. */
  onHome: () => void;
  /** Why it could not be read. */
  error: string | null;
  onReadAgain: () => void;
}) {
  const phone = usePhone();
  const projects = useProjects().data;
  const now = useNowMark();
  const { display } = useViewSettings();
  const { shown, page } = useWorkRails(linked);
  const title = listed?.title;
  const project = projects?.find((each) => each.id === listed?.projectId)?.name ?? listed?.projectName;
  const name = title === undefined ? 'Coordinator' : called(title);
  return (
    <div
      className={phone ? 'crd mobile' : 'crd'}
      {...(phone ? undefined : page)}
      data-slot="coordinator-waiting"
    >
      {phone ? null : !shown.components ? (
        <StillRail side="components" />
      ) : (
          <aside className="col left" aria-hidden="true">
            <header className="head" />
            <div className="scroll lbody">
              {error ? null : (
                <div className="wt" data-now={now}>
                  <Bars widths={['30%', '92%', '84%', '58%', '', '24%']} />
                  <Rows widths={['78%', '64%', '70%']} />
                </div>
              )}
            </div>
          </aside>
      )}
      <main className="col center" aria-label={name} aria-busy={error === null}>
        <header className="head">
          {phone && <PhoneHome onHome={onHome} />}
          <h1 className={`title-btn wt-title${title === null ? ' untitled' : ''}`}>
            {title === undefined ? (
              <span className="wt" data-now={now}>
                <i />
              </span>
            ) : (
              <span className="title-line">
                <span className="title-name">{name}</span>
                {project && (
                  <>
                    {' '}
                    <span className="title-project">{project}</span>
                  </>
                )}
              </span>
            )}
          </h1>
          <span className="grow" />
          {phone ? (
            <span className="mob-icon wt-still" aria-hidden="true">
              <PanelsTopLeft size={20} />
            </span>
          ) : (
            <div className="head-r wt-still" aria-hidden="true">
              <span className="ib">
                <Ic name={display.calls ? 'fold' : 'unfold'} />
              </span>
            </div>
          )}
        </header>
        <div className="th-view">
          {error === null ? (
            <ThreadWaiting title={title} />
          ) : (
            <div className="wt-error">
              <p className="h">{title === undefined ? '读不到这个 Coordinator' : `读不到「${name}」`}</p>
              <p className="red" role="alert">
                {error}
              </p>
              <button type="button" className="lnk" onClick={onReadAgain}>
                再读一次
              </button>
            </div>
          )}
        </div>
        <StillDock
          phone={phone}
          ended={listed?.state === 'ended'}
          draft={coordinatorDrafts.get(id).text}
          autopilot={listed?.autopilot === true}
        />
      </main>
      {phone ? null : !shown.workers ? (
        <StillRail side="workers" />
      ) : (
          <aside className="col right" aria-hidden="true">
            <header className="head">
              <span className="rh-t">Workers</span>
            </header>
            <div className="scroll wklist">
              {error ? null : (
                <div className="wt" data-now={now}>
                  <Bars widths={['18%']} />
                  <Rows widths={['62%', '74%', '52%']} />
                </div>
              )}
            </div>
          </aside>
      )}
    </div>
  );
}

/** The input where it will be, with what was written there before: to look at, not to write in yet. */
function StillDock({
  phone,
  ended,
  draft,
  autopilot,
}: {
  phone: boolean;
  ended: boolean;
  draft: string;
  autopilot: boolean;
}) {
  if (ended)
    return (
      <div className="dock">
        <div className="dock-in">
          <div className="endbar">已经 end，只能看</div>
        </div>
      </div>
    );
  const field = (placeholder: string) => (
    <textarea rows={1} value={draft} placeholder={placeholder} readOnly disabled tabIndex={-1} />
  );
  if (phone)
    return (
      <div className="dock wt-still" aria-hidden="true">
        <div className="dock-in">
          <div className="composer">
            <span className="mob-icon mob-attach">
              <Plus size={20} />
            </span>
            {draft === '' && (
              <span className="rc-ph">
                {autopilot ? <Wheel on /> : null}
                命令
              </span>
            )}
            {field('对 Coordinator 说…')}
            <button type="button" className="mob-send" disabled>
              <ArrowUp size={20} />
            </button>
          </div>
        </div>
      </div>
    );
  return (
    <div className="dock wt-still" aria-hidden="true">
      <div className="dock-in">
        <div className="composer">{field('给 Coordinator 发消息')}</div>
        <div className="under four">
          <AutopilotStill />
          {COMMANDS.map(({ key, icon, label }) => (
            <span key={key} className="rc-btn">
              <Ic name={icon} />
              {label}
            </span>
          ))}
          <span className="rc-btn cmd-btn">命令</span>
          <span className="find-btn">
            <Search size={14} />
            <span className="t">搜索消息</span>
          </span>
          <AttachmentPicker count={0} onAdd={() => undefined} />
        </div>
      </div>
    </div>
  );
}

/** A file of a Coordinator that is not read yet: the viewer's head, with what the row pressed on said, and grey. */
export function FileWaiting({
  version,
  title,
  onClose,
}: {
  /** `A3-2`; null: which file it is, only the Coordinator says. */
  version: string | null;
  title: string | undefined;
  onClose: () => void;
}) {
  const now = useNowMark();
  const { element, className } = useViewerPlace('page', version ?? undefined);
  if (element === null) return null;
  const drawn = (
    <main className={`${className} rv-viewer`} aria-label={title ?? version ?? '文件'} aria-busy="true">
      <header className="rv-head vw-head wt-file">
        <div className="f">
          <div className="f1">
            {version && <span className="ver num">{version}</span>}
            <h3>{title}</h3>
          </div>
        </div>
        <button type="button" className="rv-x x" aria-label="关闭" onClick={onClose}>
          <X aria-hidden />
        </button>
      </header>
      <div className="wt wt-doc" data-now={now}>
        <Bars widths={['92%', '64%', '', '44%', '78%']} />
        <div className="wt-pair">
          <div />
          <div />
        </div>
        <Bars widths={['58%', '82%', '36%']} />
        <Words>还在读这个文件…</Words>
      </div>
    </main>
  );
  return element ? createPortal(drawn, element) : drawn;
}

/** What comes up: the parts that fade as a page is left (waiting.css). */
const COMES = [
  '.center > :not(.head, .dock):not(:has(> .wt-thread))',
  '.dock-in > :not(.composer, .under)',
  '.left > .lbody',
  '.right > :not(.head)',
].map((part) => `.crd ${part}`);
const NAMED = ['.crd .center > .head > :is(.title-btn, .rstate)', '.crd .right > .head > .bc'];

function comeUp(parts: Iterable<Element>): void {
  if (!window.matchMedia('(prefers-reduced-motion: no-preference)').matches) return;
  for (const part of parts) part.animate([{ opacity: 0.32 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' });
}

/**
 * Brings the content up from where the page before faded to, or from the grey, as it is there (`here`). `held`: a page
 * before it was held, whose name fades into this one's. What was in the cache is simply there. Looked for in the visible page: as the first of them mounts, no ref around it is set yet.
 */
export function useContentComesUp(here: boolean, held: boolean): void {
  const from = useRef<'page' | 'grey' | null>(held ? 'page' : null);
  useLayoutEffect(() => {
    if (!here) {
      from.current = 'grey';
      return;
    }
    if (from.current)
      comeUp(
        document.querySelectorAll(
          [...COMES, ...(from.current === 'page' ? NAMED : [])]
            .map((part) => part + ':not([data-kept-hidden] *)')
            .join(),
        ),
      );
    from.current = null;
  }, [here]);
}

/** The Thread alone, where it comes after the rest of the page. */
export function useThreadComesUp(thread: RefObject<Element | null>, waiting: boolean): void {
  const waited = useRef(false);
  useLayoutEffect(() => {
    if (waited.current && !waiting && thread.current) comeUp([thread.current]);
    waited.current = waiting;
  }, [thread, waiting]);
}
