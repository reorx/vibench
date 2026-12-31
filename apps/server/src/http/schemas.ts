import { BUILTIN_SOUND_IDS, CUSTOM_SOUND_LIMITS } from '@vibench/connection/notification-sounds';
import { relayInviteSchema } from '@vibench/connection/relay';
import { usagePages } from '@vibench/connection/usage';
import type { RelayJoinRequest, UsagePageRequest, SaveDeckLayoutInput } from '@vibench/http';
import { CLI_PERMISSIONS } from '../db/schema.ts';
import type {
  AppearanceCategory,
  AppearanceHue,
  AppearancePreset,
  AppearanceSettings,
  AppearanceSlot,
  NoticeEvent,
  NotificationSettings,
  RenameNotificationSoundInput,
  SetupGuideAction,
} from '@vibench/http';
import {
  CLAUDE_MANUAL_ONLY_SKILLS_MAX,
  CLAUDE_SKILL_NAME_MAX_LENGTH,
  CLAUDE_SKILL_NAME_PATTERN,
  absolutePathSchema,
  claudeRuntimeSchema,
  fsCreateFolderPayload,
  permissionId,
} from '@vibench/protocol';
import { z } from 'zod';
import { ATTENTION_REASONS, INITIAL_KINDS, WORKSPACES } from '../db/schema.ts';
import { isBlank } from '../domain/text.ts';

// Text the user writes for claude is never trimmed or otherwise changed, here or anywhere else.

const id = z.string().min(1);
export const relayJoinBody = z.strictObject({
  code: relayInviteSchema,
}) satisfies z.ZodType<RelayJoinRequest>;
/** What an Issue can run on. */
const agentChoiceSchema = z.enum(['claude', 'codex', 'agy']);
/** With Pi: a device's Agents, a Coordinator's model and the presets. */
const anyAgentSchema = z.enum(['claude', 'codex', 'agy', 'pi']);
/** GET /api/devices/:id/agents?agent=: that one alone, without waiting for the others. */
export const agentQuery = anyAgentSchema.optional();
export const agentParam = anyAgentSchema;

export const usagePageBody = z
  .object({
    page: z.enum(usagePages),
    agentCheck: z.boolean().optional(),
  })
  .strict() satisfies z.ZodType<UsagePageRequest>;

export const providerField = z.enum(['subscription', 'api']).nullable().optional();
export const providerFitsAgent = (input: { agent?: string; provider?: string | null }) =>
  input.agent === undefined || input.agent === 'claude' || input.provider == null;
export const providerAgentError = { path: ['provider'], message: '只有 Claude 可以选择 Provider' };

/** Text the user has to fill in: refused when blank (see isBlank), otherwise kept exactly as sent. */
const filled = (label: string) => z.string().refine((text) => !isBlank(text), `${label}不能为空或只有空白`);

/** Text that may be left empty for now, but once written must hold more than whitespace. */
const emptyOrFilled = (label: string) =>
  z.string().refine((text) => text === '' || !isBlank(text), `${label}不能只有空白，不写就留空`);

const noDeviceOverride = z.never({ error: 'Issue 只能在项目主设备上执行，不能指定 deviceId' }).optional();
export const moveIssueBody = z.object({ categoryId: z.string().min(1), deviceId: noDeviceOverride });

/** A public version, as release.json has it. */
export const updateVersionBody = z.strictObject({
  version: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/),
});

export const loginBody = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

/** Whole, or from the device's home directory (~/…). */
const projectPath = z.union([absolutePathSchema, z.string().startsWith('~/')]);
export const projectBody = z.object({
  path: projectPath,
  name: filled('项目名称').optional(),
  deviceId: id.optional(),
});

export const updateProjectBody = z.union([
  z.strictObject({ name: filled('项目名称') }),
  z.strictObject({ path: projectPath }),
]);
export const foldersQuery = z.object({
  path: z.union([projectPath, z.literal('~')]),
  hidden: z.enum(['1', '0']).optional(),
});
export const patchDeviceBody = z
  .object({
    sshTarget: z.string().max(300).nullable().optional(),
    updateProxyAllowed: z.boolean().optional(),
  })
  .refine((body) => body.sshTarget !== undefined || body.updateProxyAllowed !== undefined);

export const createFolderBody = fsCreateFolderPayload.strict();
export const openFolderDialogBody = z.strictObject({ projectId: id.optional(), start: absolutePathSchema.optional() });
/** What the user saw running when they said yes (ProjectUse). */
export const deleteProjectBody = z.strictObject({
  coordinatorIds: z.array(id).max(1000),
  issueIds: z.array(id).max(1000),
});

export const switchToWorktreeBody = z.object({ acknowledgeDirty: z.boolean().optional() }).strict();
export const executeBody = z
  .object({
    switchToWorktree: z.boolean().optional(),
    acknowledgeMainBusy: z.boolean().optional(),
    queue: z.boolean().optional(),
    deviceId: z.string().min(1).optional(),
    agent: agentChoiceSchema.optional(),
    provider: providerField,
    model: z.string().min(1).optional(),
    effort: z.string().min(1).nullable().optional(),
  })
  .strict()
  .refine(providerFitsAgent, providerAgentError);
