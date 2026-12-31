import type { ApiClient } from '@/lib/api/client.ts';
import type { DeckIssueWriteResponse, Issue, IssueState } from '@/lib/api/types.ts';
import { record } from './activities.ts';
import { previewPreference, startDeck } from './coordinators.ts';
import { attentionList, coordinatorList, eventList, issueDetail, issueList, projectList, stats } from './deck-views.ts';
import { layoutOf } from './list-layout.ts';
import { applyEdit, createIssue } from './projects.ts';
import { withdraw } from './queue.ts';
import { apiError, type Stage } from './stage.ts';

function checked(stage: Stage, id: string, expected: string) {
  const issue = stage.issue(id);
  if (!expected) throw invalid();
  if (issue.updatedAt !== expected)
    throw apiError({ status: 409, code: 'issue_edit_conflict', message: 'Issue 已更新，请重新读取后再提交' });
  return issue;
}
const invalid = () => apiError({ status: 400, code: 'invalid_request', message: '请求参数无效' });

function validateDependencies(stage: Stage, issue: Issue, ids: string[]) {
  const byId = new Map(stage.world.issues.filter((i) => i.projectId === issue.projectId).map((i) => [i.id, i]));
  if (new Set(ids).size !== ids.length || ids.some((id) => !byId.has(id) || id === issue.id))
    throw apiError({ status: 400, code: 'invalid_dependency', message: '请选择同一项目中的其它 Issue' });
  const visited = new Set<string>();
  const pending = [...ids];
  while (pending.length) {
    const id = pending.pop()!;
    if (id === issue.id) throw apiError({ status: 400, code: 'dependency_cycle', message: '不能形成循环依赖' });
    if (visited.has(id)) continue;
    visited.add(id);
    pending.push(...(byId.get(id)?.dependsOn ?? []));
  }
}

function saved(
  stage: Stage,
  { id, projectId, number, state, planned, updatedAt, endedAt }: Issue,
  changed = true,
): DeckIssueWriteResponse {
  if (changed) stage.push({ type: 'deck.changed', projectId, issueIds: [id] });
  return { id, projectId, number, state, planned, updatedAt, endedAt };
}

function setState(stage: Stage, issue: Issue, state: IssueState) {
  const from = issue.state as IssueState;
  if (from === state) return saved(stage, issue, false);
  const at = stage.now(issue.revision);
  const queue = issue.run.queue;
  const drop = from === 'open' && issue.run.status === 'waiting' && queue && !queue.failure;
  const run = drop ? withdraw(stage, issue) : undefined;
  stage.setIssue(issue, { state, endedAt: state === 'open' ? null : at, run });
  record(stage, issue.id, 'state_changed', { from, to: state, by: { type: 'user' } }, null, null, at);
  if (drop) record(stage, issue.id, 'dequeued', { kind: queue.kind, outcome: 'dropped' });
  return saved(stage, issue);
}

type Calls = Pick<
  ApiClient,
  Extract<keyof ApiClient, `${string}Deck${string}`> | 'getStartSettings' | 'saveStartSettings'
>;
export function deckCalls(stage: Stage): Calls {
  return {
    getDeckProjects: () => stage.answer('getDeckProjects', () => projectList(stage)),
    getDeckStats: (q) => stage.answer('getDeckStats', () => stats(stage, q)),
    getDeckPreference: (id) => stage.answer('getDeckPreference', () => previewPreference(stage, id)),
    getDeckAttention: (q) => stage.answer('getDeckAttention', () => attentionList(stage, q)),
    getDeckIssueEvents: (q) => stage.answer('getDeckIssueEvents', () => eventList(stage, q)),
    listDeckCoordinators: (q) => stage.answer('listDeckCoordinators', () => coordinatorList(stage, q)),
    listDeckIssues: (q) =>
      stage.answer('listDeckIssues', () => {
        try {
          return issueList(stage, q);
        } catch (error) {
          if (error instanceof SyntaxError || error instanceof URIError) throw invalid();
          throw error;
        }
      }),
    getDeckLayout: () => stage.answer('getDeckLayout', () => layoutOf(stage)),
    getStartSettings: () =>
      stage.answer('getStartSettings', () => ({ dateName: stage.world.startSettings?.dateName ?? true })),
    saveStartSettings: (settings) =>
      stage.answer('saveStartSettings', () => {
        if (typeof settings?.dateName !== 'boolean' || Object.keys(settings).length !== 1) throw invalid();
        stage.world.startSettings = { ...settings };
        stage.push({ type: 'deck.start_settings.updated', settings: { ...settings } });
        return { ...settings };
      }),
    saveDeckLayout: (input) => {
      stage.layoutWrites.push(structuredClone(input));
      return stage.answer('saveDeckLayout', () => {
        const lists = [input.pinned, input.projects].filter((list) => list !== undefined);
        if (!lists.length || lists.some((list) => new Set(list).size !== list.length)) throw invalid();
        stage.world.deckLayout = { ...stage.world.deckLayout, ...structuredClone(input), updatedAt: stage.now() };
        const layout = layoutOf(stage);
        stage.push({ type: 'deck.layout.updated', layout: structuredClone(layout) });
        return layout;
      });
    },
    getDeckIssue: (id, q) => stage.answer('getDeckIssue', () => issueDetail(stage, id, q)),
    startDeck: (input) => {
      stage.deckStarts.push(structuredClone(input));
      return stage.answer('startDeck', () => startDeck(stage, input));
    },
    createDeckIssue: ({ projectId, title, description, attachments }) =>
      stage.answer('createDeckIssue', () => {
        if (!title.trim()) throw invalid();
        const { issue } = createIssue(
          stage,
          projectId,
          {
            title,
            description,
            attachments,
            dependsOn: [],
            planMode: true,
            workspace: 'main',
            extraRequirements: null,
          },
          false,
          true,
        );
        stage.push({ type: 'issue.updated', issue: structuredClone(issue) });
        return saved(stage, issue);
      }),
    updateDeckIssue: (id, { expectedUpdatedAt, ...changes }) =>
      stage.answer('updateDeckIssue', () => {
        const issue = checked(stage, id, expectedUpdatedAt);
        const fields = Object.keys(changes);
        if (
          !fields.length ||
          fields.some((f) => !['title', 'description', 'attachments', 'dependsOn'].includes(f)) ||
          changes.title?.trim() === ''
        )
          throw invalid();
        if (changes.dependsOn) validateDependencies(stage, issue, changes.dependsOn);
        const changed = applyEdit(stage, issue, changes, 'deck');
        return saved(stage, issue, changed);
      }),
    setDeckPlanned: (id, { expectedUpdatedAt, planned }) =>
      stage.answer('setDeckPlanned', () => {
        const issue = checked(stage, id, expectedUpdatedAt);
        if (planned === issue.planned) return saved(stage, issue, false);
        stage.setIssue(issue, { planned });
        return saved(stage, issue);
      }),
    setDeckState: (id, { expectedUpdatedAt, state }) =>
      stage.answer('setDeckState', () => setState(stage, checked(stage, id, expectedUpdatedAt), state)),
  };
}
