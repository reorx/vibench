import { expect, it, vi } from 'vitest';
import { openPicture } from '@/features/coordinator/picture-canvas.ts';
import { photoToSend } from '@/lib/photo.ts';

async function photo(width: number, type = 'image/jpeg') {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = 1000;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'red';
  ctx.fillRect(0, 0, width / 2, 1000);
  const blob = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), type));
  return new File([blob, new Uint8Array(1100000)], 'camera.' + type.split('/')[1], { type });
}

it('keeps PNG, GIF, small images, unreadable files and unprofitable conversions', async () => {
  const jpeg = await photo(3000);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementationOnce((cb) => cb(jpeg));
  try {
    expect((await photoToSend(jpeg)).file).toBe(jpeg);
  } finally {
    encode.mockRestore();
  }
  for (const file of [
    await photo(2576),
    await photo(3000, 'image/png'),
    new File([jpeg], 'x.gif', { type: 'image/gif' }),
    new File([new Uint8Array(1100000)], 'x.heic', { type: 'image/heic' }),
    new File([jpeg.slice(0, 100000)], 'x.jpeg', { type: jpeg.type }),
  ]) {
    expect((await photoToSend(file)).file).toBe(file);
  }
});

it('converts WebP and honours EXIF orientation before scaling a JPEG', async () => {
  const image = await photo(3000);
  // EXIF orientation 6, rotate 90 degrees clockwise.
  const exif = new Uint8Array([
    255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0,
    0, 0, 0,
  ]);
  const portrait = new File([image.slice(0, 2), exif, image.slice(2)], image.name, { type: image.type });
  for (const source of [portrait, await photo(3000, 'image/webp')]) {
    const { file, from } = await photoToSend(source);
    expect(from).toBe(source.size);
    expect(file.size).toBeLessThan(source.size);
    expect(file.name).toBe('camera.jpg');
    expect(file.type).toBe('image/jpeg');
    const bitmap = await createImageBitmap(file);
    expect([bitmap.width, bitmap.height]).toEqual(source === portrait ? [859, 2576] : [2576, 859]);
    bitmap.close();
  }
});

it('a decodable large HEIC in viewer feedback reaches the hosted photo converter before any PNG conversion', async () => {
  // Chromium has no HEIC decoder. Use a decodable picture with the same MIME type and name.
  const source = new File([await photo(3000)], 'camera.heic', { type: 'image/heic' });
  const hosted = await openPicture(source, true);
  expect(hosted.picture).toBe(source);
  expect((await photoToSend(source)).file.name).toBe('camera.jpg');
  expect((await openPicture(source)).picture.type).toBe('image/png');
});
