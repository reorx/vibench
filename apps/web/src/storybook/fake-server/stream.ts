import type { ApiClient } from '@/lib/api/client.ts';
import type { Stage } from './stage.ts';

/**
 * The push channel's calls: what an open connection pushes the timelines of (Stage keeps the connections), and the page
 * that shows notices by itself, which may show every one.
 */
export function streamCalls(stage: Stage): Pick<ApiClient, 'changeStreamSessions' | 'declareAlerts' | 'claimAlert'> {
  return {
    declareAlerts: () => stage.answer('declareAlerts', () => undefined),
    claimAlert: () => stage.answer('claimAlert', () => ({ show: true })),
    changeStreamSessions: (streamId, sessionIds) =>
      stage.answer('changeStreamSessions', () => stage.changeStreamSessions(streamId, sessionIds)),
  };
}
