import { describe, expect, it } from 'vitest';
import type { ActivityDataByKind, ActivityKind, ActivitySubjectByKind, IssueActivity, IssueCreator, IssueEditChange, KnownIssueActivity, Question } from '@vibench/http';
import { type Actor, activityDisplay, activityTimeline, actorName, actorOf, deedOf, gistOf, hasEarlierHistory, messageOriginNote, namesSession, newestActivities, plainPreview, shapeOf, waitingVerb } from '../src/lib/activities.ts';
import { at } from './support/items.ts';
import { deckExample } from '../../../packages/http/test/fixtures/deck.ts';

const base = { id: 'act_1', issueId: 'iss_1', sessionId: 'ses_old', sessionItemId: 42, attention: null, createdAt: at(1), updatedAt: at(1) };
function activity<K extends ActivityKind>(kind: K, data: ActivityDataByKind[K], subject?: K extends keyof ActivitySubjectByKind ? ActivitySubjectByKind[K] : never): KnownIssueActivity {
  return { ...base, kind, data, ...(subject && { subject }) } as KnownIssueActivity;
}
const agentAuthor = (issueId: string, issueNumber: number): IssueCreator => ({ type: 'agent', issueId, issueNumber, sessionId: 'ses_x', sessionName: '执行' });
const clientAuthor: IssueCreator = { type: 'client', clientId: 'clc_1', name: 'demo-mbp · claude' };
const question: Question = { id: 'q1', question: '选哪一个？', header: '方案', multiSelect: true, options: [{ label: 'A', description: '快' }, { label: 'B', description: '稳' }], allowCustom: true, isBlocking: true };

