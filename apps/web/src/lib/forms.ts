import type { IssueInput } from './api/types.ts';

// What a form needs before it can be sent. The rule is the server's (kb/docs/server-api.md): text
// the user fills in needs at least one character that is not whitespace. It only judges; the text
// is sent exactly as typed, never trimmed. The server refuses what slips past, and its message is
// shown as usual.

/** Nothing but whitespace, or nothing at all. Zero-width characters are not whitespace here. */
export function isBlank(text: string): boolean {
  return !/\S/.test(text);
}

export interface FormCheck<Field extends string> {
  /** The form can be sent: the buttons and the keyboard shortcut follow this. */
  ok: boolean;
  /** Fields holding only whitespace, to be marked invalid. A field left empty is not marked. */
  invalid: Field[];
  /** One line saying what stops the form, or undefined. */
  hint: string | undefined;
}

interface TextField {
  label: string;
  value: string;
  /** Left empty, it is simply not set. */
  optional?: boolean;
}

/**
 * Blank fields come first in the hint: they are the ones marked invalid. Required fields that are
 * still empty get the form's own line, since an empty form is not an error.
 */
function check<Field extends string>(fields: Record<Field, TextField>, emptyHint?: string): FormCheck<Field> {
  const entries = Object.entries(fields) as [Field, TextField][];
  const invalid = entries.filter(([, field]) => field.value !== '' && isBlank(field.value)).map(([name]) => name);
  const empty = entries.some(([, field]) => !field.optional && field.value === '');
  if (invalid.length > 0) {
    const labels = invalid.map((name) => fields[name].label);
    const clear = invalid.every((name) => fields[name].optional) ? '，不填就清空' : '';
    return { ok: false, invalid, hint: `${joinLabels(labels)}不能只有空白${clear}。` };
  }
  return { ok: !empty, invalid, hint: empty ? emptyHint : undefined };
}

/** 标题 / 标题和描述 / 标题、描述和额外验收要求 */
function joinLabels(labels: string[]): string {
  if (labels.length < 2) return labels.join('');
  return `${labels.slice(0, -1).join('、')}和${labels.at(-1)}`;
}

export interface IssueCheck extends FormCheck<'title' | 'description' | 'extraRequirements'> {
  /** `ok` saves a draft; starting also needs the description, which is what claude receives. */
  startable: boolean;
}

/** A draft needs only a title. Its description may wait, but once written it must hold more than whitespace. */
export function checkIssue(input: IssueInput): IssueCheck {
  const noDescription = input.description === '';
  const saving = check(
    {
      title: { label: '标题', value: input.title },
      description: { label: '描述', value: input.description, optional: true },
      extraRequirements: { label: '额外验收要求', value: input.extraRequirements ?? '', optional: true },
    },
    noDescription ? '填了标题就能保存，写了描述才能启动。' : '填了标题才能保存。',
  );
  const startable = saving.ok && !noDescription;
  const hint = saving.hint ?? (noDescription ? '写了描述才能启动。' : undefined);
  return { ...saving, startable, hint };
}

/**
 * The additional acceptance requirements of a started issue, the one text of it that can still
 * change: cleared, there are none; written, they need more than whitespace.
 */
export function checkRequirements(text: string): FormCheck<'extraRequirements'> {
  return check({ extraRequirements: { label: '额外验收要求', value: text, optional: true } });
}

/** What the issue form sends: an empty additional-requirements field means there are none. */
export function issueRequest(input: IssueInput): IssueInput {
  return { ...input, extraRequirements: input.extraRequirements === '' ? null : input.extraRequirements };
}

/** A message sent to a live session. */
export function checkMessage(text: string): FormCheck<'text'> {
  return check({ text: { label: '消息', value: text } });
}

/** What the user writes to the agent when denying a tool it asked to use, which may be left out. */
export function checkDenyReason(text: string): FormCheck<'reason'> {
  return check({ reason: { label: '理由', value: text, optional: true } });
}

/** The longest Issue comment, as the server counts it. */
const ISSUE_COMMENT_MAX = 8192;

