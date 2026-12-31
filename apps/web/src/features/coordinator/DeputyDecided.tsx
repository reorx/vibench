import { X } from 'lucide-react';
import { Popover } from 'radix-ui';
import { type RefObject, useContext, useEffect, useRef, useState } from 'react';
import type { CoordinatorQuestion } from '../../lib/api/types.ts';
import { answerWords, changeable, closedWords, deputyDecided } from '../../lib/coordinator-question.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { ChangeQuestion, Inline } from './parts.tsx';
import { PhoneSheet } from './PhoneSheet.tsx';
import { Unsure } from './QuestionCard.tsx';
import type { MobileWork } from './use-mobile-work.ts';
import './deputy.css';

// 「deputy 替你定了 N 题」 above the input (ui/02-work.md「deputy 替你定的题」): what the deputy took that the user has not
// looked at, one line, and the list it opens, the least sure first. Opened once it is looked at, here and on every
// other device; the Questions are still in the left column.

export interface DeputySeen {
  /** Up to which entry the user looked already. */
  seq: number | null;
  /** The user looks at them, up to entry `seq`. */
  onSeen: (seq: number) => void;
}

interface Props {
  questions: readonly CoordinatorQuestion[];
  seen: DeputySeen;
}

/** Those to look at; once looked at, those the list was opened with, until it is closed. */
function useDecided({ questions, seen }: Props) {
  const unseen = deputyDecided(questions, seen.seq);
  const [opened, setOpened] = useState<readonly number[] | null>(null);
  const listed = opened?.flatMap((n) => questions.find((question) => question.n === n) ?? []) ?? unseen.questions;
  return {
    listed,
    opened: opened !== null,
    open: () => {
      setOpened(unseen.questions.map(({ n }) => n));
      if (unseen.seq !== null) seen.onSeen(unseen.seq);
    },
    close: () => setOpened(null),
  };
}

const title = (count: number) => `deputy 替你定了 ${count} 题`;
const ORDER = '最没把握的在前';
const NO_WORKERS: readonly WorkerView[] = [];

export function DeputyDecided({ box, ...props }: Props & { box: RefObject<HTMLElement | null> }) {
  const { listed, opened, open, close } = useDecided(props);
  const button = useRef<HTMLButtonElement>(null);
  if (listed.length === 0) return null;
  const head = title(listed.length);
  return (
    <Popover.Root open={opened} onOpenChange={(next) => !next && close()}>
      <Popover.Anchor virtualRef={box as RefObject<HTMLElement>} />
      <div className="asks dd">
        <button
          ref={button}
          type="button"
          className="ask"
          aria-haspopup="dialog"
          aria-expanded={opened}
          onClick={opened ? close : open}
        >
          <span className="si si-done" aria-hidden="true" />
          <span className="ask-t">
            <span className="w">{head}：</span>
            {listed[0]!.question}
          </span>
          <span className="dd-look">看一下</span>
        </button>
      </div>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          collisionPadding={12}
          aria-label={head}
          className="crd rc-pop dd-pop"
          // Back to the line while it is there, unless the focus has gone elsewhere: to another press, or to the panel.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement === document.body) button.current?.focus({ preventScroll: true });
          }}
          // The line closes it on its own click.
          onInteractOutside={(event) => button.current?.contains(event.target as Node) && event.preventDefault()}
        >
          <div className="dd-head">
            <b>{head}</b>
            {listed.length > 1 ? <span>{ORDER}</span> : null}
            <Popover.Close className="dd-shut" aria-label="关闭">
              <X size={16} aria-hidden />
            </Popover.Close>
          </div>
          <Rows questions={listed} onChange={close} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function MobileDecided({ mobile, ...props }: Props & { mobile: MobileWork }) {
  const { listed, opened, open, close } = useDecided(props);
  const showing = mobile.layer === 'decided';
  // Gone back from; or drawn anew with the layer still there, when what it listed is not known any more.
  useEffect(() => {
    if (showing && !opened) mobile.close();
    if (!showing && opened) close();
  }, [showing]);
  return (
    <>
      {listed.length > 0 ? (
        <button
          type="button"
          className="mob-link dd-line"
          onClick={() => {
            open();
            mobile.open('decided');
          }}
        >
          {title(listed.length)} <b>看一下</b>
        </button>
      ) : null}
      <PhoneSheet
        title={title(listed.length)}
        sub={listed.length > 1 ? ORDER : undefined}
        open={showing && opened}
        onClose={mobile.close}
      >
        <div className="crd sd dd-sheet">
          <Rows questions={listed} />
        </div>
      </PhoneSheet>
    </>
  );
}

function Rows({ questions, onChange }: { questions: readonly CoordinatorQuestion[]; onChange?: () => void }) {
  const change = useContext(ChangeQuestion);
  return (
    <ul className="dd-rows">
      {questions.map((question) => (
        <li key={question.n} data-question={question.n}>
          <span className="id">Q{question.n}</span>
          <span className="dd-words">
            <span className="dd-q">{question.question}</span>
            <span className="dd-a">
              {changeable(question) ? answerWords(question, question.answer!) : closedWords(question, false)}
              <Unsure question={question} />
            </span>
            {question.deputy?.why ? (
              <span className="dd-why">
                <Inline text={question.deputy.why} workers={NO_WORKERS} />
              </span>
            ) : null}
          </span>
          {change && changeable(question) ? (
            <button
              type="button"
              className="g-change"
              aria-label={`改 Q${question.n}`}
              onClick={() => {
                onChange?.();
                change(question.n);
              }}
            >
              改
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
