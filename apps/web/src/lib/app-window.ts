/**
 * Installed, and open in a window of its own or from the home screen. With its title bar put away
 * (app/window-frame.css) a window is no longer `standalone`.
 */
export const APP_WINDOW = '(display-mode: standalone), (display-mode: window-controls-overlay)';

/** iOS says it in its own way. */
export function inAppWindow(): boolean {
  return (
    window.matchMedia(APP_WINDOW).matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}
