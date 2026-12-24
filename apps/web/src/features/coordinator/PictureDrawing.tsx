import { ArrowUpRight, PenLine, Square, Undo2 } from 'lucide-react';
import { Dialog } from 'radix-ui';
import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import {
  extended,
  type Point,
  started,
  type Stroke,
  strokePath,
  type Tool,
  worthKeeping,
} from '@/lib/picture-drawing.ts';
import { HoverTip } from './HoverTip.tsx';
import { Picture, type PictureSource } from './PagePicture.tsx';
import { drawnOn, type ReadyPicture } from './picture-canvas.ts';

// A picture of a comment being written, large over the viewer, to draw on (kb/docs/coordinator/ui/02-work.md
// 「写意见」): a box, an arrow, freehand, and the last stroke taken back. 好了 makes one picture of it all.

const TOOLS: { tool: Tool; name: string; Icon: typeof Square }[] = [
  { tool: 'box', name: '画框', Icon: Square },
  { tool: 'arrow', name: '画箭头', Icon: ArrowUpRight },
  { tool: 'pen', name: '随手画', Icon: PenLine },
];
const UNDO = '撤掉上一笔';

/** Where the picture stands in the layer. */
interface Place {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function DrawingLayer({
  source,
  name,
  mime,
  onDrawn,
  onClose,
}: {
  source: PictureSource;
  name: string;
  /** Of the picture; what is drawn on keeps it if it can. */
  mime: string;
  onDrawn: (drawn: ReadyPicture) => void;
  /** Nothing was drawn, or it was given up. */
  onClose: () => void;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useState<Tool>('arrow');
  const [strokes, setStrokes] = useState<readonly Stroke[]>([]);
  const [drawing, setDrawing] = useState<Stroke | null>(null);
  const [place, setPlace] = useState<Place | null>(null);
  const [read, setRead] = useState(false);
  const [state, setState] = useState<'saving' | 'failed' | null>(null);
  const imageOf = () => area.current?.querySelector('img') ?? null;
  useEffect(() => {
    const image = imageOf();
    if (!read || !image) return;
    const measure = () => {
      const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = image;
      setPlace({ left, top, width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(image);
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, [read]);

  const at = (event: PointerEvent): Point => {
    const box = event.currentTarget.getBoundingClientRect();
    return [(event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height];
  };
  const press = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0 || state === 'saving') return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrawing(started(tool, at(event)));
  };
  const move = (event: PointerEvent) => {
    if (!drawing || !event.isPrimary) return;
    const point = at(event);
    setDrawing((held) => held && extended(held, point));
  };
  const release = () => {
    if (drawing && place && worthKeeping(drawing, place)) setStrokes([...strokes, drawing]);
    setDrawing(null);
  };
  const undo = () => setStrokes(strokes.slice(0, -1));
  const done = async () => {
    const image = imageOf();
    if (strokes.length === 0 || !image || !place) return onClose();
    setState('saving');
    await drawnOn(image, strokes, place, { name, mime }).then(onDrawn, (error: unknown) => {
      console.warn('could not draw on the picture', error);
      setState('failed');
    });
  };
  const keys = (event: KeyboardEvent) => {
    if (event.key !== 'z' || !(event.metaKey || event.ctrlKey) || event.shiftKey) return;
    event.preventDefault();
    undo();
  };
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="an-drawing-veil" />
        <Dialog.Content
          data-annotation-ui
          aria-describedby={undefined}
          className="ap-large an an-drawing"
          onKeyDown={keys}
        >
          <div className="ap-large-head">
            <Dialog.Title>在图上画</Dialog.Title>
            <div className="an-tools" role="group" aria-label="怎么画">
              {TOOLS.map(({ tool: each, name, Icon }) => (
                <HoverTip key={each} tip={name}>
                  <button type="button" aria-label={name} aria-pressed={each === tool} onClick={() => setTool(each)}>
                    <Icon aria-hidden />
                  </button>
                </HoverTip>
              ))}
              <HoverTip tip={UNDO}>
                <button type="button" aria-label={UNDO} disabled={strokes.length === 0} onClick={undo}>
                  <Undo2 aria-hidden />
                </button>
              </HoverTip>
            </div>
            <button type="button" className="rv-b solid" disabled={state === 'saving'} onClick={() => void done()}>
              好了
            </button>
          </div>
          {state === 'failed' ? (
            <p className="an-drawing-failed" role="alert">
              没画上去，再点一次「好了」
            </p>
          ) : null}
          <div ref={area} className="an-drawing-area">
            <Picture {...source} onSize={() => setRead(true)} onFail={() => setRead(false)} />
            {place ? (
              <svg
                className="an-ink"
                role="img"
                aria-label="画的线"
                style={place}
                onPointerDown={press}
                onPointerMove={move}
                onPointerUp={release}
                onPointerCancel={() => setDrawing(null)}
              >
                {[...strokes, ...(drawing ? [drawing] : [])].map((stroke, at) => {
                  const d = strokePath(stroke, place);
                  return (
                    <g key={at}>
                      <path className="halo" d={d} />
                      <path d={d} />
                    </g>
                  );
                })}
              </svg>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
