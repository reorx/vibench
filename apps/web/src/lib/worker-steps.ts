import type { AssistantTextItem, ToolCallItem } from './api/types.ts';

type Kind = 'edit' | 'run' | 'tool' | 'read';
interface Words {
  kind: Kind;
  tool: string;
  object: string;
  added?: string;
  removed?: string;
}

/** What an opened step says once its input and output are past their days (ItemDetail.cleared). */
export const STEP_CLEARED = '这一步的输入和输出过了保留期限，已自动清理。';

const base = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path;

/** `/bin/zsh -lc '…'` 是 Codex 加的外壳，去掉它和引号，剩下 Agent 写的命令。 */
export function commandText(command: string): string {
  const match = /^(?:\/bin\/)?(?:zsh|bash|sh) -l?c ([\s\S]*)$/.exec(command);
  if (!match) return command;
  // Some runners omit the shell quoting. Leave quotes inside the command intact.
  if (!/^['"]/.test(match[1]!)) return match[1]!;
  let out = '';
  let quote = '';
  const text = match[1]!;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quote === "'") {
      if (char === "'") quote = '';
      else out += char;
    } else if (quote === '"') {
      if (char === '"') quote = '';
      else if (char === '\\' && /["\\$`]/.test(text[at + 1] ?? '')) out += text[(at += 1)];
      else out += char;
    } else if (char === "'" || char === '"') quote = char;
    else if (char === '\\') out += text[(at += 1)] ?? '';
    else out += char;
  }
  return out;
}

// A partial shell word is worse than a long row. Accept only literal values, a complete
// separator and a following command. Leave substitutions, escapes and mixed quoting alone.
const assignment =
  /^[a-zA-Z_]\w*=(?:"[^"$`\\\r\n]*"|'[^'\r\n]*'|[\w./:@%,+=~-]*)(?:[ \t]*(?:&&|;|\r?\n)\s*|[ \t]+)(?=[^\s;&|<>()#…])/;
const startsAssignment = /^[a-zA-Z_]\w*=/;

// Only abbreviate the row. Details and clipboard use the full command returned by commandText.
function commandLine(command: string): string {
  const directory = /^cd[ \t]+(?:--[ \t]+)?(?:"[^"]*"|'[^']*'|(?:\\.|[^\s;&\\])+)[ \t]*(?:&&|;|\r?\n)\s*(?=\S)/;
  let line = command.trim().replace(/([ \t]?)\\\r?\n([ \t]*)/g, (_, left, right) => (left || right ? ' ' : ''));
  // A runner may enter the worktree before the agent enters a package inside it.
  while (true) {
    const next = line.replace(directory, '').replace(assignment, '');
    if (next === line) break;
    line = next;
  }
  if (!startsAssignment.test(line)) {
    line = line.replace(/(^|&&\s*|;\s*|\n\s*)mise\s+exec\s+--\s+(?=\S)/g, '$1');
  }
  return line.replace(/([;&|])[ \t]*\r?\n\s*/g, '$1 ').replace(/\s*\n\s*/g, ' ; ');
}

interface Piece {
  /** 这一段前面的连接符：&&、||、;、|、换行；第一段是空。 */
  by: string;
  text: string;
}

/** 在引号和括号外面的连接符处断开；heredoc 之后不再断。 */
function pieces(command: string): Piece[] {
  const out: Piece[] = [];
  let by = '';
  let text = '';
  let quote = '';
  let depth = 0;
  const push = (next: string) => {
    if (text.trim()) out.push({ by, text: text.trim() });
    by = next;
    text = '';
  };
  for (let at = 0; at < command.length; at += 1) {
    const char = command[at]!;
    if (quote) {
      text += char;
      if (char === '\\' && quote === '"') text += command[(at += 1)] ?? '';
      else if (char === quote) quote = '';
      continue;
    }
    if (char === '<' && command[at + 1] === '<') {
      text += command.slice(at);
      break;
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    if (char === '\\') {
      text += char + (command[(at += 1)] ?? '');
      continue;
    }
    if ('({'.includes(char)) depth += 1;
    if (')}'.includes(char)) depth -= 1;
    const two = command.slice(at, at + 2);
    if (depth <= 0 && (two === '&&' || two === '||')) {
      push(two);
      at += 1;
    } else if (depth <= 0 && (char === ';' || char === '|')) push(char);
    else if (depth <= 0 && char === '\n') push(';');
    else text += char;
  }
  push('');
  return out;
}

const SUB = new Set(['git', 'pnpm', 'npm', 'uv', 'cargo', 'go', 'bun', 'gh']);
/** 只是看一眼的命令：外侧一行放不下时，排在真正做事的后面。 */
const LOOKS = new Set(['sed', 'rg', 'grep', 'cat', 'head', 'tail', 'ls', 'wc', 'pwd', 'find', 'awk', 'which', 'cut']);

/** 一段命令是在跑什么：`pnpm test`、`git diff`、`sed`。 */
function program(text: string): string | null {
  // Later pieces can have their own environment prefix. Never extract a program
  // name from inside an assignment that the row deliberately kept intact.
  while (assignment.test(text)) text = text.replace(assignment, '');
  if (startsAssignment.test(text)) return null;
  let words = text.split(/\s+/);
  if (words[0] === 'mise' && words.includes('--')) words = words.slice(words.indexOf('--') + 1);
  const first = base(words[0] ?? '').replace(/^\(+/, '');
  if (!first || ['cd', 'export', 'echo', 'true', 'do', 'done', 'mkdir'].includes(first)) return null;
  if (!SUB.has(first)) return first;
  const sub = words.slice(1).find((word, index, all) => !word.startsWith('-') && !all[index - 1]?.startsWith('--'));
  if (sub === 'exec' || sub === 'run') return `${first} ${words[words.indexOf(sub) + 1] ?? sub}`;
  return sub ? `${first} ${sub}` : first;
}

function programs(command: string): string[] {
  // 管道后面的是过滤，不是这一步在做的事。
  const names = pieces(command).flatMap((piece) => (piece.by === '|' ? [] : [program(piece.text)]));
  return [...new Set(names.filter((name): name is string => name !== null))];
}

/** Pi's own tools, by the names the same tools of the other agents have. */
const PI_TOOLS: Record<string, string> = {
  read: 'Read',
  grep: 'Grep',
  find: 'Find',
  ls: 'LS',
  edit: 'Edit',
  write: 'Write',
  bash: 'Bash',
};
export const shownTool = (name: string) => (Object.hasOwn(PI_TOOLS, name) ? PI_TOOLS[name]! : name);

const READS = new Set(['Read', 'Grep', 'Glob', 'LS', 'Find', 'read_file', 'imageView']);
const WRITES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const RUNS = new Set(['Bash', 'exec_command', 'shell', 'commandExecution']);

/** `notify_router` has an internal word in its name: the page says what the call does. */
export const MESSAGE_WORKER = '给 Worker 发消息';
export const NOTIFY = '通知 Coordinator';
const toolName = (name: string) =>
  name === 'notify_router' ? NOTIFY : name === 'message_worker' ? MESSAGE_WORKER : name;

/** What an edit is of, and the lines it added and removed when its summary ends with them. */
function editTotals(summary: string) {
  const totals = / \+(\d+) −(\d+)$/.exec(summary);
  return {
    files: totals ? summary.slice(0, totals.index) : summary,
    added: totals?.[1],
    removed: totals?.[2],
  };
}

export function stepWords(call: Pick<ToolCallItem, 'name' | 'summary'>): Words {
  const { summary } = call;
  const name = shownTool(call.name);
  if (RUNS.has(name)) {
    const object = name === 'commandExecution' ? commandText(summary) : summary;
    return { kind: 'run', tool: 'Bash', object: commandLine(object) };
  }
  if (name === 'fileChange') {
    const { files, ...lines } = editTotals(summary);
    return { kind: 'edit', tool: 'Edit', object: files && files !== name ? files : '文件名未记录', ...lines };
  }
  if (name === 'mcpToolCall') return { kind: 'tool', tool: toolName(summary || name), object: '' };
  if (name === 'imageView' && (!summary || summary === name)) {
    return { kind: 'read', tool: 'Image', object: '文件名未记录' };
  }
  if (call.name === 'edit') {
    const { files, ...lines } = editTotals(summary);
    return { kind: 'edit', tool: name, object: base(files), ...lines };
  }
  const tool = name === 'imageView' ? 'Image' : toolName(name.replace(/^mcp__.+?__/, ''));
  const kind = READS.has(name) ? 'read' : WRITES.has(name) ? 'edit' : 'tool';
  const path = kind === 'edit' || ['Read', 'read_file', 'imageView'].includes(name);
  return { kind, tool, object: path ? base(summary) : summary };
}

// Keep edits and the commands doing the work visible when a long line is clipped.
const order: Kind[] = ['edit', 'run', 'tool', 'read'];
export function stepSummary(calls: readonly ToolCallItem[]) {
  const tools = new Map<string, { tool: string; kind: Kind; objects: Set<string> }>();
  for (const call of calls) {
    const { tool, kind, object } = stepWords(call);
    const row = tools.get(tool) ?? { tool, kind, objects: new Set<string>() };
    tools.set(tool, row);
    const names = kind === 'run' ? programs(object).slice(0, 2) : [];
    for (const value of names.length ? names : [object]) {
      if (value) row.objects.add(value);
    }
  }
  return [...tools.values()]
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
    .map(({ tool, kind, objects }) => ({
      tool,
      kind,
      objects: [...objects].sort((a, b) => Number(LOOKS.has(a)) - Number(LOOKS.has(b))),
    }));
}

export function stepTime(call: ToolCallItem, now: number): string {
  const elapsed = (call.state === 'running' ? now : Date.parse(call.updatedAt)) - Date.parse(call.createdAt);
  if (!(elapsed > 1000)) return '';
  const seconds = Math.round(elapsed / 1000);
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export interface StepGroup {
  id: number;
  said: AssistantTextItem | null;
  calls: ToolCallItem[];
}

export function stepGroups(steps: readonly (ToolCallItem | AssistantTextItem)[], live: boolean, all: boolean) {
  const calls = live ? steps.filter((item): item is ToolCallItem => item.kind === 'tool_call') : [];
  const current = calls.filter((call) => call.state === 'running' || call === calls.at(-1)).slice(-3);
  const groups: StepGroup[] = [];
  for (const step of steps) {
    if (step.kind === 'assistant_text') groups.push({ id: step.id, said: step, calls: [] });
    else if (!current.includes(step)) {
      if (!groups.length) groups.push({ id: step.id, said: null, calls: [] });
      groups.at(-1)!.calls.push(step);
    }
  }
  const count = !all && groups.length > 4 ? groups.length - 3 : 0;
  const hidden = { count, calls: groups.slice(0, count).reduce((sum, group) => sum + group.calls.length, 0) };
  return { groups: groups.slice(count), hidden, current };
}
