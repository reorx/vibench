import { inAppWindow } from '@/lib/app-window.ts';
import type { ShellDevice } from '@/lib/hosted-shell.ts';

// What the hosted shell reads of the browser it runs in.

export function readShellDevice(): ShellDevice {
  return { userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, standalone: inAppWindow() };
}
