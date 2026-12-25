import { DONE_CLOSED_KEY } from '@/lib/setup-guide.ts';

// The black strip on the first Coordinator's page, once it answered: closed by the user, or by finishing the guide.

export function stripClosed(id: string): boolean {
  try {
    return localStorage.getItem(DONE_CLOSED_KEY) === id;
  } catch {
    return false;
  }
}

export function closeStrip(id: string): void {
  try {
    localStorage.setItem(DONE_CLOSED_KEY, id);
  } catch {
    // Closed for this page, then.
  }
}
