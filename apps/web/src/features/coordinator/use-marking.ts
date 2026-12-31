import type { Box, PagePlace, PageSays } from '@vibench/connection/page-marks';
import type { Stroke, Tool } from '@vibench/connection/strokes';
import { createContext, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { draftPictures } from '@/app/runtime.ts';
import { useToldKeys } from '@/app/shortcuts.tsx';
import { goOnBack, type Markable, type PagePort } from '@/features/files/markable.ts';
import { type DraftPicture, newPictureId } from '@/lib/comment-pictures.ts';
import type { CommentBody, DraftMark } from '@/lib/coordinator-annotations.ts';
import { type MarkedOn, marksOn, type NumberedMark, numbered, pagePlace, type Spot, spotOf } from '@/lib/coordinator-marks.ts';
import { localId } from '@/lib/local-id.ts';
import { NO_ERRORS, type PageErrors, putAway, withError } from '@/lib/page-errors.ts';
import { cutFrom, openPicture, type ReadyPicture } from './picture-canvas.ts';
import { useStable } from './stable.ts';
import type { Annotating } from './use-annotating.ts';
import { useStepBack } from './use-step-back.ts';

// Marking a place on the file shown (kb/docs/coordinator/ui/02-work.md「标注」): whether it takes marks, whether the user
// is marking, the one they write on, and the picture that is taken of it. A web page does its part by itself, in its frame
// (packages/connection src/page-marks.ts); on the pictures of our own page it is MarkLayer.tsx. The marks are kept with
// the other comments (lib/coordinator-annotations.ts), and all of this is drawn by Marking.tsx.

/** The place written on. */
export interface OpenMark {
  /** Tells one opening from the next. */
  key: string;
  /** The mark's; null: it is a new one. */
  id: string | null;
  sent: boolean;
  n: number;
  spot: Spot;
  anchor?: PagePlace['anchor'];
  strokes: readonly Stroke[];
  /** The place, or what is drawn on it, is not what its picture shows. */
  changed: boolean;
  /** Where it is, in the area of the file. */
  at: Box | null;
  /** Undefined while there is none yet; null: none could be taken. */
  shot: DraftPicture | null | undefined;
  partial: boolean;
}

/** A mark the list led to, for the pictures of our own page: brought in sight, and lit up for a moment. */
export interface LitMark {
  id: string;
  spot: Spot;
}

export interface Marking {
  /** What is shown takes marks: a web page, or a picture; null: it takes none, or nothing can be written any more. */
  what: 'page' | 'picture' | null;
  aiming: boolean;
  aim: (on: boolean) => void;
  /** All of the version, on every file. */
  marks: readonly NumberedMark[];
  open: OpenMark | null;
  /** What is drawn with on the open one. */
  tool: Tool | null;
  draw: (tool: Tool | null) => void;
  undo: () => void;
  save: (body: CommentBody) => void;
  /** Puts the box away, and what was not saved. */
  close: () => void;
  /** The picture of the open one was drawn on. */
  drawn: (picture: ReadyPicture) => Promise<void>;
  /** Those whose picture is being taken. */
  taking: ReadonlySet<string>;
  /** The mark is on something that is there to go to. */
  there: (mark: NumberedMark) => boolean;
  show: (mark: NumberedMark) => void;
  lit: LitMark | null;
  // The pictures of our own page.
  /** One that can be marked is shown, or, null, no more. */
  picture: (on: MarkedOn, image: HTMLImageElement | null) => void;
  /** A place of one was picked. at: where it is in the window. */
  pick: (on: MarkedOn, rect: Box, at: Box) => void;
  /** The open one was made larger, or drawn on. */
  reshape: (part: { rect: Box } | { strokes: readonly Stroke[] }) => void;
  press: (id: string, at: Box) => void;
  /** The open one is somewhere else in the window. */
  moved: (at: Box) => void;
  /** For the web pages shown (MarkLayer.tsx's MarkingFiles). */
  page: Pick<Markable, 'page' | 'heard'>;
  /** What went wrong in the scripts of the web page shown, less what was put away. */
  errors: { shown: readonly string[]; putAway: () => void };
  /** Whether Escape meant something here. */
  escape: () => boolean;
  /** Runs it once the pictures on their way are taken: showing another file ends that. */
  settled: (run: () => void) => void;
}

/** For the pictures drawn somewhere in the file (MarkLayer.tsx). */
export const MarkingNow = createContext<Marking | null>(null);

const LIT_MS = 1700;
/** A page that says nothing for this long is not one of ours any more: it went somewhere else. */
const SILENT_MS = 1500;
const SHOT_MS = 10_000;

const keyOf = ({ file, picture }: MarkedOn) => JSON.stringify([file, picture?.item, picture?.side]);

interface Held {
  /** Which file it is about: with another one nothing of it holds. */
  key: string;
  aiming: boolean;
  open: OpenMark | null;
  tool: Tool | null;
  away: ReadonlySet<string>;
  lit: LitMark | null;
}
const NOTHING: Omit<Held, 'key'> = { aiming: false, open: null, tool: null, away: new Set(), lit: null };

type Shot = { ready: ReadyPicture; partial: boolean };
const within = <T>(ms: number, promise: Promise<T>): Promise<T | null> =>
  Promise.race([promise, new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))]);

