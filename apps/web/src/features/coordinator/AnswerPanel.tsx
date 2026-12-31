import { Maximize2, Minimize2, X } from 'lucide-react';
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CoordinatorQuestion, CoordinatorQuestionGroupAnswerInput } from '../../lib/api/types.ts';
import type { AnswerFailure, CancelDraft } from '../../lib/coordinator-answer-draft.ts';
import {
  type AnswerChoice, choiceOf, collapsedWords, comment, type feedbackFirst, isAnswered, nextToExpand, type PanelDraft, panelQuestions, type PanelScope,
  pick, progress, restNotes, skip, submission, submittable, write,
} from '../../lib/coordinator-answers.ts';
import {
  answerRange, answerWords, cancelWords, changeable, closedWords, deputyWords, groupCancelled, isJudging, type QuestionGroup,
} from '../../lib/coordinator-question.ts';
import type { WorkerView } from '../../lib/coordinator-view.ts';
import { adviceWords, chosenOtherwise, feedbackOf, feedbackWords, givenBy } from '../../lib/question-feedback.ts';
import { HoverTip } from './HoverTip.tsx';
import { Ic, Inline, submits } from './parts.tsx';
import { groupRange, OptionWords, type ReadEntry } from './QuestionCard.tsx';
import { FeedbackIndex, FeedbackStrip, type Remarks, type What } from './QuestionFeedback.tsx';
import { QuestionOrigin, QuestionSources } from './QuestionSources.tsx';
import { useStable } from './stable.ts';
import type { ThreadEntry } from '../../lib/coordinator-thread.ts';

/** What answering takes; without it the cards only show. */
export interface GroupAnswering {
  /** What is chosen for a group and not submitted. */
  draft: (group: QuestionGroup) => PanelDraft;
  change: (group: number, change: (draft: PanelDraft) => PanelDraft) => void;
  sending: (group: number) => boolean;
  cancelDraft: (group: number) => CancelDraft | undefined;
  setCancel: (group: number, value?: CancelDraft) => void;
  cancel: (group: QuestionGroup, draft: CancelDraft) => Promise<boolean>;
  /** The groups whose last submission failed, with why. */
  failures: readonly AnswerFailure[];
  /**
   * Sends a group once; true when it went through. With `change`, its draft for the other Questions stays.
   * `remarks`: what was said that the answers cannot carry (feedbackFirst).
   */
  submit: (
    group: number,
    input: CoordinatorQuestionGroupAnswerInput,
    remarks: ReturnType<typeof feedbackFirst>,
  ) => Promise<boolean>;
  readEntry?: ReadEntry;
  /** Runs once a cancelled group has been shown long enough; returns what calls it off. */
  afterCancelled: (run: () => void) => () => void;
}

