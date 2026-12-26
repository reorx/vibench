import { ImagePlus, X } from 'lucide-react';
import {
  type ClipboardEvent,
  createContext,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { api, draftPictures, hosted } from '@/app/runtime.ts';
import type { CoordinatorAttachment } from '@/lib/api/types.ts';
import { classifyPaste, pickedAttachments } from '@/lib/attachments.ts';
import { choosePictures, type DraftPicture, newPictureId } from '@/lib/comment-pictures.ts';
import { Picture, PictureLayer, type PictureSource } from './PagePicture.tsx';
import { openPicture, type ReadyPicture } from './picture-canvas.ts';
import { DrawingLayer } from './PictureDrawing.tsx';
import './annotations.css';

// The pictures of the user's comments in the viewer (kb/docs/coordinator/ui/02-work.md「写意见」): those of one being
// written, under its field, and those of one that is written or sent. Not sent, their bytes are in this browser
// (lib/comment-pictures.ts); sent, they are files of the message.

/** Whose files the pictures sent are: the Coordinator's of the viewer. */
export const PicturesOf = createContext('');

type AnyPicture = DraftPicture | CoordinatorAttachment;
const keyOf = (picture: AnyPicture) => ('fileId' in picture ? picture.fileId : picture.id);

const sentOf = (picture: AnyPicture) =>
  'fileId' in picture ? { file: picture.fileId, mime: picture.mime } : picture.from;

/** Where to draw each from; undefined while this browser looks for it, null when it is not there. */
function useSources(pictures: readonly AnyPicture[]): (PictureSource | null | undefined)[] {
  const coordinatorId = useContext(PicturesOf);
  const own = pictures.flatMap((picture) => (sentOf(picture) ? [] : [keyOf(picture)]));
  const wanted = own.join(' ');
  useSyncExternalStore(draftPictures.subscribe, () => own.map((id) => String(draftPictures.url(id))).join(' '));
  useEffect(() => {
    for (const id of own) draftPictures.show(id);
  }, [wanted]);
  return pictures.map((picture) => {
    const sent = sentOf(picture);
    const alt = picture.name;
    if (sent) return { url: api.coordinatorFileUrl(coordinatorId, sent.file), mime: sent.mime, alt };
    const url = draftPictures.url(keyOf(picture));
    return url ? { url, mime: '', alt, own: true } : (url as null | undefined);
  });
}
const useSource = (picture: AnyPicture) => useSources([picture])[0];

function Thumb({ picture }: { picture: AnyPicture }) {
  const source = useSource(picture);
  if (source === undefined) return <span aria-label="图片读取中" className="ap-reading" />;
  if (source === null) return <span className="ap-lost">图不在了</span>;
  return <Picture {...source} lost={<span className="ap-lost">图没读出来</span>} />;
}

/** Pictures in a line to be looked at, in something that is pressed as a whole. */
export function PictureLine({ pictures = [] }: { pictures?: readonly AnyPicture[] }) {
  if (pictures.length === 0) return null;
  return (
    <span className="an-pics">
      {pictures.map((picture) => (
        <span key={keyOf(picture)} className="an-pic">
          <Thumb picture={picture} />
        </span>
      ))}
    </span>
  );
}

/** One picture over the viewer, under a title of the caller's. */
export function LargeShot({ picture, title, onClose }: { picture: AnyPicture; title: string; onClose: () => void }) {
  const source = useSource(picture);
  if (!source) return null;
  return (
    <PictureLayer
      title={title}
      pictures={[{ name: null, source }]}
      at={0}
      onAt={() => undefined}
      onClose={onClose}
    />
  );
}

/** The pictures of a comment that is written or sent: pressed, one is large, and the others are a press away. */
export function PictureRow({ pictures = [] }: { pictures?: readonly AnyPicture[] }) {
  const [large, setLarge] = useState<number | null>(null);
  if (pictures.length === 0) return null;
  return (
    <div className="an-pics">
      {pictures.map((picture, at) => (
        <button
          key={keyOf(picture)}
          type="button"
          className="an-pic"
          aria-label={`看大图：${picture.name}`}
          onClick={() => setLarge(at)}
        >
          <Thumb picture={picture} />
        </button>
      ))}
      {large !== null && large < pictures.length ? (
        <LargeRow pictures={pictures} at={large} onAt={setLarge} onClose={() => setLarge(null)} />
      ) : null}
    </div>
  );
}

function LargeRow({
  pictures,
  at,
  onAt,
  onClose,
}: {
  pictures: readonly AnyPicture[];
  at: number;
  onAt: (at: number) => void;
  onClose: () => void;
}) {
  const sources = useSources(pictures);
  return (
    <PictureLayer
      // One that is not here keeps its place, so that the count holds.
      pictures={pictures.map(({ name }, each) => ({ name: null, title: name, source: sources[each] }))}
      at={at}
      onAt={onAt}
      onClose={onClose}
    />
  );
}

type Change = (change: (pictures: readonly DraftPicture[]) => readonly DraftPicture[]) => void;

/** The picture of a place marked on a phone, beside the words: large once it is pressed, to draw on. */
export function ShotToDraw({
  shot,
  onDrawn,
}: {
  /** Undefined while it is being taken; null: none could be. */
  shot: DraftPicture | null | undefined;
  onDrawn: (drawn: ReadyPicture) => Promise<void>;
}) {
  const [drawing, setDrawing] = useState(false);
  if (!shot)
    return (
      <span className="mk-taken none" role="status">
        {shot === null ? '没截成图' : '正在截图'}
      </span>
    );
  return (
    <>
      <button type="button" className="mk-taken" aria-label="看大图，在上面画" onClick={() => setDrawing(true)}>
        <Thumb picture={shot} />
      </button>
      {drawing ? (
        <Drawing
          picture={shot}
          onClose={() => setDrawing(false)}
          onDrawn={(drawn) => void onDrawn(drawn).then(() => setDrawing(false))}
        />
      ) : null}
    </>
  );
}

/** The picture of a place that was marked, in the list. */
export function ShotPicture({ picture }: { picture: AnyPicture }) {
  return <Thumb picture={picture} />;
}

export interface PictureField {
  /** For the element around the field: they are pasted and dropped anywhere on it. */
  box: Pick<HTMLAttributes<HTMLElement>, 'onPaste' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;
  /** One is held over the box. */
  over: boolean;
  /** One is still being read: what is written cannot be saved yet. */
  reading: boolean;
  /** Under the field: the pictures, what was not taken, and the way to add one, unless the caller has a button for it. */
  strip: ReactNode;
  /** Opens the browser's own choice of files. */
  choose: () => void;
}

/** The pictures of a comment being written: pasted, dropped or picked, drawn on, taken out. */
export function usePictureField(
  pictures: readonly DraftPicture[],
  change: Change,
  { disabled = false, button = true }: { disabled?: boolean; button?: boolean } = {},
): PictureField {
  const [over, setOver] = useState(false);
  const [reading, setReading] = useState(0);
  const [refused, setRefused] = useState<readonly string[]>([]);
  const [drawing, setDrawing] = useState<DraftPicture | null>(null);
  const picking = useRef<HTMLInputElement>(null);

  const keep = async ({ picture, name, width, height }: ReadyPicture): Promise<DraftPicture> => {
    const id = newPictureId();
    await draftPictures.put(id, picture);
    return { id, name, width, height };
  };
  const add = async (files: readonly File[]) => {
    const { chosen, refused } = choosePictures(files, pictures.length + reading);
    setRefused(refused);
    setReading((count) => count + chosen.length);
    for (const file of chosen) {
      const held = await openPicture(file, !!hosted.connection).then(keep, () => null);
      if (held) change((now) => [...now, held]);
      else setRefused((now) => [...now, `浏览器打不开，没放进来：${file.name}`]);
      setReading((count) => count - 1);
    }
  };
  const carriesFiles = (event: DragEvent) => !disabled && event.dataTransfer.types.includes('Files');
  return {
    box: {
      onPaste: (event: ClipboardEvent) => {
        const files = disabled ? [] : classifyPaste(event.clipboardData);
        if (files.length === 0) return;
        event.preventDefault();
        event.stopPropagation();
        void add(files);
      },
      onDragOver: (event: DragEvent) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setOver(true);
      },
      onDragLeave: (event: DragEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (event: DragEvent) => {
        setOver(false);
        if (!carriesFiles(event)) return;
        event.preventDefault();
        event.stopPropagation();
        void add(Array.from(event.dataTransfer.files));
      },
    },
    over,
    reading: reading > 0,
    choose: () => picking.current?.click(),
    strip: (
      <div className={`an-strip${button || pictures.length + reading + refused.length > 0 ? '' : ' empty'}`}>
        {pictures.length + reading > 0 ? (
          <div className="an-pics">
            {/* By its place: once drawn on it is another picture, and the focus comes back to it. */}
            {pictures.map((picture, at) => (
              <span key={at} className="an-held">
                <button
                  type="button"
                  className="an-pic"
                  aria-label={`看大图，在上面画：${picture.name}`}
                  disabled={disabled}
                  onClick={() => setDrawing(picture)}
                >
                  <Thumb picture={picture} />
                </button>
                {disabled ? null : (
                  <button
                    type="button"
                    className="off"
                    aria-label={`去掉这张图：${picture.name}`}
                    onClick={() => change((now) => now.filter(({ id }) => id !== picture.id))}
                  >
                    <X aria-hidden />
                  </button>
                )}
              </span>
            ))}
            {reading > 0 ? <span className="an-pic ap-reading" role="status" aria-label="正在放进来" /> : null}
          </div>
        ) : null}
        {refused.length > 0 ? (
          <p className="an-hold" role="status">
            {refused.join('。')}
          </p>
        ) : null}
        {button ? (
          <button type="button" className="an-add" disabled={disabled} onClick={() => picking.current?.click()}>
            <ImagePlus aria-hidden />
            <span>
              加图片<span className="or">，或直接粘贴</span>
            </span>
          </button>
        ) : null}
        <input
          ref={picking}
          type="file"
          accept="image/*"
          multiple
          hidden
          aria-label="选择图片"
          onChange={(event) => {
            const files = Array.from(event.target.files ?? []);
            // The same file can be picked again later.
            event.target.value = '';
            if (files.length > 0) void add(pickedAttachments(files, navigator));
          }}
        />
        {drawing ? (
          <Drawing
            picture={drawing}
            onClose={() => setDrawing(null)}
            onDrawn={async (drawn) => {
              const held = await keep(drawn);
              change((now) => now.map((each) => (each.id === drawing.id ? held : each)));
              setDrawing(null);
            }}
          />
        ) : null}
      </div>
    ),
  };
}

function Drawing({
  picture,
  onDrawn,
  onClose,
}: {
  picture: DraftPicture;
  onDrawn: (drawn: ReadyPicture) => void;
  onClose: () => void;
}) {
  const source = useSource(picture);
  if (!source) return null;
  const mime = source.mime || (/\.jpe?g$/i.test(picture.name) ? 'image/jpeg' : 'image/png');
  return <DrawingLayer source={source} name={picture.name} mime={mime} onDrawn={onDrawn} onClose={onClose} />;
}
