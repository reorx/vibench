import { ChevronDown } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useAutopilot, useProjects } from '@/app/queries.ts';
import { paths } from '@/app/paths.ts';
import { sync } from '@/app/runtime.ts';
import { ApiError } from '@/lib/api/client.ts';
import type { CoordinatorQuestion, CoordinatorQuestionFeedbackInput } from '@/lib/api/types.ts';
import { commandFailure } from '@/lib/coordinator-error.ts';
import {
  adviceWords,
  askWhy,
  asksDiffers,
  chosenOtherwise,
  DIFFERS,
  type Feedback,
  type FeedbackDraft,
  feedbackOf,
  feedbackWords,
  type Given,
  looksForUser,
  reasonWords,
  recordable,
  rightWord,
  trialLine,
  trialOf,
  type Use,
  useWords,
  type Writing,
} from '@/lib/question-feedback.ts';
import { useCoordinatorId } from './coordinator-id.ts';
import { HoverTip } from './HoverTip.tsx';
import { IssueProject } from './open-issue.ts';
import { Ic, submits } from './parts.tsx';
import './question-feedback.css';

// 「标注这道题」 (kb/plans/2026-12-30-deputy-data/index.md「界面」): one line under a Question on the answer panel, on its
// review page and in its detail, and under it the one thing that is open. Its card in the Thread has what the deputy
// said on trial. What is said is lib/question-feedback.ts.

export type What = 'about' | 'why' | 'preference' | 'trial';

/** Where what is said of one Question is kept: in the panel's draft until it is submitted, or recorded at once. */
export interface Remarks {
  question: CoordinatorQuestion;
  given: Given;
  feedback: Feedback;
  writing: NonNullable<FeedbackDraft['writing']>;
  change: (change: FeedbackDraft) => Promise<void> | void;
}

/** Of a Question already answered: each thing said is recorded as it is said. */
export function useRecorded(question: CoordinatorQuestion): Remarks {
  const id = useCoordinatorId() ?? '';
  const [writing, setWriting] = useState<Remarks['writing']>({});
  return {
    question,
    given: question.answer,
    feedback: feedbackOf(question),
    writing,
    change: async ({ writing: next, needless, differs, why }) => {
      const change: CoordinatorQuestionFeedbackInput = {
        ...(needless !== undefined && { needless }),
        ...(differs !== undefined && { differs }),
        ...(why !== undefined && { why: why || null }),
      };
      if (Object.keys(change).length > 0) await sync.coordinators.setQuestionFeedback(id, question.n, change);
      if (next) setWriting(next);
    },
  };
}

interface Fault {
  words: string;
  /** What the user wrote for the deputy has to be looked at. */
  preferences: boolean;
}