export const startIssueBody = z
  .object({
    deviceId: noDeviceOverride,
    expectedRevision: filled('版本').optional(),
  })
  .strict();
/** prompt: the first message as the user changed it in the dialog, sent as written; left out when unchanged. */
export const mergeBody = z
  .object({
    agent: agentChoiceSchema,
    provider: providerField,
    model: z.string().min(1),
    effort: z.string().min(1).nullable().optional(),
    interrupt: z.boolean().optional(),
    queue: z.boolean().optional(),
    acknowledgeMainBusy: z.boolean().optional(),
    prompt: filled('提示词').optional(),
  })
  .strict()
  .refine(providerFitsAgent, providerAgentError);
/** A rebase session neither holds nor waits for the project directory: no queue, no acknowledgeMainBusy. */
export const rebaseBody = z
  .object({
    agent: agentChoiceSchema,
    provider: providerField,
    model: z.string().min(1),
    effort: z.string().min(1).nullable().optional(),
    interrupt: z.boolean().optional(),
    prompt: filled('提示词').optional(),
  })
  .strict()
  .refine(providerFitsAgent, providerAgentError);
/** No line break of any kind: a name or title is one line. Blank text is left to the other checks. */
const oneLine = (label: string) => (text: z.ZodString) =>
  text.refine((value) => isBlank(value) || !/[\r\n\u2028\u2029]/.test(value), `${label}只能是一行`);
/** Counted in characters, the way they are seen: an emoji is one, not two UTF-16 units. */
const atMost = (label: string, max: number) => (text: z.ZodString) =>
  text.refine((value) => [...value].length <= max, `${label}不能超过 ${max} 个字符`);
const sessionTitle = atMost('title', 200)(oneLine('title')(z.string())).nullable();

/** 会话 Goal: as written, several lines allowed, counted in characters as seen; the web's checkSessionGoal says the same. */
export const SESSION_GOAL_MAX = 2000;
/** 空白, a built-in template or the user's own: stp_ and a ULID, as ids.ts makes it (26 of Crockford's base 32). */
const TEMPLATE_ID = /^(?:blank|planning|design|rework|verification|review|stp_[0-9A-HJKMNP-TV-Z]{26})$/;

/**
 * What a template makes of the session it starts: 验证 and Code Review their kind, 规划 and 设计 their
 * purpose; 空白, 返工 and the user's own templates neither. A request says the same in both (R2-01): the
 * kind and purpose decide what the session does, the template how it is numbered.
 */
function templateMakes(templateId: string): { kind?: 'verification' | 'review'; purpose?: 'planning' | 'design' } {
  if (templateId === 'verification' || templateId === 'review') return { kind: templateId };
  if (templateId === 'planning' || templateId === 'design') return { purpose: templateId };
  return {};
}

/**
 * A session the user adds to an issue. What fails in goal is invalid_session_goal, in name
 * invalid_session_name (see the route), the rest invalid_request. A name left out is the server's to
 * give; title is accepted and ignored (API 74); the Goal and the prompt are kept and sent as written.
 */
export const createSessionBody = z
  .object({
    deviceId: noDeviceOverride,
    name: atMost('name', 24)(oneLine('name')(filled('name'))).optional(),
    title: sessionTitle.optional(),
    goal: atMost('Goal', SESSION_GOAL_MAX)(filled('Goal')),
    templateId: z.string().regex(TEMPLATE_ID, 'templateId 是 blank、内置模板的 id 或自己模板的 stp_ id'),
    prompt: filled('第一条消息'),
    agent: agentChoiceSchema,
    provider: providerField,
    model: z.string().min(1),
    effort: z.string().min(1).nullable().optional(),
    kind: z.enum(['verification', 'review']).optional(),
    purpose: z.enum(['planning', 'design']).optional(),
    designSkills: z.boolean().optional(),
    planMode: z.boolean().optional(),
    interrupt: z.boolean().optional(),
    writesCode: z.boolean().optional(),
    queue: z.boolean().optional(),
    acknowledgeMainBusy: z.boolean().optional(),
  })
  .strict()
  .refine(providerFitsAgent, providerAgentError)
  .refine((input) => !input.purpose || !input.kind, { message: '规划和设计会话不能同时指定 kind' })
  .refine(
    (input) => {
      const made = templateMakes(input.templateId);
      return input.kind === made.kind && input.purpose === made.purpose;
    },
    {
      path: ['templateId'],
      message:
        'templateId 和 kind、purpose 不一致：验证、Code Review 模板带同名的 kind，规划、设计模板带同名的 purpose，其他模板两个都不带',
    },
  )
  .refine((input) => input.designSkills === undefined || input.purpose === 'design', {
    message: 'designSkills 只用于设计会话',
  })
  .refine((input) => input.purpose !== undefined || input.kind === undefined || input.planMode !== true, {
    path: ['planMode'],
    message: '验证和 Code Review 会话不能使用 plan mode',
  })
  .refine((input) => input.purpose !== 'design' || input.planMode !== true, {
    path: ['planMode'],
    message: '设计会话不用 plan mode',
  });
