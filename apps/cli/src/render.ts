// The text an agent reads. What people wrote (descriptions, criteria, first messages, summaries,
// plans, messages) is printed exactly as the server gave it, each on lines of its own; only a
// missing final newline is added.
import { SESSION_CLI as CLI } from './display-command.ts';
import { coordinatorAuthorName } from '@vibench/prompts';
import type {
  CliClient, IssueRun, Project, StartResult, WorkbenchList,
  AgentSubmission, AgentArtifact, AgentActivity, AgentComment, AgentFile,
  AgentIssue,
  AgentIssueListItem,
  AgentMessage,
  AgentPlan,
  AgentPlanVersion,
  AgentSessionDetail,
  AgentSessionSummary,
  AgentTurn,
} from '@vibench/http';

function block(text: string): string {
  return text.endsWith('\n') ? text : text + '\n';
}

function indented(text: string, prefix: string): string {
  return (
    text
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => prefix + line)
      .join('\n') + '\n'
  );
}

function marks(session: AgentSessionSummary): string {
  return (session.main ? ' [main session]' : '') + (session.current ? ' [this session]' : '');
}

export function issueHeading(issue: Pick<AgentIssue, 'number' | 'id' | 'title'>): string {
  return issue.number === undefined ? `Issue ${issue.id}: ${issue.title}` : `Issue #${issue.number} (${issue.id}): ${issue.title}`;
}

export function renderIssues(issues: AgentIssueListItem[]): string {
  return issues.map(issue => `Issue #${issue.number} [${issue.status}] ${issue.title}${issue.current ? ' [this issue]' : ''}\n`).join('') || 'No issues.\n';
}