/** Runs one thing at a time and says why it did not go through. */
function useCommand() {
  const [fault, setFault] = useState<Fault | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = async (name: string, work: () => Promise<void> | void): Promise<boolean> => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    setFault(null);
    try {
      await work();
      return true;
    } catch (error) {
      const code = error instanceof ApiError ? error.code : '';
      setFault({
        words: commandFailure('feedback', error, { name }),
        preferences: code === 'deputy_preferences_changed' || code === 'invalid_deputy_preferences',
      });
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { fault, busy, run };
}
type Command = ReturnType<typeof useCommand>;

function FaultLine({ fault }: { fault: Fault | null }) {
  return fault ? (
    <p className="lb-fault" role="alert">
      {fault.words}
      {fault.preferences ? <Link to={paths.autopilot()}>打开判断偏好</Link> : null}
    </p>
  ) : null;
}

const Ring = () => <span className="si si-working lb-ring" role="img" aria-label="deputy 在看" />;

interface StripProps {
  remarks: Remarks;
  open: What | null;
  onOpen: (what: What | null) => void;
  phone?: boolean;
  disabled?: boolean;
}

export function FeedbackStrip({ remarks, open, onOpen, phone, disabled }: StripProps) {
  const { question, given, feedback, change } = remarks;
  const id = useCoordinatorId() ?? '';
  const command = useCommand();
  const { run } = command;
  const { data: autopilot } = useAutopilot();
  const strip = useRef<HTMLDivElement>(null);
  const trial = trialOf(question);
  const waits = question.status === 'open';
  // It is only asked before the answer; a judgement there is can be read any time.
  const tries = waits || (!!question.deputy?.look && trial.state === 'said');
  const cannot =
    trial.state !== 'said' && trial.state !== 'hidden' && autopilot?.deputy.ready === false
      ? (autopilot.deputy.reason ?? '没有能运行 deputy 的模型')
      : null;

  const look = () => void run('deputy 试答', () => sync.coordinators.lookAtQuestions(id, question.askedEntry));
  // Its judgement may come while one waits for it.
  const hidden = open === 'trial' && trial.state === 'hidden';
  useEffect(() => {
    if (hidden) void run('读 deputy 的试答', () => sync.coordinators.showQuestion(id, question.n));
  }, [hidden, id, question.n]);

  const toggle = (what: What) => {
    onOpen(open === what ? null : what);
    if (what === 'trial' && open !== what && trial.state === 'none' && !cannot) look();
  };
  const close = () => {
    strip.current?.querySelector<HTMLElement>('[aria-expanded="true"]')?.focus({ preventScroll: true });
    onOpen(null);
  };
  const reason = reasonWords(question, given, feedback);
  const asksWhy = reason !== null || chosenOtherwise(question, given);
  const { length: preferences } = feedback.preferences;
  return (
    <div
      ref={strip}
      className="lb"
      role="group"
      aria-label={`标注 Q${question.n}`}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open || event.nativeEvent.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        close();
      }}
    >
      <div className="lb-row">
        <div className="lb-what">
          <b>标注这道题</b>
          <button
            type="button"
            className={asksWhy ? 'lb-ask' : 'lb-for'}
            aria-expanded={open === (asksWhy ? 'why' : 'about')}
            disabled={disabled}
            onClick={() => toggle(asksWhy ? 'why' : 'about')}
          >
            {reason !== null ? `原因：${reason}` : asksWhy ? askWhy(question) : '帮 deputy 学会替你决定'}
          </button>
        </div>
        <div className="lb-acts">
          <button
            type="button"
            className="lb-b"
            aria-pressed={feedback.needless}
            disabled={disabled}
            onClick={() => void run('标注', () => change({ needless: !feedback.needless }))}
          >
            {feedback.needless ? <Ic name="check" /> : <i className="lb-o" aria-hidden />}
            不该问我
          </button>
          <button
            type="button"
            className="lb-b"
            aria-expanded={open === 'preference'}
            disabled={disabled}
            onClick={() => toggle('preference')}
          >
            {preferences > 0 ? (
              <>
                <Ic name="check" />
                偏好 {preferences} 条
              </>
            ) : (
              '写偏好'
            )}
          </button>
          {tries ? (
            <HoverTip tip={cannot}>
              <button
                type="button"
                className={`lb-b${cannot ? ' off' : ''}`}
                aria-expanded={open === 'trial'}
                disabled={disabled}
                onClick={() => toggle('trial')}
              >
                {looksForUser(question) ? <Ring /> : null}
                deputy 试答
              </button>
            </HoverTip>
          ) : null}
        </div>
      </div>
      <FaultLine fault={command.fault} />
      {open ? (
        <Box key={open}>
          {open === 'about' ? (
            <p className="lb-note">
              标注只存在这台 Mac 上，deputy 以后靠它学会哪些不用问你、你会怎么选。都可以不点，不影响这次回答。
            </p>
          ) : open === 'why' ? (
            <Form kind="why" {...{ remarks, command, phone }} done={() => onOpen(null)} />
          ) : open === 'preference' ? (
            <Preferences {...{ remarks, command, phone }} done={() => onOpen(null)} />
          ) : cannot ? (
            <p className="lb-note">现在不能试答：{cannot}。</p>
          ) : trial.state === 'said' ? (
            <div className="lb-try">
              <div className="lb-said">
                <b>{trial.chooses}</b>
                <Verdict {...{ remarks, command }} />
              </div>
              <p>{trial.why}</p>
              {trial.levels && feedback.verdict !== 'wrong' ? <p className="lb-note">{trial.levels}</p> : null}
              <WhyWrong {...{ remarks, command, phone }} />
            </div>
          ) : trial.state === 'failed' || command.fault ? (
            <p className="lb-note">
              deputy 没看成。
              {command.busy ? null : (
                <button type="button" className="lb-link" onClick={look}>
                  再试
                </button>
              )}
            </p>
          ) : (
            <p className="lb-note lb-looking" role="status">
              <Ring />
              {trial.state === 'looking' && trial.decides
                ? 'deputy 在看这道题。你可以先答，以你的为准。'
                : 'deputy 在看这道题。你可以先答，它不会替你定。'}
            </p>
          )}
        </Box>
      ) : null}
    </div>
  );
}