describe('Timeline 显示映射', () => {
  it.each(['answered', 'cancelled'])('提问已 %s 时忽略仍开着的关注区间，保留已结束的等待时长', (state) => {
    const asked = activity(
      'question',
      { requestId: 'r', count: 1 },
      { state, questions: [{ question }], viaMessage: false },
    );
    const attention = { since: at(1), until: null, outcome: null };
    expect(activityDisplay({ ...asked, attention }).attention).toBeNull();
    expect(
      activityDisplay({ ...asked, attention: { ...attention, until: at(2), outcome: 'handled' } }).attention?.state,
    ).toBe('handled');
  });
  it('提问前的回复从正文条目读全文，提问自身仍定位到请求', () => {
    const asked = activity('question', { requestId: 'r', count: 1 }, {
      state: 'answered', questions: [{ question }], viaMessage: false,
      reply: { itemId: 40, excerpt: '开头', length: 350 },
    });
    expect(activityDisplay(asked)).toMatchObject({
      sessionTarget: { sessionId: 'ses_old', itemId: 42 },
      content: { reply: { excerpt: '开头', length: 350, truncated: true, fullTextTarget: { sessionId: 'ses_old', itemId: 40 } } },
    });
    expect(activityDisplay({ ...asked, sessionId: null }).content).toMatchObject({ reply: { fullTextTarget: null } });
  });

  it('交方案是 Agent 的动态，指向提交会话，文字为交了验证方案', () => {
    const shown = activityDisplay({ ...activity('verification_plan_uploaded', {}), sessionItemId: null });
    expect(shown.title).toBe('交了验证方案');
    expect(actorOf(shown)).toBe('agent');
    expect(deedOf(shown)).toBe('交了验证方案');
    expect(shown.sessionTarget).toEqual({ sessionId: 'ses_old', itemId: null });
  });
  it('创建显示发生时的标题，并提供原文展开数据', () => {
    const data = { title: ' 原标题 ', description: ' 描述\n第二行 ', extraRequirements: ' 标准 ' };
    expect(activityDisplay(activity('created', data))).toMatchObject({ title: '创建', at: at(1), content: { type: 'created', ...data } });
  });

  it('命令行建的 Issue 带着创建来源的快照：客户端，或别的 Issue 的会话', () => {
    const data = { title: '导出', description: 'd', extraRequirements: null };
    expect(activityDisplay(activity('created', { ...data, by: clientAuthor })).content).toEqual({ type: 'created', ...data, by: clientAuthor });
    expect(activityDisplay(activity('created', { ...data, by: agentAuthor('iss_7', 7) })).content).toEqual({ type: 'created', ...data, by: agentAuthor('iss_7', 7) });
  });

  it('本 Issue 的会话建了别的 Issue：标题「建了 Issue」，内容是新 Issue 的快照', () => {
    const data = { issueId: 'iss_12', issueNumber: 12, title: ' 拆出来的导出 ', sessionId: 'ses_x', sessionName: '执行' };
    const shown = activityDisplay({ ...activity('issue_created', data), sessionId: null, sessionItemId: null });
    expect(shown).toMatchObject({ title: '建了 Issue', content: { type: 'issue_created', ...data }, sessionTarget: null });
  });

  it('客户端写的评论不算别的 Issue 的', () => {
    expect(activityDisplay(activity('comment', { text: 'x', author: clientAuthor })).content).toMatchObject({ type: 'comment', elsewhere: false, author: clientAuthor });
  });

  it('一次编辑列出短字段旧→新，长字段保留前后原文', () => {
    const shown = activityDisplay(activity('edited', { changes: [
      { field: 'title', before: ' 旧 ', after: ' 新 ' },
      { field: 'agent', before: 'claude', after: 'codex' },
      { field: 'description', before: ' 旧描述\n ', after: ' 新描述\n ' },
      { field: 'extraRequirements', before: null, after: ' 标准 ' },
    ] }));
    expect(shown.content).toEqual({ type: 'edited', changes: [
      { change: { field: 'title', before: ' 旧 ', after: ' 新 ' }, label: '标题', expandable: false, summary: '标题： 旧  →  新 ' },
      { change: { field: 'agent', before: 'claude', after: 'codex' }, label: 'Agent', expandable: false, summary: 'Agent：Claude Code → Codex' },
      { change: { field: 'description', before: ' 旧描述\n ', after: ' 新描述\n ' }, label: '描述', expandable: true, summary: '修改了描述' },
      { change: { field: 'extraRequirements', before: null, after: ' 标准 ' }, label: '额外验收要求', expandable: true, summary: '修改了额外验收要求' },
    ] });
  });

  it('编辑覆盖模型、effort、plan mode、工作区和依赖快照，不查询当前标题', () => {
    const shown = activityDisplay(activity('edited', { changes: [
      { field: 'model', before: 'm1', after: 'm2' },
      { field: 'effort', before: null, after: 'high' },
      { field: 'planMode', before: false, after: true },
      { field: 'workspace', before: 'main', after: 'worktree' },
      { field: 'dependsOn', before: [], after: [{ id: 'dep_1', title: '当时标题' }] },
    ] }));
    expect(shown.content.type).toBe('edited');
    if (shown.content.type !== 'edited') throw new Error('expected edits');
    expect(shown.content.changes.map(c => c.summary)).toEqual(['Model：m1 → m2', 'Effort：未设置 → high', 'Plan mode：关闭 → 开启', '工作区：主工作区 → 独立工作区', '依赖：无 → 当时标题']);
    expect(shown.content.changes[4]!.change.after).toEqual([{ id: 'dep_1', title: '当时标题' }]);
  });

  it('草稿改了初始会话的类型、设计 skill：记成「初始会话」「设计 skill」，类型写显示名，不认识的类型原样', () => {
    // The server records them with planMode (session-kinds spec A「Issue 上怎么显示」).
    const changes: IssueEditChange[] = [
      { field: 'initialKind', before: 'default', after: 'planning' },
      { field: 'designSkills', before: true, after: false },
      { field: 'initialKind', before: 'design', after: 'future' },
    ];
    const shown = activityDisplay(activity('edited', { changes }));
    if (shown.content.type !== 'edited') throw new Error('expected edits');
    expect(shown.content.changes.map((c) => [c.label, c.summary])).toEqual([
      ['初始会话', '初始会话：默认 → 规划'],
      ['设计 skill', '设计 skill：开启 → 关闭'],
      ['初始会话', '初始会话：设计 → future'],
    ]);
  });

  it('附件的变化写出添加和删除了哪些，名字原样', () => {
    const shown = activityDisplay(activity('edited', { changes: [
      { field: 'attachments', before: ['a.png', 'b.log'], after: ['b.log', 'c.png', 'd.pdf'] },
      { field: 'attachments', before: [], after: ['a.png'] },
      { field: 'attachments', before: ['a.png'], after: [] },
    ] }));
    if (shown.content.type !== 'edited') throw new Error('expected edits');
    expect(shown.content.changes.map(c => [c.label, c.expandable, c.summary])).toEqual([
      ['附件', false, '附件：添加 c.png、d.pdf；删除 a.png'],
      ['附件', false, '附件：添加 a.png'],
      ['附件', false, '附件：删除 a.png'],
    ]);
  });

  it('未知 Agent 和工作区保留值，不回退到 Claude 或主工作区', () => {
    const shown = activityDisplay(activity('edited', { changes: [
      { field: 'agent', before: 'codex', after: 'future' },
      { field: 'agent', before: 'agy', after: 'pi' },
      { field: 'workspace', before: 'main', after: 'remote' },
    ] }));
    if (shown.content.type !== 'edited') throw new Error('expected edits');
    expect(shown.content.changes.map(c => c.summary)).toEqual(['Agent：Codex → future', 'Agent：Antigravity → Pi', '工作区：主工作区 → remote']);
  });

  it.each([
    ['start', '启动'], ['retry', '重试'], ['resume', '恢复'], ['auto_resume', '自动恢复'],
  ] as const)('会话 %s 使用快照配置与真实定位字段', (trigger, triggerLabel) => {
    const shown = activityDisplay(activity('session_started', { phase: 'planning', trigger, agent: 'codex', model: 'snapshot-model', effort: 'high', text: ' 原恢复消息 ' }));
    expect(shown.sessionTarget).toEqual({ sessionId: 'ses_old', itemId: 42 });
    expect(shown.content).toMatchObject({ type: 'session_started', sessionName: 'planning', triggerLabel, text: ' 原恢复消息 ', configuration: { agent: 'codex', model: 'snapshot-model', effort: 'high', label: 'Codex · snapshot-model · high' } });
    expect(shown.notes).toEqual([]);
  });

  it('自动恢复把 Continue. 标为 Server 来源，不变成用户消息', () => {
    const shown = activityDisplay(activity('session_started', { phase: 'execution', trigger: 'auto_resume', agent: 'claude', model: null, effort: null, continued: true }));
    expect(shown.content).toMatchObject({ sessionName: 'execution', configuration: { model: null, effort: null, label: 'Claude Code · 配置未知' } });
    expect(shown.notes).toEqual([{ origin: 'auto_resume', text: 'Server 代发了 Continue.' }]);
  });

  it('会话开始：写会话的 name，原样；有名字之前记下的活动只有阶段，阶段就是当时的名字', () => {
    const merge = activityDisplay(activity('session_started', { name: 'merge', trigger: 'start', agent: 'claude', model: 'claude-opus-5-5', effort: 'high' }));
    expect(merge.content).toMatchObject({ type: 'session_started', sessionName: 'merge', triggerLabel: '启动' });
    const own = activityDisplay(activity('session_started', { name: '返工 rework', trigger: 'start', agent: 'claude', model: null, effort: null }));
    expect(own.content).toMatchObject({ sessionName: '返工 rework' });
    const old = activityDisplay(activity('session_started', { phase: 'merge', trigger: 'start', agent: 'claude', model: null, effort: null }));
    expect(old.content).toMatchObject({ sessionName: 'merge' });
  });

  it('每题一行问题→回答，保留全部选项、自填原文和整体想法', () => {
    const shown = activityDisplay(activity('question', { requestId: 'req_actual', count: 2 }, { state: 'answered', questions: [
      { question, answer: { labels: ['A', 'B'], custom: ' 自填\n说明 ' } },
      { question: { ...question, id: 'q2', question: '下一题' } },
    ], comment: ' 整体想法 ', viaMessage: false }));
    expect(shown.content).toMatchObject({ type: 'question', requestId: 'req_actual', count: 2, state: 'answered', comment: ' 整体想法 ', rows: [
      { question, answer: { labels: ['A', 'B'], custom: ' 自填\n说明 ' }, answerText: 'A、B； 自填\n说明 ', line: '选哪一个？ → A、B； 自填\n说明 ' },
      { answerText: '未回答', line: '下一题 → 未回答' },
    ] });
  });

  it.each([['pending', '等你回答'], ['cancelled', '已关闭'], ['answered', '未回答'], ['future', 'future']])('无答案的 %s 提问显示 %s', (state, answerText) => {
    const shown = activityDisplay(activity('question', { requestId: 'r', count: 1 }, { state, questions: [{ question }], viaMessage: false }));
    expect(shown.content).toMatchObject({ rows: [{ answerText }] });
  });

  it('viaMessage 只标 Server 回答来源，发送失败仍显示等待', () => {
    const shown = activityDisplay(activity('question', { requestId: 'r', count: 1 }, { state: 'pending', questions: [{ question }], viaMessage: true }));
    expect(shown.content).toMatchObject({ rows: [{ answerText: '等你回答' }], viaMessage: true });
    expect(shown.notes).toEqual([{ origin: 'question_answer', text: 'Server 将回答作为消息发送' }]);
  });

  it('不可读历史问题不凭 count 伪造题目或答案', () => {
    expect(activityDisplay(activity('question', { requestId: 'r', count: 3 }, { state: 'pending', questions: [], viaMessage: false })).content).toMatchObject({ count: 3, rows: [] });
  });

  it.each([
    ['pending', '等待审阅'], ['revised', '已发回 3 条批注'], ['executed', '已执行'], ['cancelled', '已作废'], ['closed', '已关闭（结果未记录）'], ['future', 'future'],
  ])('plan %s 使用实时版本结果，提供结构化审阅定位', (state, result) => {
    const comment = ' 原整体意见\n' + '长'.repeat(350);
    const shown = activityDisplay(activity('plan_version', { versionId: 'iiv_real', itemId: 'ii_real', version: 7, title: '原 plan 标题' }, { state, annotationCount: 3, comment }));
    expect(shown.planTarget).toEqual({ issueId: 'iss_1', itemId: 'ii_real', version: 7 });
    expect(shown.content).toMatchObject({ type: 'plan_version', versionId: 'iiv_real', version: 7, title: '原 plan 标题', state, result, annotationCount: 3, comment, commentExcerpt: comment.slice(0, 300) });
  });

  it('等待中的批注草稿不能显示成已发回，也不虚构 plan_review origin', () => {
    const shown = activityDisplay(activity('plan_version', { versionId: 'v', itemId: 'i', version: 1, title: null }, { state: 'pending', annotationCount: 4 }));
    expect(shown.content).toMatchObject({ result: '等待审阅', title: null });
    expect(shown.notes).toEqual([]);
  });

  it('执行 plan 用执行配置快照，链接到执行会话与首条消息', () => {
    const shown = activityDisplay({ ...activity('plan_executed', { versionId: 'v', itemId: 'i', version: 2, agent: 'codex', model: 'm', effort: 'low' }), sessionId: 'ses_execution', sessionItemId: 99 });
    expect(shown.content).toMatchObject({ type: 'plan_executed', version: 2, configuration: { label: 'Codex · m · low' } });
    expect(shown.sessionTarget).toEqual({ sessionId: 'ses_execution', itemId: 99 });
    expect(shown.planTarget).toEqual({ issueId: 'iss_1', itemId: 'i', version: 2 });
  });

  it('Agent 回复只显示快照摘录，全文从真实条目读取', () => {
    const shown = activityDisplay(activity('agent_reply', { excerpt: ' 原回复\n ', length: 500 }));
    expect(shown.content).toEqual({ type: 'text', excerpt: ' 原回复\n ', length: 500, truncated: true, fullTextTarget: { sessionId: 'ses_old', itemId: 42 } });
  });

  it.each([['pending', '发送中'], ['delivered', '已送达'], ['failed', '发送失败'], ['unknown', '送达未知'], ['future', 'future']])('用户消息 %s 由 subject 决定', (delivery, deliveryLabel) => {
    expect(activityDisplay(activity('user_message', { excerpt: ' 你好 ', length: 4 }, { delivery })).content).toMatchObject({ type: 'text', excerpt: ' 你好 ', truncated: false, delivery, deliveryLabel });
  });

  it('无条目时不造全文接口定位，会话链接仍可用', () => {
    const shown = activityDisplay({ ...activity('agent_reply', { excerpt: 'x', length: 10 }), sessionItemId: null });
    expect(shown.sessionTarget).toEqual({ sessionId: 'ses_old', itemId: null });
    expect(shown.content).toMatchObject({ fullTextTarget: null });
    expect(activityDisplay({ ...activity('interrupt', {}), sessionId: null }).sessionTarget).toBeNull();
    expect(activityDisplay({ ...activity('interrupt', {}), sessionItemId: 0 }).sessionTarget?.itemId).toBe(0);
  });

  it('打断失败保留原始错误；错误事件给出首行与完整原文', () => {
    const text = ' 原始错误\r\n第二行\n ';
    expect(activityDisplay(activity('interrupt', { error: text })).content).toEqual({ type: 'interrupt', error: text });
    expect(activityDisplay(activity('error', { text })).content).toEqual({ type: 'error', text, firstLine: ' 原始错误' });
  });

  it.each([
    ['recently_resumed', '5 分钟内已经自动恢复过一次'], ['auto_resume_off', '自动恢复没有开启'], ['session_lost', 'Dispatcher 找不到这个会话的进程'],
  ] as const)('中断说明 %s', (notResumed, reason) => {
    expect(activityDisplay(activity('session_interrupted', { notResumed })).content).toMatchObject({ reason, notResumed });
  });

  it.each([
    ['worktree_missing', '自动恢复失败：worktree 的目录不在了'],
    ['agent_not_authenticated', '自动恢复失败：agent_not_authenticated'],
  ] as const)('自动恢复的预检没过，note 是 startError 的 code：%s（KI-85）', (notResumed, reason) => {
    expect(activityDisplay(activity('session_interrupted', { notResumed })).content).toMatchObject({ reason, notResumed });
  });

  it('自动恢复失败是设备自己的错误：和待你处理说得一样，带上那条会话所在设备的名字（动态没有原文，位置不知道）', () => {
    const sessions = [{ id: 'ses_old', source: 'manual', deviceId: 'dsp_sub', agent: 'claude' }];
    const devices = [{ id: 'dsp_macmini', name: 'Atlas' }, { id: 'dsp_sub', name: 'Orbit' }];
    const reasonOf = (notResumed: string, known = devices) =>
      activityTimeline([activity('session_interrupted', { notResumed })], sessions, known).entries[0]!.content;
    expect(reasonOf('privacy_pending')).toMatchObject({ reason: '自动恢复失败：Orbit 在等你允许 vibench 访问受保护的位置' });
    expect(reasonOf('internal_error')).toMatchObject({ reason: '自动恢复失败：Orbit 上出了意外错误' });
    expect(reasonOf('agent_timeout')).toMatchObject({ reason: '自动恢复失败：Orbit 上的 Claude Code 没有按时答复' });
    expect(reasonOf('privacy_pending', [])).toMatchObject({ reason: '自动恢复失败：设备在等你允许 vibench 访问受保护的位置' });
    expect(reasonOf('worktree_missing')).toMatchObject({ reason: '自动恢复失败：worktree 的目录不在了' });
  });

  it('中断没有 note 时显示已知事实，不假定已自动恢复或失败', () => {
    expect(activityDisplay(activity('session_interrupted', {})).content).toEqual({ type: 'session_interrupted', reason: '会话随 Dispatcher 中断' });
  });

  it.each([['accepted', '确认通过'], ['cancelled', '取消'], ['reopened', '重新打开']] as const)('%s 使用事件时间', (kind, title) => {
    expect(activityDisplay(activity(kind, {}))).toMatchObject({ title, at: at(1), content: { type: 'operation' } });
  });

  it('确认通过按阶段：进入 To Merge 仍叫确认通过，合并后自动完成叫合并成功', () => {
    expect(activityDisplay(activity('accepted', { stage: 'to_merge' }))).toMatchObject({ title: '确认通过', content: { type: 'operation', stage: 'to_merge' } });
    expect(activityDisplay(activity('accepted', { stage: 'merged' }))).toMatchObject({ title: '合并成功', content: { type: 'operation', stage: 'merged' } });
    expect(activityDisplay(activity('accepted', {})).content).toEqual({ type: 'operation' });
  });

  it('完成（direct）：结束时没有验证结论，标题和句子写完成；没有 direct 的旧动态仍是确认通过', () => {
    const done = activityDisplay(activity('accepted', { direct: true }));
    expect(done).toMatchObject({ title: '完成', content: { type: 'operation', direct: true } });
    expect(deedOf(done)).toBe('完成了 Issue');
    const toMerge = activityDisplay(activity('accepted', { stage: 'to_merge', direct: true }));
    expect(toMerge).toMatchObject({ title: '完成', content: { type: 'operation', stage: 'to_merge', direct: true } });
    expect(deedOf(toMerge)).toBe('完成，进入 To Merge 等待合并');
    expect(actorOf(toMerge)).toBe('you');
    const old = activityDisplay(activity('accepted', {}));
    expect(old.title).toBe('确认通过');
    expect(deedOf(old)).toBe('确认通过了 Issue');
    expect(deedOf(activityDisplay(activity('accepted', { stage: 'to_merge' })))).toBe('确认通过，进入 To Merge 等待合并');
  });

  it('验证结论写显示名：通过、不通过、待你确认，和验证记录的结论标记同一份；不认识的原样', () => {
    const deed = (verdict: string) => deedOf(activityDisplay(activity('verification_submitted', { number: 1, verdict })));
    expect(['pass', 'fail', 'needs_user', 'future'].map(deed)).toEqual([
      '交上了验证结论：通过', '交上了验证结论：不通过', '交上了验证结论：待你确认', '交上了验证结论：future',
    ]);
  });

  it('搁置使用发生时原因，未知原因保留', () => {
    expect(activityDisplay(activity('shelved', { reason: 'question' })).content).toEqual({ type: 'shelved', reason: 'question', reasonLabel: '提问' });
    expect(activityDisplay(activity('shelved', { reason: 'future' })).content).toMatchObject({ reasonLabel: 'future' });
  });

  it('未来 kind 保留原数据、subject、链接和关注，不冒充已实现交付物', () => {
    const future: IssueActivity = { ...base, kind: 'artifact_submitted', data: { path: 'a' }, subject: { state: 'future' }, attention: { since: at(1), until: null, outcome: null } };
    expect(activityDisplay(future)).toMatchObject({ title: 'artifact_submitted', content: { type: 'unknown', data: future.data, subject: future.subject }, sessionTarget: { sessionId: 'ses_old', itemId: 42 }, attention: { state: 'waiting', label: '等你' } });
  });

  it('读取到真实会话消息后按 origin 标来源，未标来源的消息保持用户原文', () => {
    expect(messageOriginNote(undefined)).toBeNull();
    expect(messageOriginNote('plan_review')).toEqual({ origin: 'plan_review', text: 'Server 将 plan 批注作为消息发送' });
    expect(messageOriginNote('future')).toEqual({ origin: 'future', text: 'Server 代发了一条消息（future）' });
    expect(messageOriginNote('merge')).toEqual({ origin: 'merge', text: '按合并提示词生成的消息' });
    expect(messageOriginNote('verification')).toEqual({ origin: 'verification', text: '按验证提示词生成的消息' });
    expect(messageOriginNote('review')).toEqual({ origin: 'review', text: '按 Code Review 提示词生成的消息' });
    expect(activityDisplay(activity('user_message', { excerpt: '用户原文', length: 4 }, { delivery: 'delivered' })).notes).toEqual([]);
  });

  it('设计、执行、规划会话的第一条消息由提示词生成，各写哪个提示词', () => {
    expect(messageOriginNote('design')).toEqual({ origin: 'design', text: '按设计提示词生成的消息' });
    expect(messageOriginNote('execute')).toEqual({ origin: 'execute', text: '按执行提示词生成的消息' });
    expect(messageOriginNote('planning')).toEqual({ origin: 'planning', text: '按规划提示词生成的消息' });
  });

  it('后台任务等满时限被停掉前，Server 代发的那条消息', () => {
    expect(messageOriginNote('background_timeout')).toEqual({ origin: 'background_timeout', text: 'Server 代发了后台任务超时被停止的消息' });
  });

  it('额度用完：Claude 原文、窗口和重置时间，以及当时定下的下一步', () => {
    const hit = new Date(2026, 9, 21, 16, 54);
    const local = (hours: number, minutes: number) => new Date(2026, 9, 21, hours, minutes).toISOString();
    const at = { createdAt: hit.toISOString(), updatedAt: hit.toISOString() };
    const auto = { ...activity('usage_limit', { text: "You've hit your session limit · resets 5pm (Asia/Singapore)", resetsAt: local(17, 0), window: 'five_hour', continueAt: local(17, 1), manualReason: null }), ...at };
    expect(activityDisplay(auto)).toMatchObject({
      title: '额度用完',
      sessionTarget: { sessionId: 'ses_old', itemId: 42 },
      content: { type: 'usage_limit', text: "You've hit your session limit · resets 5pm (Asia/Singapore)", facts: '5 小时额度 · 17:00 重置', next: '约 17:01 自动继续' },
    });
    const manual = { ...activity('usage_limit', { text: 'You\'ve hit your weekly limit', resetsAt: null, window: null, continueAt: null, manualReason: 'reset_unknown' }), ...at };
    expect(activityDisplay(manual).content).toMatchObject({ facts: '不知道重置时间', next: '需要手动继续：不知道重置时间' });
  });

  it('额度继续：自动和手动分开，说明是否恢复了会话，标明是 Server 代发', () => {
    const cases = [
      [{ by: 'auto', resumed: false }, '自动继续', '额度已重置，已让 Agent 继续', 'usage_limit_auto'],
      [{ by: 'auto', resumed: true }, '自动继续', '额度已重置，已恢复会话让 Agent 继续', 'usage_limit_auto'],
      [{ by: 'manual', resumed: false }, '手动继续', '你点了继续，已让 Agent 继续', 'usage_limit_manual'],
      [{ by: 'manual', resumed: true }, '手动继续', '你点了继续，已恢复会话让 Agent 继续', 'usage_limit_manual'],
    ] as const;
    for (const [data, title, summary, origin] of cases) {
      const shown = activityDisplay(activity('usage_limit_continued', data));
      expect(shown).toMatchObject({ title, content: { type: 'usage_limit_continued', ...data, summary } });
      expect(shown.notes.map(note => note.origin)).toEqual([origin]);
    }
  });

  it('取消自动继续是你的一个操作，没有别的内容', () => {
    expect(activityDisplay(activity('usage_limit_auto_cancelled', {}))).toMatchObject({ title: '取消自动继续', content: { type: 'operation' } });
  });

  it('额度继续的两种代发消息有自己的说明', () => {
    expect(messageOriginNote('usage_limit_auto')).toEqual({ origin: 'usage_limit_auto', text: 'Server 代发了额度重置后的继续消息' });
    expect(messageOriginNote('usage_limit_manual')).toEqual({ origin: 'usage_limit_manual', text: 'Server 代你发了继续消息' });
  });

  it('未知 kind 即使与对象原型同名也不被当成已知映射', () => {
    const a: IssueActivity = { ...base, kind: 'constructor', data: {} };
    expect(activityDisplay(a)).toMatchObject({ title: 'constructor', content: { type: 'unknown', data: {} } });
  });
});