export interface AnswerPanelProps {
  phone?: boolean;
  maximized: boolean;
  onMaximize: (maximized: boolean) => void;
  blocked?: boolean;
  group: QuestionGroup;
  /** Which of the group are on it (lib/coordinator-answers.ts `panelQuestions`). */
  scope: PanelScope;
  /** The current Question, or null for review. */
  expanded: number | null;
  /** New each time the user opens the panel or a Question from outside it: the focus goes there. */
  token: number;
  /** Every group of the page: a failure of another one is named here, over where it would be read. */
  groups: readonly QuestionGroup[];
  answering: GroupAnswering;
  workers: readonly WorkerView[];
  onWorker: (name: string) => void;
  onSource: (entry: ThreadEntry) => void;
  onExpand: (n: number | null) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export function AnswerPanel(props: AnswerPanelProps) {
  const { groups, answering, onClose, maximized, onMaximize, scope } = props;
  // To change one, the panel is about that one: its number, its sources.
  const group = scope.change === undefined ? props.group
    : { ...props.group, questions: props.group.questions.filter((q) => q.n === scope.change) };
  const cancelled = groupCancelled(group);
  const cancel = scope.change === undefined && answering.cancelDraft(group.askedEntry);
  const returning = useRef(false);
  const back = () => {
    if (answering.sending(group.askedEntry)) return;
    returning.current = true;
    answering.setCancel(group.askedEntry);
    props.onExpand(null);
  };
  const draft = answering.draft(props.group);
  const asked = panelQuestions(group.questions, draft, scope);
  const active = props.expanded !== null && !asked.some((q) => q.n === props.expanded)
    ? nextToExpand(asked, draft, props.expanded) : props.expanded;
  const [marking, setMarking] = useState<Marking | null>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const { afterCancelled } = answering;
  useEffect(() => {
    if (cancelled) return afterCancelled(() => close.current());
  }, [cancelled, group.askedEntry, afterCancelled]);

  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!cancel && returning.current) {
      returning.current = false;
      panel.current?.querySelector<HTMLButtonElement>('.qp-dismiss')?.focus();
    }
  }, [cancel]);
  useLayoutEffect(() => {
    const node = panel.current!;
    const column = node.closest<HTMLElement>('.col');
    if (!column || maximized) return;
    // Keep the Thread's last message above the card and leave room above a short desktop dock.
    const anchor = node.closest<HTMLElement>('.apn-anchor');
    const dock = node.closest<HTMLElement>('.dock');
    const measure = () => {
      if (anchor) {
        const height = anchor.getBoundingClientRect().top - column.getBoundingClientRect().top;
        node.style.setProperty('--available', Math.max(190, height - 112) + 'px');
        // With something open under 标注这道题 it may take the Thread's place, up to the head of the column.
        node.style.setProperty('--room', Math.max(190, height - 56) + 'px');
      }
      column.style.setProperty('--apn-h', node.offsetHeight + 'px');
    };
    measure();
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(node);
    observer.observe(column);
    if (dock) observer.observe(dock);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      column.style.removeProperty('--apn-h');
    };
  }, [maximized, props.phone]);

  return (
    <section ref={panel} className="apn" aria-label="回答问题" data-group={group.askedEntry}
      data-max={maximized || undefined} data-marking={(marking && !cancel && !cancelled) || undefined} tabIndex={-1}
      onKeyDown={(event) => {
        if (cancel) {
          event.stopPropagation();
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            back();
          }
          return;
        }
        if (maximized && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onMaximize(false);
        }
      }}>
      <header className="qp-head">
        {maximized ? (
          <strong className="qp-number">{active === null ? groupRange(group) : 'Q' + active}</strong>
        ) : <QuestionOrigin {...props} group={group} />}
        <HoverTip tip={maximized ? '退出最大化' : '最大化，同时看完整消息'} named={maximized}>
          <button type="button" className="qp-ic" aria-label={maximized ? '退出最大化' : '最大化'}
            onClick={() => onMaximize(!maximized)}>
            {maximized ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </HoverTip>
        <HoverTip tip="收起，保留草稿">
          <button type="button" className="qp-ic" aria-label="收起" onClick={onClose}>
            <X size={17} />
          </button>
        </HoverTip>
      </header>
      {answering.failures
        .filter((failure) => failure.group !== group.askedEntry)
        .map((failure) => (
          <p key={failure.group} className="cmd-err apn-other" role="alert">
            {failureWords(failure, groups)}
          </p>
        ))}
      {cancelled ? (
        <CancelledGroup {...props} />
      ) : cancel ? (
        <CancelQuestions {...props} value={cancel} back={back} draft={draft} />
      ) : (
        <>
          <QuestionSources {...props} group={group} />
          <Questions {...props} group={group} draft={draft} asked={asked} expanded={active}
            marking={marking} onMarking={setMarking} />
        </>
      )}
    </section>
  );
}

