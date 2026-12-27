import { piViewAdapter } from '@vibench/sessions';
import { fileTraces, piDecline, readRequest } from '@vibench/sessions/pi';
import { invalidRequest } from '../../errors.ts';
import type { AgentAdapter } from '../interface.ts';

/** Pi asks nothing and has no plan mode (@vibench/sessions/pi): there is no answer to give it. */
export const piAdapter: AgentAdapter = {
  ...piViewAdapter,
  fileTraces,
  readRequest,
  capabilities: { planMode: false, questions: false, side: false },
  answerQuestion() {
    throw invalidRequest('Pi 不提问，没有可以回答的');
  },
  revisePlan() {
    throw invalidRequest('Pi 没有规划模式');
  },
  declineRequest() {
    return { type: 'respond', response: piDecline() };
  },
};