/** What is open. When there is no room for all of it, it scrolls, and what is being written stays in sight. */
function Box({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = box.current!;
    const reveal = () => {
      const { activeElement: field } = document;
      if (!(field instanceof HTMLTextAreaElement) || !node.contains(field)) return;
      const end = field.closest('.lb-form')!.querySelector('.lb-end')!.getBoundingClientRect().bottom + 10;
      const top = field.getBoundingClientRect().top - 8;
      const seen = node.getBoundingClientRect();
      // The field itself comes before what is under it.
      node.scrollTop += Math.min(Math.max(0, end - seen.bottom), top - seen.top);
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="lb-box" ref={box}>
      {children}
    </div>
  );
}

type Kind = 'why' | 'wrong' | 'preference';

interface WritingProps {
  remarks: Remarks;
  command: Command;
  phone?: boolean;
}

/** The one place to write: why this time, or how from now on. `wrong`: of what the deputy said. */
/**
 * Safari pushes the whole page up for the keyboard, and the question goes off the top with it. Put back once it has
 * settled, the page is as high as what is left above the keyboard (CoordinatorFrame), and question and field both fit.
 * Once each time the keyboard comes, so that someone moving the page is not held against it.
 */
function usePageBack(field: RefObject<HTMLTextAreaElement | null>, phone: boolean | undefined) {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!phone || !viewport) return;
    let due = false;
    let later: ReturnType<typeof setTimeout> | undefined;
    const putBack = () => {
      if (!due || document.activeElement !== field.current || viewport.pageTop <= 0) return;
      due = false;
      window.scrollTo(0, 0);
      later = setTimeout(() => field.current?.scrollIntoView({ block: 'nearest' }), SETTLE_MS);
    };
    const settle = () => {
      if (!due) return;
      clearTimeout(later);
      later = setTimeout(putBack, SETTLE_MS);
    };
    const keyboard = () => {
      due = true;
      settle();
    };
    viewport.addEventListener('resize', keyboard);
    viewport.addEventListener('scroll', settle);
    window.addEventListener('scroll', settle);
    return () => {
      clearTimeout(later);
      viewport.removeEventListener('resize', keyboard);
      viewport.removeEventListener('scroll', settle);
      window.removeEventListener('scroll', settle);
    };
  }, [field, phone]);
}

/** Longer than useVisibleArea waits before it tells the new height. */
const SETTLE_MS = 120;

