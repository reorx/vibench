/**
 * Pi's models by the provider they come from, in the order they are listed in. Its IDs are the provider, a slash and
 * the provider's own ID, which may have slashes too (openrouter/anthropic/claude-opus-5.6).
 */
export const byProvider = <T extends { id: string }>(models: readonly T[]): [provider: string, models: T[]][] => [
  ...Map.groupBy(models, ({ id }) => id.split('/', 1)[0]!),
];
