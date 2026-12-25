import { describe, expect, it } from 'vitest';
import type { IssueInput } from '../src/lib/api/types.ts';
import { checkIssue, checkIssueComment, checkMessage, checkRequirements, checkNewSession, checkSessionGoal, checkSessionTitle, issueRequest } from '../src/lib/forms.ts';

// The same rule as the server (kb/docs/server-api.md): text the user fills in needs at least one
// character that is not whitespace. The forms only judge; what is sent is exactly what was typed.

/** Spaces, line breaks, tabs, a no-break space and an ideographic space, alone and mixed. */
const BLANKS = [' ', '\n', '\t', ' \n\t \n', ' ', '　'];

const filled: IssueInput = {
  title: '登录接口',
  description: '给项目加上登录接口',
  workspace: 'main',
  planMode: false,
  extraRequirements: '',
  dependsOn: [],
};

describe('Issue 表单：有标题就能存为草稿，有描述才能启动', () => {
  it('标题和描述都有内容、额外验收要求没填时可以保存也可以启动，没有提示', () => {
    expect(checkIssue(filled)).toEqual({ ok: true, startable: true, invalid: [], hint: undefined });
  });

  it('只写了标题：可以存为草稿，不能启动，提示写了描述才能启动', () => {
    expect(checkIssue({ ...filled, description: '' })).toEqual({
      ok: true,
      startable: false,
      invalid: [],
      hint: '写了描述才能启动。',
    });
  });

  it('没写标题：不能保存也不能启动，不标红', () => {
    expect(checkIssue({ ...filled, title: '' })).toEqual({
      ok: false,
      startable: false,
      invalid: [],
      hint: '填了标题才能保存。',
    });
    expect(checkIssue({ ...filled, title: '', description: '' })).toEqual({
      ok: false,
      startable: false,
      invalid: [],
      hint: '填了标题就能保存，写了描述才能启动。',
    });
  });

  it.each(BLANKS)('标题只有空白（%j）时不能保存，标出标题并说明', (blank) => {
    expect(checkIssue({ ...filled, title: blank })).toEqual({
      ok: false,
      startable: false,
      invalid: ['title'],
      hint: '标题不能只有空白。',
    });
  });

  it.each(BLANKS)('描述只有空白（%j）时不能保存，提示不写就清空', (blank) => {
    expect(checkIssue({ ...filled, description: blank })).toEqual({
      ok: false,
      startable: false,
      invalid: ['description'],
      hint: '描述不能只有空白，不填就清空。',
    });
  });

  it.each(BLANKS)('额外验收要求只有空白（%j）时不能保存，提示不需要就清空', (blank) => {
    expect(checkIssue({ ...filled, extraRequirements: blank })).toEqual({
      ok: false,
      startable: false,
      invalid: ['extraRequirements'],
      hint: '额外验收要求不能只有空白，不填就清空。',
    });
  });

  it('几个字段同时只有空白时，全部标出，提示里一起列出', () => {
    expect(checkIssue({ ...filled, title: ' ', description: '\n', extraRequirements: '\t' })).toEqual({
      ok: false,
      startable: false,
      invalid: ['title', 'description', 'extraRequirements'],
      hint: '标题、描述和额外验收要求不能只有空白。',
    });
  });

  it('既有没填的又有只有空白的：先说只有空白的那个，它已经标红', () => {
    expect(checkIssue({ ...filled, title: '  ', description: '' })).toEqual({
      ok: false,
      startable: false,
      invalid: ['title'],
      hint: '标题不能只有空白。',
    });
  });

  it('首尾带空白但有内容的可以保存也可以启动', () => {
    const input = { ...filled, title: ' 登录 ', description: '\n  写接口\n\n', extraRequirements: ' 有测试 ' };
    expect(checkIssue(input)).toMatchObject({ ok: true, startable: true });
  });

  it('零宽字符不算空白（与 Server 相同的有意简化）', () => {
    expect(checkIssue({ ...filled, title: '​' }).ok).toBe(true);
  });
});

describe('已启动的 Issue 改额外验收要求', () => {
  it('可以清空（不要了），可以写；只有空白时不能保存，提示不需要就清空', () => {
    expect(checkRequirements('')).toEqual({ ok: true, invalid: [], hint: undefined });
    expect(checkRequirements(' 另交一份 HTML 报告\n')).toEqual({ ok: true, invalid: [], hint: undefined });
    for (const blank of BLANKS)
      expect(checkRequirements(blank)).toEqual({
        ok: false,
        invalid: ['extraRequirements'],
        hint: '额外验收要求不能只有空白，不填就清空。',
      });
  });
});