describe('Timeline 关注区间与排序', () => {
  it('无关注不画标记，仍等待显示等你', () => {
    const a = activity('agent_reply', { excerpt: '完成', length: 2 });
    expect(activityDisplay(a).attention).toBeNull();
    expect(activityDisplay({ ...a, attention: { since: at(1), until: null, outcome: null } }).attention).toMatchObject({ state: 'waiting', label: '等你' });
  });

  it('处理后等待时长固定在 until，不依赖客户端 now 或 updatedAt', () => {
    const a = { ...activity('interrupt', {}), updatedAt: at(9999), attention: { since: at(1), until: at(1501), outcome: 'handled' } };
    expect(activityDisplay(a).attention).toEqual({ state: 'handled', since: at(1), until: at(1501), durationMs: 1500000, label: '等了 25 分钟' });
  });

  it('搁置显示已搁置；倒退区间钳制为零', () => {
    const a = activity('interrupt', {});
    expect(activityDisplay({ ...a, attention: { since: at(1), until: at(3), outcome: 'shelved' } }).attention).toMatchObject({ state: 'shelved', label: '已搁置' });
    expect(activityDisplay({ ...a, attention: { since: at(5), until: at(1), outcome: 'handled' } }).attention).toMatchObject({ durationMs: 0, label: '等了不到 1 分钟' });
  });

  it('未知关注结果不冒充已处理；关闭但无结果的区间也保留', () => {
    const a = activity('interrupt', {});
    expect(activityDisplay({ ...a, attention: { since: at(1), until: at(2), outcome: 'future' } }).attention).toMatchObject({ state: 'unknown', label: 'future' });
    expect(activityDisplay({ ...a, attention: { since: at(1), until: at(2), outcome: null } }).attention).toMatchObject({ state: 'unknown', label: '关注已结束' });
  });

  it('按发生时间新的在上，同毫秒逆写入序，更新 subject 不改位置，不修改输入', () => {
    const a = activity('interrupt', {});
    const input = [{ ...a, id: 'old', createdAt: at(0), updatedAt: at(999) }, { ...a, id: 'z' }, { ...a, id: 'a' }, { ...a, id: 'new', createdAt: at(2) }];
    const original = structuredClone(input);
    expect(newestActivities(input).map(a => a.id)).toEqual(['new', 'a', 'z', 'old']);
    expect(newestActivities(input).map(a => a.id)).toEqual(['new', 'a', 'z', 'old']);
    expect(input).toEqual(original);
    expect(newestActivities([input[3]!, input[0]!, input[1]!, input[2]!]).map(a => a.id)).toEqual(['new', 'a', 'z', 'old']);
  });

  it('任何 created 记录都关闭历史提示；无记录和只有上线后记录都提示', () => {
    const created = activity('created', { title: 't', description: 'd', extraRequirements: null });
    expect(hasEarlierHistory([])).toBe(true);
    expect(hasEarlierHistory([activity('reopened', {})])).toBe(true);
    expect(hasEarlierHistory([activity('reopened', {}), created])).toBe(false);
    expect(activityTimeline([created, { ...activity('accepted', {}), createdAt: at(2) }])).toMatchObject({ earlierNotice: null, entries: [{ kind: 'accepted' }, { kind: 'created' }] });
    expect(activityTimeline([])).toEqual({ entries: [], earlierNotice: '更早的动态没有记录，可以在会话里查看' });
  });

  it('映射不修改快照、实时 subject 或原文', () => {
    const input = activity('question', { requestId: 'r', count: 1 }, { state: 'answered', questions: [{ question, answer: { labels: ['A'], custom: ' 文字 ' } }], comment: ' 意见 ', viaMessage: true });
    const original = structuredClone(input);
    activityTimeline([input]);
    expect(input).toEqual(original);
  });
});

