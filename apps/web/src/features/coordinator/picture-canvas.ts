import { largePhoto, loaded, PHOTO_EDGE } from '@/lib/photo.ts';
import type { Box } from '@vibench/connection/page-marks';
import { INK } from '@vibench/connection/strokes';
import { cutAround } from '@/lib/mark-places.ts';
import { drawnName, drawnSize, type Stroke, strokePath } from '@/lib/picture-drawing.ts';

// The pictures of the user's comments as the browser reads and draws them (CommentPictures.tsx, PictureDrawing.tsx).

interface Size {
  width: number;
  height: number;
}

/** A picture that can go with a comment. */
export interface ReadyPicture extends Size {
  picture: Blob;
  name: string;
}

/** Those Claude and Codex can look at. One of another type goes as a PNG. */
const KNOWN = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** Over this Claude is not shown it at once, only told where it is. */
const SHOWN_LIMIT = 3.75 * 1024 * 1024;

/** Fails for one the browser cannot show. */
export async function openPicture(file: File, throughTunnel = false): Promise<ReadyPicture> {
  const url = URL.createObjectURL(file);
  try {
    const image = await loaded(url);
    const size = { width: image.naturalWidth, height: image.naturalHeight };
    if (size.width === 0 || size.height === 0) throw new Error('a picture without a size');
    // Preserve a decodable HEIC until Send so photoToSend can shrink it like any other photo.
    const convertOnSend = throughTunnel && largePhoto(file) && Math.max(size.width, size.height) > PHOTO_EDGE;
    if (KNOWN.has(file.type) || convertOnSend) return { picture: file, name: file.name, ...size };
    return await drawnOn(image, [], size, { name: file.name, mime: 'image/png' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The picture with what was drawn on it, as it looked while it was `shown` so large. */
export async function drawnOn(
  image: HTMLImageElement,
  strokes: readonly Stroke[],
  shown: Size,
  { name, mime }: { name: string; mime: string },
): Promise<ReadyPicture> {
  const { naturalWidth: w, naturalHeight: h } = image;
  return inked(image, { x: 0, y: 0, w, h }, strokes, shown, { name, mime });
}

/** The place of a picture that was marked, and some around it, with what was drawn there: what goes with the words. */
export function cutFrom(
  image: HTMLImageElement,
  { rect, strokes }: { rect: Box; strokes: readonly Stroke[] },
  shown: Size,
  name: string,
): Promise<ReadyPicture> {
  const { x, y, w, h } = rect;
  const natural = { width: image.naturalWidth, height: image.naturalHeight };
  const box: Stroke = { tool: 'box', points: [[x, y], [x + w, y + h]] }; // prettier-ignore
  return inked(image, cutAround(rect, strokes, natural, shown), [box, ...strokes], shown, { name, mime: 'image/png' });
}

/** The part `cut` of the picture, in its own pixels, under these strokes. */
async function inked(
  image: HTMLImageElement,
  cut: Box,
  strokes: readonly Stroke[],
  shown: Size,
  { name, mime }: { name: string; mime: string },
): Promise<ReadyPicture> {
  const size = drawnSize({ width: cut.w, height: cut.h });
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const pen = canvas.getContext('2d')!;
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, size.width, size.height);
  pen.drawImage(image, cut.x, cut.y, cut.w, cut.h, 0, 0, size.width, size.height);
  pen.scale(size.width / cut.w, size.height / cut.h);
  pen.translate(-cut.x, -cut.y);
  pen.scale(image.naturalWidth / shown.width, image.naturalHeight / shown.height);
  pen.lineCap = 'round';
  pen.lineJoin = 'round';
  for (const stroke of strokes) {
    const path = new Path2D(strokePath(stroke, shown));
    for (const { color, width } of INK) {
      pen.strokeStyle = color;
      pen.lineWidth = width;
      pen.stroke(path);
    }
  }
  const picture = await encoded(canvas, mime);
  return { picture, name: drawnName(name, picture.type), ...size };
}

/** A photo stays one; anything else keeps every pixel, unless that makes it too large to be looked at. */
async function encoded(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  const png = mime === 'image/jpeg' ? null : await blobOf(canvas, 'image/png');
  return png && png.size <= SHOWN_LIMIT ? png : blobOf(canvas, 'image/jpeg');
}

function blobOf(canvas: HTMLCanvasElement, mime: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('the browser could not draw it'))), mime, 0.9);
  });
}