describe('Issue 表单提交的内容', () => {
  it('额外验收要求没填时发送 null，表示没有', () => {
    expect(issueRequest(filled).extraRequirements).toBeNull();
  });

  it('完成后自动验证照用户选的发出，不要额外验收要求', () => {
    expect(issueRequest({ ...filled, extraRequirements: '', verificationMode: 'auto' }).verificationMode).toBe('auto');
    expect(issueRequest({ ...filled, extraRequirements: ' 有测试 ', verificationMode: 'auto' }).verificationMode).toBe('auto');
    expect(issueRequest({ ...filled, extraRequirements: '', verificationMode: 'off' }).verificationMode).toBe('off');
  });

  it('用户写的内容一个字符都不改', () => {
    const input = { ...filled, title: ' 登录 ', description: '\n  写接口\n\n', extraRequirements: ' 有测试\n' };
    expect(issueRequest(input)).toEqual(input);
  });
});

describe('发消息：只有空白时不能发', () => {
  it('没有写时不能发，不提示', () => {
    expect(checkMessage('')).toEqual({ ok: false, invalid: [], hint: undefined });
  });

  it.each(BLANKS)('只有空白（%j）时不能发，标出输入框并说明', (blank) => {
    expect(checkMessage(blank)).toEqual({ ok: false, invalid: ['text'], hint: '消息不能只有空白。' });
  });

  it('首尾带空白但有内容的可以发', () => {
    expect(checkMessage('  继续\n')).toEqual({ ok: true, invalid: [], hint: undefined });
  });
});

describe('会话的 title：可以清空，不能超过 200 个字符（和 Server 一样按看到的字符数）', () => {
  it('清空或只有空白可以保存：Server 当作没有 title，界面退回显示第一条消息的第一行', () => {
    expect(checkSessionTitle('')).toEqual({ ok: true, invalid: [], hint: undefined });
    expect(checkSessionTitle('   ')).toEqual({ ok: true, invalid: [], hint: undefined });
  });

  it('200 个字符以内可以保存，emoji 算一个', () => {
    expect(checkSessionTitle('修正登录失败的计数').ok).toBe(true);
    expect(checkSessionTitle('字'.repeat(200)).ok).toBe(true);
    expect(checkSessionTitle('🔒'.repeat(200)).ok).toBe(true);
  });

  it('超过 200 个字符不能保存，说现在有多少个', () => {
    expect(checkSessionTitle('字'.repeat(201))).toEqual({
      ok: false,
      invalid: ['title'],
      hint: 'title 不能超过 200 个字符，现在有 201 个。',
    });
  });
});

describe('新建会话的 Goal checkSessionGoal：必填、不能只有空白、最多 2000 个字符', () => {
  it('写了就行：多行、首尾空白、像变量的文字都照收，2000 个字符正好', () => {
    for (const goal of ['只验证导出 CSV 的列顺序', ' 第一行\n{{issueTitle}}\n ', '改'.repeat(2000), '😀'.repeat(2000)])
      expect(checkSessionGoal(goal)).toEqual({ ok: true, invalid: [], hint: undefined });
  });

  it('空着：不能开始，不标红，说要填', () => {
    expect(checkSessionGoal('')).toEqual({ ok: false, invalid: [], hint: '填写 Goal 才能开始。' });
  });

  it.each(BLANKS)('只有空白（%j）：标出来', (blank) => {
    expect(checkSessionGoal(blank)).toEqual({ ok: false, invalid: ['goal'], hint: 'Goal 不能只有空白。' });
  });

  it('超过 2000 个字符（按看到的字符数，和 Server 一样）：拒绝，说现在有多少', () => {
    expect(checkSessionGoal('改'.repeat(2001))).toEqual({
      ok: false,
      invalid: ['goal'],
      hint: 'Goal 不能超过 2000 个字符，现在有 2001 个。',
    });
    expect(checkSessionGoal('😀'.repeat(2001)).ok).toBe(false);
  });

  it('checkNewSession 一起查 Goal，Goal 的问题先说；Goal 空着先说要填 Goal', () => {
    const form = { name: 'rework', prompt: 'Goal: 改计数', goal: '改计数' };
    expect(checkNewSession(form)).toEqual({ ok: true, invalid: [], hint: undefined });
    expect(checkNewSession({ ...form, goal: '' })).toEqual({ ok: false, invalid: [], hint: '填写 Goal 才能开始。' });
    expect(checkNewSession({ ...form, goal: '', prompt: '' })).toEqual({ ok: false, invalid: [], hint: '填写 Goal 才能开始。' });
    expect(checkNewSession({ ...form, goal: ' ', name: ' ' })).toEqual({
      ok: false,
      invalid: ['goal', 'name'],
      hint: 'Goal 不能只有空白。',
    });
    expect(checkNewSession({ ...form, goal: '改'.repeat(2001) })).toEqual({
      ok: false,
      invalid: ['goal'],
      hint: 'Goal 不能超过 2000 个字符，现在有 2001 个。',
    });
    expect(checkNewSession({ ...form, goal: '改'.repeat(2000) }).ok).toBe(true);
  });
});