describe('动态：谁、做了什么、一句说明、画成卡片还是一行', () => {
  const future: IssueActivity = { ...base, kind: 'artifact_submitted', data: { path: 'a' } };
  const asked = { state: 'answered', questions: [{ question }, { question: { ...question, id: 'q2' } }], viaMessage: false };
  const limit = { text: "You've hit your weekly limit", resetsAt: null, window: null, continueAt: null, manualReason: 'reset_unknown' } as const;
  const { changes } = deckExample();
  // [case, activity, actor, deed (in 会话 1 · planning), shape, gist]
  const rows: [string, IssueActivity, Actor, string, 'said' | 'line', string][] = [
    ['创建', activity('created', { title: ' 订单分页 ', description: 'd', extraRequirements: null }), 'you', '创建了 Issue', 'line', '「 订单分页 」'],
    ['开工', activity('coordinator_started', changes.coordinator_started), 'system', 'Coordinator『整理记录』开始处理这个 Issue', 'line', ''],
    ['重新开工', activity('coordinator_started', { ...changes.coordinator_started, reopened: true, title: null }), 'system', 'Coordinator 重新开始处理这个 Issue', 'line', ''],
    ['结束', activity('coordinator_ended', changes.coordinator_ended), 'system', 'Coordinator『整理记录』已结束', 'line', ''],
    ['Worker 放弃', activity('state_changed', changes.state_changed), 'agent', 'Coordinator『整理记录』的 Worker Reader 将 Issue 标为已放弃', 'line', ''],
    ['用户改关法', activity('state_changed', { from: 'dropped', to: 'done', by: { type: 'user' } }), 'you', '将 Issue 标为已完成', 'line', ''],
    ['用户重开', activity('state_changed', { from: 'done', to: 'open', by: { type: 'user' } }), 'you', '重新打开了 Issue', 'line', ''],
    // Created with the command line: by the agent in a terminal (a client), or by a session of another issue.
    ['Coordinator 创建', activity('created', { title: '草稿', description: 'd', extraRequirements: null, by: { type: 'coordinator', coordinatorId: 'c', title: null, worker: null, sessionId: 's' } }), 'agent', 'Coordinator 创建了 Issue', 'line', '「草稿」'],
    ['Worker 评论', activity('comment', { text: 'ok', author: { type: 'coordinator', coordinatorId: 'c', title: '设计', worker: 'guide', sessionId: 's' } }), 'agent', 'Coordinator『设计』的 Worker guide 留了评论', 'said', ''],
    ['Coordinator 评论', activity('comment', { text: 'ok', author: { type: 'coordinator', coordinatorId: 'c', title: '设计', worker: null, sessionId: 's' } }), 'agent', 'Coordinator『设计』留了评论', 'said', ''],
    ['客户端创建', activity('created', { title: '登录页截图', description: 'd', extraRequirements: null, by: clientAuthor }), 'agent', '客户端「demo-mbp · claude」创建了 Issue', 'line', '「登录页截图」'],
    ['会话创建', activity('created', { title: '拆出来的导出', description: 'd', extraRequirements: null, by: agentAuthor('iss_7', 7) }), 'agent', '#7 的会话「执行」创建了 Issue', 'line', '「拆出来的导出」'],
    ['会话建了别的 Issue', activity('issue_created', { issueId: 'iss_12', issueNumber: 12, title: ' 拆出来的导出 ', sessionId: 'ses_x', sessionName: '执行' }), 'agent', '会话「执行」建了 #12', 'line', '「 拆出来的导出 」'],
    ['修改', activity('edited', { changes: [{ field: 'title', before: '订单分页', after: '订单列表分页' }, { field: 'agent', before: 'claude', after: 'codex' }, { field: 'description', before: 'a', after: 'b' }] }), 'you', '修改了标题、Agent、描述', 'line', '标题：订单分页 → 订单列表分页；Agent：Claude Code → Codex'],
    ['启动会话', activity('session_started', { phase: 'planning', trigger: 'start', agent: 'claude', model: 'claude-opus-5-5', effort: 'high' }), 'you', '启动了会话 1 · planning', 'line', 'Claude Code · claude-opus-5-5 · high'],
    ['带消息恢复会话', activity('session_started', { phase: 'planning', trigger: 'resume', agent: 'codex', model: 'm', effort: null, text: ' 接着做 ' }), 'you', '恢复了会话 1 · planning', 'line', 'Codex · m ·  接着做 '],
    ['自动恢复', activity('session_started', { phase: 'planning', trigger: 'auto_resume', agent: 'claude', model: null, effort: null, continued: true }), 'system', '自动恢复了会话 1 · planning', 'line', 'Claude Code · 配置未知'],
    // Created with the command line and started at once: the client's doing, not the user's.
    ['客户端启动会话', activity('session_started', { name: 'planning', trigger: 'start', agent: 'claude', model: 'claude-opus-5-5', effort: 'high', by: clientAuthor }), 'agent', '客户端「demo-mbp · claude」启动了会话 1 · planning', 'line', 'Claude Code · claude-opus-5-5 · high'],
    ['提问', activity('question', { requestId: 'r', count: 2 }, asked), 'agent', '问了你 2 个问题', 'said', ''],
    ['plan V1', activity('plan_version', { versionId: 'v', itemId: 'i', version: 1, title: 't' }, { state: 'revised', annotationCount: 2 }), 'agent', '给出了 plan', 'said', ''],
    ['plan V2', activity('plan_version', { versionId: 'v', itemId: 'i', version: 2, title: 't' }, { state: 'pending', annotationCount: 0 }), 'agent', '改好了 plan', 'said', ''],
    ['执行 plan', activity('plan_executed', { versionId: 'v', itemId: 'i', version: 2, agent: 'codex', model: 'm', effort: 'low' }), 'you', '执行了 plan V2', 'line', 'Codex · m · low'],
    ['删除 plan', activity('plan_deleted', { itemId: 'i', versions: 2 }), 'you', '删除了 plan（共 2 版）', 'line', ''],
    ['删除 plan 的一版', activity('plan_version_deleted', { itemId: 'i', versionId: 'iiv_2', version: 2 }), 'you', '删除了 plan 的 V2', 'line', ''],
    ['Agent 回复', activity('agent_reply', { excerpt: '好了', length: 2 }), 'agent', '回复了你', 'said', ''],
    ['你发的消息', activity('user_message', { excerpt: ' 继续 ', length: 4 }, { delivery: 'delivered' }), 'you', '发了消息', 'said', ''],
    ['打断', activity('interrupt', {}), 'you', '打断了回合', 'line', ''],
    ['打断失败', activity('interrupt', { error: 'dispatcher_offline' }), 'you', '按了打断，没有成功', 'said', ''],
    ['出错', activity('error', { text: 'API Error: 529' }), 'system', '出错了', 'said', ''],
    ['中断', activity('session_interrupted', { notResumed: 'recently_resumed' }), 'system', '中断了', 'line', '5 分钟内已经自动恢复过一次'],
    ['确认通过', activity('accepted', {}), 'you', '确认通过了 Issue', 'line', ''],
    ['确认通过，进入 To Merge', activity('accepted', { stage: 'to_merge' }), 'you', '确认通过，进入 To Merge 等待合并', 'line', ''],
    ['完成', activity('accepted', { direct: true }), 'you', '完成了 Issue', 'line', ''],
    ['完成，进入 To Merge', activity('accepted', { stage: 'to_merge', direct: true }), 'you', '完成，进入 To Merge 等待合并', 'line', ''],
    // The server ended the issue once git showed the branch merged.
    ['合并成功，已完成', activity('accepted', { stage: 'merged' }), 'system', '合并成功，已完成', 'line', ''],
    ['取消', activity('cancelled', {}), 'you', '取消了 Issue', 'line', ''],
    ['重新打开', activity('reopened', {}), 'you', '重新打开了 Issue', 'line', ''],
    ['搁置', activity('shelved', { reason: 'error' }), 'you', '搁置了 Issue', 'line', '搁置时在等：出错'],
    ['别的 Issue 的 Agent 留的评论', activity('comment', { text: '配置文件名改了', author: agentAuthor('iss_12', 12) }), 'agent', '#12 的会话「执行」留了评论', 'said', ''],
    ['同一个 Issue 的 Agent 留的评论', activity('comment', { text: '先这样', author: agentAuthor('iss_1', 1) }), 'agent', '会话「执行」留了评论', 'said', ''],
    // Written by the agent in a terminal, so on the agent's side, named by its client.
    ['客户端留的评论', activity('comment', { text: '看过了', author: clientAuthor }), 'agent', '客户端「demo-mbp · claude」留了评论', 'said', ''],
    ['操作已经不在的取消评论', activity('comment', { text: '不做了', author: { type: 'user' }, action: { activityId: 'act_gone', kind: 'cancelled' } }), 'you', '在取消时写了评论', 'said', ''],
    ['操作已经不在的搁置评论', activity('comment', { text: '等等', author: { type: 'user' }, action: { activityId: 'act_gone', kind: 'shelved' } }), 'you', '在搁置时写了评论', 'said', ''],
    ['额度用完', activity('usage_limit', limit), 'system', '撞到了额度上限', 'line', '不知道重置时间；需要手动继续：不知道重置时间'],
    ['自动继续', activity('usage_limit_continued', { by: 'auto', resumed: true }), 'system', '在额度重置后继续了', 'line', '额度已重置，已恢复会话让 Agent 继续'],
    ['手动继续', activity('usage_limit_continued', { by: 'manual', resumed: false }), 'you', '点了继续', 'line', '你点了继续，已让 Agent 继续'],
    ['取消自动继续', activity('usage_limit_auto_cancelled', {}), 'you', '取消了自动继续', 'line', ''],
    // The session asked with the command line: the agent's doing; what came of the request is under it.
    ['申请验证', activity('verification_requested', {}), 'agent', '申请了验证', 'line', '这个回合正常结束后开始验证'],
    ['申请验证，你取消了', activity('verification_requested', { cancelled: 'user' }), 'agent', '申请了验证', 'line', '你取消了这次申请，没有开始验证'],
    ['申请验证，回合没有正常结束', activity('verification_requested', { cancelled: 'turn_failed' }), 'agent', '申请了验证', 'line', '验证申请已取消：回合没有正常结束'],
    ['申请验证，开始前两环都关掉了', activity('verification_requested', { cancelled: 'settings_changed' }), 'agent', '申请了验证', 'line', '验证申请已取消：开始之前，后面要接力的会话都关掉了'],
    ['申请 Code Review', activity('review_requested', {}), 'agent', '申请了 Code Review', 'line', '这个回合正常结束后开始 Code Review'],
    ['申请 Code Review，你取消了', activity('review_requested', { cancelled: 'user' }), 'agent', '申请了 Code Review', 'line', '你取消了这次申请，没有开始 Code Review'],
    ['申请 Code Review，回合没有正常结束', activity('review_requested', { cancelled: 'turn_failed' }), 'agent', '申请了 Code Review', 'line', 'Code Review 申请已取消：回合没有正常结束'],
    ['交上 Code Review 报告', activity('review_submitted', { number: 2 }), 'agent', '交上了 Code Review 报告', 'line', '第 2 次 Code Review'],
    ['交了验证方案', activity('verification_plan_uploaded', {}), 'agent', '交了验证方案', 'line', ''],
    ['交了产物', activity('artifacts_submitted', { submissionId: 'sub_1', title: '调研报告', count: 3 }), 'agent', '交了产物「调研报告」（3 个文件）', 'line', ''],
    ['删除一批产物', activity('artifacts_deleted', { submissionId: 'sub_1', title: '调研报告', count: 3 }), 'you', '删除了一批产物「调研报告」（3 个文件）', 'line', ''],
    ['交上验证结论：通过', activity('verification_submitted', { number: 1, verdict: 'pass' }), 'agent', '交上了验证结论：通过', 'line', '第 1 次验证'],
    ['交上验证结论：不通过', activity('verification_submitted', { number: 2, verdict: 'fail' }), 'agent', '交上了验证结论：不通过', 'line', '第 2 次验证'],
    ['交上验证结论：不认识的结论原样', activity('verification_submitted', { number: 3, verdict: 'partial' }), 'agent', '交上了验证结论：partial', 'line', '第 3 次验证'],
    ['排队', activity('queued', { kind: 'execute', version: 2 }), 'you', '排队等主分支：执行 plan V2', 'line', '前面的 Issue 结束、验证通过或释放后自动开始'],
    ['自动合并排队', activity('queued', { kind: 'merge', auto: true }), 'system', '排队等主分支：自动合并', 'line', '前面的 Issue 结束、验证通过或释放后自动开始'],
    ['客户端启动时排队', activity('queued', { kind: 'start', by: clientAuthor }), 'agent', '客户端「demo-mbp · claude」排队等主分支：启动', 'line', '前面的 Issue 结束、验证通过或释放后自动开始'],
    ['排到了', activity('dequeued', { kind: 'start', outcome: 'started' }), 'system', '排到了主分支，自动开始', 'line', '启动'],
    ['立即开始', activity('dequeued', { kind: 'session', outcome: 'started', bypass: true }), 'you', '没等前面的 Issue，立即开始了', 'line', '新建会话'],
    ['排队的任务没能开始', activity('dequeued', { kind: 'merge', outcome: 'failed', code: 'model_unavailable', message: '模型不可用' }), 'system', '排队的任务没能开始', 'line', '合并：模型不可用'],
    ['取消排队', activity('dequeued', { kind: 'execute', outcome: 'cancelled' }), 'you', '取消了排队', 'line', '执行 plan'],
    ['不再排队', activity('dequeued', { kind: 'execute', outcome: 'dropped' }), 'system', '不再排队', 'line', 'Issue 离开了排队中，不再执行 plan'],
    ['确认通过放开主分支', activity('main_released', { by: 'verification' }), 'system', 'Agent 验证通过，放开了主分支', 'line', '排队等它的 Issue 可以开始了'],
    ['释放主分支', activity('main_released', { by: 'user' }), 'you', '释放了主分支', 'line', '排队等它的 Issue 可以开始了'],
    ['重新占用主分支', activity('main_reclaimed', {}), 'system', '重新占用了主分支', 'line', '改代码的会话又开始工作'],
    ['快进', activity('worktree_fast_forwarded', { target: 'main', from: '4f1c2a9e7b30d5c1', to: 'a91c3e07d2b54f8e', commits: 12 }), 'you', '把任务分支快进到了 main', 'line', '跟上了 12 个提交，没有开会话 · 4f1c2a9 → a91c3e0'],
    ['不认识的事件', future, 'system', '记下了一件这个页面不认识的事（artifact_submitted）', 'line', '这个版本的页面还不认识它'],
  ];

  it('每种已知事件都有一句话', () => {
    const kinds = { created: 1, edited: 1, session_started: 1, question: 1, plan_version: 1, plan_executed: 1, plan_deleted: 1, plan_version_deleted: 1, agent_reply: 1, user_message: 1, interrupt: 1, error: 1, session_interrupted: 1, accepted: 1, cancelled: 1, reopened: 1, shelved: 1, usage_limit: 1, usage_limit_continued: 1, usage_limit_auto_cancelled: 1, verification_requested: 1, verification_submitted: 1, verification_plan_uploaded: 1, review_requested: 1, review_submitted: 1, artifacts_submitted: 1, artifacts_deleted: 1, queued: 1, dequeued: 1, main_released: 1, main_reclaimed: 1, worktree_fast_forwarded: 1, comment: 1, issue_created: 1, coordinator_started: 1, coordinator_ended: 1, state_changed: 1 } satisfies Record<ActivityKind, 1>;
    expect(new Set(rows.map(row => row[1].kind))).toEqual(new Set([...Object.keys(kinds), 'artifact_submitted']));
  });

  it.each(rows)('%s', (_, input, actor, deed, shape, gist) => {
    const shown = activityDisplay(input);
    expect({ actor: actorOf(shown), deed: deedOf(shown, '会话 1 · planning'), shape: shapeOf(shown), gist: gistOf(shown) }).toEqual({ actor, deed, shape, gist });
  });

  it('开始验证：验证会话是 Server 按申请开的，算系统做的；用户重试它仍是用户做的；不知道会话的来源时照旧', () => {
    const sessions = [{ id: 'ses_old', source: 'verification' }];
    const started = activity('session_started', { name: 'verification', trigger: 'start', agent: 'codex', model: 'gpt-6', effort: 'high' });
    const shown = activityTimeline([started], sessions).entries[0]!;
    expect({ actor: actorOf(shown), name: actorName(shown, '会话 4 · verification'), deed: deedOf(shown, '会话 4 · verification'), gist: gistOf(shown), named: namesSession(shown) }).toEqual({
      actor: 'system', name: '系统', deed: '开始了验证：会话 4 · verification', gist: 'Codex · gpt-6 · high', named: true,
    });
    const retried = activityTimeline([activity('session_started', { name: 'verification', trigger: 'retry', agent: 'codex', model: 'gpt-6', effort: 'high' })], sessions).entries[0]!;
    expect({ actor: actorOf(retried), deed: deedOf(retried, '会话 4 · verification') }).toEqual({ actor: 'you', deed: '重试了会话 4 · verification' });
    expect(actorOf(activityTimeline([started]).entries[0]!)).toBe('you');
    expect(actorOf(activityTimeline([started], [{ id: 'ses_old', source: 'manual' }]).entries[0]!)).toBe('you');
  });

  it('开始 Code Review：同样是系统按申请开的', () => {
    const started = activity('session_started', { name: 'review', trigger: 'start', agent: 'codex', model: 'gpt-6', effort: 'medium' });
    const shown = activityTimeline([started], [{ id: 'ses_old', source: 'review' }]).entries[0]!;
    expect({ actor: actorOf(shown), name: actorName(shown), deed: deedOf(shown, '会话 4 · review') }).toEqual({
      actor: 'system', name: '系统', deed: '开始了 Code Review：会话 4 · review',
    });
  });

  it('不知道是哪个会话时，开始会话只说会话', () => {
    const started = activityDisplay(activity('session_started', { phase: 'planning', trigger: 'start', agent: 'claude', model: null, effort: null }));
    expect(deedOf(started)).toBe('启动了会话');
  });

  it('行为者的名字：你、Agent；系统的事以会话的名义说，会话开始和不知道会话时是系统', () => {
    const name = (input: IssueActivity, session?: string) => actorName(activityDisplay(input), session);
    expect(name(activity('created', { title: 't', description: 'd', extraRequirements: null }), '会话 1 · planning')).toBe('你');
    expect(name(activity('created', { title: 't', description: 'd', extraRequirements: null, by: clientAuthor }))).toBe('Agent');
    expect(name(activity('issue_created', { issueId: 'iss_12', issueNumber: 12, title: 't', sessionId: 'ses_x', sessionName: '执行' }))).toBe('Agent');
    expect(name(activity('comment', { text: 'x', author: clientAuthor }))).toBe('Agent');
    expect(name(activity('session_started', { name: 'planning', trigger: 'start', agent: 'claude', model: null, effort: null, by: clientAuthor }))).toBe('Agent');
    expect(name(activity('queued', { kind: 'start', by: clientAuthor }))).toBe('Agent');
    expect(name(activity('agent_reply', { excerpt: 'x', length: 1 }), '会话 1 · planning')).toBe('Agent');
    expect(name(activity('error', { text: 'x' }), '会话 2 · execution')).toBe('会话 2 · execution');
    expect(name(activity('usage_limit', limit), '会话 2 · execution')).toBe('会话 2 · execution');
    expect(name(activity('error', { text: 'x' }))).toBe('系统');
    expect(name(activity('session_started', { phase: 'execution', trigger: 'auto_resume', agent: 'claude', model: null, effort: null }), '会话 2 · execution')).toBe('系统');
  });

  it('句子里已经说了会话的（会话开始、系统的事），不再另写会话名', () => {
    const says = (input: IssueActivity) => namesSession(activityDisplay(input));
    expect(says(activity('session_started', { phase: 'planning', trigger: 'start', agent: 'claude', model: null, effort: null }))).toBe(true);
    expect(says(activity('error', { text: 'x' }))).toBe(true);
    expect(says(activity('usage_limit_continued', { by: 'auto', resumed: false }))).toBe(true);
    expect(says(activity('usage_limit_continued', { by: 'manual', resumed: false }))).toBe(false);
    expect(says(activity('agent_reply', { excerpt: 'x', length: 1 }))).toBe(false);
    expect(says(activity('plan_executed', { versionId: 'v', itemId: 'i', version: 2, agent: 'codex', model: 'm', effort: 'low' }))).toBe(false);
  });

  it('额度用完的说明：窗口和重置时间，再接当时定下的下一步', () => {
    const hit = new Date(2026, 9, 21, 16, 54);
    const local = (hours: number, minutes: number) => new Date(2026, 9, 21, hours, minutes).toISOString();
    const auto = { ...activity('usage_limit', { text: "You've hit your session limit · resets 5pm (Asia/Singapore)", resetsAt: local(17, 0), window: 'five_hour', continueAt: local(17, 1), manualReason: null }), createdAt: hit.toISOString(), updatedAt: hit.toISOString() };
    expect(gistOf(activityDisplay(auto))).toBe('5 小时额度 · 17:00 重置；约 17:01 自动继续');
  });

  it('等你的那一行用的动词：回复、回答、审阅，其他都是处理', () => {
    expect(['agent_reply', 'question', 'plan_version', 'error', 'usage_limit', 'reopened', 'artifact_submitted'].map(waitingVerb)).toEqual(['回复', '回答', '审阅', '处理', '处理', '处理', '处理']);
  });

  it('Agent 回复的预览去掉 Markdown 符号，空行和代码块的围栏不占行', () => {
    const reply = '## Server 部分完成\n\n- 列表接口改成按 `(createdAt, id)` 游标翻页\n* **旧的** `offset` 参数还认\n1. 第一步\n> 引用\n```ts\nconst a = 1;\n```\n\n下一步改 Web 端';
    expect(plainPreview(reply)).toBe('Server 部分完成\n列表接口改成按 (createdAt, id) 游标翻页\n旧的 offset 参数还认\n第一步\n引用\nconst a = 1;\n下一步改 Web 端');
    expect(plainPreview('只有一行')).toBe('只有一行');
  });
});

