/**
 * Installed as an app with its title bar put away, a window has its three lights and Chrome's buttons on the page: this
 * keeps their room free above it. No height otherwise (window-frame.css). TopBanners has it; a page without those puts it
 * first itself, and is as high as `100dvh - var(--win-h)`.
 */
export function WindowStrip() {
  return (
    <div className="win-strip">
      <AppName />
    </div>
  );
}

/** The app's name beside the lights, as other apps have it in their title bar: to look at, and to move the window by. */
export function AppName() {
  return (
    <div className="win-name" aria-hidden="true">
      <img src="/icons/favicon.svg" alt="" draggable={false} />
      Vibench
    </div>
  );
}
