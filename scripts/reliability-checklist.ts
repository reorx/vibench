// Observe-only heuristics. IDs/titles are checked against kb/docs/reliability-checklist.md.
// Content conditions inspect added lines in the SAME file as the path condition; they are not AST analysis.
export interface ChangeSet {
  paths: string[];
  addedLines?: Record<string, string[]>;
  untracked?: string[];
}
interface Trigger { path: RegExp; added?: RegExp }
interface Rule {
  id: string;
  title: string;
  triggers: Trigger[];
  absent?: RegExp;
  untracked?: boolean;
}
export interface Match { id: string; title: string; path: string; reason: string }
const web = /^apps\/web\/src\/.*\.[cm]?[jt]sx?$/;
const dispatcher = /^apps\/dispatcher\/src\/.*\.ts$/;
export const isDocument = (path: string) => path.endsWith('.md') || path.startsWith('kb/');
export const isSource = (path: string) => !isDocument(path) && /\.(?:[cm]?[jt]sx?|sh|bash|py|json)$/.test(path);
export const RULES: Rule[] = [
  { id: 'R1', title: '假 Server 和 e2e 的辅助代码没跟上 Server', triggers: [
    { path: /^apps\/server\/src\/http\//, added: /\b(?:c\.json|startError|ready)\b/ },
    { path: /^packages\/connection\/src\/(?:version|ready)\.ts$/ },
  ], absent: /^(?:apps\/web\/src\/storybook\/fake-server\/|apps\/e2e\/src\/)/ },
  { id: 'R2', title: '新文件没进提交', triggers: [{ path: /./ }], untracked: true },
  { id: 'R3', title: '测试的结果取决于机器快慢', triggers: [
    { path: /(?:\/test\/.*\.[jt]sx?$|\.(?:test|spec)\.[jt]sx?$)/, added: /\b(?:setTimeout|setInterval|sleep|spawn(?:Sync)?|execFile(?:Sync)?|pollInterval)\s*\(|waitFor\(.*(?:fireEvent|userEvent)/ },
    { path: /(?:\/test\/.*\.[jt]sx?$|\.(?:test|spec|stories)\.[jt]sx?$)/, added: /\bexpect\s*\(\s*await\b.*\bfindBy[A-Z]\w*\s*\(.*\)\s*\)\s*\.toBeVisible\s*\(/ },
  ] },
  { id: 'R4', title: '请求成功但启动失败（2xx 带 `startError`）', triggers: [
    { path: /^apps\/web\/src\/.*(?:NewSessionDialog|MergeDialog|start-dialog|[Rr]esume|[Ee]xecute[Pp]lan)/ },
    { path: /^(?:apps\/web|apps\/server)\/src\//, added: /\bstartError\b|\b(?:createSession|resumeSession|mergeWorktree|executePlan)\s*\(/ },
  ] },
  { id: 'R5', title: '送达结果分三种：没有发出去、不确定、送到了', triggers: [
    { path: /^apps\/web\/src\/lib\/delivery\.ts$/ },
    { path: web, added: /(?:lib\/delivery|deliveryOutcome|deliveryError)/ },
    { path: /^apps\/server\/src\/(?:domain\/sessions|dispatcher)\//, added: /\b(?:code|errorCode):\s*['"]/ },
  ] },
  { id: 'R6', title: '手机页、手机 Issue 页、桌面 Workbench 三处不一致', triggers: [
    { path: /^apps\/web\/src\/(?:features\/workbench\/|pages\/Issue(?:Session)?Page\.tsx$)/ },
    { path: web, added: /\b(?:wide|isMobile|isDesktop)\s*\?|\bmatchMedia\(/ },
  ] },
  { id: 'R7', title: '同一个状态或错误的文字，几处各自推导', triggers: [
    { path: /^apps\/web\/src\/lib\/(?:attention|delivery|placement)\.ts$/ },
    { path: /^(?:packages\/http\/src\/|apps\/server\/src\/domain\/)/, added: /\b(?:enum|status|errorCode|attention|placement)\s*[:=]/ },
  ] },
  { id: 'R8', title: 'Dispatcher 启动的子进程继承了它自己的环境变量', triggers: [
    { path: dispatcher, added: /\b(?:spawn|spawnSync|execFile|execFileSync)\s*\(|\bVIBENCH_[A-Z_]+\b/ },
  ] },
  { id: 'R9', title: '换容器或重新挂载，页面上的状态丢了', triggers: [
    { path: web, added: /\b(?:wide|isMobile|isDesktop|loading|isLoading)\s*\?\s*</ },
  ] },
  { id: 'R10', title: '布局依赖量出来的视口或盒子尺寸', triggers: [
    { path: /^(?:apps\/web\/src\/|packages\/connection\/src\/)/, added: /\b(?:ResizeObserver|visualViewport|scrollHeight|scrollIntoView)\b|100vh/ },
  ] },
  { id: 'R11', title: '发布和安装的脚本只对着替身验过', triggers: [
    { path: /^(?:deploy\/|deploy_all\.sh$)|(?:^|\/)install[^/]*\.sh$/ },
    { path: /^(?:apps|scripts)\//, added: /['"`](?:process-compose|launchctl|sqlite3)['"`]/ },
  ] },
  { id: 'R12', title: '停进程的路径没考虑还在进行的事和晚到的结果', triggers: [
    { path: /^packages\/sessions\/src\/idle\.ts$/ },
    { path: /^(?:apps\/server|apps\/dispatcher)\/src\//, added: /['"]session\.stop['"]|\b(?:stopSession|stopProcess)\s*\(/ },
  ] },
  { id: 'R13', title: 'Dispatcher 停机时的失败没有人接', triggers: [
    { path: dispatcher, added: /\bvoid\s+\w*(?:shutdown|stop|cleanup)\w*\s*\(|\bSIG(?:TERM|INT)\b|\b(?:async\s+)?function\s+(?:shutdown|cleanup)\b/i },
  ] },
  { id: 'R14', title: '会话包的写库路径、副本和设备侧行为', triggers: [
    { path: /^packages\/sessions\/src\/(?:store|ingest|attribution|context|end|control|input)\.ts$/, added: /\b(?:as(?:Sessions|Items|Outbox|Events)|as_(?:sessions|items|outbox|events))\b/ },
    { path: /^packages\/sessions\/(?:src\/(?:schema\.ts|device\/schema\.ts|remote\/|device\/)|drizzle\/)/ },
    { path: /^apps\/dispatcher\/src\/(?:local-runner|device-sessions|session-store)\.ts$/ },
    { path: /^apps\/server\/src\/domain\/agent-sessions\.ts$/ },
    { path: /^apps\/server\/drizzle\//, added: /\bas_replica_\w+|\bas_commands\b/ },
  ] },
  {
    id: 'R15',
    title: '线上部件改了，状态数字、检查和告警没跟上',
    triggers: [{ path: /^(?:apps\/relay\/src|landing-design\/publish\/worker|deploy\/hosted)\// }],
  },
];

/**
 * Pure matcher, no filesystem or git access. One result per rule, in document order. `before` is for a change that is
 * not written yet: what it will leave out (`absent`) or not commit (`untracked`) cannot be told.
 */
export function matchChecklist(change: ChangeSet, { before = false } = {}): Match[] {
  const paths = [...new Set(change.paths)].filter((path) => !isDocument(path));
  return RULES.flatMap((rule) => {
    if (before && rule.untracked) return [];
    const absent = before ? undefined : rule.absent;
    if (absent && change.paths.some((path) => absent.test(path))) return [];
    const candidates = rule.untracked ? (change.untracked ?? []).filter(isSource) : paths;
    const path = candidates.find((path) => rule.triggers.some((trigger) =>
      trigger.path.test(path) && (!trigger.added || (change.addedLines?.[path] ?? []).some((line) => trigger.added!.test(line)))));
    if (!path) return [];
    return [{ id: rule.id, title: rule.title, path, reason: rule.untracked ? `未跟踪的源文件：${path}` : `改动命中：${path}${absent ? '，diff 未包含假 Server 或 e2e 辅助代码' : ''}` }];
  });
}

/** git -c core.quotePath=false diff --no-renames --unified=0; quoted paths use Git's C escapes. */
export function parseAddedLines(diff: string): Record<string, string[]> {
  const added: Record<string, string[]> = {};
  let path: string | undefined;
  let hunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) { path = undefined; hunk = false; }
    else if (!hunk && line.startsWith('+++ ')) {
      const raw = line.slice(4);
      path = raw === '/dev/null' ? undefined : (raw.startsWith('"') ? JSON.parse(raw) : raw).slice(2);
      if (path) added[path] = [];
    } else if (line.startsWith('@@ ')) hunk = true;
    else if (hunk && path && line.startsWith('+')) added[path]!.push(line.slice(1));
  }
  return added;
}

/** `notes`: a line for each postmortem of the changed files. */
export function formatChecklist(matches: Match[], notes: string[] = []): string {
  return [
    matches.length ? '改动核对清单（只提示）：' : '改动核对清单：没有命中',
    ...matches.map((m) => `  ${m.id} · ${m.title} — ${m.reason}`),
    ...(notes.length ? ['这些文件以前的复盘：', ...notes] : []),
    `${matches.length ? '核对方法，和' : ''}难查的 bug 要不要写复盘：kb/docs/reliability-checklist.md`,
  ].join('\n');
}