describe('Dispatcher 重启留下的中断和自动恢复：连着的合成一条', () => {
  let next = 0;
  /** An event of session `sessionId` at `seconds`; ids follow the order written. */
  function event(kind: ActivityKind, data: object, seconds: number, sessionId = 'ses_old', fields: Partial<IssueActivity> = {}): IssueActivity {
    next += 1;
    return { ...base, id: `act_${String(next).padStart(3, '0')}`, kind, data, sessionId, sessionItemId: null, createdAt: at(seconds), updatedAt: at(seconds), ...fields } as IssueActivity;
  }
  const resumed = (seconds: number, sessionId?: string, continued?: boolean) => event('session_started', { phase: 'planning', trigger: 'auto_resume', agent: 'claude', model: 'claude-opus-5-5', effort: 'xhigh', ...(continued && { continued }) }, seconds, sessionId);
  const interrupted = (seconds: number, sessionId?: string, data: object = {}) => event('session_interrupted', data, seconds, sessionId);
  /** One restart: interrupted at `seconds`, resumed three seconds later. */
  const restart = (seconds: number, sessionId?: string, continued?: boolean) => [interrupted(seconds, sessionId), resumed(seconds + 3, sessionId, continued)];
  const plan = () => event('plan_version', { versionId: 'v', itemId: 'i', version: 1, title: 't' }, 0, 'ses_old', { subject: { state: 'pending', annotationCount: 0 } } as Partial<IssueActivity>);

  it('等 plan 时 Dispatcher 重启了 6 次：12 条合成一条，说清是哪个会话、几次、都已自动恢复', () => {
    const input = [plan(), ...[100, 1100, 2100, 3100, 4100, 5100].flatMap(seconds => restart(seconds))];
    const { entries } = activityTimeline(input);
    expect(entries.map(entry => entry.kind)).toEqual(['restarts', 'plan_version']);
    const folded = entries[0]!;
    expect(folded).toMatchObject({
      // The oldest event names the row, so a new restart does not make it another row; it stands where the newest one happened.
      id: input[1]!.id,
      at: at(5103),
      attention: null,
      sessionTarget: { sessionId: 'ses_old', itemId: null },
      planTarget: null,
      notes: [],
    });
    expect(folded.content).toEqual({
      type: 'restarts',
      cycles: [100, 1100, 2100, 3100, 4100, 5100].map(seconds => ({ interruptedAt: at(seconds), resumedAt: at(seconds + 3), continued: false })),
      continued: 0,
    });
    expect({ actor: actorOf(folded), name: actorName(folded, '会话 1 · planning'), deed: deedOf(folded, '会话 1 · planning'), shape: shapeOf(folded), gist: gistOf(folded), named: namesSession(folded) }).toEqual({
      actor: 'system', name: '会话 1 · planning', deed: '随 Dispatcher 重启中断了 6 次，每次都自动恢复了', shape: 'line',
      gist: '会话进程随 Dispatcher 退出，Dispatcher 回来后 Server 自动恢复了会话', named: true,
    });
  });

  it('只重启了一次也合成一条', () => {
    const { entries } = activityTimeline(restart(100));
    expect(entries.map(entry => entry.kind)).toEqual(['restarts']);
    expect(deedOf(entries[0]!, '会话 1 · planning')).toBe('随 Dispatcher 重启中断，已自动恢复');
  });

  it('Agent 正在工作时的重启，Server 代发了 Continue.：说明里写出几次', () => {
    const { entries } = activityTimeline([...restart(100, undefined, true), ...restart(200), ...restart(300, undefined, true)]);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.content).toMatchObject({ continued: 2, cycles: [{ continued: true }, { continued: false }, { continued: true }] });
    expect(gistOf(entries[0]!)).toBe('会话进程随 Dispatcher 退出，Dispatcher 回来后 Server 自动恢复了会话；其中 2 次 Server 代发了 Continue.');
    const once = activityTimeline(restart(100, undefined, true)).entries[0]!;
    expect(gistOf(once)).toBe('会话进程随 Dispatcher 退出，Dispatcher 回来后 Server 自动恢复了会话，并代发了 Continue.');
  });

  it('中间夹着别的事件就分成两条；不同会话的不合在一起', () => {
    const reply = event('agent_reply', { excerpt: '好了', length: 2 }, 500);
    const { entries } = activityTimeline([...restart(100), ...restart(200), reply, ...restart(600), ...restart(700, 'ses_new')]);
    expect(entries.map(entry => [entry.kind, entry.sessionTarget?.sessionId, entry.content.type === 'restarts' ? entry.content.cycles.length : null])).toEqual([
      ['restarts', 'ses_new', 1],
      ['restarts', 'ses_old', 1],
      ['agent_reply', 'ses_old', null],
      ['restarts', 'ses_old', 2],
    ]);
  });

  it('还没恢复的中断、没有自动恢复（要你恢复）的中断、你自己的恢复，都照原样各占一条', () => {
    const waiting = { since: at(800), until: null, outcome: null };
    const input = [
      ...restart(100),
      interrupted(200),
      event('session_started', { phase: 'planning', trigger: 'resume', agent: 'claude', model: null, effort: null }, 300),
      ...restart(400),
      event('session_interrupted', { notResumed: 'recently_resumed' }, 800, 'ses_old', { attention: waiting }),
      ...restart(900),
      interrupted(1000),
    ];
    const { entries } = activityTimeline(input);
    expect(entries.map(entry => entry.kind)).toEqual(['session_interrupted', 'restarts', 'session_interrupted', 'restarts', 'session_started', 'session_interrupted', 'restarts']);
  });

  it('自动恢复之前的中断带着关注（等你处理）时，不并进去', () => {
    const handled = { since: at(100), until: at(103), outcome: 'handled' };
    const { entries } = activityTimeline([event('session_interrupted', {}, 100, 'ses_old', { attention: handled }), resumed(103)]);
    expect(entries.map(entry => entry.kind)).toEqual(['session_started', 'session_interrupted']);
  });

  it('条数按显示的行数算；隐藏细节时这一条是一行', () => {
    const { entries } = activityTimeline([plan(), ...restart(100), ...restart(200)]);
    expect(entries).toHaveLength(2);
    expect(entries.filter(entry => shapeOf(entry) === 'line').map(entry => entry.kind)).toEqual(['restarts']);
  });
});