/** A blank title is taken for none. */
export const updateSessionBody = z.object({ title: sessionTitle }).strict();
const reportSubject = z.custom<import('@vibench/http').ReportSubject>(
  (v) => typeof v === 'string' && /^(coordinator|task:\d+|role:.+)$/.test(v),
);
export const confirmReportLabelsBody = z
  .object({
    labels: z.array(z.object({ subject: reportSubject, text: z.string() }).strict()),
  })
  .strict();

export const saveReportLabelsBody = z
  .object({
    labels: z.array(
      z
        .object({
          subject: reportSubject,
          text: z
            .string()
            .regex(/^[^\r\n\u2028\u2029]*$/)
            .nullable(),
          hidden: z.boolean(),
          allowed: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();

/** Claude only. The model is kept as written; whether a device has it is seen when the side agent starts there. */
export const saveSideAgentSettingsBody = z
  .object({
    agent: z.literal('claude'),
    provider: providerField,
    model: z
      .string()
      .max(300)
      .refine((model) => !isBlank(model), 'model不能为空或只有空白'),
    effort: z.string().min(1).max(100).nullable().optional(),
  })
  .strict();
/**
 * A session template of the user's own. Its default session name passes the rules of a new session's
 * name. The content is checked by the service (blank, unknown variables), like a prompt.
 */
export const saveSessionTemplateBody = z
  .object({
    title: atMost('模板名', 100)(oneLine('模板名')(filled('模板名'))),
    sessionName: atMost('默认的会话 name', 24)(oneLine('默认的会话 name')(filled('默认的会话 name'))),
    content: z.string(),
  })
  .strict();
export const renderTemplateBody = z.object({}).strict();
/** Prompts are checked by the service (blank, unknown variables) and otherwise kept as written. */
export const savePromptBody = z.object({ content: z.string() }).strict();
export const promptPreviewBody = z.object({ content: z.string(), issueId: id.optional() }).strict();
/**
 * The account's Claude runtime (Claude 运行方式): all five items of the protocol's snapshot, nothing
 * else. Skill names as the protocol takes them, at most 100, no name twice.
 */
const claudeRuntimeItems = claudeRuntimeSchema.extend({
  manualOnlySkills: z
    .array(
      z
        .string()
        .max(CLAUDE_SKILL_NAME_MAX_LENGTH, `skill 名字不能超过 ${CLAUDE_SKILL_NAME_MAX_LENGTH} 个字符`)
        .regex(
          CLAUDE_SKILL_NAME_PATTERN,
          'skill 名字只能用字母、数字、点、下划线和短横线，以字母或数字开头，可以带一个插件前缀（plugin:skill）',
        ),
    )
    .max(CLAUDE_MANUAL_ONLY_SKILLS_MAX, `只能手动调用的 skill 最多 ${CLAUDE_MANUAL_ONLY_SKILLS_MAX} 个`),
});
const claudeRuntime = claudeRuntimeItems
  .strict()
  .refine((runtime) => new Set(runtime.manualOnlySkills).size === runtime.manualOnlySkills.length, {
    path: ['manualOnlySkills'],
    message: 'skill 名字重复了',
  });
/**
 * An issue's override: any of the items. The list can only be turned off ([], hide no skill): it is
 * edited on the Agents page alone. The service drops what equals the account's runtime.
 */
const claudeRuntimeOverride = claudeRuntimeItems
  .omit({ manualOnlySkills: true })
  .partial()
  .extend({
    manualOnlySkills: z.tuple([], { error: 'Issue 上只能关掉 skill 清单（[]），清单本身在 Agents 页修改' }).optional(),
  })
  .strict();

/** PUT /api/claude-runtime-settings. null: back to the built-in default. */
export const saveClaudeRuntimeSettingsBody = z.object({ settings: claudeRuntime.nullable() }).strict();

const APPEARANCE_HUES = [
  'red',
  'orange',
  'amber',
  'yellow',
  'lime',
  'green',
  'teal',
  'blue',
  'indigo',
  'purple',
  'pink',
  'grey',
] as const satisfies readonly AppearanceHue[];
const APPEARANCE_SLOTS = [
  'work',
  'ask',
  'done',
  'fault',
  'cat-fault',
  'cat-decide',
  'cat-stopped',
  'cat-wrapup',
  'wf-backlog',
  'wf-todo',
  'wf-in-progress',
  'wf-in-review',
  'wf-to-merge',
  'wf-done',
  'wf-cancelled',
  'verdict-pass',
  'verdict-fail',
  'verdict-needs-user',
] as const satisfies readonly AppearanceSlot[];
const APPEARANCE_CATEGORIES = ['fault', 'decide', 'stopped', 'wrapup'] as const satisfies readonly AppearanceCategory[];
const APPEARANCE_PRESETS = ['signal', 'colorblind', 'contrast'] as const satisfies readonly AppearancePreset[];

/** Only names the server knows; what a preset or a colour looks like is the web's. */
const appearanceSettings = z
  .object({
    preset: z.enum(APPEARANCE_PRESETS),
    colors: z.partialRecord(z.enum(APPEARANCE_SLOTS), z.enum(APPEARANCE_HUES)),
    reasons: z.partialRecord(z.enum(ATTENTION_REASONS), z.enum(APPEARANCE_CATEGORIES)),
  })
  .strict() satisfies z.ZodType<AppearanceSettings>;

/** PUT /api/appearance. null: back to the default. */
export const saveAppearanceBody = z.object({ settings: appearanceSettings.nullable() }).strict();

const NOTICE_EVENTS = [
  'question',
  'review',
  'flag',
  'router_stopped',
  'reply',
  'question_reminder',
] as const satisfies readonly NoticeEvent[];
const soundChoice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('builtin'), id: z.enum(BUILTIN_SOUND_IDS) }),
  // The service checks that the account has it (domain/notification-settings.ts).
  z.strictObject({ kind: z.literal('custom'), id }),
]);
/** PUT /api/notification-settings: every type, with its switch and its sound. */
export const saveNotificationSettingsBody = z.strictObject({
  events: z.record(z.enum(NOTICE_EVENTS), z.strictObject({ notify: z.boolean(), sound: soundChoice })),
}) satisfies z.ZodType<NotificationSettings>;
/** The name of a sound the user recorded: of POST /api/notification-sounds, in the query, and of PATCH. */
export const notificationSoundName = filled('提示音的名字').refine(
  (name) => [...name].length <= CUSTOM_SOUND_LIMITS.nameMax,
  `提示音的名字不能超过 ${CUSTOM_SOUND_LIMITS.nameMax} 个字`,
);
export const renameNotificationSoundBody = z.strictObject({
  name: notificationSoundName,
}) satisfies z.ZodType<RenameNotificationSoundInput>;

/** POST /api/setup-guide: one decision of the user in 设置向导. */
export const setupGuideBody = z.discriminatedUnion('action', [
  z.object({ action: z.enum(['skip', 'unskip']), step: z.enum(['permissions', 'phone', 'app']) }).strict(),
  z.object({ action: z.enum(['confirm_defaults', 'close', 'dismiss_card', 'app_installed']) }).strict(),
  z.object({ action: z.literal('start_first_run'), coordinatorId: z.string().min(1) }).strict(),
]) satisfies z.ZodType<SetupGuideAction>;

const claudeApiKey = z
  .string()
  .min(1)
  .max(1024)
  .refine((key) => !/[^!-~]/.test(key), 'API Key 只能包含可见的 ASCII 字符');
export const saveClaudeApiCredentialsBody = z.object({ apiKey: claudeApiKey });
export const testClaudeApiCredentialsBody = z.object({ apiKey: claudeApiKey.optional() });

const issueFields = {
  provider: providerField,
  deviceId: id.nullable().optional(),
  agent: agentChoiceSchema,
  model: z.string().min(1),
  effort: z.string().min(1).nullable(),
  title: filled('标题'),
  /** A draft may be saved before its description is written; starting needs one. */
  description: emptyOrFilled('描述'),
  initialKind: z.enum(INITIAL_KINDS),
  designSkills: z.boolean(),
  planMode: z.boolean(),
  workspace: z.enum(WORKSPACES),
  /** null means not set; a blank string is refused rather than taken for null. */
  extraRequirements: filled('额外验收要求').nullable(),
  dependsOn: z.array(id),
  /** ii_ and upl_ ids; the service checks them (domain/issues/attachments.ts). */
  attachments: z.array(id),
};

/**
 * The follow-up and merge selections, editable even after starting. All null means follow the account
 * default. The service checks that an explicitly selected different agent has a model.
 */
const followUpSettings = {
  executeAgent: agentChoiceSchema.nullable(),
  executeProvider: providerField,
  executeModel: z.string().min(1).nullable(),
  executeEffort: z.string().min(1).nullable(),
  mergeAgent: agentChoiceSchema.nullable(),
  mergeProvider: providerField,
  mergeModel: z.string().min(1).nullable(),
  mergeEffort: z.string().min(1).nullable(),
  autoMerge: z.boolean(),
  autoReview: z.boolean(),
  reviewAgent: agentChoiceSchema.nullable(),
  reviewProvider: providerField,
  reviewModel: z.string().min(1).nullable(),
  reviewEffort: z.string().min(1).nullable(),
  verificationMode: z.enum(['auto', 'off']),
  verificationAgent: agentChoiceSchema.nullable(),
  verificationProvider: providerField,
  verificationModel: z.string().min(1).nullable(),
  verificationEffort: z.string().min(1).nullable(),
};

export const createIssueBody = z
  .object({
    ...issueFields,
    verificationMode: followUpSettings.verificationMode.default('auto'),
    mergeAgent: followUpSettings.mergeAgent.default(null),
    mergeProvider: providerField,
    mergeModel: followUpSettings.mergeModel.default(null),
    mergeEffort: followUpSettings.mergeEffort.default(null),
    autoMerge: followUpSettings.autoMerge.default(false),
    autoReview: followUpSettings.autoReview.default(false),
    reviewAgent: followUpSettings.reviewAgent.default(null),
    reviewProvider: providerField,
    reviewModel: followUpSettings.reviewModel.default(null),
    reviewEffort: followUpSettings.reviewEffort.default(null),
    verificationAgent: followUpSettings.verificationAgent.default(null),
    verificationProvider: providerField,
    verificationModel: followUpSettings.verificationModel.default(null),
    verificationEffort: followUpSettings.verificationEffort.default(null),
    agent: issueFields.agent.default('claude'),
    model: issueFields.model.default('opus'),
    effort: issueFields.effort.default(null),
    initialKind: issueFields.initialKind.default('planning'),
    designSkills: issueFields.designSkills.default(true),
    executeAgent: followUpSettings.executeAgent.default(null),
    executeProvider: providerField,
    executeModel: followUpSettings.executeModel.default(null),
    executeEffort: followUpSettings.executeEffort.default(null),
    planMode: issueFields.planMode.default(true),
    extraRequirements: issueFields.extraRequirements.default(null),
    dependsOn: issueFields.dependsOn.default([]),
    attachments: issueFields.attachments.default([]),
    /** null: follow the account's Claude runtime in everything. */
    claudeRuntimeOverride: claudeRuntimeOverride.nullable().default(null),
    /** false saves a draft. */
    start: z.boolean().default(false),
  })
  .strict()
  // Refused before anything is saved, rather than leaving a draft behind a failed start.
  .refine((body) => !body.start || body.description !== '', {
    path: ['description'],
    message: '启动时描述不能为空',
  });

export const updateIssueBody = z
  .object({ ...issueFields, ...followUpSettings, claudeRuntimeOverride: claudeRuntimeOverride.nullable() })
  .partial()
  .extend({ expectedRevision: filled('版本') })
  .strict();

export const previewBody = z
  .object({
    description: z.string(),
    initialKind: z.enum(INITIAL_KINDS).optional(),
    planMode: z.boolean().optional(),
    designSkills: z.boolean().optional(),
    agent: agentChoiceSchema.optional(),
    title: z.string().optional(),
    extraRequirements: z.string().nullable().optional(),
    issueId: id.optional(),
  })
  .strict();

/** No text goes with a compaction: nothing is held to be sent after it. */
export const compactBody = z.object({}).strict();

export const messageBody = z.object({
  text: filled('消息'),
});

export const resumeBody = z.object({
  text: filled('消息').optional(),
});

/** Only the shape. The rules that depend on the question are in domain/question-answer.ts. */
export const answerBody = z.object({
  answers: z.array(
    z.object({
      question: z.union([z.string().min(1), z.number().int().nonnegative()]),
      labels: z.array(z.string()),
      custom: z.string().optional(),
    }),
  ),
  comment: z.string().optional(),
});

/** Allowed, or denied with what the user wrote to claude, if anything. */
export const decideBody = z.union([
  z.object({ allow: z.literal(true) }).strict(),
  z.object({ allow: z.literal(false), reason: filled('理由').optional() }).strict(),
]);

const annotation = z.object({
  id: id,
  quote: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
  comment: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
  updatedAt: z.iso.datetime({ offset: true }),
});

/** Only the shape. The rules on what the user wrote are in domain/issue-sessions/plan-review.ts. */
export const reviewBody = z.object({
  annotations: z.array(annotation),
  comment: z.string().optional(),
});

export const itemsQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.number().int().positive().optional(),
    after: z.coerce.number().int().nonnegative().optional(),
  })
  .refine((query) => query.before === undefined || query.after === undefined, {
    message: 'before and after cannot be combined',
  });

