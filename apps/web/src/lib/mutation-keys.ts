/**
 * Permission decisions and plan revisions share the input channel of their originating session. Senders
 * disable themselves with `useIsMutating` on this key, never a flag of their own component: a
 * revision sent from the review page may still be in flight after that page is left.
 */
export const mutationKeys = {
  question: (sessionId: string, requestId: string) => ['question', sessionId, requestId] as const,
  sessionAnswer: (sessionId: string | null | undefined) => ['session-answer', sessionId] as const,
  /** Every save of the account's appearance (lib/appearance-save.ts), from whichever part of the page. */
  appearance: ['appearance'] as const,
  /** Every save of which notices the account wants and with what sound (通知类型). */
  notificationSettings: ['notification-settings'] as const,
  /** Every pin and every change of the projects' order. */
  deckLayout: ['deck-layout'] as const,
  startSettings: ['start-settings'] as const,
  /** Every save of the working hours and of what the user wrote for the deputy. */
  autopilot: ['autopilot'] as const,
  deputyPrompt: ['deputy-prompt'] as const,
};
