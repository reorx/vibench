/** This tab's storage, for the marks of the reloads it made (lib/connection/reload.ts); reaching for it can itself be refused. */
export function tabMarks(): Storage | undefined {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
}