const coordinatorRouterMode = z.enum(['isolated', 'in-project']);
export const createCoordinatorBody = z
  .object({
    projectId: filled('projectId'),
    provider: providerField,
    routerMode: coordinatorRouterMode.optional(),
    routerModel: z
      .strictObject({ agent: anyAgentSchema, model: filled('Model'), effort: z.string().nullable() })
      .optional(),
    features: z
      .strictObject({ notify_router: z.boolean().optional(), worker_messages: z.boolean().optional() })
      .optional(),
  })
  .strict();
export const coordinatorQuestionGroupParam = z
  .string()
  .regex(/^[1-9]\d*$/)
  .pipe(z.coerce.number<string>().int().positive());
export const coordinatorCardsQuery = z.strictObject({ kind: z.enum(['recap', 'overview']) });
export const coordinatorPresenceBody = z.object({ idleMs: z.number().int().min(0).max(600_000) }).strict();
const thresholdTokens = z.number().int().positive().multipleOf(1_000).nullable();
export const coordinatorRouterThresholdBody = z.strictObject({
  sessionId: filled('会话 ID'),
  expectedOverrideTokens: thresholdTokens,
  windowTokens: z.number().int().positive().nullable(),
  tokens: thresholdTokens,
});
const coordinatorModel = z.strictObject({
  agent: anyAgentSchema,
  model: filled('Model'),
  effort: z.string().min(1).nullable(),
});
export const coordinatorRouterModelBody = z.union([
  z.strictObject({
    model: coordinatorModel,
  }),
  z.strictObject({ followFile: z.literal(true) }),
]);
export const coordinatorRouterInterruptBody = z.strictObject({ batch: z.number().int().positive() });
export const coordinatorReadBody = z.object({ seq: z.number().int().positive() }).strict();
export const coordinatorGroupCancelBody = z
  .object({
    numbers: z.array(z.number().int().positive()).min(1).max(6),
    reason: z.string().optional(),
  })
  .strict();