function Form({ remarks, command, phone, kind, done }: WritingProps & { kind: Kind; done: () => void }) {
  const { question, given, feedback, writing, change } = remarks;
  const id = useCoordinatorId() ?? '';
  const project = useProject();
  const general = kind === 'preference';
  const place = general ? 'preference' : 'why';
  const value: Writing = writing[place] ?? { text: general ? '' : feedback.why, use: general ? 'all' : 'one' };
  const chips = !general && asksDiffers(question, given);
  const field = useRef<HTMLTextAreaElement>(null);
  usePageBack(field, phone);
  useLayoutEffect(() => {
    if (phone) return;
    const node = field.current!;
    node.focus({ preventScroll: true });
    node.setSelectionRange(node.value.length, node.value.length);
  }, [phone]);

  const write = (next: Partial<Writing>) => void change({ writing: { ...writing, [place]: { ...value, ...next } } });
  const savable = recordable(value, feedback) && !command.busy;
  const save = async () => {
    if (!savable) return;
    const cleared = { writing: { ...writing, [place]: undefined } };
    const went = await command.run('记下', async () => {
      if (value.use === 'one') return change({ why: value.text, ...cleared });
      await sync.coordinators.addDeputyPassage(id, question.n, value.text, value.use === 'project');
      await change(cleared);
    });
    if (went) done();
  };
  const uses: [Use, string][] = [
    ...(general ? [] : [['one', '只这一题'] as [Use, string]]),
    ...(project ? [['project', project] as [Use, string]] : []),
    ['all', '所有项目'],
  ];
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Escape is the line's; every other key belongs to the words, not to the options above.
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (!phone && submits(event)) void save();
  };
  return (
    <div className="lb-form">
      {kind === 'wrong' || chips ? (
        <div className="lb-lead">
          {kind === 'wrong' ? <span>哪里不对？</span> : null}
          {chips
            ? DIFFERS.map(([key, words]) => (
                <button
                  key={key}
                  type="button"
                  className="lb-chip"
                  aria-pressed={feedback.differs === key}
                  onClick={() =>
                    void command.run('标注', () => change({ differs: feedback.differs === key ? null : key }))
                  }
                >
                  {words}
                </button>
              ))
            : null}
        </div>
      ) : null}
      <div className="lb-write">
        <textarea
          ref={field}
          className="qp-words"
          rows={1}
          aria-label={general ? '偏好' : '原因'}
          placeholder={
            general
              ? '以后遇到这类事怎么选，例如：测试跑几组，选最省额度的'
              : '也可以写一句，例如：额度快用完了，先省着用'
          }
          value={value.text}
          onChange={(event) => write({ text: event.target.value })}
          onKeyDown={keys}
        />
        <button type="button" className="qp-btn solid lb-save" disabled={!savable} onClick={() => void save()}>
          记下
        </button>
      </div>
      <div className="lb-end">
        <span className="lb-use" role="group" aria-label="用在哪">
          <span>用在</span>
          {uses.map(([use, name]) => (
            <button key={use} type="button" aria-pressed={value.use === use} onClick={() => write({ use })}>
              {name}
            </button>
          ))}
        </span>
        <p className="lb-note">{useWords(value.use, project)}</p>
      </div>
    </div>
  );
}

/** The name of the project this Coordinator works on. */
function useProject(): string | null {
  const id = useContext(IssueProject);
  const { data } = useProjects();
  return data?.find((project) => project.id === id)?.name ?? null;
}

function Preferences({ remarks, command, phone, done }: WritingProps & { done: () => void }) {
  const { question, feedback, writing } = remarks;
  const id = useCoordinatorId() ?? '';
  const project = useProject();
  const [more, setMore] = useState(false);
  if (feedback.preferences.length === 0 || more || writing.preference)
    return <Form kind="preference" {...{ remarks, command, phone, done }} />;
  return (
    <div className="lb-prefs">
      {feedback.preferences.map(({ version, text, project: only }) => (
        <div key={version} className="lb-pref">
          <p>
            {text}
            <small>{only ? `只用于 ${project ?? '这个项目'}` : '所有项目'} · 已经生效</small>
          </p>
          <button
            type="button"
            className="lb-link"
            disabled={command.busy}
            onClick={() =>
              void command.run('撤销', () => sync.coordinators.removeDeputyPassage(id, question.n, version))
            }
          >
            撤销
          </button>
        </div>
      ))}
      <button type="button" className="lb-link" onClick={() => setMore(true)}>
        再写一条
      </button>
    </div>
  );
}

