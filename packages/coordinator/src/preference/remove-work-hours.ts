import { CORE_SCHEMA, load, type State } from 'js-yaml';

// Locate the actual mapping pair. A comment, a similarly named key or a line of the user's guidelines is never a match.
interface Node {
  from: number;
  to: number;
  value?: unknown;
  children: Node[];
}

export function removeWorkHours(file: string): string {
  const bom = file.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = file.slice(bom.length);
  const stack: Node[] = [];
  const maps = new Map<unknown, Node>();
  const root = load(text, {
    schema: CORE_SCHEMA,
    listener(event: 'open' | 'close', state: State) {
      if (event === 'open') return void stack.push({ from: state.position, to: 0, children: [] });
      const node = stack.pop()!;
      node.to = state.position;
      node.value = state.result;
      stack.at(-1)?.children.push(node);
      if (state.kind === 'mapping' && !maps.has(node.value)) maps.set(node.value, node);
    },
  }) as Record<string, Record<string, unknown>>;
  const owner = root?.coordinator ?? root?.router;
  if (!owner?.work_hours) return file;
  const map = maps.get(owner)!;
  const pair = map.children.findIndex((child, i) => i % 2 === 0 && child.value === 'work_hours');
  const key = map.children[pair]!;
  const value = map.children[pair + 1]!;
  const prefix = text.slice(map.from, key.from);
  const flow = /^\s*\{/.test(prefix);
  let start = key.from;
  let end = value.to;
  let replacement = '';
  if (flow) {
    // A comma in a comment does not separate fields. Look only between neighbouring nodes.
    const separator = (from: number, to: number) =>
      Array.from(text.slice(from, to).matchAll(/#[^\n]*|,[ \t]*/g)).find(([token]) => token.startsWith(','));
    const next = separator(end, map.children[pair + 2]?.from ?? map.to);
    if (next) end += next.index + next[0].length;
    else if (pair > 0) {
      const previous = map.children[pair - 1]!.to;
      start = previous + separator(previous, start)!.index;
    }
    replacement =
      text
        .slice(start, end)
        .match(/[ \t]*#[^\r\n]*\r?\n[ \t]*/g)
        ?.join('') ?? '';
  } else {
    // A block list can include trailing comments and the indent of the next key in its range.
    // Keep every comment, including the one on the same line as the value.
    const line = text.lastIndexOf('\n', start - 1) + 1;
    const indent = text.slice(line, start);
    start = line;
    const tail = text.indexOf('\n', end);
    const stop = tail < 0 ? text.length : tail + 1;
    const last = text.slice(end, stop);
    if (/^[ \t]*(?:#.*)?(?:\r?\n)?$/.test(last)) end = stop;
    else end = text.lastIndexOf('\n', end - 1) + 1;
    const removed = text.slice(start, end);
    for (const row of removed.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      if (/^\s*(?:#|$)/.test(row)) replacement += row;
      else if (row.includes('#')) replacement += indent + row.slice(row.indexOf('#'));
    }
    if (map.children.length === 2) {
      const eol = removed.includes('\r\n') ? '\r\n' : '\n';
      if (!removed.includes('\n')) replacement = indent + '{}' + (replacement ? ' ' + replacement.trimStart() : '');
      else replacement = indent + '{}' + eol + replacement;
    }
  }
  const result = text.slice(0, start) + replacement + text.slice(end);
  delete owner.work_hours;
  if (JSON.stringify(load(result, { schema: CORE_SCHEMA })) !== JSON.stringify(root))
    throw new Error('could not remove work_hours without changing other settings');
  return bom + result;
}