const differs = z.enum(['advice', 'idea', 'unclear']);
export const coordinatorQuestionFeedbackBody = z
  .strictObject({
    needless: z.boolean().optional(),
    differs: differs.nullable().optional(),
    why: z.string().nullable().optional(),
    deputy: z.enum(['right', 'wrong']).nullable().optional(),
  })
  .refine((change) => Object.keys(change).length > 0);

export const coordinatorGroupAnswerBody = z
  .object({
    note: z.string().optional(),
    answers: z.array(
      z
        .object({
          n: z.number().int().positive(),
          option: z.string().optional(),
          needless: z.literal(true).optional(),
          why: z.string().optional(),
          differs: differs.optional(),
          text: z.string().optional(),
        })
        .strict(),
    ),
    change: z.literal(true).optional(),
  })
  .strict();
export const coordinatorWorkerDisplayBody = z.strictObject({
  pinned: z.boolean().optional(),
  color: z.string().nullable().optional(),
});
export const coordinatorHandBackBody = z.object({ summary: z.boolean() }).strict();

/** What the user says of a file, with its pictures (API 193): which of the message's attachments they are. */
const comment = { to: z.string(), text: z.string(), images: z.array(z.number().int().min(0)).max(20).optional() };

/** Where on a file it is (API 195), as the user marked it. */
const spot = z.strictObject({
  file: z.string().optional(),
  picture: z.strictObject({ item: z.string(), side: z.enum(['before', 'now', 'after']) }).optional(),
  element: z.strictObject({ words: z.string(), selector: z.string() }).optional(),
  rect: z.strictObject({ x: z.number(), y: z.number(), w: z.number(), h: z.number() }),
  pageWidth: z.number().optional(),
  shot: z.number().int().min(0).nullable(),
});

