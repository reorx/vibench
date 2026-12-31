import type { MouseEvent } from 'react';
import { paths } from '@/app/paths.ts';
import { localId } from '@/lib/local-id.ts';
import type { MobileTarget } from '@/lib/coordinator-mobile.ts';

/**
 * How a window opened for one Coordinator knows itself, also after a refresh: its work page has no sidebar beside it
 * (features/sidebar/MainLayout.tsx).
 */
const WORK = 'coordinator-';

// Only same-origin Coordinator routes. "noopener" would return null even on success.
export function openCoordinatorWindow(
  path: string,
  { name = WORK + localId(), size }: { name?: string; size?: { width: number; height: number } } = {},
) {
  const child = window.open(path, name, size ? `popup,width=${size.width},height=${size.height}` : 'popup');
  if (!child) return false;
  child.opener = null;
  return true;
}

/** How a window opened for the viewer alone knows itself, whatever it shows since: its opener is gone. */
const VIEWER = 'artifact-';

/** The viewer in a window of its own, as large as this one, where the browser puts it; false when it refused. */
export const openViewerWindow = (path: string) =>
  openCoordinatorWindow(path, {
    name: VIEWER + localId(),
    size: { width: window.outerWidth, height: window.outerHeight },
  });

export const isViewerWindow = () => window.name.startsWith(VIEWER);

/** It goes on as the window of its Coordinator: what is opened in it next is not the viewer it was opened for. */
export const leaveViewerWindow = () => {
  if (isViewerWindow()) window.name = WORK + localId();
};

/** Opened beside the window the user works in, for a Coordinator or a file of one. */
export const isOwnWindow = () => window.name.startsWith(WORK) || isViewerWindow();

/** Gone to the home page or the projects, it is a window like any other. */
export const leaveOwnWindow = () => {
  if (isOwnWindow()) window.name = '';
};

/** Closes the window the viewer was opened in alone; where that is not one, or the browser keeps it, `leave`. */
export function closeViewer(leave: () => void) {
  if (isViewerWindow()) window.close();
  if (window.closed) return;
  leaveViewerWindow();
  leave();
}

export function middleLink(event: MouseEvent<HTMLAnchorElement>) {
  if (event.button !== 1 || event.defaultPrevented) return;
  const path = event.currentTarget.getAttribute('href');
  if (path && openCoordinatorWindow(path)) event.preventDefault();
}

export function middleButton(id: string, target?: MobileTarget) {
  return (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button === 1) openCoordinatorWindow(paths.coordinator(id, { target }));
  };
}
