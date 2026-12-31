import { CORE_SCHEMA, load, YAMLException, type State } from 'js-yaml';
import { fields, MAX_BYTES, movedHours, preferenceSchema, type Config } from './schema.ts';

interface Problem {
  line: number;
  message: string;
  warning?: boolean;
}
interface Parsed {
  data: Config | null;
  problems: Problem[];
}
type Path = PropertyKey[];
type Mapping = Record<string, unknown>;
const mapping = (v: unknown): v is Mapping => !!v && typeof v === 'object' && !Array.isArray(v);

// js-yaml closes children before their parent. Keep the key lines for mappings and
// item lines for sequences, indexed by container identity (including shared aliases).
function locations() {
  interface Node {
    line: number;
    value?: unknown;
    children: Node[];
  }
  const stack: Node[] = [];
  const lines = new WeakMap<object, Map<PropertyKey, number>>();
  function listener(event: 'open' | 'close', state: State) {
    if (event === 'open') {
      stack.push({ line: state.line + 1, children: [] });
      return;
    }
    const node = stack.pop()!;
    node.value = state.result;
    stack.at(-1)?.children.push(node);
    if (!node.children.length || !node.value || typeof node.value !== 'object' || lines.has(node.value)) return;
    const entries = new Map<PropertyKey, number>();
    lines.set(node.value, entries);
    const list = Array.isArray(node.value);
    for (let i = 0; i < node.children.length; i += list ? 1 : 2) {
      const child = node.children[i]!;
      entries.set(list ? i : String(child.value), child.line);
    }
  }
  function locate(value: unknown, path: Path) {
    let line = 1;
    for (const key of path) {
      if (!value || typeof value !== 'object') break;
      line = lines.get(value)?.get(key) ?? line;
      value = (value as Record<PropertyKey, unknown>)[key];
    }
    return line;
  }
  return { listener, locate };
}

// Visit each container once, distinguishing sharing (legal) from a back edge.
function cycle(
  value: unknown,
  path: Path = [],
  active = new Set<object>(),
  seen = new Set<object>(),
): Path | undefined {
  if (!value || typeof value !== 'object') return;
  if (active.has(value)) return path;
  if (seen.has(value)) return;
  seen.add(value);
  active.add(value);
  for (const [key, child] of Object.entries(value)) {
    const found = cycle(child, [...path, Array.isArray(value) ? Number(key) : key], active, seen);
    if (found) return found;
  }
  active.delete(value);
}

function inspect(root: Mapping, report: (path: Path, message: string, warning?: boolean) => void) {
  function unknownKeys(value: unknown, shape: object, path: Path, warning = true) {
    if (!mapping(value)) return;
    for (const key of Object.keys(value))
      if (!Object.hasOwn(shape, key)) report([...path, key], '不认识的字段', warning);
  }
  unknownKeys(root, fields.root, []);
  const key = Object.hasOwn(root, 'coordinator') ? 'coordinator' : 'router';
  if (key === 'coordinator' && Object.hasOwn(root, 'router'))
    report(['router'], 'router 已改名为 coordinator，这一段没有使用', true);
  const own = root[key];
  unknownKeys(own, fields.router, [key]);
  if (mapping(own)) unknownKeys(own.checks, fields.checks, [key, 'checks']);
  unknownKeys(root.worker, fields.worker, ['worker']);
  unknownKeys(root.deputy, fields.deputy, ['deputy']);
  unknownKeys(root.worktrees, fields.worktrees, ['worktrees']);
  inspectQuotaAlerts(root.quota_alerts);
  if (!Array.isArray(root.roles)) return;
  const names = new Set<string>();
  root.roles.forEach((role: unknown, i: number) => {
    unknownKeys(role, fields.role, ['roles', i]);
    if (!mapping(role) || typeof role.name !== 'string') return;
    if (names.has(role.name)) report(['roles', i, 'name'], 'role 名称重复');
    names.add(role.name);
  });

  // A key it does not have is an error here: a rule that ignored it would look at another quota than was meant.
  function inspectQuotaAlerts(rules: unknown) {
    if (!Array.isArray(rules)) return;
    const lines = new Set<string>();
    rules.forEach((rule: unknown, i: number) => {
      unknownKeys(rule, fields.quotaAlert, ['quota_alerts', i], false);
      if (!mapping(rule) || typeof rule.below !== 'number') return;
      const line = rule.agent + ' ' + rule.below;
      if (lines.has(line)) report(['quota_alerts', i, 'below'], '和前面的规则重复，同一个 agent 的 below 要不同');
      lines.add(line);
    });
  }
}

export function parsePreference(text: string, installed = false): Parsed {
  const fail = (line: number, message: string): Parsed => ({ data: null, problems: [{ line, message }] });
  try {
    if (new TextEncoder().encode(text).length > MAX_BYTES) return fail(1, '文件超过 64 KiB');
    const { listener, locate } = locations();
    const root = load(text, { schema: CORE_SCHEMA, listener });
    if (root == null && text.split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line)))
      return { data: {}, problems: [] };
    const loop = cycle(root);
    if (loop) return fail(locate(root, loop), 'YAML 循环引用');
    const problems: Problem[] = [];
    function report(path: Path, message: string, warning = false) {
      problems.push({
        line: locate(root, path),
        message: (path.join('.') || 'coordinator.yaml') + ': ' + message,
        warning,
      });
    }
    if (mapping(root)) inspect(root, report);
    const renamed = mapping(root) && Object.hasOwn(root, 'coordinator');
    const key = renamed ? 'coordinator' : 'router';
    if (installed && mapping(root) && mapping(root[key]) && Object.hasOwn(root[key], 'work_hours'))
      report([key, 'work_hours'], movedHours);
    const parsed = preferenceSchema.safeParse(renamed ? { ...root, router: root.coordinator } : root);
    if (!parsed.success)
      for (const { path, message } of parsed.error.issues)
        report(renamed && path[0] === 'router' ? ['coordinator', ...path.slice(1)] : path, message);
    return {
      data: parsed.success && problems.every((p) => p.warning) ? parsed.data : null,
      problems: problems.sort((a, b) => a.line - b.line),
    };
  } catch (error) {
    if (error instanceof YAMLException) return fail((error.mark?.line ?? 0) + 1, error.reason || error.message);
    return fail(1, String(error));
  }
}