export const coordinatorToolDecisionBody = z.strictObject({ decision: z.enum(['approve', 'reject']) });

/** Blank words are allowed only with attachments (9b), annotations, review or handled; the ids are checked when the words are taken. */
export const coordinatorMessageBody = z
  .object({
    model: coordinatorModel.optional(),
    text: z.string(),
    refs: z
      .array(
        z.union([
          z.strictObject({ to: z.string() }),
          z.strictObject({ ...comment, quote: z.string(), file: z.string().optional() }),
          z.strictObject({ ...comment, item: z.string() }),
          z.strictObject({ ...comment, spot }),
          z.strictObject(comment),
        ]),
      )
      .optional(),
    review: z
      .array(z.strictObject({ artifact: z.string(), verdict: z.enum(['lgtm', 'read', 'shelved']) }))
      .min(1)
      .optional(),
    shelve: z.strictObject({ flag: z.string().regex(/^F[1-9]\d*$/), on: z.boolean() }).optional(),
    handled: z
      .string()
      .regex(/^F[1-9]\d*$/)
      .optional(),
    attachments: z.array(z.string().min(1)).max(20).optional(),
    to: z.string().optional(),
    via: z.literal('session').optional(),
    takenOver: z.boolean().optional(),
    reactivate: z.boolean().optional(),
    sendId: z.string().min(1).max(64).optional(),
  })
  .strict()
  .refine(
    (body) =>
      (body.attachments?.length ?? 0) > 0 ||
      body.refs?.some((ref) => 'text' in ref) ||
      !!body.review ||
      body.shelve !== undefined ||
      body.handled !== undefined ||
      !isBlank(body.text),
    {
      message: '消息不能为空或只有空白',
      path: ['text'],
    },
  )
  .refine(
    (body) => !!body.shelve || body.to !== undefined || (body.via === undefined && body.reactivate === undefined),
    {
      message: '指定 Worker 后才能在会话里直接谈或重新启用',
      path: ['to'],
    },
  );
const autopilotLevel = z.enum(['off', 'low', 'mid', 'high']);
const autopilotChange = z.union([
  z.strictObject({ level: autopilotLevel, minutes: z.literal([30, 60, 120]).optional() }),
  z.strictObject({ follow: z.literal(true) }),
]);
const day = z
  .array(
    z.strictObject({
      from: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
      rest: autopilotLevel.nullable(),
    }),
  )
  .min(1)
  .max(1440)
  .refine((parts) => parts.every(({ from }, i) => !i || parts[i - 1]!.from < from));
export const autopilotDayBody = z.strictObject({ day, was: day });
export const deputyPassageBody = z.strictObject({
  text: z.string(),
  projectOnly: z.boolean(),
  coordinatorId: z.string().min(1),
  question: z.int().positive(),
});
export const deputyAlwaysBody = z.strictObject({ on: z.boolean() });
export const deputyPreferencesBody = z.strictObject({ text: z.string(), was: z.string() });
export const deputyPromptBody = z.strictObject({ text: z.string(), was: z.string() });
export const coordinatorSettingsBody = z
  .strictObject({
    title: z.string().optional(),
    quotaAlerts: z.boolean().optional(),
    autopilot: autopilotChange.optional(),
    noticeMute: z
      .strictObject({ until: z.iso.datetime({ offset: true }).nullable() })
      .nullable()
      .optional(),
  })
  .refine((input) => Object.values(input).some((value) => value !== undefined));
