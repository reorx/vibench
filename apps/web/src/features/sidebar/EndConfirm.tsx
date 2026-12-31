import { useMutation } from '@tanstack/react-query';
import { Popover } from 'radix-ui';
import { type RefObject, useRef, useState } from 'react';
import { sync } from '@/app/runtime.ts';
import type { DeckCoordinatorRow } from '@/lib/api/types.ts';
import { commandFailure } from '@/lib/coordinator-error.ts';
import { endConfirm } from '@/lib/coordinator-lifecycle.ts';

export const ONCE = { networkMode: 'always', retry: false } as const;

/** Holds the row in its place, in the state a command here made of it. */
export type Keep = (state: 'open' | 'ended' | null) => void;

/** End from the list: what it would cut short is read first, and asked about only when there is any. */
export function useEnd(row: Pick<DeckCoordinatorRow, 'id' | 'projectId'>, keep: Keep | undefined) {
  const [asked, setAsked] = useState<string[] | null>(null);
  const end = useMutation({
    mutationFn: () => sync.deck.end(row.id, row.projectId),
    // The push can come before the answer: the place is held from here on.
    onMutate: () => keep?.(null),
    onSuccess: () => keep?.('ended'),
    ...ONCE,
  });
  const check = useMutation({
    mutationFn: () => sync.coordinators.endFacts(row.id),
    onSuccess: ({ workers, routerBusy, reminders }) => {
      const { interrupts, lines } = endConfirm(workers, routerBusy, { reminders, now: new Date(), words: '结束' });
      if (interrupts) setAsked(lines);
      else end.mutate();
    },
    ...ONCE,
  });
  const failure = end.error
    ? commandFailure('end', end.error, { name: '结束' })
    : check.error && commandFailure('end', check.error, { name: '结束', unsent: true });
  return {
    asked,
    failure,
    checking: check.isPending,
    ending: end.isPending,
    reset: () => {
      check.reset();
      end.reset();
    },
    start: () => {
      end.reset();
      check.mutate();
    },
    answer: (yes: boolean) => {
      setAsked(null);
      if (yes) end.mutate();
    },
  };
}

export function EndConfirm({
  title,
  lines,
  at,
  over,
  dialog,
  onAnswer,
  onClosed,
}: {
  title: string;
  lines: string[];
  at: RefObject<HTMLButtonElement | null>;
  over: HTMLElement | null;
  dialog: RefObject<HTMLDivElement | null>;
  onAnswer: (yes: boolean) => void;
  onClosed: () => void;
}) {
  const yes = useRef<HTMLButtonElement>(null);
  const heading = `结束「${title}」？`;
  return (
    <Popover.Root open modal onOpenChange={(open) => !open && onAnswer(false)}>
      <Popover.Anchor virtualRef={at} />
      <Popover.Portal container={over}>
        <Popover.Content
          ref={dialog}
          className="menu confirm at-row"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          aria-label={heading}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            yes.current?.focus({ preventScroll: true });
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onClosed();
          }}
        >
          <div className="ct">{heading}</div>
          {lines.map((line) => (
            <p key={line} className="cb">
              {line}
            </p>
          ))}
          <div className="cf">
            <button type="button" className="no" onClick={() => onAnswer(false)}>
              取消
            </button>
            <button ref={yes} type="button" className="yes" onClick={() => onAnswer(true)}>
              结束
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
