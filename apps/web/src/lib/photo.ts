export function loaded(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('not a picture this browser can show'));
    image.src = url;
  });
}

export const PHOTO_EDGE = 2576;

type Photo = { file: File; from?: number };
let previous = Promise.resolve();

export function largePhoto(file: File) {
  return file.size > 1_000_000 && ['image/jpeg', 'image/heic', 'image/webp'].includes(file.type);
}

export function photoToSend(file: File): Promise<Photo> {
  if (!largePhoto(file)) {
    return Promise.resolve({ file });
  }
  // Camera images can each use tens of MB when decoded. At most one canvas at a time.
  const ready = previous.then(() => shrink(file)).catch(() => ({ file }));
  previous = ready.then(() => {});
  return ready;
}

async function shrink(file: File): Promise<Photo> {
  const url = URL.createObjectURL(file);
  const canvas = document.createElement('canvas');
  try {
    const image = await loaded(url);
    const { naturalWidth: width, naturalHeight: height } = image;
    const scale = PHOTO_EDGE / Math.max(width, height);
    if (scale >= 1) return { file };
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const pen = canvas.getContext('2d')!;
    pen.fillStyle = 'white';
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(image, 0, 0, canvas.width, canvas.height);
    const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    if (!jpeg || jpeg.type !== 'image/jpeg' || jpeg.size >= file.size) return { file };
    const name = file.name.replace(/\.[^.]*$/, '') + '.jpg';
    return { file: new File([jpeg], name, { type: jpeg.type }), from: file.size };
  } finally {
    canvas.width = canvas.height = 0;
    URL.revokeObjectURL(url);
  }
}

/** An image's size in pixels as the browser reads it; null for anything it cannot draw. */
export function measure(file: File): Promise<{ width: number | null; height: number | null }> {
  const unknown = { width: null, height: null };
  if (!file.type.startsWith('image/') || typeof createImageBitmap !== 'function') return Promise.resolve(unknown);
  return createImageBitmap(file).then(
    (bitmap) => {
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    },
    () => unknown,
  );
}