describe('暂停连接', () => {
  it('系统的事，画成一行：会话暂停连接了，说明 Dispatcher 重启时在等你、你回复时自动恢复', () => {
    const shown = activityDisplay(activity('session_interrupted', { paused: true }));
    expect({ actor: actorOf(shown), name: actorName(shown, '会话 1 · planning'), deed: deedOf(shown, '会话 1 · planning'), shape: shapeOf(shown), gist: gistOf(shown) }).toEqual({
      actor: 'system', name: '会话 1 · planning', deed: '暂停连接了', shape: 'line', gist: 'Dispatcher 重启时会话在等你，不占用进程；你回复时自动恢复',
    });
  });

  it.each([
    [{ pausedBy: 'idle', idleMinutes: 60 }, '空闲超过 1 小时，进程已释放；你回复时自动恢复'],
    [{ pausedBy: 'idle', idleMinutes: 90 }, '空闲超过 90 分钟，进程已释放；你回复时自动恢复'],
    [{ pausedBy: 'manual' }, '你释放了进程；你回复时自动恢复'],
  ] as const)('Server 释放的进程：说明是谁、为什么释放的 %o', (released, gist) => {
    const shown = activityDisplay(activity('session_interrupted', { paused: true, ...released }));
    expect({ deed: deedOf(shown, '会话 1 · planning'), shape: shapeOf(shown), gist: gistOf(shown) }).toEqual({ deed: '暂停连接了', shape: 'line', gist });
  });

  it('不折进重启：即使后面跟着一次自动恢复', () => {
    const paused = { ...activity('session_interrupted', { paused: true }), id: 'act_p', createdAt: at(1) };
    const resumed = { ...activity('session_started', { phase: 'planning', trigger: 'auto_resume', agent: 'claude', model: null, effort: null }), id: 'act_r', createdAt: at(4) };
    expect(activityTimeline([paused, resumed]).entries.map(entry => entry.kind)).toEqual(['session_started', 'session_interrupted']);
  });
});

