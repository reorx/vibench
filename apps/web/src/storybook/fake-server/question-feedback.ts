import type { ApiClient } from '@/lib/api/client.ts';
import type {
  CoordinatorQuestion,
  CoordinatorQuestionFeedback,
  CoordinatorQuestionFeedbackInput,
} from '@/lib/api/types.ts';
import { questionViews } from '../coordinator/project.ts';
import type { WorkDemo } from '../coordinator/work-demo.ts';
import { autopilotOf, preferencesWrittenElsewhere } from './autopilot.ts';
import { coordinatorOf, playCoordinator } from './coordinators.ts';
import { apiError, notFound, type Stage } from './stage.ts';

// 「标注这道题」 as the server records it (packages/coordinator/src/components/questions.ts, autopilot/settings.ts):
// what is said of a Question, what the user wrote for the deputy from one, and the deputy looking at a group for the
// user. Nothing comes of a look by itself: a story plays that with `looked`. A demo's Question has all the deputy said;
// what the page is told of it is worked out where every Question is (coordinator/project.ts).

type Deputy = NonNullable<CoordinatorQuestion['deputy']>;

const changeQuestions = (
  stage: Stage,
  id: string,
  change: (q: CoordinatorQuestion, at: string) => CoordinatorQuestion,
) =>
  playCoordinator(stage, id, (demo) => {
    const at = demo.now.toISOString();
    return { ...demo, work: { ...demo.work, questions: demo.work.questions.map((q) => change(q, at)) } };
  });

const viewOf = (stage: Stage, id: string, n: number) => questionViews(coordinatorOf(stage, id)).find((q) => q.n === n)!;

function annotated(
  held: CoordinatorQuestion['feedback'],
  { needless, differs, why, deputy }: CoordinatorQuestionFeedbackInput,
  at: string,
): CoordinatorQuestionFeedback | null {
  const next: CoordinatorQuestionFeedback = { ...held, at };
  if (needless) next.needless = true;
  if (needless === false) delete next.needless;
  if (differs) next.differs = differs;
  if (differs === null) delete next.differs;
  if (why?.trim()) next.why = why;
  else if (why !== undefined) delete next.why;
  if (deputy) next.deputy = deputy;
  if (deputy === null) delete next.deputy;
  return Object.keys(next).length === 1 ? null : next;
}

/** What the deputy looks at comes back: its judgement by number; nothing for one it came to nothing on. */
export const looked =
  (results: Record<number, Partial<Deputy>>) =>
  (demo: WorkDemo): WorkDemo => ({
    ...demo,
    work: {
      ...demo.work,
      questions: demo.work.questions.map((q) =>
        q.deputy?.state === 'looking'
          ? { ...q, deputy: { ...q.deputy, state: 'left', ...results[q.n] }, updatedAt: demo.now.toISOString() }
          : q,
      ),
    },
  });

const spoken = (text: string, question: string, project: string | null) =>
  `- ${text}（来自「${question}」${project === null ? '' : `，只用于 ${project}`}）`;

export function questionFeedbackCalls(
  stage: Stage,
): Pick<
  ApiClient,
  | 'lookAtCoordinatorQuestions'
  | 'showCoordinatorQuestion'
  | 'setCoordinatorQuestionFeedback'
  | 'addDeputyPassage'
  | 'removeDeputyPassage'
  | 'saveDeputyAlways'
  | 'getDeputyAccuracy'