function CancelQuestions(props: AnswerPanelProps & { value: CancelDraft; back: () => void; draft: PanelDraft }) {
  const { answering, group, value, back, draft, blocked } = props;
  const { numbers, reason, single, checking, retryRead } = value;
  const sending = answering.sending(group.askedEntry);
  const open = group.questions.filter((q) => q.status === 'open');
  const stale = numbers.filter((n) => !open.some((q) => q.n === n));
  const lost = numbers.filter((n) => isAnswered(draft, n));
  const changed = !sending && (stale.length > 0 || value.conflict);
  const range = numbers.length === 1 ? ' Q' + numbers[0] : numbers.length ? ' ' + numbers.length + ' 题' : '';
  const update = (patch: Partial<CancelDraft>) => answering.setCancel(group.askedEntry, { ...value, ...patch });
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = page.current!;
    node.focus({ preventScroll: true });
    const observer = new ResizeObserver(() => {
      const field = node.querySelector('textarea');
      if (field && document.activeElement === field) field.scrollIntoView({ block: 'nearest' });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const failure = ownFailure(props);
  return (
    <div className="qp-low qp-pick">
      <div className="qp-pages">
        <div className="qp-page scroll" data-shown tabIndex={-1} ref={page}>
          <h3>{single ? '取消 Q' + numbers[0] + '？' : '取消哪些问题？'}</h3>
          {!single && <p>只取消选中的题。其他题继续等待，已写的答案不会提交。</p>}
          {open.map((q) => (
            <label key={q.n} className="qp-target">
              {!single && (
                <input
                  type="checkbox"
                  checked={numbers.includes(q.n)}
                  disabled={sending || retryRead}
                  onChange={(event) =>
                    update({
                      numbers: event.target.checked ? [...numbers, q.n] : numbers.filter((n) => n !== q.n),
                      conflict: false,
                    })
                  }
                />
              )}
              <span className="id">Q{q.n}</span>
              <span>
                {q.question}
                {isAnswered(draft, q.n) && <small>草稿 · {collapsedWords(draft, q.n)}</small>}
              </span>
            </label>
          ))}
          <label>
            取消原因（可选）
            <textarea
              className="qp-words"
              rows={2}
              placeholder="例如，演示已经结束了"
              value={reason}
              disabled={sending || retryRead}
              onChange={(event) => update({ reason: event.target.value })}
            />
          </label>
          <p>Coordinator 会收到题号和原因。确认后无法恢复。</p>
          {!changed && (
            <div role="status" className="qp-loss">
              {lost.length > 0 && <p>{lost.map((n) => 'Q' + n).join('、')} 的答案草稿会删除。</p>}
              {open.length === numbers.length && draft.note?.trim() && <p>整组补充也会删除。</p>}
            </div>
          )}
        </div>
      </div>
      <footer className="qp-foot">
        {blocked && <p role="status">可以先准备取消原因，等 Coordinator 恢复后再确认。</p>}
        {checking ? (
          <p role="status">还没收到取消结果，正在核对。</p>
        ) : changed && !retryRead ? (
          <div role="alert" className="cmd-err">
            题目状态已变化，请重新核对。
            {stale.map((n) => 'Q' + n + ' 已处理。')}
            {!single && (
              <button type="button" disabled={sending} onClick={() => update({ numbers: [], conflict: false })}>
                重新选择
              </button>
            )}
          </div>
        ) : (
          failure && (
            <p role="alert" className="cmd-err">
              {failure}
            </p>
          )
        )}
        <div className="qp-bar">
          <button type="button" className="qp-btn" disabled={sending} onClick={back}>
            返回核对
          </button>
          <span className="grow" />
          <button
            type="button"
            className="qp-btn qp-confirm"
            disabled={sending || (!retryRead && (blocked || changed || !numbers.length))}
            onClick={() => void answering.cancel(group, value)}
          >
            {retryRead ? '重新核对' : '确认取消' + range}
          </button>
        </div>
      </footer>
    </div>
  );
}

/** A failure told away from its own group says which Questions it was about. */
export function failureWords(failure: AnswerFailure, groups: readonly QuestionGroup[]): string {
  const group = groups.find((each) => each.askedEntry === failure.group);
  return group ? `${answerRange(group.questions.map(({ n }) => `Q${n}`))}：${failure.text}` : failure.text;
}

const ownFailure = ({ answering, group }: AnswerPanelProps) =>
  answering.failures.find((failure) => failure.group === group.askedEntry)?.text;

function CancelledGroup(props: AnswerPanelProps) {
  const reasons = [
    ...new Set(
      props.group.questions
        .map((q) =>
          q.cancelledBy === 'user'
            ? ['Q' + q.n + ' ' + closedWords(q, false), cancelWords(q)].filter(Boolean).join(' · ')
            : cancelWords(q),
        )
        .filter(Boolean),
    ),
  ];
  const failure = ownFailure(props);
  return (
    <div className="qp-gone scroll" role="status">
      <p>这组问题已经取消</p>
      {reasons.map((reason) => (
        <p key={reason} className="c3">
          {reason}
        </p>
      ))}
      {failure ? <p className="cmd-err">{failure}</p> : null}
    </div>
  );
}

/** What the deputy made of a Question, over its words. */
function deputyHint(question: CoordinatorQuestion): string | null {
  if (changeable(question)) return `${closedWords(question, false)}。在这里重新回答，提交后按你的来。`;
  return isJudging(question) ? 'deputy 在看。你可以先答，以你的为准。' : deputyWords(question);
}

/** What is open under 标注这道题, and of which Question. */
interface Marking {
  n: number;
  what: What;
}

/** `asked`: the Questions on the panel, with the draft of their group. */
function Questions(
  props: AnswerPanelProps & {
    draft: PanelDraft;
    asked: readonly CoordinatorQuestion[];
    marking: Marking | null;
    onMarking: (marking: Marking | null) => void;
  },
) {
  const { group, scope, draft, asked, answering, token, expanded, onExpand, blocked, phone, workers, onWorker, marking, onMarking } = props;
  const { questions, askedEntry } = group;
  const changing = scope.change !== undefined;
  const sending = answering.sending(askedEntry);
  const at = expanded;
  const current = asked.find((q) => q.n === at);
  const counted = progress(asked, draft);
  const { answered, total } = counted;
  const rest = restNotes(counted);
  const ready = !blocked && submittable(asked, draft, scope);
  const onSubmit = () => ready && props.onSubmit();
  const failure = ownFailure(props);
  const [editing, setEditing] = useState<number>();
  const area = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const focus = useRef(true);
  const lastToken = useRef(token);
  const lastMax = useRef(props.maximized);
  useLayoutEffect(() => {
    if (!focus.current && lastToken.current === token && lastMax.current === props.maximized) return;
    lastMax.current = props.maximized;
    lastToken.current = token;
    focus.current = false;
    const page = area.current!.querySelector<HTMLElement>('[data-shown]')!;
    page.scrollTop = 0;
    (at === null && ready ? submit.current : page)?.focus({ preventScroll: true });
  }, [at, token, ready, props.maximized]);

  // The visual viewport can shrink after iOS has already focused the textarea.
  useLayoutEffect(() => {
    const pages = area.current!.querySelector<HTMLElement>('.qp-pages')!;
    const observer = new ResizeObserver(() => {
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && pages.contains(active)) {
        active.scrollIntoView({ block: 'nearest' });
      }
    });
    observer.observe(pages);
    return () => observer.disconnect();
  }, []);

  // There is more of the Question than there is room for: its last line fades.
  const fade = useStable(() => {
    const pages = area.current!.querySelector<HTMLElement>('.qp-pages')!;
    const page = pages.querySelector<HTMLElement>('.qp-page[data-shown]')!;
    pages.toggleAttribute('data-more', page.scrollHeight - page.scrollTop - page.clientHeight > 4);
  });
  useLayoutEffect(fade);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(fade);
    observer.observe(area.current!.querySelector('.qp-pages')!);
    return () => observer.disconnect();
  }, [fade]);

  const change = (next: PanelDraft, n = at) => {
    // The page one is changed on is not where the whole group was left.
    answering.change(askedEntry, () => (changing ? next : { ...next, current: n }));
    if (n === at) return;
    focus.current = true;
    setEditing(undefined);
    onMarking(null);
    onExpand(n);
  };
  const go = (n: number | null) => change(draft, n);
  const advance = (next: PanelDraft) => change(next, nextToExpand(asked, next, current!.n));
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    // Enter still down from the page before: the button that has the focus now (提交) is not pressed by it.
    if (event.key === 'Enter' && event.repeat && !(event.target instanceof HTMLTextAreaElement)) {
      event.preventDefault();
      return;
    }
    if (sending || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!event.repeat) onSubmit();
      return;
    }
    if (event.target instanceof HTMLTextAreaElement || event.ctrlKey || event.metaKey || event.altKey) return;
    if (current && /^[a-d]$/i.test(event.key) && !event.repeat) {
      const option = current.options[event.key.toUpperCase().charCodeAt(0) - 65];
      if (option) advance(pick(draft, current.n, option.name));
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      const pages = [...asked.map((q) => q.n), null];
      const n = pages[pages.indexOf(at) + (event.key === 'ArrowRight' ? 1 : -1)];
      event.preventDefault();
      if (n !== undefined) go(n);
    }
  };
  const choice = current && choiceOf(draft, current.n);
  // One Question alone is spoken of on its review page too.
  const about = current ?? (asked.length === 1 ? asked[0] : undefined);
  return (
    <div className="qp-low" ref={area} onKeyDown={keys}>
      {questions
        .filter((q) => q.status === 'cancelled')
        .map((q) => (
          <p className="qp-cancel" key={q.n}>
            Q{q.n} {closedWords(q, false)}
            {cancelWords(q) && ' · ' + cancelWords(q)}
          </p>
        ))}
      <nav className="qp-tabs" aria-label="选择题目">
        {asked
          .map((q) => ({ n: q.n, before: closedWords(q, false) ?? deputyWords(q) }))
          .map(({ n, before }) => (
            <HoverTip key={n} tip={collapsedWords(draft, n) ?? before ?? '未答'}>
              <button
                type="button"
                aria-label={'Q' + n}
                aria-current={at === n ? 'step' : undefined}
                disabled={sending}
                onClick={() => go(n)}
              >
                <span className="qp-tab-n">
                  Q{n}
                  {isAnswered(draft, n) && <Ic name="check" />}
                </span>
              </button>
            </HoverTip>
          ))}
        <HoverTip tip={`已答 ${answered} / ${total}`}>
          <button type="button" aria-current={at === null ? 'step' : undefined} disabled={sending} onClick={() => go(null)}>
            <span className="qp-tab-n">核对</span>
          </button>
        </HoverTip>
      </nav>
      {/* Compact cards reserve the tallest page. The maximized drawer sizes only the visible page. */}
      <div className="qp-pages" onScrollCapture={fade}>
        {asked.map((q) => {
          const held = choiceOf(draft, q.n);
          const writing = editing === q.n || held.text !== '';
          const hint = deputyHint(q);
          return (
            <section key={q.n} className="qp-page scroll" aria-label={'Question Q' + q.n} tabIndex={-1}
              data-shown={at === q.n || undefined} inert={at !== q.n}>
              {held.option !== undefined && (
                <button type="button" className="lnk qp-clear" disabled={sending}
                  onClick={() => change(write(skip(draft, q.n), q.n, held.text))}>清除选项</button>
              )}
              {hint ? <p className="qp-deputy">{hint}</p> : null}
              <h3 className="qp-title">{q.question}</h3>
              <p className="qp-impact"><Inline text={q.impact} workers={workers} onWorker={onWorker} /></p>
              <div className="qp-opts" role="group" aria-label="选项">
                {q.options.map((option, index) => (
                  <button key={option.name} type="button" className={'opt qp-opt' + (option.name === held.option ? ' chosen' : '')}
                    disabled={sending} aria-pressed={option.name === held.option}
                    onClick={() => advance(pick(draft, q.n, option.name))}>
                    <OptionWords question={q} index={index} />
                    {option.name === held.option && <Ic name="check" />}
                  </button>
                ))}
              </div>
              <textarea className="qp-words" ref={at === q.n ? field : undefined} hidden={!writing} rows={1}
                aria-label="自己写回答" placeholder={held.option === undefined ? '都不合适？直接写你的回答' : '补充说明，保留上面的选项'}
                value={held.text} disabled={sending} onChange={(event) => change(write(draft, q.n, event.target.value))}
                onKeyDown={(event) => {
                  if (phone || event.metaKey || event.ctrlKey || !submits(event)) return;
                  if (isAnswered(draft, q.n)) advance(draft);
                }} />
            </section>
          );
        })}
        <div className="qp-page scroll" tabIndex={-1} data-shown={at === null || undefined} inert={at !== null}>
          <Review questions={asked} draft={draft} disabled={sending} onGo={go} marking={marking?.n} />
          {changing ? null : (
            <textarea className="qp-words" aria-label="整组补充" placeholder="对整组问题的补充（可选）"
              rows={2} value={draft.note ?? ''} disabled={sending} onChange={(event) => change({ ...draft, note: event.target.value })} />
          )}
        </div>
      </div>
      {about ? (
        <FeedbackStrip
          key={about.n}
          remarks={remarksOf(about, choiceOf(draft, about.n), (feedback) =>
            answering.change(askedEntry, (held) => comment(held, about.n, feedback)),
          )}
          open={marking?.n === about.n ? marking.what : null}
          onOpen={(what) => onMarking(what && { n: about.n, what })}
          phone={phone}
          disabled={sending}
        />
      ) : (
        <FeedbackIndex
          each={asked.map((q) => ({ n: q.n, said: wordsOf(q, choiceOf(draft, q.n)).length > 0 }))}
          disabled={sending}
          onGo={go}
        />
      )}
      <footer className="qp-foot">
        {failure && <p className="cmd-err" role="alert">{failure}</p>}
        {blocked && <p role="status">可以先准备答案，等 Coordinator 恢复后再提交。</p>}
        {current && choice ? (
          <div className="qp-bar">
            <button type="button" className="qp-btn" disabled={sending} onClick={() => {
              // iOS needs synchronous focus inside the tap.
              setEditing(current.n);
              field.current!.hidden = false;
              field.current!.focus({ preventScroll: true });
              field.current!.scrollIntoView({ block: 'nearest' });
            }}>{choice.option === undefined ? '写一段话' : '补充说明'}</button>
            <button type="button" className="qp-btn plain" disabled={sending}
              onClick={() => {
                if (!changing) return advance(skip(draft, current.n));
                change(skip(draft, current.n));
                props.onClose();
              }}>{changeable(current) ? '不改了' : '跳过这题'}</button>
            <span className="grow" />
            <button type="button" className="qp-btn solid" disabled={sending} onClick={() => go(null)}>核对答案</button>
          </div>
        ) : (
          <div className="qp-bar">
            <p className="qp-progress" role="status">
              {changing ? (answered ? '提交后按你的来，已经照原来做的会改过来。' : '还没有改：选一项，或者写一段话。')
                : rest.length ? <>已答 {answered} / {total}{rest.map((line) => <small key={line}>{line}</small>)}</>
                : total + ' 题都已回答'}
            </p>
            <span className="grow" />
            {!changing && questions.some((q) => q.status === 'open') && (
              <button
                type="button"
                className="qp-btn plain qp-dismiss"
                disabled={sending}
                onClick={() => {
                  const open = questions.filter((q) => q.status === 'open');
                  const single = open.length === 1;
                  answering.setCancel(askedEntry, { numbers: single ? [open[0]!.n] : [], reason: '', single });
                }}
              >
                取消问题
              </button>
            )}
            <button ref={submit} type="button" className="qp-btn solid" disabled={sending || !ready} onClick={onSubmit}>
              {sending ? '正在提交' : '提交'}
            </button>
          </div>
        )}
      </footer>
    </div>
  );
}

