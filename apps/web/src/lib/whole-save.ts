import type { MutationOptions, QueryClient } from '@tanstack/react-query';
import { OutcomeUnknownError } from './api/client.ts';

// A setting of the account that is read, pushed and saved whole (外观, 通知类型): shown at once when it is saved, the
// saves leaving one after another in the order they were made, the last one's answer what stays.

/** One such setting in the cache, from every way into it; lib/sync.ts has one for each. */
export class WholeSetting<T> {
  private readonly queryClient: QueryClient;
  private readonly queryKey: readonly string[];
  /** This page's saves on their way. */
  private saves = 0;
  /** What the server last said while those saves were on their way: a failed one goes back to it. */
  private lastHeard: T | undefined;

  constructor(queryClient: QueryClient, queryKey: readonly string[]) {
    this.queryClient = queryClient;
    this.queryKey = queryKey;
  }

  /**
   * As the server says it now, from a read or a push (this device's save or another's; the later one wins, no times
   * are compared). While this page's own saves are on their way it is kept to go back to, not shown: the page keeps
   * showing what it is saving, and the last save's answer settles it. Returns what the cache is to hold (a read's
   * result).
   */
  heard(value: T): T {
    if (this.saves === 0) return value;
    this.lastHeard = value;
    return this.held() ?? value;
  }

  /** What the server last said, without this page's saves on their way: what the next save goes over. */
  get settled(): T | undefined {
    return this.saves === 0 ? this.held() : this.lastHeard;
  }

  /** The same for a push: straight into the cache. */
  store(value: T): void {
    this.show(this.heard(value));
  }

  /** A save leaves: the page shows what it will be at once. */
  startSave(shown: (held: T | undefined) => T): void {
    const held = this.held();
    if (this.saves === 0) this.lastHeard = held;
    this.saves += 1;
    this.show(shown(held));
  }

  /** A save came back with what the server holds now: shown once it is the last of this page's saves. */
  saved(value: T): void {
    // A save from before forget: another server, another cache.
    if (this.saves === 0) return;
    this.saves -= 1;
    this.lastHeard = value;
    if (this.saves === 0) this.show(value);
  }

  /**
   * A save failed: back to what the server last said (`rollBack`; not when the outcome is unknown, which a read
   * settles), and read again, which is what holds.
   */
  notSaved(rollBack: boolean): void {
    if (this.saves === 0) return;
    this.saves -= 1;
    if (rollBack && this.lastHeard) this.show(this.lastHeard);
    void this.queryClient.invalidateQueries({ queryKey: this.queryKey, exact: true });
  }

  forget(): void {
    this.saves = 0;
    this.lastHeard = undefined;
  }

  private held(): T | undefined {
    return this.queryClient.getQueryData<T>(this.queryKey);
  }

  private show(value: T): void {
    this.queryClient.setQueryData<T>(this.queryKey, value);
  }
}

/**
 * Saving it, `input` the whole new setting: one scope for every page part that saves it, so that the last word is the
 * one the server keeps. One whose outcome is unknown (the hosted page's connection dropped) is only read again.
 */
export function wholeSaveOptions<T, Input>(
  mutationKey: readonly [string],
  save: (input: Input) => Promise<T>,
  shown: (input: Input, held: T | undefined) => T,
  setting: Pick<WholeSetting<T>, 'startSave' | 'saved' | 'notSaved'>,
): MutationOptions<T, Error, Input> {
  return {
    mutationKey,
    scope: { id: mutationKey[0] },
    mutationFn: save,
    onMutate: (input) => {
      setting.startSave((held) => shown(input, held));
    },
    onSuccess: (value) => setting.saved(value),
    onError: (error) => setting.notSaved(!(error instanceof OutcomeUnknownError)),
  };
}
