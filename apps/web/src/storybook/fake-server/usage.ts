import { type ApiClient, ApiError } from '@/lib/api/client.ts';
import type { Stage } from './stage.ts';

export function usageCalls(stage: Stage): Pick<ApiClient, 'reportPage' | 'reportPerformance'> {
  return {
    reportPage: async () => {},
    reportPerformance: (rows) =>
      stage.answer('reportPerformance', () => {
        if (new Blob([JSON.stringify(rows)]).size > 16384)
          throw new ApiError(413, 'request_too_large', '请求内容超过上限');
      }),
  };
}