/** What they make of what the deputy said. It is recorded at once: the answer does not carry it. */
function Verdict({ remarks, command, onWrong }: Omit<WritingProps, 'phone'> & { onWrong?: () => void }) {
  const { question, given, feedback } = remarks;
  const id = useCoordinatorId() ?? '';
  const say = (verdict: 'right' | 'wrong') => {
    const deputy = feedback.verdict === verdict ? null : verdict;
    void command
      .run('标注', () => sync.coordinators.setQuestionFeedback(id, question.n, { deputy }))
      .then((went) => went && deputy === 'wrong' && onWrong?.());
  };
  return (
    <span className="lb-verdict" role="group" aria-label="deputy 想得对吗">
      <button
        type="button"
        className="lb-chip"
        aria-pressed={feedback.verdict === 'right'}
        onClick={() => say('right')}
      >
        {rightWord(question, given)}
      </button>
      <button
        type="button"
        className="lb-chip"
        aria-pressed={feedback.verdict === 'wrong'}
        onClick={() => say('wrong')}
      >
        不对
      </button>
    </span>
  );
}

/** After 不对: where to write why, or what was written. */
function WhyWrong(props: WritingProps) {
  const { question, given, feedback } = props.remarks;
  const { verdict } = feedback;
  // Said in an earlier look at it, or already told.
  const [told, setTold] = useState(verdict === 'wrong');
  useEffect(() => {
    if (verdict !== 'wrong') setTold(false);
  }, [verdict]);
  if (verdict !== 'wrong') return null;
  if (!told) return <Form kind="wrong" {...props} done={() => setTold(true)} />;
  const words = feedbackWords(question, given, { ...feedback, needless: false }).join(' · ');
  return (
    <p className="lb-note lb-told">
      {words || '已标成不对'}
      <button type="button" className="lb-link" onClick={() => setTold(false)}>
        改
      </button>
    </p>
  );
}

/** On a page with several Questions: which of them to say something of. */
export function FeedbackIndex({
  each,
  disabled,
  onGo,
}: {
  /** Whether anything was said of it. */
  each: readonly { n: number; said: boolean }[];
  disabled?: boolean;
  onGo: (n: number) => void;
}) {
  return (
    <div className="lb" role="group" aria-label="标注">
      <div className="lb-row">
        <div className="lb-what">
          <b>标注哪道题</b>
          <span className="lb-for">帮 deputy 学会替你决定</span>
        </div>
        <div className="lb-acts">
          {each.map(({ n, said }) => (
            <button
              key={n}
              type="button"
              className="lb-b"
              aria-label={`标注 Q${n}${said ? '，标过了' : ''}`}
              disabled={disabled}
              onClick={() => onGo(n)}
            >
              {said ? <Ic name="check" /> : null}Q{n}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Under an answer in the Thread: what the deputy would have done. The same as the user says so and asks nothing. */
export function QuestionTrial({ question, phone }: { question: CoordinatorQuestion; phone?: boolean }) {
  const [open, setOpen] = useState(false);
  const remarks = useRecorded(question);
  const command = useCommand();
  const line = trialLine(question);
  const trial = trialOf(question);
  if (!line || trial.state !== 'said') return null;
  return (
    <div className={`g-try${line.other ? ' other' : ''}`}>
      <div className="g-try-row">
        <button type="button" className="g-try-t" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span>{line.words}</span>
          <ChevronDown size={14} aria-hidden />
        </button>
        {line.other || open || remarks.feedback.verdict ? (
          <Verdict {...{ remarks, command }} onWrong={() => setOpen(true)} />
        ) : null}
      </div>
      <FaultLine fault={command.fault} />
      {open ? (
        <>
          {chosenOtherwise(question, question.answer) ? (
            <small className="lb-advice">{adviceWords(question)}</small>
          ) : null}
          <p>{trial.why}</p>
          {trial.levels ? <p className="lb-note">{trial.levels}</p> : null}
          <WhyWrong {...{ remarks, command, phone }} />
        </>
      ) : null}
    </div>
  );
}
