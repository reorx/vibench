// What the user has written and not sent yet, handed over across a reload or full-page navigation
// (api-version spec「Web 对接与草稿」). The pages that hold such drafts say what they hold
// (`keep`); just before reloading everything held is written to this tab's storage at once
// (`flush`), and after the reload each page takes its own back, once: read while rendering (`peek`)
// and dropped once the page showing it is in place (`drop`), since React may throw a render away
// and render again; or both at once from an effect (`take`). Only for the
// reload: a draft is not written down while it is being typed, and none survive closing the tab.
//
// Kept this way: the message of a session (Composer), a new issue's or a draft issue's text, the
// first message of a new session, and a plan review not yet saved on the server. The answers to a
// question are in this tab's storage already (question-draft.ts).

/** The part of the browser's Storage that is used: sessionStorage, one per tab. */
export type HandoverStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Every draft handed over sits under this one key, by the key its page keeps it under. */
export const HANDOVER_KEY = 'vibench:reload-drafts';

export type ReloadDrafts = ReturnType<typeof createReloadDrafts>;

/**
 * `blocked`: the versions differ, so a reload is coming. A page that goes away meanwhile (an answer
 * on its way failed and the page shows the failure instead) writes its draft down as it goes.
 */
export function createReloadDrafts(storage: HandoverStorage | undefined, blocked: () => boolean = () => false) {
  const keepers = new Map<symbol, { key: string; current: () => unknown; lifetime: 'login' | 'app' }>();

  function read(): Record<string, unknown> {
    try {
      const text = storage?.getItem(HANDOVER_KEY);
      const held: unknown = text ? JSON.parse(text) : {};
      return typeof held === 'object' && held !== null && !Array.isArray(held) ? (held as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  function peek<T>(key: string, recognise: (kept: unknown) => T | undefined): T | undefined {
    const held = read();
    return key in held ? recognise(held[key]) : undefined;
  }

  function drop(key: string): void {
    const held = read();
    if (!(key in held)) return;
    delete held[key];
    write(held);
  }

  function write(held: Record<string, unknown>): boolean {
    try {
      if (Object.keys(held).length === 0) storage?.removeItem(HANDOVER_KEY);
      else storage?.setItem(HANDOVER_KEY, JSON.stringify(held));
      return true;
    } catch {
      return false;
    }
  }

  return {
    /**
     * A page holds a draft under `key`; `current` says it as it is now, undefined when there is
     * nothing to keep. Only stores that reset their own contents on logout may live as long as the app.
     */
    keep(key: string, current: () => unknown, lifetime: 'login' | 'app' = 'login'): () => void {
      const id = Symbol(key);
      keepers.set(id, { key, current, lifetime });
      return () => {
        if (!keepers.delete(id)) return;
        const draft = blocked() ? current() : undefined;
        if (draft !== undefined) write({ ...read(), [key]: draft });
      };
    },

    /**
     * Writes every draft held now, keeping the ones handed over before and not taken yet. False
     * when one could not be written: the page must not reload then.
     */
    flush(): boolean {
      const held = read();
      let any = false;
      for (const { key, current } of keepers.values()) {
        const draft = current();
        if (draft === undefined) {
          if (!Object.hasOwn(held, key)) continue;
          delete held[key];
        } else held[key] = draft;
        any = true;
      }
      if (!any) return true;
      if (!storage) return false;
      return write(held);
    },

    /** The draft handed over under `key`, if `recognise` knows its shape; it stays until dropped. */
    peek,

    /** The draft under `key` is no longer handed over: its page has it, or could not use it. */
    drop,

    /** The draft handed over under `key`, once: taken out whether `recognise` knows it or not. */
    take<T>(key: string, recognise: (kept: unknown) => T | undefined): T | undefined {
      const kept = peek(key, (value) => value);
      drop(key);
      return kept === undefined ? undefined : recognise(kept);
    },

    /** Logging out: nothing written for this login is handed to the next. */
    clear(): void {
      // pagehide or a late unmount must not write a previous login's inputs back.
      for (const [id, keeper] of keepers) if (keeper.lifetime === 'login') keepers.delete(id);
      write({});
    },
  };
}