describe('新建会话的表单 checkNewSession：Goal 和第一条消息必填，Name 可以不填，规则和 Server 的一样', () => {
  const form = { name: 'rework', prompt: '前面的工作没有达到要求。', goal: '改计数' };

  it('Goal 和第一条消息都有字：可以新建，没有提示；Name 不填也行（Server 起名）', () => {
    expect(checkNewSession(form)).toEqual({ ok: true, invalid: [], hint: undefined });
    expect(checkNewSession({ ...form, name: '' })).toEqual({ ok: true, invalid: [], hint: undefined });
  });

  it('第一条消息空着（连 Goal: 都删了）：不能新建，不标红，说要写第一条消息', () => {
    expect(checkNewSession({ ...form, prompt: '' })).toEqual({ ok: false, invalid: [], hint: '写好第一条消息才能新建。' });
  });

  it.each(BLANKS)('只有空白（%j）：标出是哪一项', (blank) => {
    expect(checkNewSession({ ...form, name: blank })).toEqual({
      ok: false,
      invalid: ['name'],
      hint: 'name 不能只有空白。',
    });
    expect(checkNewSession({ ...form, prompt: blank })).toEqual({
      ok: false,
      invalid: ['prompt'],
      hint: '第一条消息不能只有空白。',
    });
  });

  it('name 最多 24 个字符，按看到的字符数（emoji 算一个），超了说现在有多少个', () => {
    expect(checkNewSession({ ...form, name: 'n'.repeat(24) }).ok).toBe(true);
    expect(checkNewSession({ ...form, name: '🔒'.repeat(24) }).ok).toBe(true);
    expect(checkNewSession({ ...form, name: 'n'.repeat(25) })).toEqual({
      ok: false,
      invalid: ['name'],
      hint: 'name 不能超过 24 个字符，现在有 25 个。',
    });
  });

  it('Name 只能是一行（任何换行都不行）', () => {
    for (const name of ['a\nb', 'a\rb', 'a\u2028b'])
      expect(checkNewSession({ ...form, name })).toEqual({ ok: false, invalid: ['name'], hint: 'name 只能是一行。' });
  });

  it('几项都有问题时全部标出，提示说第一项', () => {
    expect(checkNewSession({ name: ' ', prompt: ' ', goal: '\n' })).toEqual({
      ok: false,
      invalid: ['goal', 'name', 'prompt'],
      hint: 'Goal 不能只有空白。',
    });
  });

  it('不裁剪：首尾空白不影响判断', () => {
    expect(checkNewSession({ name: ' rework ', prompt: '\n修一下\n', goal: ' 改计数\n' }).ok).toBe(true);
  });
});

describe('取消、搁置时的评论：可以不填，不能只有空白，不超过 8192 个字符', () => {
  it('留空可以发（不带评论）', () => {
    expect(checkIssueComment('')).toEqual({ ok: true, invalid: [], hint: undefined });
  });
  it('只有空白标红、不能发', () => {
    for (const blank of BLANKS) {
      const result = checkIssueComment(blank);
      expect(result.ok).toBe(false);
      expect(result.invalid).toEqual(['comment']);
      expect(result.hint).toContain('不能只有空白');
    }
  });
  it('有内容就能发，前后的空白不裁', () => {
    expect(checkIssueComment('  等 #50 合并后再回来  \n').ok).toBe(true);
  });
  it('8192 个字符正好可以，多一个就不行', () => {
    expect(checkIssueComment('字'.repeat(8192)).ok).toBe(true);
    const over = checkIssueComment('字'.repeat(8193));
    expect(over).toMatchObject({ ok: false, invalid: ['comment'] });
    expect(over.hint).toContain('8193');
    expect(over.hint).toContain('8192');
  });
});

it('独立评论必填，只有空白与超过 8192 个字符都不能发表', () => {
  const required = { optional: false };
  expect(checkIssueComment('', required)).toMatchObject({ ok: false, invalid: [] });
  expect(checkIssueComment(' \n ', required).ok).toBe(false);
  expect(checkIssueComment('字'.repeat(8192), required).ok).toBe(true);
  expect(checkIssueComment('字'.repeat(8193), required).ok).toBe(false);
});