const remarksOf = (question: CoordinatorQuestion, choice: AnswerChoice, change: Remarks['change']): Remarks => ({
  question,
  given: givenBy(choice),
  feedback: feedbackOf(question, choice.feedback),
  writing: choice.feedback?.writing ?? {},
  change,
});

const wordsOf = (question: CoordinatorQuestion, choice: AnswerChoice) =>
  feedbackWords(question, givenBy(choice), feedbackOf(question, choice.feedback));

function Review({
  questions,
  draft,
  disabled,
  onGo,
  marking,
}: {
  questions: readonly CoordinatorQuestion[];
  draft: PanelDraft;
  disabled: boolean;
  onGo: (n: number) => void;
  /** Something is open about this one: what was advised is said, its options being out of sight. */
  marking?: number;
}) {
  const answers = new Map(submission(questions, draft).map((answer) => [answer.n, answer]));
  return (
    <div className="qp-review">
      {questions.map((question) => {
        const choice = choiceOf(draft, question.n);
        const said = questions.length > 1 ? wordsOf(question, choice) : [];
        return (
        <button aria-label={'改答 Q' + question.n} key={question.n} type="button" disabled={disabled} onClick={() => onGo(question.n)}>
          <span className="id">Q{question.n}</span>
          <span>
            <small>{question.question}</small>
            {answers.has(question.n) ? answerWords(question, answers.get(question.n)!)
              : <em>{closedWords(question, false) ?? (isJudging(question) ? 'deputy 在看' : '没回答')}</em>}
            {marking === question.n && chosenOtherwise(question, givenBy(choice)) && (
              <small className="lb-advice">{adviceWords(question)}</small>
            )}
            {said.length > 0 && <small className="lb-marks">标注：{said.join(' · ')}</small>}
          </span>
          <span className="qp-edit">改</span>
        </button>
        );
      })}
    </div>
  );
}
