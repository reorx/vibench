import { CORE_SCHEMA, load, type State } from 'js-yaml';

// Rewrites the models of a coordinator.yaml and nothing else in it. The reader says where each entry stands, so comments,
// quotes, line ends and everything the user wrote by hand stay as they are. The command line uses it too: js-yaml is all
// it needs.

type Range = [from: number, to: number];
type Item = unknown;

function read(text: string) {
  const open: { from: number; children: Range[] }[] = [{ from: 0, children: [] }];
  /** Where the items of each list stand, by the list itself: an alias is the same list again. */
  const places = new Map<Item[], Range[]>();
  const root: unknown = load(text, {
    schema: CORE_SCHEMA,
    listener(event: 'open' | 'close', state: State) {
      if (event === 'open') return void open.push({ from: state.position, children: [] });
      const { from, children } = open.pop()!;
      open.at(-1)!.children.push([from, state.position]);
      const list: unknown = state.result;
      if (Array.isArray(list) && !places.has(list)) places.set(list, children);
    },
  });
  return { root, places };
}

/** The lists of models in it, each once. */
function lists(root: unknown): Set<Item[]> {
  const { coordinator, router, worker, deputy, roles } = (root ?? {}) as Record<string, unknown>;
  const owners = [coordinator, router, worker, deputy, ...(Array.isArray(roles) ? roles : [])];
  return new Set(owners.map((owner) => (owner as { models?: unknown } | null)?.models).filter(Array.isArray));
}

/**
 * toColon or toSlash (@vibench/prompts) on a whole coordinator.yaml. null: nothing to change. Throws when the file does
 * not read, or would not say the same afterwards but for the entries turned.
 */
export function rewriteModels(file: string, turn: (entry: string) => string): { text: string; changed: number } | null {
  const bom = file.startsWith('\uFEFF') ? '\uFEFF' : '';
  let text = file.slice(bom.length);
  const { root, places } = read(text);
  /** Which character becomes which: an entry that two lists share through an alias is one. */
  const signs = new Map<number, string>();
  for (const models of lists(root))
    models.forEach((entry, i) => {
      if (typeof entry !== 'string') return;
      const next = turn(entry);
      if (next === entry) return;
      const [from, to] = places.get(models)![i]!;
      const start = text.slice(from, to).lastIndexOf(entry);
      let sign = 0;
      while (next[sign] === entry[sign]) sign++;
      if (start >= 0) signs.set(from + start + sign, next[sign]!);
      models[i] = next;
    });
  // Before anything is said of the file: also one that goes round in a circle does not read.
  const wanted = JSON.stringify(root);
  for (const [at, sign] of signs) text = text.slice(0, at) + sign + text.slice(at + 1);
  if (JSON.stringify(read(text).root) !== wanted) throw new Error('the models could not be found in the file');
  return signs.size ? { text: bom + text, changed: signs.size } : null;
}

/** The entries written `opus: high`, with a space: to a version from before the colon the file does not read for them. */
export function spacedModels(file: string): string[] {
  return [...lists(read(file).root)].flatMap((models) =>
    models.flatMap((entry) =>
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? Object.entries(entry).map((pair) => pair.join(': '))
        : [],
    ),
  );
}
