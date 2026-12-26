# HTTP contract

This package contains types only for the Server's HTTP responses and push messages. Import them
from `@vibench/http`; the API's behavior is described in `../../kb/docs/server-api.md`.

Workbench contracts are defined in `src/activities.ts` and `src/workbench.ts`. An activity has an
immutable snapshot (`data`) and, for questions, plan versions and messages, the current `subject`.
`KnownIssueActivity` ties those fields to each known kind; `IssueActivity` also accepts future kinds.
Question subjects carry the complete `Question` so clients can show options as well as answers.

Worktree issues are in `src/worktrees.ts` (`Issue.worktree`, its observation and problem, the merge
request and preview) and `src/prompts.ts` (the prompts page and session templates). Every session has
a `name` (only shown) and a `source` (why it was made, which rules look at), an editable `title`, the
`sessionNote` it was started with and its `turns`; `CreateSessionInput` adds one to an issue. A
session's `summary` is the summary file it wrote, once vibench looked for it, with its first sentence
worked out by the server. A session's `contextUsage` is how full its agent's context is, a whole
percent the server works out per agent, null while unknown. `src/agent.ts` is the API the `vibench` command line calls from inside a
session (`/agent/v1`): reads, and asking for and submitting a verification.

Agent verification is in `src/verification.ts` (the issue's request, a verification session's verdict and
the batches of artifacts) and `src/items.ts` (an issue's items: its plan, and its artifacts by name,
each version with its file). `src/plans.ts` is the old path of `src/items.ts`.

The project list (`GET /api/projects`) answers with `ProjectSummary` (`src/common.ts`): each project
with how many issues it has per category and its latest activity. A `Device`, in the device list and
`device.updated`, carries its `agents` with their quota, as `DeviceDetail` always did.

Issue attention, shelf and end time are optional for older Server responses. Adding these types does
not implement the Workbench routes or emit those fields: Server projections and business behavior
must be connected separately. Keep unknown string values readable, as with the existing contract.

Run `pnpm test` for the package boundary checks and `pnpm typecheck` for the compile-time contract
assertions in `test/workbench.test.ts`. `pnpm test` runs `bun test`, which does not validate the
`expectTypeOf` assertions.