export function useMarking({
  annotating,
  wide,
  area,
  keep,
  onFile,
  onEscape,
  onPanned,
}: {
  annotating: Annotating | undefined;
  wide: boolean;
  /** What the file is shown in. */
  area: RefObject<HTMLElement | null>;
  /** Saves what is written in the boxes open, and says whether it could. */
  keep: (leaving?: boolean) => boolean;
  /** Shows another file of the version. */
  onFile: (file: string | undefined) => void;
  /** Escape was pressed in the web page shown, and meant nothing here. */
  onEscape: () => void;
  /** Two fingers went on, on the web page shown, where it scrolls no further. */
  onPanned: (left: number, top: number) => void;
}): Marking | null {
  const { artifact, file, draft, sent, ended } = annotating ?? {};
  const key = `${artifact ?? ''} ${file ?? ''}`;
  const [held, setHeld] = useState<Held>({ key, ...NOTHING });
  const now = held.key === key ? held : { key, ...NOTHING };
  const change = useStable((part: (was: Held) => Partial<Held>) =>
    setHeld((held) => {
      const was = held.key === key ? held : { key, ...NOTHING };
      return { ...was, ...part(was) };
    }),
  );
  /** How often the page said that its script is there; 0: it did not. */
  const [ready, setReady] = useState(0);
  /** Of the page shown; those of each page are kept with its frame, as the page is (features/files/KeptFiles.tsx). */
  const [errors, setErrors] = useState(NO_ERRORS);
  const errorsOf = useRef(new WeakMap<HTMLIFrameElement, PageErrors>());
  /** The pictures of our own page that are there to be marked. */
  const [pictures, setPictures] = useState<ReadonlySet<string>>(new Set());
  const [taking, setTaking] = useState<ReadonlySet<string>>(new Set());
  const page = useRef<{ port: PagePort; asked: number; silent?: ReturnType<typeof setTimeout> } | null>(null);
  const images = useRef(new Map<string, HTMLImageElement>());
  const shots = useRef(new Map<string, (said: Extract<PageSays, { type: 'shot' }>) => void>());
  const pending = useRef(new Set<Promise<unknown>>());
  /** The mark to go to on a file that is not shown yet. */
  const wanted = useRef<NumberedMark | null>(null);

  // On a phone marking is a step of the browser's history: going back ends it, and not the viewer.
  const location = useLocation();
  const navigate = useNavigate();
  const stepped = (location.state as { marking?: boolean } | null)?.marking === true;
  const back = useStepBack();

  const what = !annotating || ended ? null : ready > 0 ? 'page' : pictures.size > 0 ? 'picture' : null;
  const aiming = what !== null && !draft?.sending && (wide ? now.aiming : stepped);
  const { open, tool } = now;
  const marks = useMemo(() => (draft && sent ? numbered(draft, sent) : []), [draft, sent]);

  const aim = (on: boolean) => {
    if (on === aiming) return;
    if (wide) return change(() => ({ aiming: on }));
    if (on) {
      const { pathname, search, hash, state } = location;
      return void navigate({ pathname, search, hash }, { state: { ...state, marking: true } });
    }
    back(1);
  };

  // ---- the pictures ----

  const shootPage = async (place: PagePlace, name: string): Promise<Shot | null> => {
    const { port } = page.current ?? {};
    if (!port) return null;
    const request = localId();
    const said = await within(
      SHOT_MS,
      new Promise<Extract<PageSays, { type: 'shot' }>>((resolve) => {
        shots.current.set(request, resolve);
        port.tell({ type: 'shoot', request, place });
      }),
    );
    shots.current.delete(request);
    if (!said?.png) return null;
    return { ready: await openPicture(new File([said.png], name, { type: 'image/png' })), partial: said.partial };
  };
  const shootPicture = async ({ spot, strokes }: OpenMark, name: string): Promise<Shot | null> => {
    const image = images.current.get(keyOf(spot));
    if (!image) return null;
    const shown = { width: image.offsetWidth, height: image.offsetHeight };
    return { ready: await cutFrom(image, { rect: spot.rect, strokes }, shown, name), partial: false };
  };
  /** Of the place as it is now, with what was drawn on it. */
  const shoot = async (mark: OpenMark): Promise<{ shot: DraftPicture | null; partial: boolean }> => {
    const name = `${artifact}-spot-${mark.n}.png`;
    const place = pagePlace(mark);
    const got = await (place ? shootPage(place, name) : shootPicture(mark, name)).catch((error: unknown) => {
      console.warn('could not take the picture of a mark', error);
      return null;
    });
    return { shot: got && (await kept(got.ready)), partial: got?.partial ?? false };
  };
  const track = <T>(work: Promise<T>): Promise<T> => {
    pending.current.add(work);
    void work.finally(() => pending.current.delete(work));
    return work;
  };

  // ---- writing on one ----

  /** The opening whose words were saved, and its picture with them. */
  const saved = useRef<string | null>(null);
  const close = () => {
    const had = open && draft?.marks.find(({ id }) => id === open.id);
    if (open?.shot && open.key !== saved.current && open.shot.id !== had?.shot?.id)
      void draftPictures.drop([open.shot.id]);
    change(() => ({ open: null, tool: null }));
  };
  const begin = (part: Pick<OpenMark, 'spot' | 'anchor' | 'strokes' | 'at'>) => {
    // A press elsewhere, while the page is not being marked, only puts the box away.
    if (open && !keep()) return tellMarks();
    if (open) close();
    if (!aiming || !artifact) return;
    // The one just kept is not among them yet.
    const n = marks.length + (open?.id === null && open.key === saved.current ? 2 : 1);
    const mark: OpenMark = {
      ...{ key: localId(), id: null, sent: false, n, changed: true, shot: undefined, partial: false },
      ...part,
    };
    change(() => ({ open: mark, tool: null }));
    // On a phone it is shown beside the words, to be drawn on.
    if (!wide) void track(shoot(mark)).then((taken) => showTaken(mark, taken));
  };
  const showTaken = useStable((mark: OpenMark, taken: { shot: DraftPicture | null; partial: boolean }) => {
    if (open?.key === mark.key) return change(({ open }) => ({ open: open && { ...open, ...taken } }));
    if (taken.shot) void draftPictures.drop([taken.shot.id]);
  });
  const press = (id: string, at: Box | null) => {
    if (open?.id === id) return;
    const mark = marks.find((each) => each.id === id);
    if (!mark || (open && !keep())) return tellMarks();
    if (open) close();
    const { n, sent, spot, anchor, strokes, partial = false } = mark;
    const shot = sent ? null : ((mark.shot as DraftPicture | null) ?? undefined);
    change(() => ({
      open: { key: localId(), id, sent, n, spot, anchor, strokes, changed: false, at, shot, partial },
      tool: null,
    }));
  };
  const save = ({ text, pictures }: CommentBody) => {
    if (!open || !annotating) return;
    saved.current = open.key;
    const had = annotating.draft.marks.find(({ id }) => id === open.id);
    const { spot, anchor, strokes, partial } = open;
    const id = had?.id ?? localId();
    const mark: DraftMark = {
      ...{ id, spot, strokes, shot: open.shot ?? null, text },
      ...(anchor && { anchor }),
      ...(partial && { partial }),
      ...(pictures.length > 0 && { pictures }),
    };
    if (had) annotating.changeMark(mark);
    else annotating.addMark(mark);
    change(() => ({ open: null, tool: null }));
    if (!open.changed || (!wide && open.shot)) return;
    setTaking((held) => new Set(held).add(id));
    const work = shoot(open).then((taken) => {
      annotating.took(id, taken);
      setTaking((held) => new Set([...held].filter((each) => each !== id)));
    });
    void track(work);
  };
  const reshape = (part: { rect: Box } | { strokes: readonly Stroke[] }) =>
    change(({ open }) => {
      if (!open || open.sent) return {};
      const next = 'rect' in part ? { spot: { ...open.spot, rect: part.rect } } : part;
      return { open: { ...open, ...next, changed: true } };
    });
  const moved = (at: Box) =>
    change(({ open }) => {
      const { left = 0, top = 0 } = area.current?.getBoundingClientRect() ?? {};
      const next = { x: at.x - left, y: at.y - top, w: at.w, h: at.h };
      return { open: open && { ...open, at: next } };
    });
  /** In the area of the file, of what a page says is in its frame. */
  const inArea = ({ x, y, w, h }: Box): Box => {
    const frame = page.current?.port.frame.getBoundingClientRect();
    const own = area.current?.getBoundingClientRect();
    return { x: x + (frame?.left ?? 0) - (own?.left ?? 0), y: y + (frame?.top ?? 0) - (own?.top ?? 0), w, h };
  };

  // ---- a web page ----

  const tellAim = () => {
    const { current } = page;
    if (!current) return;
    current.asked += 1;
    clearTimeout(current.silent);
    current.silent = setTimeout(() => setReady(0), SILENT_MS);
    current.port.tell({ type: 'aim', on: aiming, touch: !wide });
  };
  const onPage = useMemo(
    () =>
      marksOn(marks, { file }).flatMap((mark) => {
        const place = pagePlace(mark);
        return place ? [{ id: mark.id, n: mark.n, sent: mark.sent, place }] : [];
      }),
    [marks, file],
  );
  const openPlace = open && !open.sent ? pagePlace(open) : null;
  const tellMarks = () =>
    page.current?.port.tell({
      type: 'marks',
      marks: onPage,
      open: open && openPlace && { id: open.id, place: openPlace, tool },
    });
  const drawnPlace = JSON.stringify([openPlace, tool, open?.id]);
  const isReady = ready > 0;
  useEffect(() => {
    if (isReady) tellAim();
  }, [isReady, aiming, wide]);
  useEffect(() => {
    if (ready > 0) tellMarks();
  }, [ready, onPage, drawnPlace]);

  const changeErrors = (frame: HTMLIFrameElement, change: (was: PageErrors) => PageErrors) => {
    const next = change(errorsOf.current.get(frame) ?? NO_ERRORS);
    errorsOf.current.set(frame, next);
    if (page.current?.port.frame === frame) setErrors(next);
  };
  const toldKeys = useToldKeys();
  const heard = useStable((said: PageSays, frame: HTMLIFrameElement) => {
    if (goOnBack(said)) return;
    // Of the page itself, whether it can be marked yet or not.
    if (said.type === 'failed') return changeErrors(frame, (was) => withError(was, said.text));
    if (said.type === 'switch' || said.type === 'letGo') return toldKeys(said);
    if (said.type === 'ready' && said.started) changeErrors(frame, () => NO_ERRORS);
    const { current } = page;
    if (!current) return;
    switch (said.type) {
      case 'ready':
        clearTimeout(current.silent);
        setReady((count) => count + 1);
        // Not an answer: the page was loaded anew, and knows nothing of what it was told.
        if (current.asked === 0 && isReady) tellAim();
        else current.asked = Math.max(0, current.asked - 1);
        return;
      case 'picked':
        if (!aiming && !open) return;
        if (said.fresh) return begin({ ...onThis(said.place), at: inArea(said.box) });
        if (!open || open.sent) return;
        return change(({ open }) => ({
          open: open && { ...open, ...onThis(said.place), at: inArea(said.box), changed: true },
        }));
      case 'opened':
        return press(said.id, inArea(said.box));
      case 'moved': {
        const away = new Set(said.away);
        // Of a place that is gone the box stays where it was: something may be written in it.
        const at = said.box && inArea(said.box);
        return change((was) => ({
          away: same(was.away, away) ? was.away : away,
          open: was.open && at && !was.open.sent ? { ...was.open, at } : was.open,
        }));
      }
      case 'panned':
        return aiming ? onPanned(said.left, said.top) : undefined;
      case 'escaped':
        if (open) return close();
        return aiming ? aim(false) : onEscape();
      case 'shot':
        return shots.current.get(said.request)?.(said);
    }
  });
  const onThis = (place: PagePlace) => {
    const { spot, ...rest } = spotOf(place);
    return { spot: file ? { ...spot, file } : spot, ...rest };
  };
  const pageShown = useStable((port: PagePort | null) => {
    clearTimeout(page.current?.silent);
    page.current = port && { port, asked: 0 };
    setErrors((port && errorsOf.current.get(port.frame)) ?? NO_ERRORS);
    if (port) return tellAim();
    setReady(0);
  });

  // ---- the pictures of our own page ----

  const picture = useStable((on: MarkedOn, image: HTMLImageElement | null) => {
    const key = keyOf(on);
    if (images.current.get(key) === (image ?? undefined)) return;
    if (image) images.current.set(key, image);
    else images.current.delete(key);
    setPictures(new Set(images.current.keys()));
  });

  // ---- going to one ----

  const show = (mark: NumberedMark) => {
    const { id, spot } = mark;
    // A picture of a Markdown file is shown in it, and by itself.
    if (spot.file !== file && !pictures.has(keyOf(spot))) {
      onFile(spot.file);
      wanted.current = mark;
      return;
    }
    if (spot.element) page.current?.port.tell({ type: 'show', id });
    else change(() => ({ lit: { id, spot } }));
  };
  const there = (mark: NumberedMark) => {
    if (!mark.spot.element) return true;
    return !!mark.anchor && (mark.spot.file !== file || (isReady && !now.away.has(mark.id)));
  };
  const goOn = useStable(() => {
    const to = wanted.current;
    if (!to || to.spot.file !== file || (to.spot.element && !isReady)) return;
    wanted.current = null;
    if (there(to)) show(to);
  });
  useEffect(() => {
    if (!wanted.current) return;
    // After the page was told of its marks.
    const timer = setTimeout(goOn, 60);
    return () => clearTimeout(timer);
  }, [isReady, key, goOn]);
  const { lit } = now;
  // Of a picture that is not drawn yet, once it is.
  const isLit = lit !== null && pictures.has(keyOf(lit.spot));
  useEffect(() => {
    if (!isLit) return;
    const timer = setTimeout(() => change(() => ({ lit: null })), LIT_MS);
    return () => clearTimeout(timer);
  }, [isLit, lit, change]);

  // Gone back from on a phone: what is written is kept, as when a file is left.
  const stopped = useStable(() => {
    if (wide || !open) return;
    keep(true);
    close();
  });
  const was = useRef(stepped);
  useLayoutEffect(() => {
    if (was.current && !stepped) stopped();
    was.current = stepped;
  }, [stepped, stopped]);

  const toPage = useMemo(() => ({ page: pageShown, heard }), [pageShown, heard]);

  if (!annotating) return null;
  return {
    what,
    aiming,
    aim,
    marks,
    open,
    tool,
    draw: (tool) => change(() => ({ tool })),
    undo: () => reshape({ strokes: open?.strokes.slice(0, -1) ?? [] }),
    save,
    close,
    drawn: async (ready) => {
      const shot = await kept(ready);
      const old = open?.shot;
      if (old && !draft?.marks.some((mark) => mark.shot?.id === old.id)) void draftPictures.drop([old.id]);
      change(({ open }) => ({ open: open && { ...open, shot } }));
    },
    taking,
    there,
    show,
    lit,
    picture,
    pick: (on, rect, at) => {
      begin({ spot: { ...on, rect }, strokes: [], at: null });
      moved(at);
    },
    reshape,
    press: (id, at) => {
      press(id, null);
      moved(at);
    },
    moved,
    page: toPage,
    errors: { shown: errors.shown, putAway: () => page.current && changeErrors(page.current.port.frame, putAway) },
    escape: () => {
      if (open) {
        // The box takes its own.
        if (!document.activeElement?.closest('.an-editor')) close();
        return true;
      }
      if (aiming) aim(false);
      return aiming;
    },
    settled: (run) => {
      if (pending.current.size === 0) return run();
      void within(SHOT_MS, Promise.allSettled(pending.current)).then(run);
    },
  };
}

/** The bytes go to this browser's store at once, as those of any picture of a comment. */
async function kept({ picture, name, width, height }: ReadyPicture): Promise<DraftPicture> {
  const id = newPictureId();
  await draftPictures.put(id, picture);
  return { id, name, width, height };
}

const same = (one: ReadonlySet<string>, other: ReadonlySet<string>) =>
  one.size === other.size && [...one].every((each) => other.has(each));