> {
  const asked = (id: string, n: number) => {
    const question = coordinatorOf(stage, id).demo.work.questions.find((q) => q.n === n);
    if (!question) throw notFound();
    return question;
  };
  return {
    lookAtCoordinatorQuestions: (id, group) => {
      stage.coordinatorWrites.push({ call: 'look', id, group });
      return stage.answer('lookAtCoordinatorQuestions', () => {
        const waits = (q: CoordinatorQuestion) => q.askedEntry === group && q.status === 'open';
        if (!coordinatorOf(stage, id).demo.work.questions.some(waits))
          throw apiError({ status: 409, code: 'question_not_open', message: 'Question group is closed' });
        if (!autopilotOf(stage).deputy.ready)
          throw apiError({ status: 409, code: 'deputy_unavailable', message: '没有能运行 deputy 的模型' });
        changeQuestions(stage, id, (q, at) =>
          waits(q) && !q.deputy?.why && q.deputy?.state !== 'looking' && q.deputy?.state !== 'judging'
            ? { ...q, deputy: { state: 'looking', look: 'asked' }, updatedAt: at }
            : q,
        );
        return { questions: questionViews(coordinatorOf(stage, id)).filter((q) => q.askedEntry === group) };
      });
    },
    showCoordinatorQuestion: (id, n) => {
      stage.coordinatorWrites.push({ call: 'shown', id, seq: n });
      return stage.answer('showCoordinatorQuestion', () => {
        asked(id, n);
        changeQuestions(stage, id, (q, at) =>
          q.n === n && q.status === 'open' && q.deputy?.why
            ? { ...q, deputy: { ...q.deputy, shown: true }, updatedAt: at }
            : q,
        );
        return viewOf(stage, id, n);
      });
    },
    setCoordinatorQuestionFeedback: (id, n, input) => {
      stage.coordinatorWrites.push({ call: 'feedback', id, seq: n, feedback: structuredClone(input) });
      return stage.answer('setCoordinatorQuestionFeedback', () => {
        asked(id, n);
        if (input.deputy && !viewOf(stage, id, n).deputy?.why)
          throw apiError({ status: 400, code: 'invalid_answer', message: '先查看 deputy 的判断' });
        changeQuestions(stage, id, (q, at) =>
          q.n === n ? { ...q, feedback: annotated(q.feedback, input, at), updatedAt: at } : q,
        );
        return viewOf(stage, id, n);
      });
    },
    addDeputyPassage: (input) => {
      stage.autopilotWrites.push({ passage: structuredClone(input) });
      return stage.answer('addDeputyPassage', () => {
        const { text, projectOnly, coordinatorId, question: n } = input;
        const { question } = asked(coordinatorId, n);
        const project = projectOnly
          ? stage.world.projects.find(({ id }) => id === coordinatorOf(stage, coordinatorId).projectId)!.name
          : null;
        const was = autopilotOf(stage).preferences;
        const next = `${was}${was && '\n\n'}${spoken(text, question, project)}`;
        if ([...next].length > 10_000)
          throw apiError({ status: 400, code: 'invalid_deputy_preferences', message: '判断偏好写满了' });
        preferencesWrittenElsewhere(stage, next, { by: 'user', coordinatorId: null, at: stage.now() });
        const version = stage.autopilotWrites.length;
        changeQuestions(stage, coordinatorId, (q, at) =>
          q.n === n
            ? {
                ...q,
                feedback: {
                  ...q.feedback,
                  at,
                  preferences: [...(q.feedback?.preferences ?? []), { version, text, project: projectOnly }],
                },
                updatedAt: at,
              }
            : q,
        );
        return { version };
      });
    },
    removeDeputyPassage: (version) => {
      stage.autopilotWrites.push({ removed: version });
      return stage.answer('removeDeputyPassage', () => {
        const own = (q: CoordinatorQuestion) => q.feedback?.preferences?.find((each) => each.version === version);
        const record = (stage.world.coordinators ?? []).find(({ demo }) => demo.work.questions.some(own));
        const question = record?.demo.work.questions.find(own);
        const { preferences } = autopilotOf(stage);
        // The page's stories only add at the end: what was written there is found by its words.
        const start = question ? preferences.indexOf(`- ${own(question)!.text}（来自「${question.question}」`) : -1;
        if (!record || start < 0)
          throw apiError({
            status: 409,
            code: 'deputy_preferences_changed',
            message: '已经改过，去偏好里改',
          });
        const end = preferences.indexOf('\n\n', start);
        const rest = preferences.slice(0, start).trimEnd() + (end < 0 ? '' : preferences.slice(end));
        preferencesWrittenElsewhere(stage, rest, { by: 'user', coordinatorId: null, at: stage.now() });
        changeQuestions(stage, record.id, (q, at) => {
          if (!own(q)) return q;
          const { preferences: held, ...others } = q.feedback!;
          const left = held!.filter((each) => each.version !== version);
          const feedback = { ...others, ...(left.length > 0 && { preferences: left }) };
          return { ...q, feedback: Object.keys(feedback).length > 1 ? feedback : null, updatedAt: at };
        });
      });
    },
    saveDeputyAlways: ({ on }) => {
      stage.autopilotWrites.push({ always: on });
      return stage.answer('saveDeputyAlways', () => {
        stage.world.autopilot = { ...stage.world.autopilot, always: on };
        stage.push({ type: 'autopilot.updated' });
        return autopilotOf(stage);
      });
    },
    getDeputyAccuracy: () =>
      stage.answer('getDeputyAccuracy', () =>
        structuredClone(
          stage.world.deputyAccuracy ?? {
            counted: 0,
            since: null,
            levels: (['low', 'mid', 'high'] as const).map((level) => ({
              level,
              taken: 0,
              differs: 0,
              excused: 0,
              questions: [],
            })),
          },
        ),
      ),
  };
}