export const coordinatorGuidelinesBody = z.strictObject({ lines: z.array(z.string()), was: z.array(z.string()) });
// Deck reads an exclusive position or an opaque, scope-bound list cursor.
const deckPositive = z
  .string()
  .regex(/^[1-9]\d*$/)
  .pipe(z.coerce.number<string>().int().positive());
const deckLimit = deckPositive.refine((value) => value <= 200).optional();
export const deckProjectsQuery = z.strictObject({});
export const deckPreferenceQuery = z.strictObject({ projectId: id });
export const deckScopeQuery = z.strictObject({ projectId: id.optional() });
export const deckIssuesQuery = deckScopeQuery.extend({
  q: z.string().optional(),
  group: z.enum(['open', 'recent', 'closed']),
  cursor: id.optional(),
  limit: deckLimit,
});
export const deckIssueQuery = z.strictObject({ before: deckPositive.optional(), limit: deckLimit });

const deckFields = {
  title: issueFields.title,
  description: z.string(),
  attachments: issueFields.attachments.optional(),
};
export const deckCreateIssueBody = z.strictObject({ projectId: id, ...deckFields });
const deckVersion = { expectedUpdatedAt: filled('更新时间') };
const deckEdit = z
  .strictObject({ ...deckFields, dependsOn: issueFields.dependsOn })
  .partial()
  .extend(deckVersion);
// Require one editable field, preserving the same union as DeckUpdateIssueInput.
export const deckUpdateIssueBody = z.union([
  deckEdit.required({ title: true }),
  deckEdit.required({ description: true }),
  deckEdit.required({ attachments: true }),
  deckEdit.required({ dependsOn: true }),
]);
export const deckPlannedBody = z.strictObject({ ...deckVersion, planned: z.boolean() });
export const deckStateBody = z.strictObject({ ...deckVersion, state: z.enum(['open', 'done', 'dropped']) });
const layoutIds = z
  .array(id)
  .max(2000)
  .refine((ids) => new Set(ids).size === ids.length, '不能有重复的 ID');
export const saveDeckLayoutBody = z.union([
  z.strictObject({ pinned: layoutIds, projects: layoutIds.optional() }),
  z.strictObject({ pinned: layoutIds.optional(), projects: layoutIds }),
]) satisfies z.ZodType<SaveDeckLayoutInput>;
export const startSettingsBody = z.strictObject({ dateName: z.boolean() });
export const deckStartBody = createCoordinatorBody.extend({
  title: z
    .string()
    .trim()
    .min(1)
    .refine((title) => !/[\r\n\u0085\u2028\u2029]/u.test(title) && [...title].length <= 80)
    .optional(),
  text: z.string(),
  issueIds: z.array(id),
  attachments: z.array(id).max(20).optional(),
});

export const coordinatorLifecycleBody = z.object({}).strict();
export const coordinatorOverviewQuery = z.object({
  have: z
    .string()
    .regex(/^[a-zA-Z][\w-]*\.[\w-]+(?:,[a-zA-Z][\w-]*\.[\w-]+)*$/)
    .transform((value) => Object.fromEntries(value.split(',').map((pair) => pair.split('.'))))
    .optional(),
});
export const coordinatorThreadQuery = itemsQuery;
/** The cursor is the package's to read: it refuses one that is none. */
export const coordinatorSearchBody = z.strictObject({
  query: z.string().max(256),
  scope: z.enum(['mine', 'received', 'all']),
  before: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(100).optional(),
});
export const coordinatorOrdinalParam = z.coerce.number().int().positive();
export const coordinatorWorkerItemsQuery = itemsQuery.safeExtend({
  session: z.coerce.number().int().positive().optional(),
});

/**
 * A file's address may say how to show it: `view=page`, an HTML page fragment after its skeleton;
 * `view=embed`, an HTML file as an embedded preview in a plan shows it; `view=mark` (API 195), one with the marking
 * script, as a Coordinator's viewer shows it. The version query passes.
 */
export const fileQuery = z.object({ view: z.enum(['page', 'embed', 'mark']).optional() });

export const itemIdParam = z.coerce.number().int().positive();
export const endIssueBody = z
  .object({ interrupt: z.boolean().optional(), acknowledgeUnmerged: z.boolean().optional() })
  .strict();
/** Only the shape. The rules on the comment are in domain/issues/comments.ts. */
export const cancelIssueBody = endIssueBody.extend({ comment: z.string().optional() }).strict();
export const shelveIssueBody = z.object({ comment: z.string().optional() }).strict();
export const issueCommentBody = z.object({ text: z.string() }).strict();
export const recycleWorktreeBody = z.object({ force: z.boolean().optional() }).strict();

export const continueBody = z.object({}).strict();

