export const WORKER_ROLES = ['advisor', 'design', 'plan', 'execute', 'review', 'verify'] as const;
export type WorkerRole = (typeof WORKER_ROLES)[number];

const ordinary = { readOnly: false, canWriteTasks: false, independentCheck: false, fullContext: false };

const roles = {
  advisor: {
    description: 'Answer the Router’s questions about the project and advise it on difficulties.',
    readOnly: true,
    fullContext: true,
  },
  design: { description: 'Deliver a design for the user to review, with any planning it requires.' },
  plan: {
    description:
      'Investigate the assigned request or problem, then deliver the findings and a plan page for the user to review, without implementing it.',
    canWriteTasks: true,
    instructions:
      'Use a plan-writing skill if one is available. Otherwise cover these in the spec: the goal, decisions and open questions, the approach, the steps or Tasks and how to verify them.',
  },
  execute: { description: 'Implement the assigned code changes.' },
  review: { description: 'Review the changes for defects.', independentCheck: true },
  verify: { description: 'Verify the result against its requirements.', independentCheck: true },
} satisfies Record<WorkerRole, Partial<typeof ordinary> & { description: string; instructions?: string }>;

export function workerRoleDefinition(name?: string | null) {
  const role = WORKER_ROLES.find((r) => r === name);
  return { ...ordinary, description: '', instructions: '', ...(role && roles[role]) };
}

const decomposition =
  'When asked to create Tasks, give each project-grounded scope, boundaries and completion criteria. Identify shared paths and which Task owns each.';

const independentCheck =
  'Inspect the diff independently against the Task’s boundaries and completion criteria and the Decisions and Question answers it relies on. Check that existing tests and assertions retain their coverage, run the actual tests, and report your verdict, the revision examined, the checks performed and where to find the evidence. Submit a screenshot only when it shows a problem you found.';

const inspection =
  'You may leave comments on Vibench Issues. Use Bash only for inspection and avoid lengthy tests and builds.';

function assignment(description: string, readOnly: boolean, decompose: boolean) {
  return [description, readOnly && 'Leave project files unchanged.', decompose && decomposition]
    .filter(Boolean)
    .join(' ');
}

export const roleDescription = [
  'What the Worker is for. Each role is told:',
  ...WORKER_ROLES.map((role) => {
    const def = workerRoleDefinition(role);
    return role + ': ' + assignment(def.description, def.readOnly, def.canWriteTasks);
  }),
  'Omit it for a one-off request that fits none of these.',
].join('\n');

export function workerRoleInstructions(worker: {
  role: string | null;
  roleDescription?: string | null;
  roleInstructions?: string | null;
  fullContext?: boolean;
  readOnly?: boolean;
  independentCheck?: boolean;
  canWriteTasks: boolean;
  planDir?: string;
}): string[] {
  const { role, readOnly = false, planDir } = worker;
  const def =
    worker.roleDescription == null
      ? workerRoleDefinition(role)
      : {
          description: worker.roleDescription,
          instructions: worker.roleInstructions,
          canWriteTasks: worker.canWriteTasks,
        };
  // An explicit grant to another legacy role permits Task writes without changing its assignment.
  const decompose = worker.canWriteTasks && (!def.description || def.canWriteTasks) && !!role;
  const words = [
    assignment(def.description, readOnly, decompose),
    def.instructions,
    readOnly && inspection,
    worker.independentCheck && independentCheck,
    worker.fullContext && worker.roleDescription != null && 'You may read the entire Thread.',
  ]
    .filter(Boolean)
    .join(' ');
  const instructions = role ? ['Role: ' + role + (words ? ' — ' + words : '')] : [];
  if (decompose)
    instructions.push(
      'Keep verification in the Task being verified. Explain the Task IDs and rationale in your reply. Leave assignment of Tasks to the Router.',
    );
  if (readOnly && planDir)
    instructions.push(
      `If the answer needs more than a reply, write it as a Markdown file in ${planDir}, submit it with submit_artifact and refer to it by the returned ID in your reply. Write files nowhere else.`,
    );
  return instructions;
}