export function renderIssue(issue: Omit<AgentIssue, 'extraRequirements'> & { extraRequirements?: string | null; acceptanceCriteria?: string | null }): string {
  const lines = [issueHeading(issue), `Status: ${issue.status}`];
  lines.push(
    issue.workspace === 'worktree' && !issue.worktree
      ? 'Workspace: worktree (not created yet)'
      : `Workspace: ${issue.workspace}`,
  );
  if (issue.worktree)
    lines.push(
      `Task branch: ${issue.worktree.branch}`,
      `Target branch: ${issue.worktree.target}`,
      `Working directory: ${issue.worktree.path}`,
    );
  if (issue.comments) lines.push(`Comments: ${issue.comments} — ${CLI} comments --issue ${issue.number}`);
  if (issue.dependsOn?.length) lines.push(`Depends on: ${issue.dependsOn.map(d => `#${d.number} ${d.title} (${d.status})`).join(', ')}`);
  const requirements = issue.extraRequirements ?? issue.acceptanceCriteria;
  const criteria =
    requirements == null
      ? 'Additional acceptance requirements: none\n'
      : 'Additional acceptance requirements:\n' + block(requirements);
  return lines.join('\n') + '\n\nDescription:\n' + block(issue.description) + '\n' + attachments(issue) + criteria;
}

/** The files of the description, where they are on this device. None from a server without attachments. */
function attachments(issue: Pick<AgentIssue, 'attachments'>): string {
  if (!issue.attachments?.length) return '';
  const lines = issue.attachments.map(
    (a) => `- ${a.name} (${a.mime}, ${a.size} bytes): ${a.path ?? `unavailable: ${a.error}`}\n`,
  );
  return 'Attachments:\n' + lines.join('') + '\n';
}

export function renderSessions(sessions: AgentSessionSummary[]): string {
  if (!sessions.length) return 'No sessions.\n';
  return sessions
    .map(
      (s) =>
        [
          `Session #${s.index} ${s.name}${marks(s)}`,
          `   title: ${s.title}`,
          `   status: ${s.status}`,
          `   summary: ${s.summaryFirstSentence ?? 'none'}`,
          `   transcript: ${s.transcriptPath ?? 'none'}`,
        ].join('\n') + '\n',
    )
    .join('');
}

function renderSummary(summary: AgentSessionDetail['summary']): string {
  if (!summary) return 'Summary: nobody has looked for one yet\n';
  switch (summary.status) {
    case 'locating':
      return 'Summary: being looked for\n';
    case 'not_found':
      return 'Summary: none found\n';
    case 'failed':
      return `Summary: looking for it failed: ${summary.error ?? 'unknown error'}\n`;
    case 'found':
      return (
        `Summary: ${summary.path} (read ${summary.readAt})\n` +
        block(summary.text ?? '') +
        (summary.truncated ? '[cut off after 256 KB]\n' : '')
      );
    default:
      return `Summary: ${summary.status}\n`;
  }
}

export function renderSession(session: AgentSessionDetail): string {
  const head = [
    `Session #${session.index} ${session.name}${marks(session)}`,
    `Title: ${session.title}`,
    `Status: ${session.status}`,
    `Created: ${session.createdAt}`,
    `Started: ${session.startedAt ?? 'not yet'}`,
    `Ended: ${session.endedAt ?? 'not yet'}`,
    `Working directory: ${session.cwd}`,
    `Transcript: ${session.transcriptPath ?? 'none'}`,
  ];
  return head.join('\n') + '\n\nFirst message:\n' + block(session.prompt) + '\n' + renderTurns(session) + renderSummary(session.summary) +
    (session.report ? `\nReporter 的结论（${session.report.at}）：\n` + reportFacts(session.report) + block(session.report.conclusion) : '');
}

/**
 * How many turns the session has and how the last one stands: the user's message and the agent's reply,
 * or only the reply when there is one turn (its message is the first message above). Nothing from a
 * server that does not send turns.
 */
function renderTurns({ turns, lastTurn }: Pick<AgentSessionDetail, 'turns' | 'lastTurn'>): string {
  if (turns === undefined) return '';
  const heading = `Turns: ${turns}\n\n`;
  if (!lastTurn) return heading;
  const reply = lastTurn.reply ? block(lastTurn.reply.text) : 'No reply in this turn yet.\n';
  const sent = turns > 1 ? `Last turn (turn ${lastTurn.index}):\n${renderMessage(lastTurn.message)}\n` : '';
  return heading + sent + "Agent's reply:\n" + reply + '\n';
}

function renderMessage(message: AgentMessage): string {
  switch (message.kind) {
    case 'user_message':
      return (
        `[${message.at}] user${message.origin ? ` (sent by vibench: ${message.origin})` : ''}:\n` + block(message.text)
      );
    case 'assistant_text':
      return `[${message.at}] assistant:\n` + block(message.text);
    case 'tool_call':
      return `[${message.at}] tool ${message.name}${message.summary ? ': ' + message.summary : ''}\n`;
    default: {
      const other = message as { kind: string; at: string };
      return `[${other.at}] ${other.kind}\n`;
    }
  }
}

export function renderMessages(index: number, messages: AgentMessage[]): string {
  if (!messages.length) return `Session #${index} has no messages yet.\n`;
  const header = `Session #${index}, last ${messages.length} message${messages.length === 1 ? '' : 's'}:\n\n`;
  return header + messages.map(renderMessage).join('\n');
}

/** Calls by tool, the most used first: `Tool calls: Bash 12, Read 5`; nothing when there were none. */
function toolCalls(messages: AgentMessage[]): string {
  const counts = new Map<string, number>();
  for (const message of messages) if (message.kind === 'tool_call') counts.set(message.name, (counts.get(message.name) ?? 0) + 1);
  if (!counts.size) return '';
  return `Tool calls: ${[...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => `${name} ${count}`).join(', ')}\n`;
}

/** A turn's messages, a blank line apart, consecutive tool calls (with tools) on lines of their own; else a count of the calls. */
function renderTurn(turn: AgentTurn, tools: boolean): string {
  const shown = tools ? turn.messages : turn.messages.filter((message) => message.kind !== 'tool_call');
  const text = shown
    .map((message, at) => (at > 0 && !(message.kind === 'tool_call' && shown[at - 1]!.kind === 'tool_call') ? '\n' : '') + renderMessage(message))
    .join('');
  const counted = tools ? '' : toolCalls(turn.messages);
  return `Turn ${turn.index}\n${text}${counted && text ? '\n' : ''}${counted}`;
}

/**
 * The whole conversation by turn (`session <n> --transcript`). `turns` are the ones shown, `total` how
 * many the session has; `tools` lists every tool call instead of counting them per turn.
 */
export function renderTranscript(index: number, turns: AgentTurn[], total: number, tools: boolean): string {
  if (!turns.length) return `Session #${index} has no messages yet.\n`;
  const [first, last] = [turns[0]!.index, turns.at(-1)!.index];
  const shown = turns.length === total ? `${total} turn${total === 1 ? '' : 's'}`
    : first === last ? `turn ${first} of ${total}` : `turns ${first}-${last} of ${total}`;
  return `Session #${index}, whole conversation: ${shown}\n\n` + turns.map((turn) => renderTurn(turn, tools)).join('\n');
}

function renderVersion(v: AgentPlanVersion): string {
  const parts = [`v${v.version}`, v.state];
  if (v.sessionIndex !== null) parts.push(`from session #${v.sessionIndex}`);
  parts.push(`created ${v.createdAt}`);
  if (v.decision) parts.push(v.decision + (v.decidedAt ? ` decided ${v.decidedAt}` : ''));
  let out = parts.join(' · ') + '\n';
  if (v.comment) out += '  Comment: ' + indented(v.comment, '    ').trimStart();
  if (!v.annotations.length) return out + '  No annotations.\n';
  v.annotations.forEach((annotation, i) => {
    out +=
      `  Annotation ${i + 1}:\n` +
      indented(annotation.quote, '    > ') +
      (annotation.comment ? indented(annotation.comment, '    ') : '');
  });
  return out;
}

/**
 * The versions there are, by number: numbers only go up and a deleted version leaves a gap, so they are
 * named rather than counted ("version 3 of 2" would be wrong).
 */
function versionsNamed(versions: { version: number }[]): string {
  return `versions: ${versions.map((v) => v.version).join(', ')}`;
}

export function renderPlan(plan: AgentPlan, clientIssue: number | null = null): string {
  const latest = Math.max(plan.version, ...plan.versions.map((v) => v.version));
  const shown = plan.versions.find((v) => v.version === plan.version);
  let out = `Plan version ${plan.version} (${plan.version === latest ? 'latest; ' : ''}${versionsNamed(plan.versions)})\n`;
  if (shown) out += `State: ${shown.state}\n`;
  const lines = plan.content.length === 0 ? 0 : plan.content.split('\n').length - (plan.content.endsWith('\n') ? 1 : 0);
  out += `${plan.content.length} characters · ${lines} lines\n\n`;
  const next = clientIssue !== null ? `Read the full text with ${CLI} plan show --issue ${clientIssue}.\n` :
    'Read the full text with vibench plan show; download a copy to edit with vibench plan download.\n';
  return out + 'Versions:\n' + plan.versions.map(renderVersion).join('') + next;
}


export function renderPlanText(plan: AgentPlan): string {
  return `Plan version ${plan.version} (${versionsNamed(plan.versions)})\n` + block(plan.content);
}

function reportFacts(report: NonNullable<AgentSessionDetail['report']>): string {
  return (report.development !== undefined ? `Development: ${report.development ?? 'not applicable'}\n` : '') +
    (report.verification !== undefined ? `Verification: ${report.verification}\n` : '') +
    (report.verdict !== undefined ? `Verdict: ${report.verdict ?? 'none'}\n` : '');
}

function fileLine(file: AgentFile): string {
  return `- ${file.name} (${file.mime}, ${file.size} bytes): ${file.path ?? `unavailable: ${file.unavailable}`}\n`;
}

export function renderSubmission(submission: AgentSubmission | null): string {
  if (!submission) return 'No submissions.\n';
  let out = `${submission.kind} #${submission.number} of ${submission.submissions.length}${submission.latest ? ' (latest)' : ''}\n`;
  out += `Session ${submission.sessionIndex === null ? 'unknown' : '#' + submission.sessionIndex} ${submission.sessionName ?? ''}${submission.sessionSource === 'merge' ? ' (merge session)' : ''}\n`;
  out += `Submitted: ${submission.submittedAt}\nInvalidated: ${submission.invalidatedAt ?? 'no'}\n`;
  if (submission.kind === 'verification') {
    out += `Verdict: ${submission.verdict ?? 'none'}\n`;
    if (submission.confirmItems.length) out += 'Confirm:\n' + submission.confirmItems.map(item => block(item)).join('');
  }
  if (submission.conclusion !== null) out += '\nConclusion:\n' + block(submission.conclusion);
  if (submission.report) out += '\nReport:\n' + fileLine(submission.report) + (submission.report.content === null ? '' : block(submission.report.content));
  // Only a verification from before Reporter has one; a server before API 72 leaves the field out.
  if (submission.verificationPlan) out += '\nVerification plan:\n' + fileLine(submission.verificationPlan);
  if (submission.files.length) out += '\nFiles:\n' + submission.files.map(fileLine).join('');
  return out + '\nSubmissions:\n' + submission.submissions.map(s =>
    `#${s.number} · ${s.submittedAt}${s.sessionIndex === null ? '' : ` · Session #${s.sessionIndex}`}${s.verdict === null ? '' : ` · ${s.verdict}`}${s.invalidatedAt === null ? '' : ` · invalidated ${s.invalidatedAt}`}${s.conclusion === null ? '' : ` · ${JSON.stringify(s.conclusion)}`}\n`).join('');
}

function artifactHead(artifact: AgentArtifact): string {
  const shown = artifact.versions.find(v => v.version === artifact.version);
  return `${artifact.name}: version ${artifact.version} (${versionsNamed(artifact.versions)})\n` +
    `Submission: ${shown?.submissionTitle ?? 'none'}\nSession: ${shown?.sessionIndex == null ? 'unknown' : '#' + shown.sessionIndex}\n` + fileLine(artifact.file);
}

export function renderArtifacts(artifacts: AgentArtifact[]): string {
  return artifacts.length ? artifacts.map(artifactHead).join('\n') : 'No artifacts.\n';
}

export function renderArtifact(artifact: AgentArtifact | null): string {
  if (!artifact) return 'No artifact.\n';
  return artifactHead(artifact) + '\nVersions:\n' + artifact.versions.map(v =>
    `v${v.version} · ${v.createdAt} · ${v.submissionTitle ?? 'no submission'}${v.sessionIndex === null ? '' : ` · Session #${v.sessionIndex}`}\n`).join('');
}

export function renderActivity(activity: AgentActivity[]): string {
  return activity.length ? activity.map(a => `${a.at} ${a.kind}${a.sessionIndex === null ? '' : ` [Session #${a.sessionIndex}]`} ` +
    Object.entries(a.data).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(' ') + '\n').join('') : 'No activity.\n';
}

function commentAuthor(author: AgentComment['author']): string {
  if (author.type === 'coordinator') return coordinatorAuthorName(author);
  if (author.type === 'user') return 'you';
  if (author.type === 'client') return `客户端「${author.name}」`;
  const session = author.sessionIndex === null ? 'session' : `session #${author.sessionIndex}`;
  return `agent in #${author.issueNumber}, ${session} ${JSON.stringify(author.sessionName)}`;
}

/** One block per comment, oldest first: who and when, then the text exactly as written. */
export function renderComments(comments: AgentComment[]): string {
  return comments.length
    ? comments
        .map(c => `${c.at} ${commentAuthor(c.author)}${c.action === 'cancelled' ? ', when cancelling' : c.action === 'shelved' ? ', when shelving' : ''}:\n${block(c.text)}`)
        .join('\n')
    : 'No comments.\n';
}

const PERMISSIONS = { read: '只读', write: '读 + 创建', start: '读 + 创建 + 启动' };

export function renderIdentity(url: string, client: CliClient): string {
  return `Server: ${url}\n客户端：${client.name}\n权限：${PERMISSIONS[client.permission]}\n`;
}

export function renderProjects(projects: Project[]): string {
  return projects.map(p => `${p.name} (${p.id})  ${p.path}\n`).join('') || '没有项目。\n';
}

export function renderOverview({ projects, cards }: WorkbenchList): string {
  return projects.map(project => {
    const lines = [`${project.name} (${project.id})`];
    for (const { issue, glance } of cards) {
      const { run } = issue;
      if (issue.projectId !== project.id || ['draft', 'done', 'cancelled'].includes(run.status)) continue;
      lines.push(`  [${overviewState(run)}] #${issue.number} [${run.status}] ${issue.title}`);
      if (glance.question) lines.push(`    ${glance.question.first}`);
    }
    if (lines.length === 1) lines.push('  没有轮到你、工作中或已搁置的 Issue。');
    return lines.join('\n') + '\n';
  }).join('\n') || '没有项目。\n';
}

/**
 * Who moves next, under the Workbench's tab names (the Web's `tabOf`): the user, the agent, or nobody
 * (shelved). A shelved issue whose agent went back to work by itself is 工作中; a shelved question still
 * asking is not at work. The reason is the server's own word, as it always was here.
 */
function overviewState({ attention, session, shelf }: IssueRun): string {
  if (attention) return `轮到你 · ${attention.reason}`;
  const atWork = Boolean(session?.busy && !session.waitingForUser);
  return shelf && !atWork ? `暂缓 · 已搁置 ${shelf.reason}` : '工作中';
}

export function renderCreatedIssue({ issue, startError }: StartResult, project = issue.projectId, clientName?: string): string {
  const { status } = issue.run;
  const state = status === 'draft' ? '草稿' : status === 'waiting' ? '已排队' : startError ? status : '已启动';
  const client = clientName === undefined ? '' : `，客户端「${clientName}」`;
  const heading = `${project} #${issue.number} ${issue.title}（${state}${client}）\n`;
  if (!startError) return heading;
  return heading + `未能启动：${startError.message}（${startError.code}）\n` + (startError.detail ? block(startError.detail) : '');
}
