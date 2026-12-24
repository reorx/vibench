import { loginChanged } from './feedback-session.ts';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { ApiError } from '@/lib/api/client.ts';
import { clearQuestionDrafts } from '@/lib/question-draft.ts';
import { queryKeys } from '@/lib/query-keys.ts';
import { type LogoutOutcome, logoutOutcome } from '@/lib/tunnel/connection-notice.ts';
import { useInterfacePaths } from './interface.ts';
import { loginPathFor } from '@/lib/auth-redirect.ts';
import {
  annotationDrafts,
  answerDrafts,
  api,
  coordinatorDrafts,
  flagReports,
  coordinatorOutbox,
  drafts,
  dock,
  hosted,
  queryClient,
  stream,
  sync,
} from './runtime.ts';

/** What the login page shows after logging out on the hosted page (location state): what the host did not hear. */
export interface LogoutState {
  logoutNotice: { title: string; body: string };
}

/** The notice a logout left for the login page, when the location's state holds one. */
export function logoutNoticeOf(state: unknown): LogoutState['logoutNotice'] | undefined {
  const notice = (state as Partial<LogoutState> | null)?.logoutNotice;
  return typeof notice?.title === 'string' && typeof notice.body === 'string' ? notice : undefined;
}

/**
 * Logging out from the menu: the push channel closes, the user's cache, unsent question drafts and
 * the drafts a reload handed over are dropped, and the login page takes this entry's place. How this
 * entrance logs in is no user's and stays: the login page is already reading it, and dropping it would
 * leave that page on its placeholder. On the hosted page the pairing and the notifications stay: only
 * the login ends.
 */
export function useLogout() {
  const home = useInterfacePaths().home();
  const navigate = useNavigate();
  return useMutation({
    // The hosted page logs out on this device first, whatever the host can hear (security review 5):
    // the connection clears the login here and then asks the host once, never again by itself. The
    // login page says what the host did not hear; a login still usable from here is not logged out.
    mutationFn: async (): Promise<LogoutOutcome> => {
      if (!hosted.connection) {
        await api.logout();
        return { kind: 'done' };
      }
      const outcome = logoutOutcome(await hosted.connection.logout());
      if (outcome.kind === 'failed') throw new ApiError(0, 'storage_failed', outcome.title, outcome.detail);
      return outcome;
    },
    onSuccess: async (outcome) => {
      loginChanged();
      stream.stop();
      sync.coordinators.forget();
      sync.deck.forget();
      await queryClient.cancelQueries();
      // Unmount the authenticated queries before clearing; otherwise they can repopulate the cache.
      const state: LogoutState | undefined =
        outcome.kind === 'done' && outcome.notice ? { logoutNotice: outcome.notice } : undefined;
      await navigate(loginPathFor({ pathname: home, search: '' }), { replace: true, flushSync: true, state });
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== queryKeys.authMethods[0] });
      queryClient.getMutationCache().clear();
      clearQuestionDrafts(sessionStorage);
      answerDrafts.clearAll();
      drafts.clear();
      coordinatorDrafts.clear();
      coordinatorOutbox.clear();
      annotationDrafts.clear();
      flagReports.clear();
      dock.clear();
    },
  });
}