/** Complete per-account selections; device availability is checked when a session starts. */
export const saveFollowUpAgentSettingsBody = z
  .object({
    kind: z.enum(['execute', 'review', 'verification', 'merge']),
    selection: z
      .object({
        agent: agentChoiceSchema,
        provider: providerField,
        model: filled('model').max(300),
        effort: z.string().min(1).max(100).nullable().optional(),
      })
      .strict()
      .refine(providerFitsAgent, providerAgentError)
      .nullable(),
  })
  .strict();

export const webAuthnBody = z.record(z.string(), z.unknown());
export const passkeyLinkBody = z.object({ token: z.string() });
export const passkeyRenameBody = z.object({
  name: filled('通行密钥名称').refine((value) => [...value].length <= 60, '通行密钥名称不能超过 60 个字符'),
});
export const passkeyRegisterBody = passkeyLinkBody.extend({
  name: passkeyRenameBody.shape.name,
  response: webAuthnBody,
});

export const pushNoticesBody = z.object({ endpoint: z.string().min(1).max(4096) }).strict();
export const pushNoticeOpenedBody = pushNoticesBody.extend({
  key: z.string().regex(/^crd_[A-Za-z0-9]{1,64}:[1-9][0-9]{0,14}$/),
});
export const pushRenameBody = z.object({
  name: filled('通知设备名称').refine((value) => [...value].length <= 60, '通知设备名称不能超过 60 个字符'),
});
const pushKey = (bytes: number) =>
  z
    .string()
    .regex(/^[A-Za-z0-9_-]+={0,2}$/)
    .refine((value) => Buffer.from(value, 'base64url').length === bytes, '推送密钥格式不正确');
export const pushSubscribeBody = pushRenameBody.extend({
  endpoint: z.string().min(1).max(4096),
  keys: z.object({
    p256dh: pushKey(65).refine((value) => Buffer.from(value, 'base64url')[0] === 4),
    auth: pushKey(16),
  }),
});

/** Raw terminal bytes may be empty or whitespace; never trim or normalize them. */
export const herdrTerminalTextBody = z.object({ text: z.string(), submit: z.boolean().optional() }).strict();
export const herdrTerminalMouseBody = z
  .object({
    action: z.enum(['down', 'up', 'drag', 'move']),
    button: z.enum(['left', 'right', 'middle']),
    column: z.number().int().nonnegative(),
    row: z.number().int().nonnegative(),
    modifiers: z.number().int().nonnegative().optional(),
  })
  .strict();
export const herdrTerminalScrollBody = z
  .object({
    direction: z.enum(['up', 'down']),
    steps: z.number().int().min(1).max(1024),
    column: herdrTerminalMouseBody.shape.column,
    row: herdrTerminalMouseBody.shape.row,
  })
  .strict();
export const herdrTerminalSizeBody = z
  .object({ cols: z.number().int().positive(), rows: z.number().int().positive() })
  .strict();
export const herdrTerminalTakeoverBody = z.object({}).strict();
export const monitorHistoryQuery = z.object({ range: z.enum(['24h', '7d']) });
export const processEndParams = z.object({ pid: z.coerce.number().int().positive() });
export const processEndBody = z.object({ startedAt: z.string().min(1).max(100) });

export const herdrTerminalStreamQuery = z.object({
  device: z.string().min(1),
  pane: z.string().min(1),
  cols: z.coerce.number().int().positive(),
  rows: z.coerce.number().int().positive(),
});

const cliName = z.string().refine((name) => !isBlank(name) && [...name].length <= 60, '名字需要 1 到 60 个字符');
export const cliRequestBody = z.object({ name: cliName }).strict();
export const cliPollBody = z.object({ deviceCode: z.string().min(1).max(256) }).strict();
export const cliApproveBody = z.object({ permission: z.enum(CLI_PERMISSIONS) }).strict();
export const cliUpdateBody = z
  .object({ name: cliName.optional(), permission: z.enum(CLI_PERMISSIONS).optional() })
  .strict()
  .refine((patch) => patch.name !== undefined || patch.permission !== undefined, '需要名字或权限');

export const saveAgentPresetBody = z
  .object({
    agent: anyAgentSchema,
    provider: providerField,
    model: z
      .string()
      .min(1)
      .max(300)
      .refine((value) => value.trim().length > 0),
    modelName: z
      .string()
      .min(1)
      .max(300)
      .refine((value) => value.trim().length > 0),
    effort: z.string().min(1).max(100).nullable(),
  })
  .strict()
  .refine(providerFitsAgent, providerAgentError);

/** The most sessions one push connection looks at, named in its address or replaced later. */
const STREAM_SESSIONS = 32;
export const streamQuerySessionIds = z.array(z.string()).max(STREAM_SESSIONS);
export const devicePermissionParam = z.enum([...permissionId.options, 'automation']);
export const requestDevicePermissionBody = z.object({ mode: z.enum(['ask', 'settings']).optional() }).strict();

export const streamSessionsBody = z
  .object({ sessionIds: z.array(z.string().min(1).max(200)).max(STREAM_SESSIONS) })
  .strict();
export const streamAlertsBody = z
  .object({ notifies: z.boolean(), endpoint: z.string().min(1).max(4096).nullable() })
  .strict();
export const streamAlertClaimBody = z.object({ key: z.string().min(1).max(200) }).strict();
