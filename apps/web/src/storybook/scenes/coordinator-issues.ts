import {
  idle,
  refusedCall,
  routerCall,
  routerReply,
  userSays,
  worker,
  workerTaskOp,
  workerWrite,
} from '../coordinator/build.ts';
import { type DemoCoordinator, freshCoordinator } from '../coordinator/home-demo.ts';
import { issue } from '../fixtures.ts';
import { coordinatorWorld } from './coordinators.ts';

// A Coordinator working on Issues of its project (plan coordinator/issue-access PRD 5), the calls in the
// shapes the Server records (summaries/ia-p3-server.md「交接」): in its first block the Router lists the
// Issues, reads #123 and its plan, has a comment refused, comments, and makes the draft #130; outside any
// block it reads #77, since deleted; the Worker guide comments on #123, makes #131, has a draft refused,
// and adds a Task.

export const ISSUES_ID = 'crd_issues';

const AT = (minute: number) => new Date(Date.UTC(2026, 11, 3, 7, minute)).toISOString();

/** The project's Issues the cards point to; #77 is not among them. */
export const PROJECT_ISSUES = [
  issue({ id: 'iss_123', projectId: 'p-vibench', number: 123, title: 'Issue 全文搜索', run: { session: null } }),
  issue({
    id: 'iss_130',
    projectId: 'p-vibench',
    number: 130,
    title: '手机版的通知',
    run: { session: null, status: 'draft' },
  }),
  issue({
    id: 'iss_131',
    projectId: 'p-vibench',
    number: 131,
    title: '搜索结果的高亮',
    run: {
      session: null,
      status: 'draft',
    },
  }),
];

export function issuesCoordinator(): DemoCoordinator {
  const where = { project: 'vibench', device: 'Atlas', cwd: '~/code/vibench' };
  const record = freshCoordinator(ISSUES_ID, 'p-vibench', 'dev_local', where, new Date(AT(0)));
  const comment = (n: number, text: string) => ({ issue: n, text });
  return {
    ...record,
    script: 'none',
    demo: {
      ...record.demo,
      work: {
        ...record.demo.work,
        title: '在 #123 上工作',
        workers: [worker('guide', idle(AT(9)), { role: 'reader', fullContext: true })],
        entries: [
          userSays(1, AT(1), '在 #123 上工作：先读它的 plan，做完在上面留评论；手机版的通知记成一个新 Issue', 1),
          routerCall(2, AT(2), 1, 'list_issues', {}, [], { read: true }),
          routerCall(3, AT(2), 1, 'read_issue', { issue: 123 }, ['#123'], { read: true }),
          routerCall(4, AT(2), 1, 'read_issue_file', { issue: 123, path: 'plan/v1' }, ['#123'], { read: true }),
          refusedCall(5, AT(3), 'router', 'comment_issue', comment(123, ' '), '评论不能只有空白', 1),
          routerCall(6, AT(3), 1, 'comment_issue', comment(123, '读完了 plan/v1'), ['#123'], {
            result: 'Commented on #123.',
          }),
          routerCall(7, AT(3), 1, 'create_issue', { title: '手机版的通知', description: '…' }, ['#130'], {
            result: 'Created #130 (draft).',
          }),
          routerReply(8, AT(4), 1, '读完了 #123 的 plan/v1，留了评论；手机版的通知记成了 #130。'),
          routerCall(9, AT(5), null, 'read_issue', { issue: 77 }, ['#77'], { read: true }),
          workerWrite(10, AT(6), 'guide', 'comment_issue', comment(123, '设计稿看过了'), 'Commented on #123.', [
            '#123',
          ]),
          workerWrite(
            11,
            AT(7),
            'guide',
            'create_issue',
            { title: '搜索结果的高亮', description: '…', attachments: ['/tmp/a.png'] },
            'Created #131 (draft).',
            ['#131'],
          ),
          refusedCall(12, AT(8), 'guide', 'create_issue', { title: '空的', description: '' }, '描述不能为空'),
          workerTaskOp(13, AT(9), 'guide', 'create_task', ['T1']),
        ],
        blocks: [{ n: 1, state: 'done' }],
      },
    },
  };
}

export const issuesWorld = () => coordinatorWorld({ coordinators: [issuesCoordinator()], issues: PROJECT_ISSUES });
