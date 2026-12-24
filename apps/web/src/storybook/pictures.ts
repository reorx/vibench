import shot from './data/acceptance-page/models-c1-now.webp';

// Pictures the user puts in with what they write, for the stories that paste, drop or pick one.

/** A screenshot, as the system gives it to a page. */
export async function screenshot(name: string): Promise<File> {
  return new File([await (await fetch(shot)).blob()], name, { type: 'image/webp' });
}

function carrying(files: readonly File[]): DataTransfer {
  const held = new DataTransfer();
  for (const file of files) held.items.add(file);
  return held;
}

const EVENT = { bubbles: true, cancelable: true };

// The browser's own events: those of the testing library bring no files along.
export const paste = (into: Element, ...files: readonly File[]) =>
  into.dispatchEvent(new ClipboardEvent('paste', { ...EVENT, clipboardData: carrying(files) }));
export const drop = (onto: Element, ...files: readonly File[]) =>
  onto.dispatchEvent(new DragEvent('drop', { ...EVENT, dataTransfer: carrying(files) }));