/** A comment is required when posted on its own and optional with cancelling or shelving. */
export function checkIssueComment(text: string, { optional = true } = {}): FormCheck<'comment'> {
  const blank = check({ comment: { label: '评论', value: text, optional } });
  if (!blank.ok) return blank;
  if (text.length > ISSUE_COMMENT_MAX) {
    return {
      ok: false,
      invalid: ['comment'],
      hint: `评论有 ${text.length} 个字符，最多 ${ISSUE_COMMENT_MAX} 个。`,
    };
  }
  return blank;
}

/** The longest title a session can have, counted as the server counts it: in characters as they are seen. */
const SESSION_TITLE_MAX = 200;

/**
 * A session's title, changed at the top of the session pane. Cleared, or left blank, it is none:
 * the server keeps no title and the page goes back to the Goal, or without one to the first line of
 * the first message that is not blank (session-card.ts sessionTitle).
 */
export function checkSessionTitle(text: string): FormCheck<'title'> {
  const length = [...text].length;
  if (length <= SESSION_TITLE_MAX) return { ok: true, invalid: [], hint: undefined };
  return {
    ok: false,
    invalid: ['title'],
    hint: `title 不能超过 ${SESSION_TITLE_MAX} 个字符，现在有 ${length} 个。`,
  };
}

/** The longest name a session can have, counted as the server counts it: in characters as they are seen. */
export const SESSION_NAME_MAX = 24;

/** No line break of any kind, as the server checks a name or a title. */
export const LINE_BREAK = /[\r\n\u2028\u2029]/;

/** The longest Goal a new session can have, counted as the server counts it: in characters as they are seen. */
export const SESSION_GOAL_MAX = 2000;

/**
 * A new session's Goal (kb/plans/2026-11-21-session-goals-and-issue-materials.md「新建 session 与快捷返工」):
 * needed, more than whitespace, at most 2000 characters; several lines are fine. Nothing is trimmed.
 */
export function checkSessionGoal(goal: string): FormCheck<'goal'> {
  const length = [...goal].length;
  if (goal !== '' && isBlank(goal)) return { ok: false, invalid: ['goal'], hint: 'Goal 不能只有空白。' };
  if (length > SESSION_GOAL_MAX)
    return { ok: false, invalid: ['goal'], hint: `Goal 不能超过 ${SESSION_GOAL_MAX} 个字符，现在有 ${length} 个。` };
  if (goal === '') return { ok: false, invalid: [], hint: '填写 Goal 才能开始。' };
  return { ok: true, invalid: [], hint: undefined };
}

/**
 * The new-session form (M1「新建会话」, the Goal's plan「新建 session 与快捷返工」): the Goal
 * (checkSessionGoal) and the first message are needed; the name may be left out, for the server to
 * give, and is otherwise one line of at most 24 characters. Blank text is marked. Every field with a
 * problem is marked, the hint tells the first one, the Goal's first; an empty Goal is asked for before
 * an empty first message. Nothing is trimmed.
 */
export function checkNewSession(form: { name: string; prompt: string; goal: string }): FormCheck<'goal' | 'name' | 'prompt'> {
  const problems: Array<['goal' | 'name' | 'prompt', string]> = [];
  const goal = checkSessionGoal(form.goal);
  if (goal.invalid.length > 0) problems.push(['goal', goal.hint!]);
  const nameLength = [...form.name].length;
  if (form.name !== '' && isBlank(form.name)) problems.push(['name', 'name 不能只有空白。']);
  else if (LINE_BREAK.test(form.name)) problems.push(['name', 'name 只能是一行。']);
  else if (nameLength > SESSION_NAME_MAX)
    problems.push(['name', `name 不能超过 ${SESSION_NAME_MAX} 个字符，现在有 ${nameLength} 个。`]);
  if (form.prompt !== '' && isBlank(form.prompt)) problems.push(['prompt', '第一条消息不能只有空白。']);
  if (problems.length > 0)
    return { ok: false, invalid: problems.map(([field]) => field), hint: problems[0]![1] };
  if (!goal.ok) return goal;
  if (form.prompt === '') return { ok: false, invalid: [], hint: '写好第一条消息才能新建。' };
  return { ok: true, invalid: [], hint: undefined };
}