describe('评论', () => {
  const idOf = (id: string, createdAt: string) => ({ id, createdAt, updatedAt: createdAt });
  const shelved = { ...activity('shelved', { reason: 'question' }), ...idOf('act_shelve', at(2)) };
  const withComment = (action: ActivityDataByKind['comment']['action'], text = '  等 #50 合并后\n再回来 ') => ({
    ...activity('comment', { text, author: { type: 'user' }, ...(action && { action }) }), ...idOf('act_c', at(2)), sessionId: null, sessionItemId: null,
  });

  it('评论的标题是「评论」，原文原样，不带会话', () => {
    const shown = activityDisplay(withComment(undefined));
    expect(shown.title).toBe('评论');
    expect(shown.content).toMatchObject({ type: 'comment', text: '  等 #50 合并后\n再回来 ' });
    expect(shown.sessionTarget).toBeNull();
  });
  it('随操作写的评论并进那条操作，不单独成行；操作开头照旧，隐藏细节时仍是卡片', () => {
    const { entries } = activityTimeline([activity('created', { title: 't', description: '', extraRequirements: null }), shelved, withComment({ activityId: 'act_shelve', kind: 'shelved' })]);
    expect(entries.map(entry => entry.kind)).toEqual(['shelved', 'created']);
    const entry = entries[0]!;
    expect(entry.comment).toBe('  等 #50 合并后\n再回来 ');
    expect(deedOf(entry)).toBe('搁置了 Issue');
    expect(gistOf(entry)).toBe('搁置时在等：提问');
    expect(shapeOf(entry)).toBe('said');
    expect(entries[1]!.comment).toBeNull();
    expect(shapeOf({ ...entry, comment: null })).toBe('line');
  });
  it('取消同样；操作那条找不到的评论自成一张卡片', () => {
    const cancelled = { ...activity('cancelled', {}), ...idOf('act_cancel', at(2)) };
    const folded = activityTimeline([cancelled, withComment({ activityId: 'act_cancel', kind: 'cancelled' })]).entries;
    expect(folded.map(entry => [entry.kind, entry.comment])).toEqual([['cancelled', '  等 #50 合并后\n再回来 ']]);
    const lone = activityTimeline([cancelled, withComment({ activityId: 'act_gone', kind: 'cancelled' })]).entries;
    expect(lone.map(entry => [entry.kind, entry.comment])).toEqual([['comment', null], ['cancelled', null]]);
  });
  it('Agent 写的评论不并进任何操作', () => {
    const agent = { ...activity('comment', { text: 'x', author: agentAuthor('iss_12', 12) }), sessionId: null, sessionItemId: null };
    expect(activityTimeline([shelved, agent]).entries.map(entry => entry.kind)).toEqual(expect.arrayContaining(['shelved', 'comment']));
    expect(activityTimeline([shelved, agent]).entries).toHaveLength(2);
  });
});
